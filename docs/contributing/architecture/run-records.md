# Run records

Every runtime surface records what it ran and how it ended, so users and agents
can debug without platform logs. Records live in a per-user `RunLog` Durable
Object (`packages/worker/src/run-records/`), are read with `runList` / `runGet`
/ summary / `runUpdate` (`mcp/capabilities/runs/`), and render at
`/@<slug>/-/activity`. Analytics Engine aggregates, Sentry and D1 job anchors
are [neighbors](#neighboring-systems), not run records.

## What a run record is

One attempt on a **surface**: status (`running`, `success`, `error`), optional
package, job and workflow ids, timestamps, duration, truncated error fields,
optional soft `error_triage` (`ignored` or `resolved`, separate from status),
`started_by` (person and client: MCP, CLI, API token, schedule, webhook; `null`
only without explicit or request-derived attribution), JSON metadata, and up to
200 log lines. `package_id` is optional because ad-hoc `execute` and inline
workflows have no package. Execution-context runs may get a hop recording
pointer after finish; samples live in a private owner-scoped R2 artifact read
through `runGet` with the run's authorization.

## Surfaces

| Surface        | Meaning                                                        |
| -------------- | -------------------------------------------------------------- |
| `execute`      | Ad-hoc MCP `execute` sandbox evaluation                        |
| `export`       | Saved-package export invocation                                |
| `subscription` | Package subscription handler dispatch                          |
| `app_fetch`    | Package app HTTP fetch handler                                 |
| `app_realtime` | Package app realtime websocket session                         |
| `job`          | Scheduled or manually triggered job execution                  |
| `workflow`     | Cloudflare Workflow run (`DynamicCallableWorkflow`)            |
| `webhook`      | Authenticated inbound webhook delivery (and post-auth rejects) |

Add members only to the closed `RunSurface` union in `run-records/types.ts`.

## Persistence policy

`runPersistenceForSurface` is `eager` for every surface: a `running` row is
written at begin so hung or evicted runs stay visible, and success and error
both persist. `runPersistenceForContext` (used by begin and finish) differs in
one case: **key-less `export` is `on-failure`**, because the caller has the
result inline and the parent run is the visible history. An execute
`idempotencyKey` never changes persistence; it lets a timed-out client poll or
retry.

**Long hosted execute:** MCP clients time out near 60 s (`-32001`). Hosted
`execute` returns first with `inProgress: true`, `runId` and `idempotencyKey`
(server-assigned if omitted) and keeps running; poll `runGet` or retry the key.
Retrying while running returns `inProgress` without a second sandbox. A caller
abort before that response stops the sandbox with
`errorName=client_disconnected`, which a retry replays. Keyed package
invocations log `package invocation started: …` in the claim RPC so a killed
isolate still leaves a line when reconciliation marks `platform_interrupted`.

**`app_fetch` survives disconnect:** the entrypoint holds the handler in
`waitUntil` (mail proxies abandon tracking pixels). `request.signal` aborts
(`enable_request_signal`), the entrypoint logs
`package-app-caller-disconnected`, and a handler still running 25 s later
finishes as `client_disconnected` with
`package-app-caller-disconnect-grace-expired`.

## Begin / finish contract

```ts
import { beginRunRecord, finishRunRecord } from '#worker/run-records/service.ts'

const handle = beginRunRecord({
	env,
	userId,
	context: {
		surface: 'job',
		name: job.name,
		jobId: job.id,
		// packageId / kodyId optional
		// startedBy optional; begin stamps it from `request` when omitted
	},
	request, // optional live RequestContext
	startedByLabel, // optional display label (API token name); never a secret
	waitUntil, // optional; preferred when ExecutionContext is available
})

try {
	// … do the work …
	await finishRunRecord({ env, handle, status: 'success', logs })
} catch (error) {
	await finishRunRecord({ env, handle, status: 'error', logs, error })
	throw error
}
```

- **Begin is synchronous.** It mints the run id and fire-and-forgets `startRun`
  (via `waitUntil` when given), returning `null` without a user, `RUN_LOG`
  binding or context. Pass `request` so `started_by` is stamped; otherwise
  Activity shows unknown. Package-app isolates reach begin through
  `packageRuntimeRunStart` RPC and must not await it on the response path.
- **Finish awaits one `finishRun` upsert** of the complete row, then replaces
  logs and enforces retention, so a dropped `running` insert is harmless.
  `waitUntil` only covers observers such as `run.error.recorded`. `on-failure`
  plus `success` writes nothing. Finish never throws; it resolves `false` when
  no required terminal row was written.
- **`result`:** optional JSON stored at `metadata.result`, capped by
  `runRecordMaxResultSnapshotBytes` (4 KiB) as
  `{ __truncated__: true, preview }`. Webhooks, exports and execute should pass
  it.
- **Execute attribution:** metadata `entry` (`code`) and `workerId` (the LOADER
  id metered as unique workers). Old rows may show `entry: invoke`
  ([ADR 0085](../decisions/0085-execute-takes-code-only.md)). `published_commit`
  is the bundle that ran and can briefly trail `entity_sources.published_commit`
  after an npm-backed republish.
- **Keyed execute** awaits `claimRunRecord` before sandbox work, scoped by
  `(surface, idempotency_key)` and serialized in one DO RPC (not a SQL unique
  constraint). Setup failures call `abandonRunRecord` so keys are not poisoned.
- `runBundledModuleWithRegistry` takes a `runRecord` context (or pre-claimed
  `runRecordHandle`) and calls begin and finish itself; webhooks and package
  apps call the service directly.

## Per-user Durable Object

`RUN_LOG` (class `RunLog`, tables `runs` and `run_logs`), one object per user
via `runLogDurableObjectName(userId)` → `idFromName(userId)`. There is no
`user_id` column: object identity is the user, so a caller with the
authenticated `userId` can only open that user's stub (same isolation pattern as
`JobManager` and `McpClientHub`).

