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

## Invariant: state vs history

Entity rows hold current state; run records hold history. D1 `jobs` keeps
schedule fields and `last_run_at` / `last_run_status` anchors; last-run error,
duration and counters live in RunLog `job_run_observability`, which survives
pruning. Activation counters live in `package_run_successes` and
`activation_milestones`. Never make entitlements or UI infer "is it running?"
from history.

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
   	// existing work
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

Execution `status` stays `running` / `success` / `error`. Retained **error**
rows may also carry soft triage (`error_triage`: `ignored` | `resolved`, plus
optional `triage_note`, `triaged_at`, `triaged_by`). Triage is non-destructive:
error name/message/logs stay put; Activity's Open errors view and `runList`
default to `error_triage=open` so handled noise drops out of the default view;
Activity's Recent runs view lists the last 7 days with `error_triage=all`;
`runSummary.errors` counts only open errors and exposes separate `ignored` /
`resolved` totals. Terminal `finishRun` upserts preserve triage on error
finishes and clear it if a row somehow finishes non-error. A later successful
run for the same immutable `job_id` automatically soft-resolves prior open
errors for that job with `triaged_by=system:auto-resolve`; ignored errors are
not overwritten, and every resolved row keeps `status=error` plus its original
error details. Auto-resolution is intentionally job-only: names on other
surfaces are not uniformly immutable identities.

`runUpdateBulk` is the bounded operational relief valve. It selects up to 100
error rows either by explicit run ids or exact-match filters (`surface`,
`package_id`, `job_id`, `name`, `error_name`, `error_message`, and current
triage). Filters must contain at least one identity/error field; filtered reopen
requires an explicit ignored/resolved source state. `dry_run` previews ids, and
`has_more` tells operators to repeat the same bounded call. Like single-run
triage, it never deletes a row or changes execution status, errors, or logs.

## Reading the data

- UI: `/@<slug>/-/activity` (open failures first by default; Recent runs lists
  the last 7 days of successes and errors; status / triage / surface filters,
  who started each run, 7-day summary with ignored/resolved counts, log viewer,
  cursor pagination). `/@<slug>/-/jobs` recent runs link into it.
- MCP domain `runs`: `runList`, `runGet`, `runSummary`, `runUpdate`,
  `runUpdateBulk`. `runList` / `runGet` include `started_by` when recorded;
  `runList` can filter by `started_by` person id.
- Account export: section `run_records` pages through the user’s `RunLog`.
- Account deletion: `clearAll` on the user’s `RunLog` stub (deletes every DO
  table — runs, ledger, and dedicated state — then reinitializes schema).

Run records are **excluded from the `storage_bytes` entitlement**. They are
observability history, not user content.

## RunLog authority

The per-user `RunLog` DO is the **sole runtime authority** for:

- workflow lifecycle, idempotency, list/cancel, and concurrent-workflow
  entitlements (`workflow_projections`);
- per-job terminal outcomes and counters (`job_run_observability`);
- package activation counters and milestones (`package_run_successes`,
  `activation_milestones`).

Runtime paths read and write those tables only inside `RunLog`. Workflow
lifecycle code does not use D1 workflow projections. Job finalization and
activation increments do not seed dedicated RunLog rows from D1. D1 `jobs`
retains schedule metadata and retention anchors, but job outcome aggregates come
from `job_run_observability`.

The pre-drop D1 Time Travel bookmark for database
`8c1014d1-6b41-4695-a0a2-159071f0f919` is:
`0000116d-000000d2-000050bd-c7ecd5892a189df7cda145af746bc9c9`. Restore from that
bookmark (or a fresher snapshot taken immediately before apply) if the
destructive migration must be rolled back — do not reintroduce dual-write paths.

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

