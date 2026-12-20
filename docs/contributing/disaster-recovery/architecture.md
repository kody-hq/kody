# Disaster recovery architecture

What the backup covers, how each store is captured and sealed, and what restore
rebuilds or accepts as lost. Start at the
[disaster recovery index](../disaster-recovery.md).

## Objectives

| Scope                 | RPO | Notes                                                                                                                                                                                    |
| --------------------- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All canonical stores  | 24h | APP_DB, JOBS_DB, Mailbox graphs, StorageRunner dumps, `EMAIL_BLOBS` / `COMMUNITY_ASSETS`, published source snapshots. Not canonical: `REPO_SESSION_BLOBS` (scratch), `OPERATOR_BACKUPS`. |
| APP_DB (`kody`)       | 24h | Paced D1 lane (nightly sealed base plus deltas), hourly freshness, deep checksum via the isolated paced drill.                                                                           |
| JOBS_DB (`kody-jobs`) | 24h | Same lane for `jobs` definitions (not in APP_DB).                                                                                                                                        |
| Selected RunLog state | 24h | Never-pruned job observability, package-run success counters, activation milestones; run history and correctness ledgers excluded.                                                       |

RTO is whatever the operator achieves with the UI restore after a successful
sealed-day drill. There is no cross-store atomic snapshot. Retention (UTC):
`daily/` ~35 days (lock + lifecycle), `weekly/` ~400 days (Sunday paced full
bases under `weekly/d1-paced/...`), `blobs/sha256/` long-retention shared store.
Failed or incomplete sets never replace a sealed day.

## Architecture

Two writers share one locked bucket in the independently administered **DR
("KCD") Cloudflare account**:

```text
Production worker (source account)          Backup control plane (DR account)
───────────────────────────────             ────────────────────────────────
Nightly */5 ticks 00:30–06:10 UTC           Hourly :45: seal complete days
  prefer oldest stranded day (≤14 days),     from sealed paced D1 nights +
  else stage today: Mailbox / RunLog /        staging summaries
  StorageRunner / R2 / artifacts        →
  into staging/{day}/...
Daytime */5 ticks: staging catch-up         Admin UI: drill / production restore
  resume oldest stranded day (≤14 days)     Agent seal API: `/__maintenance/dr-seal`
06:15 UTC: staging watchdog → Sentry
Same nightly window: paced D1 walk          Isolated paced restore drill and
  APP_DB + AUDIT_DB + JOBS_DB → d1-paced/…   graduated restore read d1-paced/…
Hourly :45 / Sunday 07:00: paced freshness  GET /__maintenance/dr-paced-status
  and weekly paced restore drill → Sentry
```

### What intentionally lives on the DR (KCD) account

Account `a41d50ecaf0ae0f86dd1824ef6729cb2` (old pre-migration production; prod
is `a99ee2e72728dd52902ef288b7b1447d`). **Account cleanups must not delete these
kody-named resources:**

- **DR stack:** Worker `kody-production-d1-backups` (hourly seal cron);
  Workflows `kody-production-dr-restore`, `kody-production-paced-restore-drill`,
  `kody-production-seal-day`; locked R2 `kody-production-backups`; domain
  `kody-dr.kentcdodds.com`.