## Why not D1

D1 is one shared writer for the deployment. Per-event writes (every execute
failure, job run, webhook delivery) there would serialize unrelated users.
Invariant `no-per-event-shared-writes`: per-event writes go to Analytics Engine
or per-user DO SQLite, never shared D1 ([usage metering](./usage-metering.md)).

## Retention

Enforced inside the DO on every `finishRun`, in small bounded batches:

| Cap                        | Value                                           |
| -------------------------- | ----------------------------------------------- |
| Age                        | ~30 days (`runRecordRetentionDays`)             |
| Count                      | 2,000 runs per user (`runRecordMaxRunsPerUser`) |
| Log lines per run          | 200                                             |
| Text / JSON field budgets  | 16 KiB / 32 KiB truncated                       |
| `metadata.result` snapshot | 4 KiB (`runRecordMaxResultSnapshotBytes`)       |
| Stale `running` (short)    | ~3 minutes for execute/export/subscription/…    |
| Stale `running` (webhook)  | ~10 minutes (2× the 5-minute background budget) |
| Stale `running` (job)      | ~6 hours                                        |
| Stale `running` (long)     | ~24 hours for service/workflow                  |

- Age prune skips `running` rows. Count prune evicts triaged errors first, then
  successes, then open errors, so triage relieves duplicate-error saturation.
  Orphan log lines go in the same pass.
- The alarm is one-shot at the next due time (oldest finished plus age, oldest
  in-flight plus stale TTL, or now when over cap with an evictable terminal
  row). Empty passes back off from 15 s to 15 min; start or finish resets it.
  Passes run at most every 15 s (`runRecordRetentionMinPassIntervalMs`), so heal
  and eviction can lag that long.
- **Every retention query is an index seek with `LIMIT`.** Query once per
  terminal status (`status = ?` on `(status, created_at)` and
  `(status, COALESCE(completed_at, updated_at))`); `status != ?` or `IN (...)`
  with `ORDER BY` scans. `retention-scan-bounds.workers.test.ts` fails when a
  pass, finish or keyed invocation exceeds a row budget.