`package_app_cpu_samples` holds sampled package-app CPU and wall time for
Activity (see [Activity](../../use/activity.md#app-performance-sampled)). The
host attaches `DynamicWorkerUsageTail` to package-app isolates (loader id suffix
`-cpus1`); the app wrapper publishes a `kody:package-app-cpu-sample`
diagnostics-channel marker on the first fetch of each isolate and on about 5% of
later fetches, and the tail stores only marked invocations, keyed by the
`x-kody-request-id` the response exposes. It is observability only: never
written through `recordUsage`, never billed, never read by entitlements.
Retention is **7 days** and the newest **5,000** rows, pruned on every insert.
It is operational telemetry and is not part of account export; account deletion
`clearAll` removes it with every other table.

Account export pages all of the above through section `run_records` after runs
and ledger rows (`exportRuns` phases: raw run-id cursor, then
`invocation-ledger:`, `workflow-projections:`, `job-run-observability:`,
`package-run-successes:`, `activation-milestones:`). Older run-id and ledger
cursors remain valid.

### Admin insights RunLog reads

The role-gated `/admin/insights` dashboard does **not** fan out per-user RunLog
reads on the request path. The hourly `usage_aggregation` lane writes a
content-free KV snapshot (`admin-insights-runlog:v1`) from bounded
`getAdminInsightsSnapshot` point reads (concurrency capped by
`adminInsightsRunLogConcurrency`). Each snapshot holds aggregate workflow
statuses, job outcome counts, and activation milestone timestamps/ids only —
never workflow or job names, errors, logs, or other user-authored content. The
page reads that snapshot and exposes `runLogCompleteness` (`usersAttempted`,
`usersLoaded`, `complete`, `snapshotUpdatedAt`) so a missing or partial snapshot
degrades run-derived charts with an explicit warning instead of failing the
whole dashboard. D1 supplies only job schedule totals (`totalJobs` and
`enabledJobs`) on that path. Launch funnels (signup through first saved package)
come from indexed `users` stamp columns, not RunLog.

### Admin RunLog SQL billing inspection

`adminRunLogSqlBilling` is a role-gated, content-free operator read of one
user's RunLog SQLite (`inspectRunLogSqlBilling` in the run-records service,
`inspectSqlBilling` on the DO). It returns `getSqlBillingStats` per-statement
counters since stats were initialized or last reset (including `clearAll()`),
`PRAGMA index_list` / `table_info` for `run_logs`, `COUNT(*)` for `runs`,
`run_logs`, `package_invocation_ledger`, and `workflow_projections`,
`EXPLAIN QUERY PLAN` for `DELETE`/`SELECT` on `run_logs` by `run_id`, and
`run_count` meta versus `COUNT(*) FROM runs`. Schema and plan probes use raw
`sql.exec` so they skip the wrapped statement counters and platform rows-read.
It never returns run rows, log bodies, errors, or other user-authored content.
Look up the target by `stableUserId`, email, or username.

### Admin package placement failures

`adminPackagePlacementFailures` is a role-gated fleet read of failed package
runs in one window (`since` inclusive, `until` exclusive, at most 31 days). It
exists to find owners whose runs broke while the fetch gateway filled secret
placeholders only in request headers. It fans out `summarizePackageFailures` to
the RunLog of every package owner (capped at 1,500, eight at a time) and
returns, per package, the owner id and handle (`orgs.slug`), the package id and
kody id, and two counts with first and last `started_at`:

- `placementRefusals`: failed runs whose `error_message` holds one of the fixed
  header-only refusal texts in `headerOnlyPlacementRefusalMarkers`. Plain-HTTP
  and disallowed-host refusals do not count; those rules still apply.
- `failedRuns`: every failed run of a flagged package, whatever the error. Flag
  packages with `packageIds` or `flaggedByCodemodRun` (a codemod run id and a
  finding label such as `secret outside header`). This covers a placeholder that
  went upstream unfilled, which fails with an upstream error no marker can tell
  apart.

The RunLog classifies messages itself and returns only package ids, counts, and
timestamps. The read never returns run inputs, outputs, logs, error messages, or
secrets, and it sends nothing. `complete` is false when an owner's RunLog read
failed or the owner list hit its cap. Like other RunLog reads, the first RPC to
an owner with no RunLog writes its empty schema.

### Admin package provenance

`adminPackageProvenance` is a role-gated, read-only read of one package of any
owner, for feedback triage questions such as "which commit is a package
serving", "job pinned commit", "is commit ancestor", or "stuck publish other
owner package". Target it with `packageId` or `packageName` (`@owner/name`);
pass `ancestry: { ancestor, descendant }` (full SHAs) to also check whether one
commit is an ancestor of the other. Every call is audit-logged
(`category: 'admin'`, action `adminPackageProvenance`) with the acting admin
identity, the target package id and owner id, and the time. Failures are logged
too, with the requested target.

It returns:

- `source`: `publishedCommit` (`entity_sources.published_commit`),
  `servingCommit` (`serving_commit`, else `published_commit`; what runtime
  serves), and `servingArtifactCommit` (`serving_commit` only; null when no
  complete build is proven at the published commit).
- `artifacts`: kind, name, entry point, and `builtFromCommit` for each saved
  bundle artifact. Never the KV key or bundle bytes.
- `jobs`: `recordedCommit` (`jobs.published_commit`, written when the job was
  created or refreshed) and `runsCommit` (the serving commit a run resolves),
  with schedule type, enabled state, and last and next run times.
- `triggers` (cron, subscription, and webhook enablements) and `webhooks`
  (endpoint id and name). They are not pinned to a commit: `pinnedCommit` is
  always null and `runsCommit` is the serving commit. Never URL secrets, HMAC
  secrets, their hashes, or credential mappings.
- `publishRuns`: up to 20 recent `packagePublishExternalPush` workflow
  projections from the owner's RunLog and uploaded `publish_builds`, each with
  id, status, commit, timestamps, and `errorClass` (a leading error name or
  snake_case code, else `error`; never the message). `publishRunsComplete` is
  false when the owner's RunLog could not be read.
- `ancestry`: `ancestor`, `not_ancestor`, `unknown_commit` (with
  `unknownCommits`), or `repo_unavailable`. The platform fetches the package's
  Artifacts repo with a short-lived read token that never leaves the function;
  any fetch failure collapses to `repo_unavailable` without a message.

The only write is the audit row. Like other RunLog reads, the first RPC to an
owner with no RunLog writes its empty schema.

### Admin package artifact evidence

`adminPackageArtifactEvidence` is the byte-level companion to
`adminPackageProvenance`: it shows which stored bundle bytes runtime readers
select, so an identity row that names a newer build can be told apart from the
payload actually served. It is role-gated, read-only, and audit-logged (action
`adminPackageArtifactEvidence`; the reason holds the package id, owner id, page
offset, returned count, and total). Target it with `packageId` or `packageName`.

Targets are every artifact the serving-commit manifest declares
(`collectPublishedPackageArtifactTargets`: app, app client, a callable `module`
and an `importable-module` per export, subscription modules, and each job),
followed by any extra identity rows and any package job rows with no declared
target. A declared target with no identity row or no KV payload is still
reported. Declared targets come from the serving commit's KV manifest snapshot
only: the read never recovers a missing snapshot from Artifacts (that path
writes KV). When the snapshot is missing, `manifest.status` is
`snapshot_missing`; when it cannot be read or parsed, `unavailable`. Either way
targets come from identity rows and jobs only.

Each target reports:

- `selector`: the pointer the runtime reader passes as `commit` to
  `loadPublishedBundleArtifactByIdentity`. `serving_commit`
  (`servingCommitForSource`) for callable modules, subscriptions, app, app
  client, and jobs; `serving_artifact_commit` (`servingArtifactCommitForSource`)
  for importable modules, where null means the newest row is used as-is.
- `identityRow`: the newest-build `published_bundle_artifacts` row
  (`builtFromCommit`, `updatedAt`).
- `selected`: the payload the reader selects, using the same rule as
  `hydratePublishedBundleArtifactRow` (the commit-keyed key when the requested
  commit differs from the row, else the row's key). It carries the KV key (only
  when it is the derived commit-keyed form), `status` (`valid`, `missing`,
  `malformed` with `malformedReason`, `identity_mismatch` with the mismatched
  field names, or `kv_unavailable`), the embedded commit, the main module name,
  SHA-256 per module (first 32 by path; `moduleCount` is always the full count),
  `bundleSha256` over the main module name and the sorted path and hash pairs,
  and the payload size. A KV read that throws is `kv_unavailable` for that
  target; the rest of the page is still reported.
- `servedFrom`: which stored bytes runtime serves. The package app reads its
  publish-time worker template (`package-app-template` key at the serving
  commit) before the identity-row path, so an app with a usable template is
  `template` even with no identity row; this uses the runtime's own KV-only
  `readPackageAppWorkerTemplate` acceptance rule. Otherwise `identity_row` when
  an identity row exists and `selected` is valid, else `none`. `runtimeLoads` is
  `servedFrom !== 'none'`.
- `template` (app only): evidence for the template payload, same fields as
  `selected`.
- `clientPointer` (app client only): the template's client pointer (`kvKey`,
  `status`, the client module file name, and whether it matches `selected`). A
  valid pointer picks the client module URL; client bytes still come from the
  identity-row path.
