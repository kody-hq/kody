# Disaster recovery restore and drills

The Admin UI, drills, graduated production restore, Durable Object point-in-time
recovery, and Mailbox re-import. Start at the
[disaster recovery index](../disaster-recovery.md).

## Admin UI

**Review Worker rollback** is the
[code-only recovery path](../rollback.md#dr-dashboard-rollback). It uses
Cloudflare and the DR release ledger even during an origin outage. Data recovery
starts separately with **Prepare production restore** and requires the typed
database name and an expiring confirmation token.

### Restore-only Worker setup

Before switching the DR UI, provision the production R2 bucket
`kody-restore-audit`. Enable the production CI variable `DR_RESTORE_WORKER=true`
to deploy `kody-production-restore` with the resolved production APP_DB and
published snapshot namespace. Set its secrets through the production account.
Use read-only DR media credentials (`DR_BACKUP_ACCOUNT_ID`,
`DR_BACKUP_ACCESS_KEY_ID`, `DR_BACKUP_SECRET_ACCESS_KEY`), a dedicated random
`DR_RESTORE_SECRET` for internal cursor signing and a separate random
`RESTORE_SIGNING_KEY` of at least 32 bytes shared only with the DR control
plane. On DR, set the same signing key. Set `RESTORE_WORKER_ORIGIN` to the
[origin expected by the restore client](../../../packages/backup-control-plane/restore-client.ts),
`https://kody-production-restore.<subdomain>.workers.dev`, without a trailing
slash.

The [restore Worker](../../../packages/worker/src/dr/restore-worker.ts) accepts
signed POSTs to `/stores` and `/mailbox` with no query string and a body up to
256 KiB. The
[signature check](../../../packages/shared/src/dr-restore-signature.ts) binds
the URL, body, method, timestamp and nonce and rejects timestamps more than one
minute from the Worker clock. Before dispatch, the Worker conditionally creates
the nonce record in `RESTORE_AUDIT`. A duplicate returns HTTP 409. Review
attempt and result logs by request ID. The data path requires the StorageRunner
and Mailbox classes on runtime and platform to be operational. It can run while
kody.codes is down. Hold ingress through verification.

### Dashboard routes

Routes (all require Access JWT):

| Method | Path                       | Action                                                                                                                                                                                      |
| ------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/`                        | Dashboard: enable gates, source identity, live D1 size, escrow presence, 14-day D1/staging/seal status with signature verification                                                          |
| `POST` | `/actions/seal-day`        | Enqueue workflow `kody-production-seal-day` for that day (`seal-day-<day>`), then redirect to its status page.                                                                              |
| `POST` | `/actions/run-paced-drill` | Enqueue an [isolated paced restore drill](#isolated-restore-drill) and redirect to `/paced-drill-status?id=`                                                                                |
| `GET`  | `/paced-drill-status?id=`  | Live paced drill readout: per-source progress, per-table manifest, imported and target row counts, manifest and target checksums, and PASS or FAIL. Refreshes every 5 seconds while running |
| `POST` | `/actions/restore/prepare` | Validate sealed day; issue 10-minute HMAC confirm token                                                                                                                                     |
| `POST` | `/actions/restore/execute` | Require typed exact `SOURCE_DATABASE_NAME` + valid token; start restore Workflow                                                                                                            |
| `GET`  | `/seal-status?id=...`      | Poll seal Workflow status (in progress, sealed, already sealed, or incomplete reason)                                                                                                       |
| `GET`  | `/restore-status?id=...`   | Poll restore Workflow status                                                                                                                                                                |

### Force a paced full base

`POST https://kody.codes/__maintenance/dr-paced-force-full-base?day=YYYY-MM-DD`
with `Authorization: Bearer $DR_RESTORE_SECRET` makes the paced lane cut a full
base for that night instead of deltas. Use it when a restore drill needs a base
newer than the last Sunday. `day` must be today or tomorrow (UTC). The
[request returns 409](../../../packages/worker/src/dr/d1-paced-backup-lease.node.test.ts)
if the backup lane lease is held, the first tick has already selected the normal
mode for the day, or a source already has night metadata. The first writer to
create the daily mode file decides which mode all sources use. The night keeps
its weekday `daily` tier, and later delta nights chain back to it.

An interrupted tick can leave a normal decision before it writes any night
metadata. During a rollback, the older operator route can still accept a full
base request for that day. On redeploy, the walker checks the original request
key and all sources, even if a binding is temporarily missing. A normal metadata
write alone may be stale. The first cursor reservation, checkpoint or staged
manifest commits a normal walk. With no such work the walker upgrades the
decision using its ETag, even when a concurrent writer created it. If an older
request arrives after a normal walk has started, the night stays normal. Request
a full base for the next unstarted day. A new request after redeploy cannot
change a normal decision.

If a delayed first metadata write wins a conditional create, let the next tick
retry. The walker can correct an uncheckpointed record. It stops on conflicting
modes across sources or a mismatch with an existing walk checkpoint. Preserve
the mode file, source metadata and cursor together when investigating. A
checkpoint without its source metadata also stops the upgrade.

A replacement for conflicting metadata carries a repair ID. New checkpoints for
that walk must have the same ID, including checkpoints ready to publish a
manifest. A delayed write from an older walker can replace the cursor after the
repair. The next tick stops on a mismatch. Do not copy the ID to another cursor.
Walks without a repair continue to accept their existing checkpoint format.

A replacement walker may find a staged part with different bytes. It writes a
[digest-qualified copy](../../../packages/worker/src/dr/d1-paced-staging-parts.ts)
under the same staging prefix. The saved checkpoint and table manifest select
the correct parts. When rolling back to a walker that only reads the original
keys, let any in-progress nights finish sealing first. Wait for running ticks to
exit before accepting requests with the older worker. The sealed format and
restore paths are unchanged.

### Agent seal API (`DR_OPS_SECRET`)

Headless agents enqueue seal workflows without the Access-protected HTML UI.
These routes live on the DR control plane origin (for example
`https://kody-dr.kentcdodds.com`). The
[Worker's agent-route handler](../../../packages/backup-control-plane/dr-ops-maintenance.ts)
checks `Authorization: Bearer $DR_OPS_SECRET` and dispatches seal enqueue, seal
status, and paced drill status.

Reachability is separate from bearer auth: Cloudflare Access on
`kody-dr.kentcdodds.com` still applies unless the request includes a valid
Access service-token (`CF-Access-Client-Id` / `CF-Access-Client-Secret`) or Kent
excludes `/__maintenance/*` from the Access application
([#2477](https://github.com/kentcdodds/kody/issues/2477)). The bearer alone
cannot bypass edge Access.

| Method | Path                                    | Action                                                                                                                                              |
| ------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/__maintenance/dr-seal`                | JSON `{ "day": "YYYY-MM-DD" }` — enqueue `kody-production-seal-day` (`seal-day-<day>`)                                                              |
| `GET`  | `/__maintenance/seal-status?id=`        | JSON seal workflow status (`describeSealStatus` view) for `seal-day-YYYY-MM-DD` ids                                                                 |
| `GET`  | `/__maintenance/paced-drill-status?id=` | JSON isolated paced drill progress (status, per-source phase and units, per-table rows, checksums and result) for `paced-drill-YYYY-MM-DD-<ms>` ids |

### Isolated restore drill

The drill replays the day entered in the UI's drill day field, or, when it is
empty, the most recent day in the last week with a sealed paced night for every
`D1_PACED_SOURCES` database. A chosen day must be sealed for every paced source.
Drill the day you plan to restore before a graduated production restore of an
older day. Before making D1 requests, the drill
[checks that `DRILL_ACCOUNT_ID` differs from `SOURCE_ACCOUNT_ID`](../../../packages/backup-control-plane/restore-drill.ts).
For each source the
[drill Workflow](../../../packages/backup-control-plane/paced-restore-drill.ts)
creates a fresh drill database in the drill account, replays the sealed base and
deltas, runs `PRAGMA quick_check`, and verifies each table's row count and
checksum against the tip manifest. It deletes databases that pass and leaves
created databases on failed runs available for inspection. This drill covers D1
only; see [Offline CLI fallback](./offline-cli.md) for the separate SQL-export
drill.

### Graduated production restore

Before execute, put the app in [edge maintenance](./maintenance-mode.md) and
verify a separate write and dispatch hold. Include other hostnames, queued and
in-flight work, existing JobManager alarms and the
[jobs watchdog](../../../packages/jobs-worker/src/watchdog.ts). The watchdog can
re-arm alarms from `JOBS_DB`. An
[alarm](../../../packages/jobs-worker/src/manager-do.ts) calls
`HOST.runDueJobsForUser` directly, outside the redirect. The preflight cannot
pause any of these paths. If the recovery lead cannot demonstrate the hold
through cutover, stop before replacing data.

1. **Prepare** —
   [sealed-day validation](../../../packages/backup-control-plane/production-restore.ts)
   verifies the full manifest signature and each referenced paced manifest's
   expected R2 key and SHA-256. The UI shows the source names and issues a
   10-minute confirm token.
2. **Execute** — the
   [execute route](../../../packages/backup-control-plane/control-plane-fetch.ts)
   requires a valid confirm token and the exact primary production database name
   (`SOURCE_DATABASE_NAME`, APP_DB `kody`). Workflow
   `kody-production-dr-restore` revalidates the day, then plans and preflights
   every paced chain in the sealed day's `d1Paced` list
   [before starting any safety export](../../../packages/backup-control-plane/production-restore.ts).
   It saves a D1 SQL safety export for each target under
   `pre-restore/{day}/{databaseId}/`; the
   [export poller](../../../packages/backup-control-plane/d1-export-api.ts)
   polls pending bookmarks and restarts expired exports within its attempt
   limits. The Workflow replays each paced chain, with APP_DB last, and verifies
   table counts and checksums plus `PRAGMA quick_check`. It then loops chunked
   signed `POST /stores` calls until the restore-only Worker reports `done`
   (StorageRunner replace, R2 put, published snapshot KV put).
3. **Mailbox re-import** — with ingress still disabled, run the automated
   Mailbox importer below for the intended owners. Do not re-enable ingress
   unless its final response has both `"done": true` and `"verified": true`.

Graduated production restore is the disaster path only. Never run it against the
live databases as a validation or on a schedule: the isolated paced restore
drill exercises the same plan, import, and verification helpers
([paced target restore](../../../packages/backup-control-plane/paced-d1-target-restore.ts))
against fresh databases in `DRILL_ACCOUNT_ID`.

Keep dispatch held while reindexing Vectorize
(`POST /__maintenance/reindex-capabilities` with `{ "force": true }`, omit
`phases`, follow `cursor` until `complete`) and recreating queues from Wrangler
config. Run the preflight below. Reconcile overdue slots and interrupted
deliveries before releasing each affected scope. Only after verification and
cutover approval may `kody-jobs` resume `JobManager.syncAlarm` and watchdog
scheduling from `JOBS_DB.jobs.next_run_at`. Keep unverified scopes isolated from
dispatch and redelivery when reopening ingress. Expect users to reauthorize
OAuth and reconnect MCP servers.

### Offline recovery preflight

Keep ingress, scheduled work and redelivery paused. Check the intended day and
affected owner set in a trusted workspace. The
[preflight](../../../tools/disaster-recovery/recovery-preflight.ts) reads up to
16 MiB of JSON on stdin, makes no network calls and prints aggregate results.
Keep inputs outside the checkout. Feed existing authorized evidence through a
private pipe. Never log or retain ledger keys or response bodies.

```sh
node tools/disaster-recovery/recovery-preflight.ts keyed < "$PRIVATE_OWNER_INPUT"
node tools/disaster-recovery/recovery-preflight.ts < "$PRIVATE_REHEARSAL_INPUT"
```

For one owner supply `ownerId`, `stoppedAt` (UTC write freeze), an independent
`expectedKeys` count, and `before` and `after` from either side of recovery.
Compare the exact RunLog owner. Each snapshot must be a complete page. Keep an
owner with an empty ledger in scope. Use `expectedKeys: 0` only when independent
sender evidence confirms zero keys through the freeze. Both complete snapshots
must still show zero ledger entries. A missing page cannot establish zero.

- **Personal owner.** In an isolated rehearsal, use the same authorized personal
  MCP session while writes are frozen. Edge maintenance redirects
  `https://kody.codes/mcp` with HTTP 302. During that hold a fresh capture
  through this endpoint is unavailable. Do not lift the redirect to collect
  evidence. A reachable API hostname alone gives no authority to capture an
  export. Without an independently authorized read path, keep the scope held. In
  the rehearsal obtain `accountExportManifest` then call `accountExportSection`
  once with `{ "section": "run_records", "page_size": 100 }` and no cursor.
  Supply `{ "manifest": …, "request": …, "page": …, "receivedAt": … }` for each
  snapshot. Use the manifest member, the exact section arguments, the tagged
  section result and the UTC time its read finished. The manifest counts runs
  only. The section contains the ledger. The browser manifest alone cannot
  verify delivery. Confirm both calls used the same owner because the section
  has no owner field.
- **Existing full file.** An already authorized `AccountExportFile` from
  `createAccountExport` includes `durableObjects.runRecords`. Its manifest
  counts all returned RunLog phases. Supply that page, the manifest user,
  schema, generation time and run-record section. Add `receivedAt` alongside
  `manifest` and `durableObjects` in the private input for each file. Use the
  independently recorded UTC time the file was received. The producer sets
  `generatedAt` before reading RunLog. Without a reliable receipt timestamp,
  coverage is unknown. Never attach a manifest-only count to a full file.
- **Team owner.** Both account capabilities select the personal owner even in a
  team context. There is no supported team ledger capture through those calls.
  Keep team deliveries held for separate owner-scoped reconciliation. Never
  substitute a member's inventory or relabel a personal export.

A truncated export, missing inventory, or sealed RunLog index alone gives
**unknown** coverage. The comparison uses the scoped token, package, export and
key, and checks the same invocation, request hash, timestamps and terminal
result within retention. It does no writes. Matching terminal failures also
fence retries and appear in `failed`. Reconcile downstream effects even when the
caller saw an error.

**Full** applies only to the independently counted frozen scope. **Partial**
includes an uncovered interval (`gapMs`), extra or changed live rows, expiry,
pending or staged results and stale verification. For either partial or unknown,
hold retries and reconcile sender records and downstream receipts through the
write freeze. An effect between capture and failure can survive even when its
completion record does not. Preserve newer state, existing claims and staged
results. Use [whole-object PITR](#durable-object-point-in-time-recovery) only
after assessing the other tables and keeping the undo bookmark. Never infer
completion from a run, a success counter or a successful D1 drill.

For a service rehearsal supply these fields together.

- `day`, signed full `manifest`, staging `summary` and isolated paced `drill`
  progress JSON. Use the drill's materialized row count for `importedRows`. The
  importer skips superseded base rows. Each table must match the signed count
  both at import and on the final target scan.
- `nights` with each exact UTF-8 tip manifest string keyed by configured
  database ID. For each tip with deltas, follow `prevDay` back to the first
  all-full night. Include each predecessor string in the same object under its
  [sealed manifest key](../../../packages/shared/src/backup-d1-paced.ts).
  Preserve whitespace. The checker verifies the signed tip digest, predecessor
  hashes and reported chain days. Each database reports `manifestChainVerified`
  and `minimumUnits`. The minimum includes one base unit for each populated
  table base. A missing or broken chain leaves the minimum unknown. Keep the
  drill's independent part verification and restore plan because manifest counts
  alone cannot establish exact part counts.
- `checks` keyed by `storageIndex`, `artifactsIndex`, `mailboxIndex`,
  `runLogIndex`, `email-blobs` and `community-assets`. Supply
  `{ "indexSha256": "...", "expected": 1, "verified": 1 }` per lane from
  independent inventories and verified target reads. Count distinct buckets,
  published snapshots, owners or objects across all parts and ticks. Verify
  every expected identity and digest before counting it. The
  [seal checkpoint](../../../packages/backup-control-plane/seal-full-backup.ts)
  records how far the sealer got checking source blob existence. Its
  `verifiedCount` cannot establish restored content or replace a target read.
  Check selected RunLog counters separately because graduated restore has no
  importer for them. Include the final Mailbox import result as `mailbox`.
- `expectedOwners` as the stable IDs in scope, `keyed` as their owner inputs,
  `startedAt` and `verifiedAt` as UTC rehearsal timestamps, and
  `unresolvedEffects` as the remaining count after checking in-flight
  deliveries, queues and workflow steps.

If independent records confirm no owner is affected by keyed delivery, supply
`expectedOwners: []`, `keyed: []` and `verifiedEmptyKeyedScope: true` together.
Keep the evidence of that decision privately. Never use this case for an
unavailable inventory or an affected owner with zero keys. For a nonempty scope
omit the flag. Store checks and effect reconciliation still apply.

The frozen `before` inventory may predate the rehearsal. Its receipt must
precede the start of `after`. Capture `after` from the recovered object during
this rehearsal. For either format, require
`startedAt <= generatedAt <= receivedAt <= verifiedAt`. Use UTC timestamps
representable exactly in milliseconds. Keep whole seconds or milliseconds as
recorded. Never round a later receipt down to the verification boundary. Missing
or out-of-order times leave keyed coverage unknown. A pair of older exports
cannot verify this recovery. The report gives no elapsed time for an unrelated
drill day or run ID.

Exit 1 or `stop: true` blocks automatic resumption of affected work. The report
uses each D1 walk start and the conservative common staging start for other
stores. A fresh seal cannot refresh old captures. Receipts, timestamps and scope
require operator verification. The consistency check cannot authenticate the
drill log, prove inventory completeness or authorize cutover. Continue the
recovery checks above even on exit 0.

#### When the ledger cannot be recovered

A deleted object, an old freeze or an unavailable owner inventory may leave the
report stopped indefinitely. Do not move the freeze time, omit owners or turn a
zero unresolved count into proof of key continuity. Keep automatic redelivery
off for that scope.

1. Reconcile each operation against independent sender IDs, request identity,
   in-flight work and destination receipts through the freeze. Use the normal
   source controls to acknowledge confirmed deliveries without invoking them.
   Leave ambiguous operations held. An absent receipt alone cannot establish
   that a side effect never ran.
2. Before a confirmed unsent operation can use its normal delivery path once,
   rule out another completing attempt and fence queued, scheduled and sender
   retries. Preserve the original key and matching request. Never replay the
   backlog as a batch.
3. The recovery lead can resume separately isolated new work after verifying its
   stores and demonstrating that earlier or unclassified requests cannot enter
   it. Keep that separation for the entire redelivery horizon. If this cannot be
   enforced, keep the affected ingress paused. Record the scope, evidence,
   decision and remaining holds privately. Reconciled effects do not change the
   preflight's historical coverage.

### Durable Object point-in-time recovery

Use Durable Object (DO) PITR for an application bug or corruption inside one
**surviving** SQLite-backed object. It restores that object's complete SQLite
database, including SQL tables and key-value storage, to an approximate point
within Cloudflare's rolling 30-day history. It is not a replacement for sealed
backups: if an object or its class was deleted, use backup media where that
class is covered. Deleting a Durable Object class destroys its PITR history and
makes this procedure impossible.

The operator endpoint is production-only infrastructure, is not registered on
user, MCP, or package surfaces, and reuses `DR_RESTORE_SECRET`. Put the app in
[maintenance mode (edge)](./maintenance-mode.md) or otherwise stop writes to the
affected user before recovery. Supply the user's exact `stable_user_id`, not
username, email, or a D1 numeric id. Valid `kind` values are `mailbox`,
`run-log`, `user-meter`, and `storage-runner`; `storage-runner` also requires
its exact storage id.

1. Resolve a bookmark for the incident timestamp. Cloudflare returns the
   bookmark nearest that time:

   ```sh
   USER_ID='EXACT_STABLE_USER_ID'
   INCIDENT_AT='YYYY-MM-DDTHH:MM:SSZ'
   INCIDENT_TIMESTAMP_MS="$(
     node -e 'const ms=Date.parse(process.argv[1]);if(!Number.isFinite(ms))process.exit(1);console.log(ms)' \
       "$INCIDENT_AT"
   )"
   curl --fail-with-body \
     --request POST "$PRIMARY_WORKER_ORIGIN/__maintenance/do-pitr" \
     --header "Authorization: Bearer $DR_RESTORE_SECRET" \
     --header "Content-Type: application/json" \
     --data @- <<JSON
     {
       "operation": "get-recovery-bookmark",
       "kind": "mailbox",
       "userId": "$USER_ID",
       "timestampMs": $INCIDENT_TIMESTAMP_MS
     }
   JSON
   ```

   For StorageRunner, add `"storageId": "EXACT_STORAGE_ID"`. Keep the returned
   `bookmark` in the incident record and inspect it before the destructive step.

2. Schedule the restore. The object logs the undo bookmark as a structured
   `do-pitr-restore-scheduled` event, returns it as `undoBookmark`, and resets
   immediately so the next object session applies the restore:

   ```sh
   BOOKMARK='BOOKMARK_FROM_STEP_1'
   curl --fail-with-body \
     --request POST "$PRIMARY_WORKER_ORIGIN/__maintenance/do-pitr" \
     --header "Authorization: Bearer $DR_RESTORE_SECRET" \
     --header "Content-Type: application/json" \
     --data @- <<JSON
     {
       "operation": "restore-to-bookmark",
       "kind": "mailbox",
       "userId": "$USER_ID",
       "bookmark": "$BOOKMARK"
     }
   JSON
   ```

   Copy `undoBookmark` immediately and verify the affected object's state before
   restoring ingress. The operator log (`event=do-pitr-operator-restore`)
   includes the operation id, exact object identity, target bookmark, and undo
   bookmark. PITR is unavailable in local development and Workers unit-test
   emulation; the endpoint reports `pitr-unavailable` there.

3. To undo the recovery, repeat step 2 against the same exact object identity,
   using the saved `undoBookmark` as `bookmark`. The undo itself returns a new
   undo bookmark; retain that handle too. Do not assume logs from the restored
   object's own historical storage contain the handle—the structured platform
   log and the operator response are the recovery record.

### Automated Mailbox re-import

On the completed production restore status page, choose **Prepare Mailbox
import**. DR signs a request to the restore-only Worker's `/mailbox` endpoint
for each confirmed page. The importer verifies the sealed full-manifest
signature, verifies the mailbox index bytes and SHA-256, and verifies each
selected owner's dump parts before writing that owner (see the
[media verifier](../../../packages/worker/src/dr/mailbox-import-media.ts) and
[importer](../../../packages/worker/src/dr/mailbox-importer.ts)). It reads and
parses one part at a time, checks for duplicate IDs and missing references
across parts, then rereads the parts needed for each write phase. Each tick
writes parent threads, then messages with attachments through
`upsertMessageGraph`, then delivery events through `upsertDeliveryEvents`.
Returned cursors are authenticated and bound to the day, owner selection,
conflict policy, and drill flag; repeat the same request with `cursor` until
`done`.

Keep ingress disabled and complete the signed D1 plus R2 restore first. Choose
the scope before starting the import.

- For the [service preflight](#offline-recovery-preflight), select
  `"all-from-index"` on an empty target. Supply one final verified result
  covering every owner in the full Mailbox receipt.
- For a scoped restore, pass an array of stable owner IDs. Verify that selection
  separately and keep the whole-service check on hold. Preserve the full index
  count and any Mailboxes already restored. Do not restart the full import over
  them or use replacement to clear the check. Use a fresh isolated target for a
  complete rehearsal.

For a full import, keep the selection and conflict policy fixed across pages.
Type the database name and confirm each page. Save the returned request with its
cursor before continuing. On interruption, reopen the completed workflow,
prepare Mailbox import again and paste the saved JSON. The server takes the day
from the completed workflow. Keep the final verification response.

The default conflict policy refuses an owner whose target Mailbox is non-empty.
Destructive replacement requires both `"conflictPolicy": "replace"` and the
separate exact confirmation
`"replaceConfirmation": "PURGE NON-EMPTY TARGET MAILBOXES"`. The importer never
calls `purge` without both. Review that change to the request as a destructive
restore step; keep the same fields on every resumed request. Before purging a
non-empty target, the importer first replays and count-verifies the complete
dump through a reserved scratch preflight object. Preflight and drill writes do
not arm normal Mailbox alarms; a verified production target is finalized only
after count parity succeeds.

For a drill, use explicit owner ids and add `"drill": true`. The importer
derives reserved scratch owner ids under `__mailbox-drill__:` and rewrites only
owner-bound blob references for those scratch objects; it never opens the real
owners' Mailbox objects. A successful drill still verifies the signed media,
exercises every graph upsert, and requires per-kind `countMailbox` parity. Drill
objects are inert test data and do not imply that their rewritten blob keys
exist. After collecting the per-kind count result, the importer atomically
purges all imported mail rows and retains only a non-sensitive count marker for
idempotent replay; cleanup failure fails the operation so a full mail copy
cannot be left silently. Use the same separately confirmed replace policy only
when recovering a scratch object left by an interrupted older run.

Every completed owner appears in `ownerResults` with expected and actual thread,
message, attachment, and delivery-event counts. Any mismatch leaves
`"verified": false` and is also reported in `warnings`; this operation never
enables ingress. Once target writes begin, normal Mailbox reads remain blocked
until count parity finalizes that owner; a failed or mismatched owner stays
blocked for safe operator recovery. Preserve all responses in the incident
record.

### Manual Mailbox re-import (fallback)

Prefer
[Durable Object point-in-time recovery](#durable-object-point-in-time-recovery)
when the Mailbox object survives and the target is still inside Cloudflare's
30-day history. If the automated importer is unavailable, use this procedure as
the correctness spec and incident-only fallback:

1. Keep ingress disabled and complete the signed D1 plus R2 restore first, so
   every raw MIME and external-attachment key referenced by Mailbox rows exists.
2. Verify the full-manifest signature and the sealed mailbox-index byte count
   and SHA-256. For every owner entry, verify the NDJSON object's byte count and
   SHA-256 before reading any rows. Do not mutate production during a manual
   drill.
3. Build and review an incident-only maintenance command from the restored
   commit. For each `ownerId`, stream that owner's dump into a new or confirmed
   empty `Mailbox` object. Recreate threads and messages with their attachments
   through `upsertMessageGraph`, then delivery events through
   `upsertDeliveryEvents`. Preserve the exported ids and timestamps, process
   parents before children, and never call `purge` on an existing object without
   a separately reviewed destructive-restore plan.
4. Compare `countMailbox` with the dump's per-kind counts, then spot-check
   inbound raw MIME and external attachments through normal reads. Re-enable
   ingress only after every intended owner passes.