### SQL rows-read instrumentation

`RunLogSqlStats` (`run-log-sql-stats.ts`) reads `rowsRead` / `rowsWritten` per
statement in isolate memory. Each minute with traffic logs `run_log_sql_rows`
(top 10 statements); any statement reading 5,000+ rows logs
`run_log_sql_large_scan` once per window. Search Workers Logs on `kody-runtime`.

### Interrupted runs

Stranded `running` rows (isolate reset, lost finish, hung `evaluate`) become
`status=error` with `errorName=platform_interrupted`: platform weather, outcome
unknown, never a user package failure. Reconciliation runs on alarm and
retention; readers heal only rows they loaded (`getRun`, keyed lookup,
`listRuns` pages). `summarize` does not heal and memoizes per `since` minute.
Interrupted `scheduled-job:` occurrences, keyed subscription deliveries and
keyed exports get `error_triage=ignored` because their caller retries the same
unit; manual jobs and keyed execute stay open. A later finish replaces the row.
Local CLI `execute` runs extend `stale_after` with `localExecuteRunHeartbeat`.
The heartbeat calls
[`holdRunRecordRunningUntil`](../../../packages/worker/src/run-records/service.ts),
which updates the lease on an existing `running` row. This lets long local runs
stay `running` past the 3-minute short-lived TTL; if the CLI dies, they still
reconcile to `platform_interrupted`, and `localExecuteRunFinish` accepts a late
finish on a `platform_interrupted` local row to replace it with the final
outcome.

## Keyed package-invocation idempotency ledger

`package_invocation_ledger` in the same DO is correctness state, not
observability: it cannot be rebuilt, and a lost terminal row means a replay
re-executes.

- `claimPackageInvocation` claims and writes the eager `running` row in one
  serialized RPC; stale `in_progress` claims (15 min, same request hash) are
  reclaimed in place.
- `finishPackageInvocation` writes the bounded replay response and terminal run
  together, fenced on the claim timestamp. If it fails after package code
  finished, the caller gets `idempotency_persistence_failed`, never false
  success; retries of the same key cannot double-run.
- Terminal rows keep replays 90 days (`packageInvocationLedgerRetentionDays`);
  `in_progress` rows are never pruned. No D1 ledger exists (no
  `package_invocations` table); unknown keys execute fresh. Delivery-id webhook
  replays pass `idempotencyParamsHash: 'ignore'`.
- Export pages it through the `run_records` cursor (runs, ledger, dedicated
  state); deletion runs `clearAll`. DR does not stage this DO, so losing it
  risks duplicate replays ([disaster recovery](../disaster-recovery.md)).

## Durable execution counts

`execution_counts_lifetime` and `execution_day_counts` in RunLog keep durable,
non-pruned totals for every finished top-level execution across cloud, connected
machines (`context:<id>`), and CLI local runs (`local`).

- **What counts:** finished top-level runs (`parent_run_id IS NULL`,
  `status IN ('success', 'error')`) on `execute`, `job`, `workflow`, `webhook`,
  `subscription`, `app_fetch`, and `app_realtime`. Saved-package `export` runs
  and nested child runs are excluded so one logical execution is never
  double-counted.
- **Idempotency:** `runs.counted_execution` stores each run's active
  `(day, surface, ran_on, status, duration_ms)` contribution. Retries, replays,
  fallback chains, and late finishes move that single contribution in place
  without double counting.
- **Retention survival:** 30-day and 2,000-run retention evicts `runs` rows and
  prunes `run_day_counts` / `run_location_day_counts`, but never prunes
  `execution_counts_lifetime` or `execution_day_counts`. Only account deletion
  (`clearAll`) clears them. Warm upgrades from schema < 28 backfill retained
  finished runs once and record the earliest covered UTC day in
  `run_log_meta.execution_counts_since`.