- **Personal journaling data** (Kent's packages via API tokens, not bindings):
  D1 `kody-journals`, Vectorize `kody-journals`, R2 `kody-journals` and
  `kody-journals-backup`.
- **AI Gateway `kody`** for those personal jobs. The platform's `AI_GATEWAY_ID`
  uses the same-named, independent gateway on the production account.

### Bucket layout

Contract: `packages/shared/src/backup-staging.ts`.

| Prefix                                      | Mutability       | Contents                                                                                                  |
| ------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------- |
| `daily/d1/...`, `weekly/d1/...`             | Immutable        | REST-era D1 SQL + manifests from the removed export; not restorable, expire under lifecycle               |
| `staging/{day}/d1-paced/{databaseName}/...` | Mutable          | Paced D1 night walk (progress, table TSV, parts, night manifest)                                          |
| `daily/d1-paced/{databaseId}/{day}/...`     | Immutable        | Sealed weekday paced nights                                                                               |
| `weekly/d1-paced/{databaseId}/{day}/...`    | Immutable        | Sealed Sunday UTC paced full bases                                                                        |
| `staging/{day}/...`                         | Mutable          | Production exporter cursor progress, chunked phase output, indexes, NDJSON dumps, `exporter/summary.json` |
| `daily/full/{day}/...`                      | Immutable        | Sealed copy of staged indexes/dumps + Ed25519 full-backup manifest                                        |
| `blobs/sha256/{hash}`                       | Immutable        | Deduplicated email MIME, community assets, published source snapshots                                     |
| `escrow/`                                   | Operator-managed | Sealed `SECRET_STORE_KEY` blob (`escrow/secret-store-key.v1.json`)                                        |

### Capture lanes

1. **D1 paced walk (production worker), the only D1 backup.**
   - **REST export removed** (#4306): its cron, Workflow, freshness check and
     `restExport` flag are gone, and the REST restore reader was removed
     2026-11-22. Restore rejects schema-v1/v2 manifests with
     `restore-rest-era-day` (naming the day). Existing REST objects are left to
     expire (`daily/` ~35 days, last daily full manifest 2026-11-16 ages out
     late December 2026; `weekly/d1/` ~400 days with no full manifest to restore
     through). `SOURCE_DATABASES` is only for dashboard sizes; restore uses
     `D1_PACED_SOURCES` and the day's signed `d1Paced` list
     ([settings](../environment-variables.md#backup-control-plane-dr-account-worker)).
   - **Gates:** the seal cron needs `ENABLE_PRODUCTION_D1_BACKUPS` and
     `BACKUP_BENCHMARK_APPROVED` exactly `"true"`; the walk needs the DR S3
     credentials and a non-empty `DR_D1_PACED_SOURCES`. Production `kody-jobs`
     UUID resolves by name (`tools/ci/jobs-worker-resources.ts`,
     `jobs_d1_database_id`). `DR_D1_PACED_SOURCES` commits APP_DB + AUDIT_DB +
     JOBS_DB; deploy expands live UUIDs.
   - **Walk** (`dr/d1-paced-backup.ts`): page-by-page in the nightly window into
     `staging/{day}/d1-paced/{databaseName}/`, sealing to
     `daily/d1-paced/{databaseId}/{day}/` or Sunday
     `weekly/d1-paced/{databaseId}/{day}/`. TSV parts flush at page boundaries
     at 4 MiB. The soft per-table walk byte budget is 32 MiB, or 128 MiB for
     Sunday and operator-requested full bases. See
     [Paced D1 seals](./schedules.md#paced-d1-seals) for the separate walk and
     combined wall-time budgets. Ordinary tables use rowid pages.
     `WITHOUT ROWID` tables use their declared primary key (ascending BINARY
     order), including composite keys. Those manifests use version 2; readers
     also accept version 1. Transient D1 unavailability checkpoints the walk and
     yields until the next tick with a smaller page.
   - **Resume:** a delta tick stopping mid-table records `prevIndexPart` in
     `progress.json`; the next reopens the multipart index there (no cursor =
     part zero)
     ([test](../../../packages/worker/src/dr/d1-paced-backup.node.test.ts),
     [decoder](../../../packages/shared/src/backup-d1-paced.ts)).
   - **Lease:** two-minute `dr_d1_paced_backup` in `scheduled_lane_leases`; held
     means skip with `reason: "lease-held"`; every put renews first and throws
     `D1PacedBackupLeaseLostError` on failure
     ([guard](../../../packages/worker/src/dr/d1-paced-backup-lease.ts)).
   - **Seal**:
     [`sealPacedD1WalkTable`](../../../packages/worker/src/dr/d1-paced-backup-seal.ts)
     checkpoints and seals each completed table during the walk. It validates
     that keys increase across the full multipart index before copying that
     table's parts (`PacedD1IndexOrderError` leaves the night unsealed). The
     walk calls `publishPacedD1NightManifest` after all tables are sealed.
     `sealPacedD1SourceNight` resumes staged nights that use the source-level
     seal cursor instead.
   - **Weekly drill** (Sunday 07:00–08:59 UTC) verifies each table's tip
     checksum from the sealed chain, streaming one part at a time. Each tick
     holds a lease and yields between parts or checksum pages when its byte,
     row, or wall-time budget is exhausted. APP_DB stores the cursor, running
     checksum, and any unfinished line at a part boundary. Strictly increasing
     base keys contribute directly; only delta and out-of-order base keys use
     scratch rows. Out-of-order keys trigger a resumable replay to replace any
     provisional contribution with the last line; delta overrides win, including
     deletes. Scratch pages are deleted as they are summed, and a bounded sweep
     removes leftovers from terminal tables and expired prior runs. A dead tick
     leaves an active marker that the next reports and retries; a second death
     fails the table; from 08:50 unfinished sources fail (`deadline-exceeded`).
     Failures use Sentry fingerprint
     `dr-d1-paced-restore-drill / <kind> / <source>` (`oom`, `timeout`,
     `interrupted`, `deadline`, `mismatch`, `error`) at `fatal` with
     `dr.drill.source` / `dr.drill.phase`, so resets never fold into a generic
     OOM issue; when the RPC dies the jobs worker reads
     `JobsHost.readD1PacedRestoreDrillCheckpoint`. Graduated restore and the
     drill replay the same schema-v3 chains;
     [paced status endpoint](../../../packages/worker/src/dr/d1-paced-status.ts)
     reports per-source binding and staging/sealed manifest presence, plus the
     latest drill's per-source progress.
   - **Seal inspection:** `adminDrSealStatus({ day })` defaults to today UTC and
     [requires the site admin role](../../../packages/worker/src/mcp/capabilities/admin/admin-dr-seal-status.node.test.ts).
     It reads known object keys for the day's paced manifests and walk and seal
     cursor frontiers, plus the sealed full manifest and latest drill summary.
     `fullManifest.valid` means the manifest parses and matches the
     [expected schema](../../../packages/shared/src/backup-full-manifest.ts); it
     does not report signature verification. If reading or parsing the full
     manifest fails, its `error` field describes the failure.

2. **Other canonical stores (production worker, `dr/exporter.ts`)**, when
   `DR_EXPORT_ENABLED=true` with DR S3 credentials:
   - **Mailbox:** owners from D1 `users.stable_user_id`; one keyset-paged
     `Mailbox.exportMailbox` NDJSON dump per owner plus a checksummed index.
     Mailbox is the sole authority for USER threads, messages, attachments and
     delivery metadata; raw MIME and external attachments come via the R2 lane.
   - **Selected RunLog:** same owners, `exportRuns` from its
     `job-run-observability:` cursor, staging only never-pruned
     `job_run_observability`, `package_run_successes`, `activation_milestones`;
     run/log history, invocation ledgers and workflow projections are skipped.
   - **StorageRunner:** platform-wide inventory from D1, one `exportStorage`
     dump per identity.
   - **R2:** `EMAIL_BLOBS` and `COMMUNITY_ASSETS` copied to
     `blobs/sha256/{hash}` with per-bucket NDJSON indexes; objects above 25 MiB
     are skipped with a summary warning. Objects whose key, size, ETag and
     upload time match the latest retained sealed index reuse its entry and blob
     without download; missing, malformed or mismatched indexes fall back to
     download and hash.
   - **Split dumps:** StorageRunner, Mailbox and RunLog dumps over the 16 MiB
     buffer are written as content-addressed parts
     (`storage-parts/{id}/{sha256}.ndjson`,
     `mailbox-parts/{owner}/{sha256}.ndjson`,
     `run-log-parts/{owner}/{sha256}.ndjson`) carrying `part` in the index, so
     retries never adopt different bytes; restore imports them in order into one
     replace ([Mailbox re-import](./restore.md#automated-mailbox-re-import)).
     Before 2026-11-18 oversized storage dumps were skipped
     (`storage dump too large`).
   - **Published artifacts:** `BUNDLE_ARTIFACTS_KV` snapshots for
     `entity_sources` with `published_commit`, settled 8 at a time: stream-hash,
     check the blob key, buffer only new snapshots one at a time; progress
     persists per wave (unchanged R2 objects use the same waves). A missing
     snapshot for a commit that has a bundle (`published_bundle_artifacts`) is a
     `warnings` entry; a commit with neither never built and lands in
     `neverBundledSources` (`sourceId@commit`). Publish stores the snapshot
     before `published_commit`, so new gaps cannot appear.
   - **Stranded-day drain:** a night that outgrows 00:30–06:10 leaves
     `exporter/progress.json` without `exporter/summary.json` (first seen
     2026-08-07). Every tick scans today plus 14 prior days and resumes the
     oldest stranded day (~45 s budget, progress lease) until summarized;
     otherwise nightly stages today. When deferring, nightly create-only seeds
     today's progress so catch-up can resume it. Daytime catch-up is disabled in
     the nightly window and is resume-only (a never-started day is not begun,
     since dumps would hold current data); slightly newer data beats an
     unsealable day. The 14-day lookback exceeds the 2026-09 failure (eleven
     days aged out under 2 days) and the 2026-10 pace (~28h per day at ~700
     owners); Mailbox and RunLog fetch 8 owners per wave.
   - **Resumable phase state:** progress holds phase cursors, counters, bounded
     index tails and revision data with `If-Match` ownership. Dump pages and
     index entries go to `exporter/chunks/` as bounded, content-addressed linked
     lists whose heads and counts live in progress, so stale writers leave only
     unreferenced chunks. Finalization emits the stable index contracts named in
     `exporter/summary.json`. Canonical dumps, indexes and the summary are
     create-only; resumed writers adopt completed objects.
3. **Seal** (control plane): verify staged checksums against
   `staging/{day}/exporter/summary.json`, require the sealed paced night for
   every `D1_PACED_SOURCES` entry (APP_DB, AUDIT_DB, JOBS_DB) on new days, copy
   to `daily/full/{day}/...`, and sign the full-backup manifest
   (`shared/src/backup-full-manifest.ts`).
   - Schema-v3 lists each paced night (key, SHA-256) under `d1Paced`, the D1
     source of truth; missing or unparseable nights return
     `paced-d1-seal-missing` / `paced-d1-seal-corrupt` with the source. New
     seals carry no REST fields (`d1ManifestKey`, `d1ManifestSha256`,
     `d1Sources`); older v3 manifests may hold them as signed, never-read
     evidence that never selects restore targets.
   - Graduated restore of a v3 day replays each chain into its database (one
     workflow step per unit), re-hashes every row and fails
     `restore-paced-verify-mismatch` on count or checksum drift; a source
     without a sealed manifest is refused before the safety export
     (`restore-paced-seal-missing`). v1/v2 days are
     [rejected before any production API call](../../../packages/backup-control-plane/production-restore.node.test.ts)
     with `restore-rest-era-day`.
   - Sealed days short-circuit before source checks. Hourly `:45` seals the last
     sixteen complete days synchronously; the UI seal action enqueues
     `kody-production-seal-day` and returns.

### Restore-safe row sizes

D1 import rejects statements above ~100 KB
(`statement too long: SQLITE_TOOBIG`); REST-era one-INSERT-per-row drills of the
2026-07-26 export failed on oversized `package_invocations.response_json`. The
[paced restore SQL generator](../../../packages/shared/src/backup-d1-paced-restore.ts)
splits oversized text and BLOB values. Write paths cap large text columns at 64
KiB (`shared/src/backup-restore-safety.ts`): oversized invocation replay caches
are dropped and stored email bodies truncated (raw MIME in R2 stays canonical).
Large payloads belong in durable storage.

### Derived and accepted-loss stores

Restore rebuilds these; never treat them as recovery media:

- **Vectorize** (`CAPABILITY_VECTOR_INDEX`):
  `POST /__maintenance/reindex-capabilities` `{ "force": true }` (no `phases`;
  follow `cursor` until `complete`). Restored `vector_embed_fingerprints` would
  otherwise skip upserts.
- **OAuth KV, browser sessions, provider tokens:** users reconnect.
- **Queues, Workflow instances, DO alarms:** recreated from config + D1
  (`JobManager` alarms from restored `JOBS_DB`).
- **Derived community icons, ordinary KV caches.**
- **UserMeter:** daily counters self-prune and refill from traffic; storage
  bytes are corrected by the revision-guarded reconciliation lane. Temporary
  undercount, no content loss; accepted instead of a dump lane.
- **RunLog run history:** ~30-day self-retention, accepted observability loss
  (account export and deletion still cover it). DR's `exportRuns` from
  `job-run-observability:` captures only observability, success counters and
  activation milestones.
- **Known risk: keyed invocation idempotency ledger.** The same `RunLog` DO is
  the only store (no D1 `package_invocations`) of claims and 90-day terminal
  replay responses. Losing it means retried keyed deliveries (webhooks and
  others) **re-execute** already-terminal keys and in-flight replays run fresh.
  A surviving object supports whole-object PITR. Graduated restore imports
  neither this ledger nor the selected RunLog counters. Hold affected deliveries
  for the [offline recovery preflight](./restore.md#offline-recovery-preflight)
  and reconcile the gap through the write freeze.
- **RunLog workflow projections:** excluded; incidents treat in-flight workflow
  state as lost and restart or reconcile.
- **`AUDIT_DB`** (hashed security events, 180-day retention) is in the paced
  walk and restored on schema-v3 days. Job definitions live in `JOBS_DB`, also
  paced; APP_DB has none.

### Honest gaps

- **Artifacts Git history** is not mirrored; only published snapshots are
  staged.
- **Unpublished or in-progress repo-session work** is not exported.
- **Mailbox restore is a separate post-D1 step:** graduated restore does not
  import Mailbox. With ingress disabled run
  [automated Mailbox re-import](./restore.md#automated-mailbox-re-import) (or
  the [manual fallback](./restore.md#manual-mailbox-re-import-fallback)) and
  require `"done": true` and `"verified": true` before re-enabling ingress.
- **StorageRunner restore is replace-per-bucket** (`importStorage` `replace`)
  for inventoried ids; absent ids are not deleted. R2 restore puts objects back
  by key without sweeping later orphans.
- **StorageRunner inventory** unions `jobs` storage ids from the jobs worker
  (`JOBS_DB` via `JOBS` / `JobsStore`) and APP_DB `user_storage_buckets`
  (including execute buckets). Buckets known only inside `RunLog` stay outside
  DR by design.

## Explicit exclusions

- Continuous replication, zero RPO, or cross-store atomic snapshots
- Live proof of deployment/locks/escrow merely because code exists
- D1 availability during export; non-destructive Time Travel clone
- D1 `file_size` ≥ 4.5 GB or any export/restore object ≥ 5 GiB (rejected)
- Multipart D1 capture / statement-safe split restore
- Full Artifacts Git history or unpublished repo-session work
- Backup of Vectorize, OAuth KV, queues, Workflow runtime, Durable Object alarms
  (JobManager rebuilds alarms from restored `JOBS_DB`; other DOs follow their
  own restore or accepted-loss paths)
- Backup of `RunLog` run records and logs, invocation idempotency ledger, and
  workflow projections (never-pruned job observability and activation state are
  backed up)
- Backup of UserMeter (reconciliation/restart is the accepted recovery path)
- Restore of REST-era (schema v1/v2) days; the reader was removed on 2026-11-22
- Plaintext `SECRET_STORE_KEY` or other credentials inside backup media

## Provider references

- [D1 import and export](https://developers.cloudflare.com/d1/best-practices/import-export-data/)
- [D1 export REST API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/export/)
- [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
- [R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)
- [R2 object lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)
- [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/)
- [SQLite-backed Durable Object storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
