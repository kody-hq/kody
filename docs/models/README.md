# State-machine models

These small TLA+ models check how concurrent requests, retries, and Durable
Object sessions can interleave in Kody.

- [Registered machines](./coverage.md) maps model examples and graph tests to
  each lifecycle in the generated reference.
- [Interfaces and controllers](./controllers.md) covers form feedback, retries,
  the desktop updater and backup export polling.
- [Activation and ownership](./ownership.md) covers trigger revisions, scheduler
  handoffs, storage cutover, rollback and machine feedback.
- [Background work and recovery](./background.md) covers job alarms, ownership,
  backup and restore checkpoints, inventory pages, alert retries, dead-letter
  replay and status probes.
- [Delivery and recovery](./delivery.md) covers follow windows, mailbox alarms,
  feedback and moderation, newsletter choices and referral credits.
- [Publish pointer](./model-notes.md#publish-pointer): concurrent publishes and
  same-commit retries.
- [Factory ledger](./model-notes.md#factory-ledger): concurrent claims, PR
  links, and lease expiry.
- [Move card](./model-notes.md#move-card): dry runs and concurrent status
  changes.
- [Guest claim](./model-notes.md#guest-claim): code and social-login claims.
- [Publishing, files and desktop](./publication.md) covers cancellation, stale
  results, durable file cleanup, runner status and desktop updates.
- [Integration refresh](./model-notes.md#integration-refresh): concurrent token
  refreshes.
- [Files transfer](./model-notes.md#files-transfer): models FileStore and
  FileRoom fencing and D1 cutover in `filesTransferApply`. The guarded protocol
  drains writers, checks attempt evidence, and aborts before releasing expired
  fences; all three negative controls fail.

See [Check a model](./model-notes.md#check-a-model) for the command and how to
read its results. The [tla-hunt skill](../../.agents/skills/tla-hunt/SKILL.md)
describes the modeling method.

## Local regression checks

Run `bash docs/models/check.sh --coverage` to compare the explicit machines with
the coverage map offline. New machines appear as `Unmapped`. The inventory also
includes models of implicit state such as leases and timers.

From the repository root, use `bash docs/models/check.sh --list` to see the
registered models and control counts without downloading anything. A directory
filters the list or the checks. For example, run these commands for referrals.

```sh
bash docs/models/check.sh --list referrals
bash docs/models/check.sh --both referrals
TRACE=1 bash docs/models/check.sh referrals
```

To compare local implementation traces with their models, install the repository
dependencies and run `bash docs/models/check.sh --replay`. It drives the Jobs
store, four form actors, a device poll view and the backup export controller
using fixtures. Set `TRACE=1` to see the observations passed to everystate. See
[trace replay](./controllers.md#trace-replay) for the scope and limits.

Run `bash docs/models/check.sh` for the complete tla-ts suite. Use
`CHECKER=everystate bash docs/models/check.sh` to run only everystate or
`bash docs/models/check.sh --both` to run both in sequence. Checks require Node,
npm, Bash and GNU timeout. The first run downloads the selected checker through
npx (tla-ts 0.0.22 or everystate 0.4.1). The runner checks for missing and
duplicate configuration entries.

The script runs one configuration at a time with one worker, a 256 MiB V8
old-space limit and a 60 second timeout per check. Traces stay in a temporary
directory. Each control must fail on its named property. A timeout, a different
violation or an unexpected pass fails the command. Register new checks in a text
file under [expectations](./expectations/). Use one line per configuration, with
a directory, module and configuration basename separated by spaces. For a
negative control, append the exact kind and name of the expected violation. For
example, `dispatch Dispatch LateAccept Invariant NoExpiredCommit` checks that
removing the deadline guard reproduces an expired commit. These checks are
opt-in.

- [Dispatch](./dispatch/Dispatch.tla) checks the queue handoff in
  `ExecutionContextSessionV1Base.dispatch`. The guarded model passes. Removing
  either the expiry check or synchronous queue removal lets the alarm expire a
  run that commits.
- [Offer recovery](./dispatch/OfferRecovery.tla) follows an accepted offer on a
  live socket through pause, resume, delayed delivery and reset. The session
  fences pending offers on pause and moves failed queue entries to durable
  settlement before deleting them from the queue. The daemon holds its slot
  until it receives the decision. Dropping each guard separately reproduces a
  stale start, a lost start or a lost outcome.
- [Offer release](./dispatch/OfferRelease.tla) follows a retry that shares its
  predecessor's run ID. The session records an abort for the original socket,
  arms a retry alarm and flushes it before a retry. If scheduling rejects, the
  session still sends the abort. The model follows the CLI draining frames
  queued for verification before a reconnectable close. In the implementation,
  replacement by another daemon is not a reconnectable close. Each guard has a
  negative control. The model checks a failed alarm or a reset separately.
  Progress assumes a pending send and queued verification eventually run within
  the close budget. Without fairness both checkers report a stalled trace.
- [Host drain](./host-drain/HostDrain.tla) checks the final background process
  slot. A pending start reserves capacity and a stop request retains it until
  the process exits. An update waits across a socket drop. The progress check
  assumes the process exits and the daemon can finish draining. Explicit
  shutdown and the update deadline can still preempt the wait.
- [Process group](./host-drain/ProcessGroup.tla) follows a remaining POSIX child
  after its parent closes. The grace timer and background slot survive until the
  group is stopped. This assumes a valid group ID and an effective stop signal.
- [Completion report](./host-drain/CompletionReport.tla) checks that a command
  report rejected by the old connection after a reconnect can use the new one.
  It assumes space in the 256-entry backlog and a successful replacement
  connection.
- [Failure replay](./dispatch/FailureReplay.tla) checks that a late automation
  parent receives the original queue error. A later job can succeed before the
  first write or between that write and a retry. The session preserves the time
  of the terminal decision. RunLog preserves the first finish on replay and D1
  advances only at a later finish time. The model assumes the parent eventually
  attaches and the record and job writes can finish.
- [Settlement wake](./dispatch/SettlementWake.tla) checks a retry alarm or
  parent arriving while another event writes a queued failure. Both leave an
  alarm for any remaining work. The model assumes an alarm can be set and the
  next write can complete.
- [Late attachment](./dispatch/LateAttachment.tla) lets a parent arrive after
  queue cleanup. The original failure time still orders the job outcome while
  the failure remains in the bounded queue history.
- [Failure notice](./dispatch/FailureNotice.tla) interrupts settlement after a
  terminal write or after a subscriber accepts the failure. The durable session
  retries the handoff with the same run and package key. The model assumes one
  matching subscriber, a retained key and eventual availability. Subscriber
  discovery and handler errors remain best effort.
- [Inbound storage](./inbound-storage/InboundStorage.tla) checks
  `claimSystemInboundDeliveryStorage`. The guarded model passes. Without
  checking the lease on readback, a delayed worker adopts its retry's lease.
- [Plan transfer](./plan-transfer/PlanTransfer.tla) checks reservations in
  `startPlanTransfer`. Two transfers sharing an organization in opposite roles
  can both start after separate checks. Checking both roles at insert passes.
- [Approval request](./approval-request/ApprovalRequest.tla) checks duplicate
  calls with the same package, owner, reason and commits. The
  [D1 batch](../../packages/worker/src/package-capabilities/approval-requests-repo.ts)
  reuses an existing pending request ID for a duplicate; the blind-replacement
  control invalidates the first ID.

These bounded models check specific orderings. The corresponding Worker and
SQLite tests exercise the implementation.