- **Read-only capabilities:** `runExecutionCounts` (`job:read`, org-scoped)
  reads one org's lifetime and daily/monthly totals directly from its RunLog DO.
  [`adminPlatformExecutionCounts`](../../../packages/worker/src/mcp/capabilities/admin/admin-platform-execution-counts.ts)
  is a site-admin capability. It reads the content-free hourly KV snapshot
  (`admin-platform-execution-counts:v1`). It rebuilds the snapshot on a cache
  miss or with `refresh: true`. The
  [snapshot builder](../../../packages/worker/src/admin/platform-execution-counts-snapshot.ts)
  runs in the `usage_aggregation` scheduled lane and on demand. It aggregates up
  to 1,500 live orgs per refresh, retains 90 UTC days and 24 UTC months of
  buckets alongside lifetime totals, and reports an incomplete snapshot if the
  refresh hits the org cap with more orgs remaining or misses any org reads.

## Invariant: state vs history

Entity rows hold current state; run records hold history. D1 `jobs` keeps
schedule fields and `last_run_at` / `last_run_status` anchors; last-run error,
duration and counters live in RunLog `job_run_observability`, which survives
pruning. Activation counters live in `package_run_successes` and
`activation_milestones`. Never make entitlements or UI infer "is it running?"
from history.

[`adminJobRunObservabilityReset`](../../../packages/worker/src/mcp/capabilities/admin/admin-job-run-observability-reset.ts)
defaults to an audited dry run. Its strict RunLog read surfaces binding and RPC
failures instead of treating them as an absent row. Apply checks that the job is
unclaimed and its D1 last-run state still matches the inspected snapshot, then
clears the D1 anchors. If a RunLog row was present, apply deletes it only if its
update time and run count still match. The writes are separate; if the RunLog
delete fails, re-inspect both stores before retrying because the D1 anchors may
already be clear.

## Recipe: instrumenting a new surface

Same shape as the
[usage-metering chokepoint recipe](./usage-metering.md#recipe-instrumenting-a-new-chokepoint).

1. One record per user-visible attempt; nested layers record their own surface,
   never the same surface twice.
2. Add the member to `runSurfaceValues` and choose persistence (`eager` unless
   the caller holds the success inline at high volume; document `on-failure`).
3. Begin as soon as `userId` and context exist, before fallible work, and finish
   in `finally`:

   ```ts
   const handle = beginRunRecord({
   	env,
   	userId,
   	context: {
   		surface: 'my_surface',
   		name: entityName,
   		packageId, // optional
   		metadata: {/* small, non-secret */},
   	},
   	request, // stamps started_by when context omits it
   	waitUntil: ctx.waitUntil.bind(ctx),
   })
   let status: 'success' | 'error' = 'success'
   let error: unknown
   const logs: Array<string> = []
   try {
   } catch (cause) {
   	status = 'error'
   	error = cause
   	throw cause
   } finally {
   	await finishRunRecord({ env, handle, status, logs, error })
   }
   ```

   Through `runBundledModuleWithRegistry`, pass `runRecord: { surface, … }`.

4. Never put secrets in metadata or logs; truncation is not redaction.
5. Do not change behavior or add latency beyond the awaited finish.
6. Keep state on the entity (see above).
7. Test against the real `RUN_LOG` binding (`run-records.workers.test.ts`) or
   spy on begin and finish in Node tests.

## Neighboring systems

| System                          | Answers                                       | Store                                                                    |
| ------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------ |
| **Run records** (this doc)      | What failed, with logs, for one user’s runs   | Per-user `RunLog` DO SQLite                                              |
| **Usage metering**              | How many / how long / aggregate cost pressure | Analytics Engine + D1 `usage_rollups`                                    |
| **Sentry**                      | Platform defects operators should fix         | Sentry project                                                           |
| **Entity state columns/tables** | Current job status and counters               | RunLog `job_run_observability`; D1 `jobs` schedule and retention anchors |
| **Package subscriptions**       | Same-user reaction to terminal errors         | Best-effort dispatch after `finishRun`                                   |

- After a terminal `error`, finish best-effort dispatches `run.error.recorded`
  to the owner's subscribed packages (`run-records/package-subscriptions.ts`,
  [package subscriptions](../../guides/package-subscriptions.md)). It skips
  `surface === 'subscription'` (no recursion) and child runs with `parentRunId`
  (the parent notifies once). No Queue; failures only warn.
