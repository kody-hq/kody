# Package-app credential-needs rollout

The migration leaves the fast path disabled. Deploy the dual writers everywhere
(publish, repair, and backfill) before enabling readers. Wait for in-flight work
running older writer code to finish. Activation and rollback are production
operations, not migration or deploy hooks.

To activate, execute this single statement against the primary application D1:

```sql
UPDATE package_app_credential_needs_rollout
SET enabled = 1, epoch = epoch + 1
WHERE id = 1 AND enabled = 0
RETURNING epoch;
```

One returned row confirms activation. A repeated activation while enabled does
not advance the epoch. Rows written before activation, including rows marked
complete by dual writers during a mixed deployment, are not eligible until
refreshed. Run `adminCredentialNeedsBackfill` with `mode: "apply"` and
`targets: [{ ownerId, packageId }]` (stable IDs) for a targeted refresh, or omit
`targets` for all retained published versions. Continue with the same targets
and each returned `nextCursor` until it is null. Confirm no page reports
failures. Existing stored KV closures are used to write a new revision in the
active epoch; already-complete rows in that epoch are not rewritten. For a
current complete row, a second KV mismatch triggers a lease-guarded repair of KV
from the D1 payload (`kvReconciled`) without changing the revision. Dry runs and
blocked repairs report `kvReconcileNeeded`. If KV disagrees with an older
complete D1 revision or does not return a closure, backfill reports a failure
without writing either copy. KV can return stale data even on an uncached read.
Retry after KV converges; investigate persistent disagreement before continuing
the rollout.

Backfill resumes an incomplete row from its reserved D1 payload, not from the
potentially older KV closure. If supplier repair reports `pendingRevision`,
finish that version with credential-needs backfill before retrying supplier
repair.

To diagnose fast-path read or write failures, look for Sentry events tagged
`kody.path: credential-needs-d1` and group by `kody.failure_kind`. The
[telemetry wrapper](../../../packages/worker/src/credentials/credential-needs-d1-telemetry.node.test.ts)
reports a failure label rather than the D1 error text and preserves the original
rejection.

The D1 write lease coordinates writes to the shared legacy KV key for 60
seconds. A retry can acquire an expired lease without manual cleanup. Completion
requires both the reserved revision and the live lease token. If the lease
expires, that writer cannot mark its revision complete; retrying writes a new
revision. An in-flight KV write can still finish after expiry and leave legacy
KV stale until a retry rewrites it. The fast path reads the exact complete D1
revision, never KV for that revision.

Before rolling back **any** writer, execute:

```sql
UPDATE package_app_credential_needs_rollout
SET enabled = 0
WHERE id = 1
RETURNING epoch, enabled;
```

Verify that the returned row has `enabled = 0` and let in-flight front requests
drain before permitting a legacy-only writer to run. Do not reactivate until
dual writers are again everywhere; activation starts a new epoch and cannot
revive rows written in a previous one.
