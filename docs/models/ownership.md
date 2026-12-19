# Activation and ownership

The [local runner](./README.md#local-regression-checks) checks
[95 configurations](./expectations/ownership.txt) in this group. The 20 guarded
runs must pass. The 75 controls each disable one guard and must produce the
named counterexample. Some controls explore alternative designs that never
shipped.

For example, the target owner's alarm can see a job before its trigger has
changed owners. If it claims the job and treats the missing trigger as a skip,
rollback can return the job to its source with the next run already advanced.
Compare `AssumeReady` and `CompareOnlyOwner` with `PendingSlot` using the
following command.

```sh
TRACE=1 bash docs/models/check.sh --both job-transfer
```

## Trigger changes

| Model                                                  | Interleaving                                                                  | Decision                                                                                                    |
| ------------------------------------------------------ | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [DefaultRun](./enablements/DefaultRun.tla)             | Two readers find no default, then one inserts or disables a trigger.          | Check competing rows and the observed disable history inside the insert. Preserve explicit extra instances. |
| [AdoptWinner](./enablements/AdoptWinner.tla)           | A credential mapping retry sees a concurrent insert or a later disable.       | Keep the original observations, check the winner at commit and roll back related writes on conflict.        |
| [EnablementGate](./enablements/EnablementGate.tla)     | A slow check returns after an edit or a second pause in the same millisecond. | Compare the revision at pause, resume and dispatch.                                                         |
| [ConcurrentResume](./enablements/ConcurrentResume.tla) | Two independent events try to resume one pause.                               | Recheck the exact successor and its eligibility so both events can proceed when the same resume wins.       |
| [DeferredPause](./enablements/DeferredPause.tla)       | A lease returns a denial after a mapping change or a new activation.          | Carry the observed revision through the lease. An older lease without one can only pause revision zero.     |

The
[activation tests](../../packages/worker/src/enablements/activation-races.node.test.ts)
exercise batch conflicts, concurrent approvals, dispatch and delayed feedback.
[Migration 0479](../../packages/worker/migrations/0479-enablement-revisions.sql)
leaves the original pause column and its constraint in place. A second column
stores `profile_inactive`. Older readers can see that the trigger is paused,
without the new detail. If an older writer sets an ordinary reason, that reason
takes precedence. Revisions advance on changes to the trigger or its own mapping
rows. The tests include a same-time off/on cycle. The final read is the
scheduling decision. A later edit cannot recall a request that has already
passed that read.

## Jobs and storage

| Model                                                    | Interleaving                                                                                   | Decision                                                                                                                               |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [JobEdit](./job-edit/JobEdit.tla)                        | A stale edit or republish crosses a pause, claim or retry.                                     | Compare the stored fields needed by each write. Report a change only after it succeeds.                                                |
| [JobRemoval](./job-edit/JobRemoval.tla)                  | A second job is replaced after cleanup has removed the first.                                  | Delete just the observed snapshot, keep the source on conflict, audit confirmed removals and resync the alarm even on partial success. |
| [TransferJob](./resource-transfer/TransferJob.tla)       | The source edits after the undo snapshot or the target writes before commit.                   | Match the caller context and defer target edits until the journal records commitment. Save the undo before the remote call.            |
| [PendingSlot](./job-transfer/PendingSlot.tla)            | An alarm reads a pending handoff or an older job under the same owner.                         | Check the journal decision and require the observed transfer ID at claim time.                                                         |
| [ClaimPage](./job-transfer/ClaimPage.tla)                | Active transfers fill the first page, or one RPC omits the owner marker.                       | Filter known pending moves before the limit on one more read. Require an explicit marker from both calls.                              |
| [StorageCutover](./resource-transfer/StorageCutover.tla) | A guest replaces data without changing the count, the hold expires, or a commit reply is lost. | Hold both sides through verification. Resolve the durable decision before compensation.                                                |
| [RetiredSource](./resource-transfer/RetiredSource.tla)   | A request reaches the old source after cleanup, eviction or an aborted move back.              | Persist a five-minute write fence from cleanup. A committed return can use the bucket immediately.                                     |
| [BucketOwner](./resource-transfer/BucketOwner.tla)       | Deferred registration runs after cutover and the package later comes back.                     | Check the package owner in the write and allow a skipped registration to retry.                                                        |

See the
[Jobs Worker tests](../../packages/jobs-worker/src/service.node.test.ts),
[package cleanup tests](../../packages/worker/src/package-registry/service.node.test.ts),
[handoff tests](../../packages/worker/src/org-transfer/job-transfer.node.test.ts),
[storage tests](../../packages/worker/src/org-transfer/staged-storage.workers.test.ts)
and
[inventory tests](../../packages/worker/src/storage-buckets/service.workers.test.ts).
The jobs database and the transfer journal commit separately. A pending handoff
can delay a run until another alarm. The Jobs Worker deploys first and keeps the
previous origin's mutation methods through the rollback window. Those requests
have no original snapshot, so the Worker checks for changes from the time it
receives them. Only callers on the new version can protect the whole interval
from the original read. New calls never fall back to the old methods. Roll back
the origin first. A conflict may require a retry. A delete compares the stored
creator, owner, settings and run fields. It cannot distinguish a replacement
identical in all those fields. Package deletion still clears storage before job
removal. A retry after a conflict may therefore find storage already empty.

The storage model assumes the source cleanup finishes, including the write of
its marker. It covers requests inside that five-minute window. A process loss
between clearing storage and recording the marker, or a request delayed beyond
the window, falls outside that guarantee.

## Side effects and cleanup

| Model                                                             | Interleaving                                                                                    | Decision                                                                                                                                         |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| [LogoCopy](./resource-transfer/LogoCopy.tla)                      | A losing attempt compensates after a successful copy or a lost response.                        | Use a distinct key per attempt and register cleanup before the write.                                                                            |
| [LogoSweep](./resource-transfer/LogoSweep.tla)                    | A user edits a source logo, a PUT outlives its timeout, or deletion fails.                      | Check the reviewed source key in the batch. Retire the live copy's cleanup record at cutover and sweep unfinished attempts after a grace period. |
| [ReturnedLogo](./resource-transfer/ReturnedLogo.tla)              | A transfer deletes the old logo while the app or server stores identical bytes after returning. | Preserve the URL version, write a unique key and check live references before deleting an earlier object.                                        |
| [ServerStage](./resource-transfer/ServerStage.tla)                | Two attempts import the same server and one reply goes missing.                                 | Serialize staging, recognize a repeat and discard only the matching stage.                                                                       |
| [RecoverStage](./resource-transfer/RecoverStage.tla)              | An importer stops after staging or a delayed call arrives after abort.                          | Consult the journal again, retire aborted stages and preserve unknown or untagged stages.                                                        |
| [FinishTransfer](./resource-transfer/FinishTransfer.tla)          | The first of two cleanup pages exhausts its retries after commitment.                           | Warn, return the committed result, continue release reconciliation and let the janitor revisit unfinished storage.                               |
| [RegistrationFeedback](./desktop-runner/RegistrationFeedback.tla) | A machine is forgotten and reattached with the same ID during a log refresh.                    | Clear old feedback and accept a response only for its pending request. Keep the command lock until completion.                                   |

See the
[transfer tests](../../packages/worker/src/org-transfer/apply.node.test.ts),
[hub tests](../../packages/worker/src/mcp-client/hub-transfer.workers.test.ts),
[workflow tests](../../packages/worker/src/package-transfer/apply-workflow.node.test.ts)
and [panel smoke test](../../packages/desktop/test/execution-ui-smoke.cjs). The
models assume eventual replies or a chance to run cleanup.
[Migration 0478](../../packages/worker/migrations/0478-org-transfer-logo-copies.sql)
reserves each fresh destination key only when its copy can start. Earlier
uploads can take long enough for an unused reservation to expire. The
[logo sweeper](../../packages/worker/src/org-transfer/stage-logos.ts) processes
up to eight at a time, after a terminal decision and three minutes past the
transfer deadline. A PUT delayed longer can still leave a spare object. Recovery
of a tagged server stage requires another hub inspection or import.

[App logos](../../packages/worker/src/integrations/user-oauth-app-logo.ts) and
[server logos](../../packages/worker/src/mcp-client/mcp-server-logo.ts) keep the
hash prefix used by the browser. Fresh uploads have distinct keys. The displaced
key is read in the update batch. Cleanup checks all references in the
corresponding table, including keys retained across an owner change. A writer
from before this change can still reuse an old key. Allow those uploads and
deletes to finish during deployment. The model assumes successful storage calls.
A failed deletion or an unknown database outcome during an ordinary upload can
leave unused bytes.