- Sentry must not open issues for user code: boundaries throw `UserCodeError`
  (`user-code-error.ts`) and `filterSentryEvent` drops them, including nested
  causes. String filters are backstops only.

## Soft error triage

Retained error rows may carry `error_triage` (`ignored` or `resolved`) with
`triage_note`, `triaged_at`, `triaged_by`. Triage never changes status, error
fields or logs. Open errors and `runList` default to `error_triage=open`; Recent
runs shows 7 days with `all`; `runSummary.errors` counts open only plus separate
ignored and resolved totals. Finish preserves triage on error and clears it
otherwise.

- A later success for the same immutable `job_id` auto-resolves that job's open
  errors (`triaged_by=system:auto-resolve`), never ignored ones. Job-only,
  because other surface names are not stable identities.
- `runUpdateBulk` triages up to 100 error rows by ids or exact filters
  (`surface`, `package_id`, `job_id`, `name`, `error_name`, `error_message`,
  triage). Filters need an identity or error field; filtered reopen needs an
  explicit source state. `dry_run` previews; repeat while `has_more`.

## Reading the data

- UI `/@<slug>/-/activity` (open failures first, Recent runs, filters, starter,
  7-day summary, logs); `/@<slug>/-/jobs` links into it.
- MCP `runs` domain: `runList` (filter by `started_by`), `runGet`, `runSummary`,
  `runUpdate`, `runUpdateBulk`.
  [`runHistoryRanOn`](../../../packages/worker/src/run-records/run-location.ts)
  supplies `metadata.ranOn` for execute, job, subscription, webhook, and
  workflow records returned by `runList`, `runGet`, and `runUpdate`. It reports
  local for a stamped CLI run, otherwise cloud or an execution context from the
  routing metadata, and `null` when a queued run expires before it starts.
- Export section `run_records`; deletion `clearAll` (every table, then schema).
- Run records are excluded from `storage_bytes`: history, not content.

### Package build history

[`Builds`](../../../packages/worker/src/app/builds.ts) reads the owner's
workflow projections. The engine marks built-in checks and publishes at
dispatch. A user-defined workflow with the same name gets no build marker. Each
progress update records a sequenced phase, time and message in `build_events`.
Explicit local and context builds start before publish. Their `build_uploads`
rows follow the same 90-day retention as completed workflows. A successful
upload links to the publish for that package, source and commit. If the seal
notification went missing, RunLog checks the upload in D1 before linking the
publish or recording an expiry. If D1 is unavailable, the alarm retries.
Deleting either kind of build removes its events.

A scoped HTTP response streams newline-delimited JSON. The browser holds one
subscription per visible page, resumes after its last sequence and renews access
on reconnect. A change wakes the waiting read. History uses an opaque revision
so quiet builds don't need a separate connection per row. An idle read returns
after eight seconds. The server ends the stream after 64 frames or when a read
crosses the 20-second authorization window. The client drops the connection when
the browser goes offline. A 35-second timeout covers a connection that stops
responding without closing. When a page read changes log access, the browser
closes the old stream and rejects any remaining frames from it. A permission or
redaction reset also cancels pending detail reads before replacing the log.

The sandbox forwards console batches through a host callback. Artifact workers
and compiler batches report their results as they finish. The CLI can write
output with the build's upload ticket. For a provider, `build_provider_routes`
temporarily maps that ticket's ID to its dispatching workflow. A context sends
signed `run.log` frames to its committed lease. Neither client chooses the
workflow that receives the lines. A log delivery failure cannot fail a publish.

RunLog commits each context's line offset in `build_context_cursors` in the same
transaction as the output. Replaying an overlapping batch after a lost reply
only adds the missing lines up to the journal limit. The session saves a
committed run's result before acknowledging it, even while logs are in flight.
Each check attempt assigns its results unique IDs. RunLog saves those IDs in
`build_check_deliveries` alongside the output so a retry can send a result again
without duplicating it. Deleting the workflow removes the IDs.