- `newestRow`: the same evidence for the row's own payload, only when the row
  names a different commit, plus `selectedMatchesNewestRowBytes`.
- `jobs`: the package jobs for a job target (id, enabled, recorded commit).

Module hashes cover each stored module's type and content; hashing happens in
platform code and bytes never leave it. The read never loads, executes,
compiles, or rebuilds package code, and never writes KV or D1 except the audit
row. Pages hold up to 20 targets (`limit`, default 10); follow
`page.nextCursor`. The cursor carries a `stateFingerprint` of the source
pointers, the target list, every identity row's commit and `updatedAt`, and
every package job's pin and enabled state; a cursor from a different state is
refused, so a page walk never silently skips or repeats targets or mixes two
publishes. Payload bytes are read per page and are not part of the fingerprint
(commit-keyed payloads are written once per commit).

### Admin package job attribution repair

`adminPackageJobAttributionRepair` sets one package job's recorded commit
(`jobs.published_commit`) to the package's current serving commit, for job pins
left on a failed publish's commit. It is admin-only and audit-logged (action
`adminPackageJobAttributionRepair`; the reason holds package, owner, and job
ids, mode, outcome, the expected commits, refusal reasons, and whether a write
was compensated).

Input: `packageId` or `packageName`, `jobId`, `expectedRecordedCommit` (the
job's current pin), `expectedServingCommit` (the value it will record), and
`apply` (default false, a dry run). The result has `outcome` (`would_update`,
`updated`, `already_current`, or `refused`), `refusalReasons`, the exact `diff`
(`jobs.published_commit` from and to), the source pointers, and the job's id,
name, enabled state, and recorded commit.

Safety contract:

- Refuses (`refusalReasons`) when the source or job is missing, the job belongs
  to another source, the serving commit is unknown or differs from
  `expectedServingCommit`, a publish is in progress (`published_commit` differs
  from a set `serving_commit`), or the pin differs from
  `expectedRecordedCommit`. A pin already at the serving commit is
  `already_current`, so a retried apply is a no-op.
- The write (`repairPackageJobPublishedCommit` on the jobs store) updates only
  `published_commit` and `updated_at`, compare-and-set on job id, owner, source
  id, the expected old commit, and a live row. Enabled state, disabled reason,
  schedule, timezone, params, caller context, claims, retries, and last and next
  run fields are untouched. A missed compare-and-set is refused as
  `write_conflict`.
- Jobs live in the jobs D1 database, apart from `entity_sources`, so the source
  guard is a re-read after the write. If the serving pointer moved, the pin is
  compare-and-set back to the expected old commit (`compensated`) and the apply
  is refused as `source_changed_during_apply`.
- Never rebuilds, republishes, runs the job, changes enablement or the source
  pointers, or writes any other row.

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
