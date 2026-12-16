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
active epoch; already-complete rows in that epoch are not rewritten.

Backfill resumes an incomplete row from its reserved D1 payload, not from the
potentially older KV closure. If supplier repair reports `pendingRevision`,
finish that version with credential-needs backfill before retrying supplier
repair.

The D1 write lock serializes writes to the shared legacy KV key. It has no
timeout: a timed-out lock holder could still finish writing KV. Retry a
concurrent write after it finishes. If a Worker was terminated or D1 could not
release the lock, do not remove it until the holder and its KV writes have
drained. Then remove only the matching source, commit, and token from
`package_app_credential_needs_write_locks` and retry backfill.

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