Each executor keeps a bounded copy of its own live output. If it registers a
secret that it already printed, it sends RunLog the affected line IDs before
saving the secret. RunLog replaces the matching lines and checks incoming
batches against `build_output_masks` in case a write is still in flight. The
mask count is the log revision. A changed revision tells open and reconnecting
readers to replace their copy without renumbering links. The IDs stay private
and expire with the workflow.

The
[build permission tests](../../../packages/worker/src/app/builds.workers.test.ts)
cover workspace membership, package reads, publish and cancellation permissions
and access to private output. Only `job:read` viewers receive live output and
completed attempts. The journal caps each build at 1 MiB with a minimum charge
of 256 bytes per line. The retention alarm clears output after one day but
preserves the line count and sequence for links. Public phase summaries never
contain console text. An upload can still report progress after its private
output fills the journal. The completed view also reads the one-day check result
and any logs retained on the attempt, skipping duplicates.

## RunLog authority

`RunLog` is the sole runtime authority for workflow lifecycle, idempotency, list
and cancel, and concurrent-workflow entitlements (`workflow_projections`; no D1
`workflow_runs`), per-job outcomes (`job_run_observability`), and activation
(`package_run_successes`, `activation_milestones`). Runtime paths never read or
seed these from D1.

Rollback of the destructive projection drop: restore D1
`8c1014d1-6b41-4695-a0a2-159071f0f919` from Time Travel bookmark
`0000116d-000000d2-000050bd-c7ecd5892a189df7cda145af746bc9c9` (or a fresher
pre-apply snapshot). Never reintroduce dual writes.

## Dedicated RunLog state (outside run-history caps)

The same per-user `RunLog` DO also stores **correctness and observability state
that must survive the ~30-day / 2,000-run history caps** on `runs`. Retention
differs by table; only account deletion `clearAll` removes every dedicated
table.

