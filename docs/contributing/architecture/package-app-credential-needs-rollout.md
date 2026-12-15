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
complete by dual writers during a mixed deployment, are not eligible. Republish
or repair a package to write its closure in the active epoch.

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
