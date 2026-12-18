# State-machine models

These small TLA+ models check how concurrent requests, retries, and Durable
Object sessions can interleave in Kody.

- [Publish pointer](./model-notes.md#publish-pointer): concurrent publishes and
  same-commit retries.
- [Factory ledger](./model-notes.md#factory-ledger): concurrent claims, PR
  links, and lease expiry.
- [Move card](./model-notes.md#move-card): dry runs and concurrent status
  changes.
- [Guest claim](./model-notes.md#guest-claim): code and social-login claims.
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

Run `bash docs/models/check.sh` from the repository root with Node, npm, Bash
and GNU timeout. The first run downloads tla-ts 0.0.22 through npx. To see the
counterexamples for one directory, use
`TRACE=1 bash docs/models/check.sh dispatch`.

Set `CHECKER=everystate` to cross-check the same expectations with everystate
0.4.1. Both commands check for missing and duplicate configuration entries.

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
  decides whether to abort, fences pending offers on pause and retains failed
  queue entries until it writes their outcomes. Dropping each guard separately
  reproduces a stale start, a lost start or a lost outcome.
- [Offer release](./dispatch/OfferRelease.tla) follows a retry that shares its
  predecessor's run ID. The session records an abort for the original socket,
  arms a retry alarm and flushes it before a retry. The CLI drains verified
  frames queued before a reconnectable close. A replacement daemon ends that
  reporting path, so the old one stands down. Removing any of those four guards
  fails. Progress assumes that a pending send and queued verification eventually
  run within the close budget. With no fairness, both checkers report a stalled
  trace.
- [Failure replay](./dispatch/FailureReplay.tla) checks that a late automation
  parent receives the original queue error and that replay of an older failure
  cannot replace a newer job result. The model assumes the parent eventually
  attaches and the record and job writes can finish. The controls try a generic
  error, a new timestamp on retry and an unconditional job update.
- [Inbound storage](./inbound-storage/InboundStorage.tla) checks
  `claimSystemInboundDeliveryStorage`. The guarded model passes. Without
  checking the lease on readback, a delayed worker adopts its retry's lease.
- [Plan transfer](./plan-transfer/PlanTransfer.tla) checks reservations in
  `startPlanTransfer`. Two transfers sharing an organization in opposite roles
  can both start after separate checks. Checking both roles at insert passes.
- [Approval request](./approval-request/ApprovalRequest.tla) checks duplicate
  calls to `enqueuePackageApprovalRequest`. Blind replacement invalidates the
  first ID. Comparing revisions inside the batch preserves it.

These bounded models check specific orderings. The corresponding Worker and
SQLite tests exercise the implementation.