| Table                   | Role                                                                                                                                                                                                                                          | Retention inside RunLog                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow_projections`  | Workflow idempotency + concurrent-workflow entitlements. Includes `binding_name` (typically `DYNAMIC_CALLABLE_WORKFLOWS`) so multiple bindings project correctly. Authoritative for lifecycle; there is no D1 `workflow_runs` table.          | Terminal rows (`complete`, `errored`, `terminated`) age-prune after **90 days** (`workflowProjectionRetentionDays`); active/running rows and short-TTL `creating` reservations are kept. |
| `job_run_observability` | Per-job terminal outcomes and counters for Activity and MCP reads. Not a substitute for D1 schedule metadata; D1 `jobs.last_run_at` / `last_run_status` remain retention anchors only.                                                        | Never pruned by run-history or workflow retention passes.                                                                                                                                |
| `package_run_successes` | Per-package success counters toward activation.                                                                                                                                                                                               | Never pruned.                                                                                                                                                                            |
| `activation_milestones` | One row each for `package_run_succeeded` and `package_activated` (`package_id` on the second). High-frequency HTTP surfaces (`webhook`, `app_fetch`) do not count; activation means two unattended capability successes for the same package. | Never pruned.                                                                                                                                                                            |

Reconcile can skip creating a publish workflow when RunLog already has an active
run or live reservation for the same binding, package, source, and enqueued
commit. RunLog checks publish provenance on both external-push and
reconciled-push projections; for older reconcile rows without package and source
columns populated, it checks the source and commit in the idempotency key. See
the
[reservation test](../../../packages/worker/src/run-records/dedicated-state.workers.test.ts).

`package_app_cpu_samples` holds sampled package-app CPU and wall time for
[Activity](../../use/activity.md#app-performance-sampled).
`DynamicWorkerUsageTail` on package-app isolates (loader suffix `-cpus1`) stores
only invocations the wrapper marks with `kody:package-app-cpu-sample` (first
fetch per isolate and about 5% after), keyed by `x-kody-request-id`.
Observability only: never `recordUsage`, billing or entitlements; 7 days and
newest 5,000 rows; not exported.

Export pages dedicated state after runs and ledger (`exportRuns` phases: run-id
cursor, `invocation-ledger:`, `workflow-projections:`, `job-run-observability:`,
`package-run-successes:`, `activation-milestones:`, `skill-reads:` and
`build-events:`). Older cursors stay valid.

### Admin insights RunLog reads

[Admin insights](https://admin-insights--kody-ops.kody.run/) never fans out
RunLog reads per request. The hourly `usage_aggregation` lane writes
content-free KV `admin-insights-runlog:v1` from bounded
`getAdminInsightsSnapshot` reads (`adminInsightsRunLogConcurrency`): workflow
statuses, job outcome counts and milestone timestamps, never names, errors or
logs. The page exposes `runLogCompleteness` (`usersAttempted`, `usersLoaded`,
`complete`, `snapshotUpdatedAt`) and degrades with a warning. D1 supplies only
`totalJobs` and `enabledJobs`; launch funnels use `users` stamp columns.

The dashboard's [signals](https://admin-insights--kody-ops.kody.run/) flag
incomplete RunLog data alongside reliability, cost, and plan-limit signals.
Count trends compare the latest closed UTC bucket with the median of up to 14
preceding buckets and require at least eight baseline observations before
flagging unusual movement.

### Admin insights Cloudflare cost

The Cost tab reads a
[checked-in Cloudflare snapshot](../../../packages/worker/src/admin/admin-insights-cloudflare-snapshot.ts),
not live billing data. It shows the last closed invoice and a current-period
estimate as of the snapshot timestamp. The
[metered-usage breakdown](https://admin-insights--kody-ops.kody.run/) keeps the
invoice reconciliation adjustment or estimated plan fee separate from area
shares. It groups areas each below 2% of metered usage into Other, except
Unattributed, which stays visible.

### Admin RunLog SQL billing inspection

`adminRunLogSqlBilling` (role-gated, content-free; target by `stableUserId`,
email or username) returns one RunLog's `getSqlBillingStats` since last reset,
`run_logs` index and table info, row counts for `runs`, `run_logs`,
`package_invocation_ledger`, `workflow_projections`, `EXPLAIN QUERY PLAN` for
`run_logs` by `run_id`, and `run_count` meta versus `COUNT(*)`. Probes use raw
`sql.exec` so they skip the counters.

### Admin package placement failures

`adminPackagePlacementFailures` scans failed package runs in a window (`since`
inclusive, `until` exclusive, at most 31 days) across up to 1,500 owners, eight
at a time, to find breakage from header-only secret placeholder filling. Per
package it returns owner id and `orgs.slug`, package and kody id, first and last
`started_at`, and:

- `placementRefusals`: errors matching `headerOnlyPlacementRefusalMarkers`
  (plain-HTTP and host refusals excluded).
- `failedRuns`: all failures of packages flagged by `packageIds` or
  `flaggedByCodemodRun` (run id plus finding label such as
  `secret outside header`), covering unfilled placeholders that fail upstream.

RunLog classifies in place and returns only ids, counts and times; nothing is
sent. `complete` is false on a failed read or the owner cap. First RPC to an
owner without a RunLog writes its empty schema (true of all RunLog reads).

### Admin package provenance

`adminPackageProvenance` (role-gated, read-only, audit-logged including
failures) answers "which commit is this package serving" for any owner. Target
`packageId` or `packageName`; optional `ancestry: { ancestor, descendant }`
(full SHAs). Returns:

- `source`: `publishedCommit`, `servingCommit` (`serving_commit` else published)
  and `servingArtifactCommit` (null without a proven complete build).
- `artifacts`: kind, name, entry and `builtFromCommit`; never KV keys or bytes.
- `jobs`: `recordedCommit` (`jobs.published_commit`) versus `runsCommit`, with
  schedule, enabled and run times.
- `triggers` and `webhooks`: unpinned (`pinnedCommit` null); never secrets,
  hashes or credential mappings.
- `publishRuns`: up to 20 recent `packagePublishExternalPush` projections and
  `publish_builds` with `errorClass` (never the message); `publishRunsComplete`
  false when RunLog failed.
- `ancestry`: `ancestor`, `not_ancestor`, `unknown_commit` (`unknownCommits`) or
  `repo_unavailable` (any fetch failure; the read token never leaves the
  function).

### Admin package artifact evidence

`adminPackageArtifactEvidence` (same gating and audit, reason includes page
offset and counts) shows which stored bundle bytes runtime actually selects.
Targets are every artifact the serving commit's KV manifest declares
(`collectPublishedPackageArtifactTargets`), then extra identity rows and
undeclared job rows; missing rows or payloads are still reported. It never
recovers a missing snapshot from Artifacts: `manifest.status` is
`snapshot_missing` or `unavailable`, and targets fall back to rows and jobs.

Per target:

- `selector`: the `commit` passed to `loadPublishedBundleArtifactByIdentity`:
  `serving_commit` for callable modules, subscriptions, app, client and jobs;
  `serving_artifact_commit` for importable modules (null uses the newest row).
- `identityRow`: newest `published_bundle_artifacts` row.
- `selected`: payload chosen by the `hydratePublishedBundleArtifactRow` rule,
  with `status` (`valid`, `missing`, `malformed` + `malformedReason`,
  `identity_mismatch` + fields, `kv_unavailable`), embedded commit, main module,
  SHA-256 per module (first 32; `moduleCount` is full), `bundleSha256` and size.
- `servedFrom`: `template` (app with a usable `package-app-template`, checked
  first by `readPackageAppWorkerTemplate` rules), `identity_row`, or `none`;
  `runtimeLoads` is `servedFrom !== 'none'`. Plus `template` and `clientPointer`
  evidence for app targets, `newestRow` with `selectedMatchesNewestRowBytes`
  when commits differ, and job ids.

Hashing happens in platform code; it never loads, runs or rebuilds package code
or writes anything but the audit row. Pages hold up to 20 targets (default 10);
`page.nextCursor` carries a `stateFingerprint` of pointers, targets, identity
rows and job pins, and a cursor from another state is refused.

### Admin package job attribution repair

`adminPackageJobAttributionRepair` (admin, audited) moves one job's
`jobs.published_commit` to the serving commit when a failed publish left it
behind. Input: `packageId` or `packageName`, `jobId`, `expectedRecordedCommit`,
`expectedServingCommit`, `apply` (default dry run). Output: `outcome`
(`would_update`, `updated`, `already_current`, `refused`), `refusalReasons`,
`diff`, source pointers and job fields.

- Refuses on missing source or job, another source's job, unknown or unexpected
  serving commit, a publish in progress (`published_commit` differs from a set
  `serving_commit`), or an unexpected pin. Already at serving is
  `already_current`, so retries are no-ops.
- `repairPackageJobPublishedCommit` updates only `published_commit` and
  `updated_at`, compare-and-set on job, owner, source, old commit and a live
  row; a miss is `write_conflict`.
- `JOBS_DB` is separate from `entity_sources`, so the source is re-read after
  the write; if serving moved, the pin is set back (`compensated`) and the
  result is `source_changed_during_apply`.
- Never rebuilds, republishes, runs jobs or touches enablement.

### Failed publish settlement

`settleFailedPublishRebuild` moves the published pointer back to the last good
commit (compare-and-set on the failed commit), then refreshes the projection and
job pins with `rebuildArtifacts: false`. The two writes are separate, so a
refresh that throws leaves the pointer restored and the pins on the failed
commit. A retry whose compare-and-set misses re-reads the pointer: when it
already names the restore commit, the retry finishes the refresh and returns
`restored`; any other pointer is a newer publish and the result is `superseded`
with nothing touched.

## Related

- [Usage metering](./usage-metering.md)
- [Data storage](./data-storage.md)
- [Entitlements](./entitlements.md)
- [Inbound webhooks](./webhooks.md)
- End-user: [Activity](../../use/activity.md)
