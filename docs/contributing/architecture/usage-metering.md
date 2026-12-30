# Usage metering

Usage events are recorded at runtime chokepoints for cost attribution, credit
debits, admin cohort views and abuse detection. Plans and enforcement live in
[Entitlements](./entitlements.md).

- Write events with [`recordUsage()`](#helper-contract); it never throws. Add a
  metric with the [recipe](#recipe-instrumenting-a-new-chokepoint).
- `eventType` is a closed union in
  `packages/worker/universal/usage-event-types.ts`.
- Production writes go to Analytics Engine; D1 `usage_rollups` is an hourly
  derived recompute ([sinks](#sinks)). Never enforce on Analytics Engine.
- Never sum durations across event types; layers nest
  ([nesting](#nesting-metrics-are-independent-do-not-sum-across-types)).
- Query recipes: [reading the data](#reading-the-data).

## Per-user isolation

Every event carries a billing scope id in `UsageEvent.userId`, which is also the
Analytics Engine index and `usage_rollups.user_id`. For Teams it is the **org
billing id**; for a personal org it equals the owner's stable user id (the
historical key). Code still names it `userId`.

**Actor attribution** (`actorUserId`, AE `blob10`) keeps member and automation
budgets separate inside the shared org wallet. Hourly reconciliation takes the
split from the same sample that produced the monthly debit totals.

## The event schema

Each chokepoint writes a
[`UsageEvent`](../../../packages/worker/src/usage/record-usage.ts) with billing
scope id, event type and outcome ([column mapping](#sinks)). Blob positions live
in `usageEventBlobIndexes` (0-based; AE SQL `blob1` to `blob13`).

- **Actor defaults:** omitted `actorUserId` and `automationSource` make
  `usageEventBlobs()` default `blob10` to `userId` and leave `blob11` empty.
  Automation runs write `actorUserId: ''` and `automationSource` `''`,
  `webhook`, `schedule` or `email`. Hosted CPU also keeps `event` for subscriber
  code so the debit reaches the automation budget. Other request-derived events
  map this source to `''`.
- **Error name** (`errorName`, `blob13`): a short sanitized token (for example
  `credential_need_undeclared`, `TimeoutError`), never a message, on `error` /
  `caught` outcomes of `package_export`, `package_static_call`, `job_run` and
  `workflow_run`. Empty means success, unextractable or historical.
  `adminFleetErrorRate` groups by day and `blob13`.
- **Connection** (`connectionKey`, `blob12`, from
  `usageConnectionKey(request)`):
  `<credential kind>:<holder person id>:<credential id>`, for example
  `mcp-oauth:<person>:<oauth client id>`, `cli:<person>:<cli client id>`,
  `api-token:<person>:<token id>`, `schedule::<job id>`. The holder is the
  acting person (empty for Automation), so shared clients split by person; the
  id is last because OAuth client ids are URLs. Bearer grants carry
  `oauthClientId` on the caller-context wire (`request.credential.id`, inherited
  through lineage). `execute`, `dynamic_worker_invoke` and `dynamic_worker_day`
  carry it; `dynamic_worker_day` takes only the key
  (`usageConnectionFieldsFromRequest`) so its budget actor blobs keep their
  meaning. Older events have empty `blob12`.
- **`eventType`** is a closed union in dependency-free
  `packages/worker/universal/usage-event-types.ts`; add members there, never ad
  hoc strings. Flag success metrics are declared against it and joined with
  `FLAG_EXPOSURES` for cohort readouts
  ([feature flags](./feature-flags.md#success-metrics)).

### Metrics and their chokepoints

Paths are under `packages/worker/src/`.

| `eventType`                         | Metered unit                                                                                                                                                                                                                                                     | Recorded at                                                                                                                                                                                                                                                                | `entityId`                                                                                                                          |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `execute`                           | one MCP execute-tool sandbox evaluation                                                                                                                                                                                                                          | `mcp/executor.ts` (`execute`), only when the run surface is execute                                                                                                                                                                                                        | none                                                                                                                                |
| `package_export`                    | one saved-package bundled-code run                                                                                                                                                                                                                               | `mcp/run-kody-registry.ts` (bundled runs with a package context)                                                                                                                                                                                                           | package id                                                                                                                          |
| `package_static_call`               | call of a statically imported export (function-valued, incl. default). Throws buffer as `error`; host finalize rewrites to `caught` when the run succeeded. Fleet error rate counts only `error`; rollups expose `error_count` and `caught_count`                | bundler-stamped sandbox wrapper, validated by `usage/package-static-call-usage.ts` (created and finalized only in `run-kody-registry.ts`)                                                                                                                                  | callee package id                                                                                                                   |
| `job_run`                           | one job execution                                                                                                                                                                                                                                                | `jobs/service.ts` (`executeJobOnce`)                                                                                                                                                                                                                                       | job id                                                                                                                              |
| `workflow_run`                      | one Cloudflare Workflow run                                                                                                                                                                                                                                      | `package-runtime/package-workflows.ts` (`DynamicCallableWorkflow.run`)                                                                                                                                                                                                     | workflow instance id                                                                                                                |
| `realtime_session`                  | one realtime websocket session, owner-billed, no credit debit                                                                                                                                                                                                    | on socket close (`PackageRealtimeSession`)                                                                                                                                                                                                                                 | session id                                                                                                                          |
| `outbound_fetch`                    | one outbound fetch through the gateway                                                                                                                                                                                                                           | `mcp/fetch-gateway.ts` (`KodyFetchGateway.fetch`)                                                                                                                                                                                                                          | request host                                                                                                                        |
| `email_send`                        | one outbound email send attempt                                                                                                                                                                                                                                  | `email/outbound.ts` (`sendOutboundEmail`)                                                                                                                                                                                                                                  | email message id                                                                                                                    |
| `email_received`                    | one inbound receive attempt for a routed inbox                                                                                                                                                                                                                   | `email/inbound.ts` (`handleInboundEmail`, after inbox resolution)                                                                                                                                                                                                          | email message id (when stored)                                                                                                      |
| `dynamic_worker_day`                | first use of a Dynamic Worker id per UTC day                                                                                                                                                                                                                     | `mcp/executor.ts` after `createStableDynamicWorkerId` and `package-runtime/package-app.ts` (`APP_LOADER`, stable id); unique via `UserMeter.claimDynamicWorkerDay`; carries `surface` (blob6) and optional `packageId` (blob9)                                             | worker id                                                                                                                           |
| `dynamic_worker_invoke`             | one LOADER evaluate on the sandbox path. Observe-only                                                                                                                                                                                                            | `mcp/executor.ts` after `claimDynamicWorkerDay` on every signed-in sandbox surface; `cacheReuse` `miss` when `created === true`, else `hit`; carries `codeChars`, `paramsChars`, `durationMs`, `surface`, `executeShape`; never worker id, source, params or package names | none                                                                                                                                |
| `package_app_dispatch`              | one published app fetch or realtime hook dispatched, observe-only                                                                                                                                                                                                | The host at dispatch, independent of tail delivery. Excludes prewarm and previews.                                                                                                                                                                                         | package id in blob9                                                                                                                 |
| `dynamic_worker_cpu`                | Cloudflare `TraceItem.cpuTime` in CPU-ms (double2) for a customer sandbox, app fetch or realtime invocation. Zero counts as a delivered trace.                                                                                                                   | `DynamicWorkerUsageTail` on `LOADER` and published `APP_LOADER` code. Trusted surface (blob6) selects the `customer_code_cpu_ms` rollup.                                                                                                                                   | worker id or uncached app package id                                                                                                |
| `capability_proxy_cpu`              | one capability-proxy or `appFetch` invocation's Cloudflare CPU (`TraceItem.cpuTime` → `cpuMs`, double2; `wallTime` → `durationMs`), plus per-org `org-host` isolate CPU; feeds the per-org observation window in `UserMeter`. Excluded from customer CPU charges | `kody-platform` `tail()` (`usage/capability-proxy-cpu.ts`) matching `kody:capability-proxy-cpu` diagnostics events from `open-api/http-handler.ts`, plus `DynamicWorkerUsageTail` on `org-host` Loader isolates (`-cpu1` cache id); `userId` is the billing org scope id   | route (`capability_proxy_call`, `app_fetch`, or `org_host`)                                                                         |
| `durable_object_gb_seconds`         | one per-user DO RPC burst (wall `durationMs`; admin converts to GB-s at 128 MB); same-outcome RPCs per request coalesce (`eventCount` = RPCs). Observe-only, never billed, excluded from rankings, pressure selection and usage emails                           | `createMeteredDurableObjectStub` on `storageRunnerRpc` when `USAGE_EVENTS` is bound; UserMeter, Mailbox, RunLog and RepoSessionIndex stay unwrapped                                                                                                                        | DO class name                                                                                                                       |
| `durable_object_rows_read`          | customer StorageRunner rows read: `sqlQuery` cursor `rowsRead`, plus 1 per `getValue` key and per `listValues` entry (including look-ahead); zero skipped                                                                                                        | `storageRunnerRpc` (`recordDurableObjectRowsRead`), same burst coalescer (one point per user, class, outcome, packageId); package-owned storage stamps `packageId`, else Ad hoc. Excluded from rankings and pressure; credit debits and include warnings read the rollup   | DO class name                                                                                                                       |
| `durable_object_platform_rows_read` | RunLog rows read (`RunLogSqlStats` cursors), named by `ctx.id.name`                                                                                                                                                                                              | `onRowsRead` → `recordDurableObjectPlatformRowsRead`, coalesced; only with `USAGE_EVENTS`. Admin cost visibility only, never include, debit or warning math                                                                                                                | DO class name                                                                                                                       |
| `api_call`                          | one Open API operation (`api.kody.codes`, MCP `api`, CapabilityProxy hop, local-execute package-graph prep). Observe-only                                                                                                                                        | `open-api/invoke.ts` (`invokeApiOperation`), including proxy and package-graph scope failures, plus proxy auth failures from `http-handler` when the token resolves. The capability meters itself; local-execute CPU is never recorded; prep is not `execute`              | operation id or `capability-proxy:<path>`; failures may append `:<ApiErrorCode>` (e.g. `capabilityProxySession:insufficient_scope`) |
| `git_push`                          | one plain-repo `git-receive-pack`. Observe-only, owner-attributed                                                                                                                                                                                                | smart-HTTP proxy; queue time, wait, depth and attempts feed `adminRepoPushQueueCost` ([fields](../../../packages/worker/src/repo/receive-pack-metrics.ts))                                                                                                                 | `queued` (`direct` historically)                                                                                                    |

Production sets `CAPABILITY_PROXY_CPU_BUDGET_MODE=shadow`. This overrides the
per-org enforcement flag. The five CPU-seconds per rolling minute threshold is a
measurement point. A request that sees an open breaker logs a would-limit event
and continues. These observations can lag a crossing or miss it entirely. The
per-org meter counts each positive CPU sample. For writers with KV, it spaces
ordinary updates two seconds apart across Worker instances while the meter stays
resident and over budget. A writer with a pending write or active local cooldown
leaves the reservation available for another Worker. Writers recheck local
eligibility after the meter call. A later sample can retry a failed write.

On confirmed recovery the gate deletes the old entry. The meter continues
counting CPU and holds new reservations until the last overlapping delete
settles or two seconds after the most recent probe began. Each participating
probe reports completion in the background. The last completion starts a fresh
two-second interval so a slow delete cannot trigger a second write immediately
after a new crossing. Once the interval ends, the background task checks the
current rolling total and competes with ordinary samples for one reservation.
The API response does not wait for this interval. Neither check adds CPU.

After the hold expires, an eligible writer can reserve again. The meter
remembers one pending recovery and the latest write ID. Only a successful put
for that reservation confirms the handoff through the existing meter check.
Ordinary updates need no extra call. If a writer skips or fails the put, the
late cleanup can still arrange a refresh. Losing a confirmation can lead to one
extra spaced update. A superseded cleanup can trigger a refresh only if its
delete succeeded after the last cache attempt and no newer hold is active. Older
versions rely on local checks alone during deployment. Meter eviction, clock
skew, network delays, lost background work and KV visibility can affect this
best-effort signal. These observations stay outside the customer CPU ledger.

Activating refusals or changing the customer policy requires a separate
decision. The CLI retry path only applies to an explicit
`org_cpu_budget_exceeded` response from a gated endpoint.

- `email_received` meters only mail routed to a known, enabled inbox: stored is
  `success`; unverified-account, size, entitlement and parse rejections are
  `error`; `bytes` is always the raw size. Mail rejected before inbox resolution
  has no owner and is unmetered.
- `createMeteredDurableObjectStub` **must not** use the RpcStub as the Proxy
  target: Cloudflare binds stub methods to the receiver, so a Proxy-of-stub
  throws "Proxy could not be serialized because it is not a valid RPC receiver
  type" on every StorageRunner call (`storageRunnerRpc` is the only production
  site, so it breaks every package-storage surface). Use a plain-object Proxy
  that `Reflect.get` / `Reflect.apply`s the original stub. Local and
  workers-unit `env` omit `USAGE_EVENTS` (no wrapper); tests needing the
  production path bind a stub dataset.

### Durable Object rows-read policy

Cloudflare bills SQLite DOs for rows read, including key-value `get()` /
`list()`. Kody splits by who controls the query:

- **Customer (`durable_object_rows_read`):** StorageRunner (`storage.*`,
  `packageStorage()`); SQL uses cursor `rowsRead`, KV uses Cloudflare's per-key
  / per-entry unit. `exportStorage` (export, backup) is unmetered. This is the
  include and credit-debit meter.
- **Platform (`durable_object_platform_rows_read`):** RunLog, whose queries are
  Kody's (one hot spot read ~14B rows/day on one account); visibility only,
  never charged.
- **Not instrumented:** Mailbox (~7M rows, September 2026), UserMeter (~10M),
  RepoSessionIndex, RepoSession, McpClientHub, MCP session DOs; only account
  analytics shows them. Instrument via `recordDurableObjectPlatformRowsRead`.

Points share the ~250 `writeDataPoint` per-invocation budget, so always use the
coalescer (`queueDurableObjectRowsRead`), never one point per query.

### Oversized storage reads

Large single statements are allowed, like compute overage: meter, warn, absorb
under the ceiling; include, debits and empty-wallet stop are unchanged
([prepaid credits](./entitlements.md#prepaid-credits)). Returned rows stay
capped at `maxStorageSqlQueryRows` (1,000, `truncated: true`); cost is cursor
`rowsRead`.

| Constant                    | Value         | Effect                                                                                                                                                                                |
| --------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storageSqlRowsReadWarnAt`  | 1,000,000     | The call succeeds. `warning` says the read was allowed and counts toward the monthly Rows read include (credits past the include).                                                    |
| `storageSqlRowsReadCeiling` | 1,000,000,000 | A read cursor stops. The call fails with `storage.sql read stopped…`. Rows already examined are still metered (`outcome: error`, so they stay in `event_count` and the credit debit). |

- Writes never stop: `INSERT` / `UPDATE` / `DELETE` / `REPLACE` (also after
  `WITH`) and other writes such as `CREATE TABLE AS SELECT` finish past the
  ceiling with a `warning`, because the change is committed. Verb checks ignore
  strings, identifiers and comments; after `WITH` only those four verbs count,
  so `WITH … SELECT` quoting `insert` stays a read.
- Constants (`packages/shared/src/storage-sql-read-policy.ts`) are gut feel, not
  price (1M rows is one $0.002 unit; 1B is $2, about $1 at list); move them when
  fleet data says so. Plans like `ORDER BY` or aggregates may scan fully before
  the first row, so Cloudflare may count rows before the check; the result is
  still refused and metered.

### Durable Object duration: estimate vs bill

Cloudflare bills active, non-hibernatable wall time at 128 MB against an account
include (400,000 GB-s/month, then $12.50 per million GB-s). Neither Kody view is
an invoice.

- **Cloudflare-measured (per object):** hourly lane
  `durable_object_duration_attribution` (minute 20,
  `usage/durable-object-duration-attribution.ts`) reads GraphQL
  `durableObjectsPeriodicGroups.sum.activeTime` per `objectId` for yesterday and
  today (UTC), rebuilding `idFromName` for frozen per-user names (McpClientHub,
  RunLog, UserMeter, Mailbox, RepoSessionIndex, StripePlanRefresh by stable id;
  StorageRunner and RepoSession from `user_storage_buckets`;
  PackageRealtimeSession from app packages). It diffs into
  `durable_object_duration_daily` (skip unchanged, multi-row upserts, delete
  stale, small paced `batch()` calls so D1 never gets thousands at once,
  KODY-DS) and writes totals to `durable_object_duration_coverage_daily`. Admin
  shows GB-s (active s × 0.128) and list dollars.
- **Unattributed, never guessed:** MCP session DOs, JobManager (on `kody-jobs`),
  repo sessions discarded first, singletons, and beyond the top 10,000 objects
  (`truncated = 1`). The day total comes from a dimension-less account
  aggregate, so truncation never shrinks it. No matching account fails the lane;
  an empty day (lag) keeps its last write; owners deleting after the snapshot
  get no rows; live team org ids are kept (`liveBillingOwnerSql`, shared with
  `usage_rollups`).
- **Estimate because** include and rounding apply to the account total and
  today's analytics are partial.
- **RPC proxy (`durable_object_gb_seconds`)** misses non-RPC activity (sockets,
  alarms) and other classes: burst shape only.

The lane uses origin `CLOUDFLARE_API_TOKEN` (Account Analytics read) and fails
loudly when Cloudflare rejects the query.

### `package_static_call`: statically imported package export calls

Static imports (`import fn from 'kody:@scope/pkg/export'`) are the default reuse
path, so each call is metered.

- **Unit:** one call of a function-valued export (named or default); other
  exports pass through and uncalled imports record nothing. `userId` is the run
  identity, `entityId` the **callee** package, `durationMs` wall time through
  settlement, `outcome` `error` iff it threw or rejected (the error still
  propagates unchanged).
- **Provenance is bundler stamping, never sandbox strings:**
  `ensurePackageProxy` (`package-runtime/module-graph-import-rewriting.ts`)
  bakes the resolved package id into the proxy
  (`createMeteredPackageImportProxySource`), wrapping functions with
  `__kodyMeterStaticPackageExport`, like `packageStorage()` routing. Root
  self-imports are not stamped (`package_export` covers them).
- **Host validation:** sandbox code could forge reports, so
  `createPackageStaticCallMeterTools` (`usage/package-static-call-usage.ts`)
  records only ids in the build-time static `bundle.dependencies` (a strict
  subset of the `packageStorage()` grant set, which adds the run's own package
  and dynamic imports) and drops the rest with a debug log. Forgery can at worst
  inflate counts for existing static dependencies.
- **Delivery never blocks calls:** one synchronous buffer push per call (cap 200
  per run, enforced host-side too; overflow dropped).
  `runBundledModuleWithRegistry` flushes in batches at run end while dispatchers
  are live (per-call fire-and-forget RPCs would lose events), with a short
  bounded timeout and bounded loop for calls settling mid-flush. Calls unsettled
  when the entrypoint finishes are not metered (metering never extends a run).
  Flush failures are swallowed.
- **Coverage:** everything through `runBundledModuleWithRegistry` (ad hoc
  execute, saved-package invocations, jobs, workflows, services). Package-app
  fetch handlers use another bridge and no-op.
- **Capacity:** the 200 cap shares the ~250 `writeDataPoint` budget with other
  events, notably `outbound_fetch`; heavy runs can silently lose points. The fix
  is aggregation per callee, not a higher cap.

### Nesting: metrics are independent, do not sum across types

Surfaces nest, and each metric answers its own question:

- A package job emits one `job_run` and one `package_export`, never `execute`
  (MCP execute-tool work only, matching `execute_unique_workers_per_day` and
  `first_execute_at`).
- `package_static_call` events sit **inside** the enclosing run. Re-export
  chains (A re-exports B) record once at the innermost layer; independent calls
  each count.
- `dynamic_worker_day` counts one Dynamic Worker
  [billing id](../../../packages/worker/src/mcp/dynamic-worker-id.ts) per user
  per UTC day on every worker-creating surface. It differs from the LOADER cache
  id, whose key includes runtime version and a code and harness descriptor (not
  generated bytes). `dynamic_worker_invoke` is observe-only reuse (every
  evaluate, including same-day repeats); keep it out of entitlements and fleet
  rankings.
- Scheduled-job **transient** failures (D1 blips, isolate resets, estimate
  misses) leave the run open for retry and finalize buffered throws as `caught`,
  not fleet `error`.

`PlanLimits.maxUniqueWorkerDaysPerMonth` is the public `/pricing` include; it is
not in `entitlementResources` and does not replace daily `execute` / `job_run`
caps or the weekly execute and outbound-fetch windows. `usageGet` and account
usage report it, rows read and CPU time with `whatCounts` / `howToReduce`, plus
a short `mechanic` line when pressure is hot (denial or over 80%). Agent docs do
not repeat the cost model
([platform efficiency](../../guides/platform-efficiency.md)).

### Unique worker days by surface

`dynamic_worker_day` carries a closed `surface` (blob6): `execute`, `job`,
`package_export` (run-record `export`), `workflow`, `subscription`, `app_fetch`,
`app_realtime`, `webhook`, or `unknown` (missing mapping only). When the
registry does not own the run record (keyed invocations, inline workflows),
callers pass `runSurface` so UWD is not inferred as `package_export`.

D1 `usage_rollups` stay `(user_id, metric, month)`; surface share is an AE query
(`buildUniqueWorkerDayBySurfaceQuery`, `usage/aggregate-rollups.ts`):

```sql
SELECT
  if(blob6 = '', 'unknown', blob6) AS surface,
  sum(_sample_interval) AS unique_worker_days
FROM kody_usage_events
WHERE timestamp >= toDateTime('2026-09-01 00:00:00')
  AND timestamp < toDateTime('2026-10-01 00:00:00')
  AND blob2 = 'dynamic_worker_day'
GROUP BY surface
ORDER BY unique_worker_days DESC
```

Preview uses `kody_usage_events_preview`. Execute share is
`sumIf(_sample_interval, blob6 = 'execute') / sum(_sample_interval)`. Ad hoc
execute may carry `executeShape` (blob7: `thin_single_export` |
`thin_few_exports` | `glue`), a best-effort host classification of the source,
never billed or shown to agents, omitted when unparseable.

### Dynamic Worker reuse (hit vs miss)

`dynamic_worker_invoke` is recorded after every `claimDynamicWorkerDay`,
including `created: false`. `cacheReuse` is `miss` on the first
`(user, workerId, UTC day)` claim, else `hit`. Fields: `durationMs`, `codeChars`
(module-graph text hashed into the id), `surface`, `executeShape`, and
`paramsChars` (key-sorted JSON length; **0** for omitted, `null`, non-object,
array or `{}`, not 2). Never source, param keys or values, package names or
worker ids.

Rollups hold monthly count and duration; hit rate and `paramsChars` are AE
queries (`buildDynamicWorkerInvokeReuseQuery`,
`buildDynamicWorkerReuseRatioQuery`):

```sql
SELECT
  if(blob8 = '', 'unknown', blob8) AS cache_reuse,
  if(blob6 = '', 'unknown', blob6) AS surface,
  sum(_sample_interval) AS invokes,
  sum(double1 * _sample_interval) / sum(_sample_interval) AS avg_duration_ms,
  sum(double4 * _sample_interval) / sum(_sample_interval) AS avg_code_chars,
  sum(double5 * _sample_interval) / sum(_sample_interval) AS avg_params_chars
FROM kody_usage_events
WHERE timestamp >= toDateTime('2026-09-01 00:00:00')
  AND timestamp < toDateTime('2026-10-01 00:00:00')
  AND blob2 = 'dynamic_worker_invoke'
GROUP BY cache_reuse, surface
ORDER BY invokes DESC
```

Fleet hit rate: `sumIf(_sample_interval, blob8 = 'hit') / sum(_sample_interval)`
on `blob2 = 'dynamic_worker_invoke'`. Unique-day yield:
`dynamic_worker_day / dynamic_worker_invoke` (or `/ execute`). Executes varying
only `params` reuse one worker id.

**Package-app billing**
([ADR 0095](../decisions/0095-cross-org-package-app-visits-bill-the-visitor-org.md)):
cross-org visits to internal apps carry `RequestContext.billing` (ticket claim
`bo`). Metering reads `billedOrgIdOf(request, owner)` for `userId` (storage rows
read and duration, outbound fetch and its quota, package export, static calls,
email sends and request CPU); storage and request CPU events also set
`packageAppOwnerOrgId` (`blob16`). `dynamic_worker_day` always stays on the
owning org. Agent-profile visits (`appFetch`, `appOpenLink` sessions) set
`packageAppVisitorProfileId` (`blob17`) beside `packageAppVisitorUserId`, so
Visitors counts the person once and names the profiles.

`APP_LOADER` records UWD only with a stable id (`app_fetch` / `app_realtime`),
never `dynamic_worker_invoke`. Both cached and one-off loads meter customer CPU.
The tail reads the host-issued visit ticket from the original fetch trace and
verifies its signature, package and owner without reopening the visit. A bad
ticket leaves the observation unclassified. Public and anonymous requests and
realtime hooks stay with the publisher. Anonymous and executor-only tickets
never name a visitor in CPU attribution. The latter only identifies a credential
supplier.

### LOADER worker identity

The [org host](../../../packages/worker/src/org-host/loader.ts) uses a separate
`platform-kody-` namespace for trusted platform work. The verified request org,
compatibility settings and bundled worker source determine reuse. Only the org
ID lives in the cached environment. Proxy fetch responses and the values needed
for echo redaction arrive per invocation. When an OAuth app declares a JSON
`authFailureDetection` rule, the org host also inspects JSON responses against
that rule for authentication failures. For local execution it selects MCP tools
from names, checks package SQL batch syntax without bound parameters and
measures workflow JSON parameters before reservation. Origin verifies the
selected tool against the authorized snapshot. Resource services retain the
original inputs, commit once and return results and errors directly to the
proxy. Origin retains the original request, checks the destination, and runs
refresh and retry together. The host has no outbound access, database binding,
credential store, tenant usage tail or worker-day claim. The proxy and gateway
still meter API and outbound calls.
[The workerd test](../../../tools/org-host.node.test.ts) checks the bindings,
org boundary and returned bytes. Run `node tools/benchmark-org-host.ts` for heap
snapshots and cold and warm request times.

`createStableDynamicWorkerId` (`mcp/dynamic-worker-id.ts`) hashes:
`dynamicWorkerCacheKeyVersion` (bump only for executor or identity contract
changes), `dynamicWorkerRuntimeVersion` (bump only to evict isolates for
security), the `LOADER` binding name, acting `userId` and `storageContext`, the
hosted CPU budget subject (member id or automation source), compatibility date
and flags, main module name, user modules (`stripKodyRuntimeModules`), and a
minimal main fingerprint (`normalizedCode`, sorted provider names,
`shadowGlobalThis`), not harness text.

- **Not in the key** (arrive on `evaluate` RPC): `params`, `packageContext`,
  `timeoutMs`, `timeoutMessage`, `excludedHostname`, live MCP metadata, the
  unstamped `packageSecrets` binding, `APP_COMMIT_SHA`, email and other
  request-only `gatewayProps`. Ordinary deploys keep warm isolates until a
  version bump.
- **`userId` and `storageContext` stay in** because `LOADER.get` reuses the
  first factory's WorkerCode, including the `KodyFetchGateway` `globalOutbound`
  that authorizes fetch, secrets and quota.
- **Billing id is separate:** `createDynamicWorkerBillingId` hashes only
  `userId`, `storageContext`, raw `code` and stripped user modules (a republish
  is a new worker). Harness, compatibility settings and cache version are
  excluded, so Kody deploys never bill an extra worker that day.
  `claimDynamicWorkerDay` and `dynamic_worker_day` use the billing id;
  `onWorkerId`, the cache and `dynamic_worker_cpu` use the LOADER id.
  `APP_LOADER` ids (owner, package, commit, mount) are unchanged. Bump
  `dynamicWorkerBillingKeyVersion` only for billing contract changes; each bump
  bills every live worker once more that day.
- **Deterministic hashing:** strings, `ArrayBuffer` and typed-array bytes
  (including `wasm`) and JSON. Functions or symbols throw rather than mint a
  one-off id that would bill every call. Ids stay stable with null `userId` or
  unset `APP_COMMIT_SHA`.
- **Tails.** Origin, platform, runtime and the app front export
  `DynamicWorkerUsageTail`. Changing tail props rotates the Loader suffix
  independently of the billing id. Cache only identity covered by the Loader
  key. A warm isolate serves many requests.

### Customer-code CPU

[ADR 0109](../decisions/0109-bill-customer-code-cpu.md) restricts CPU billing to
customer isolates. Sandbox evaluate covers hosted execute, package exports,
jobs, subscriptions and workflows. Imported functions in one invocation share
one trace. Kody’s publish wrapper and maintenance runs have no CPU tail. The app
tail admits fetch and `handleRealtimeEvent`, skipping platform RPCs such as
`prewarm`. App previews, local execute, the org host and the capability proxy
contribute no CPU to this meter.

The trusted surface on `dynamic_worker_cpu` is `sandbox`, `app_fetch` or
`app_realtime`. Only these events roll up as `customer_code_cpu_ms`.
Unclassified observations stay in the admin-only `dynamic_worker_cpu` bucket,
including on recomputation. Sum `double2 * _sample_interval` into `total_cpu_ms`
for usage and daily package attribution. `wallTime` is diagnostic. Count
zero-CPU deliveries in `event_count` to compare sandbox traces with
`dynamic_worker_invoke` and app traces with `package_app_dispatch` on each
surface. Weight both counts by `_sample_interval`. Tails are best effort.
Activity's sampled app diagnostics are independent of billing.

The host binds sandbox tails to the budget that admitted the run. A different
member (`blob10`) or automation source (`blob11`) gets a separate warm isolate
without spending another worker day. Credential, invocation and trigger ids stay
out of the key. App fetches share a warm isolate across visitors and derive
attribution from the signed ticket on each request.

The hourly `usage_aggregation` lane debits funded Pro wallets for usage beyond
each monthly include. Rates are $0.004 per worker day, $0.002 per million rows
read and $0.04 per million CPU-ms. At $0, going past any include stops new
compute, including package apps. See
[prepaid credits](./entitlements.md#prepaid-credits).

Admin gross cost combines unique worker days at
$0.002 each with hosted
customer CPU at $0.02 per million CPU-ms. Cloudflare
includes apply across the account. Worker ids stay in UserMeter and AE
`entityId` and out of account exports.

## Sinks

`recordUsage()` picks a sink by environment.

1. **Analytics Engine (production and preview write path).** `USAGE_EVENTS`
   (`packages/worker/wrangler.jsonc`): one non-blocking `writeDataPoint` per
   event and nothing else, because per-event D1 upserts would serialize every
   metered request on D1's single writer. Layout (`usageEventBlobIndexes`):
   - `indexes`: `[userId]` (org billing id).
   - blobs: 1 billing id, 2 `eventType`, 3 `entityId ?? ''`, 4 `outcome`, 5 ISO
     `timestamp`, 6 `surface`, 7 `executeShape`, 8 `cacheReuse`, 9 `packageId`
     (empty is Ad hoc on `/@<slug>/-/usage`), 10 `actorUserId`, 11
     `automationSource`, 12 `connectionKey`, 13 `errorName` (empty strings when
     unset).
   - doubles:
     `[durationMs ?? 0, cpuMs ?? 0, bytes ?? 0, codeChars ?? 0, paramsChars ?? 0]`.
     Coalesced types (`coalescedCountUsageEventTypes`:
     `durable_object_gb_seconds`, `durable_object_rows_read`,
     `durable_object_platform_rows_read`) store the unit count in double3 so
     rollups recover `event_count`. `git_push` appends `waitMs`, `queueDepth`,
     `attempts` as double6 to double8.

   AE is the sampling-tolerant analysis store. Never enforce on it.

2. **D1 `usage_rollups` (derived).** Key `(user_id, metric, month)` (metric is
   `eventType` except for classified CPU, month UTC `YYYY-MM`), counters
   `event_count`, `error_count`, `total_duration_ms`, `total_cpu_ms`,
   `total_bytes`. `kody-jobs` cron forwards to origin `JobsHost`, which runs
   `aggregateUsageRollups` (`usage/aggregate-rollups.ts`, gated by
   `shouldRunUsageAggregationCron`) hourly: AE SQL for the current and prior
   months by billing id and metric, weighted by `_sample_interval`,
   batch-upserting absolute values (idempotent, not increments).
   - Live-owner guard keeps live users and live orgs (team wallets need a row);
     soft-deleted owners are dropped and their current-month rows removed.
   - AE retention (~90 days) covers both months. Older months stay untouched.
   - AE returns HTTP 422 when an `if()` mixes a `doubleN` branch with an Integer
     literal, so fallbacks are `1.0` / `0.0` (`aggregate-rollups.node.test.ts`
     guards it).
   - Needs `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `USAGE_EVENTS`;
     otherwise no-ops with a debug log.
   - **Local-dev fallback:** without `USAGE_EVENTS`, `recordUsage` upserts
     `usage_rollups` per event.
   - The scheduled lane holds a 20-minute lease through settlement. Another
     delivery cannot replace the D1 rollups while the wallet sweep reads them.
   - The current month's query groups billable events by UTC day, member and
     automation source before summing them into monthly totals. It keeps UTC
     hours for meters with prior progress or published usage above the Pro
     include. This covers a top-up that forgives the previous rollup while
     aggregation runs. Above 200 org and meter pairs the query groups all
     billable events by hour to bound SQL size. Neither the member split nor the
     hour goes in the lane logs.

   Rollups are the cheap month-to-date read: one lookup per user, metric and
   month.

   Budget reconciliation walks the shared include once per meter and matches the
   ledger's paid intervals. On days mixing paid and forgiven overage it uses the
   hourly split. When several subjects share an hour that crosses a funding
   change, the first and last observed seconds establish the order of disjoint
   runs. For overlapping runs the sweep requests event times for just the
   ambiguous hours of that org and meter. Use `blob5` for finer order only
   within the observed second. Each subject's units and first and last observed
   seconds must match the original hourly sample. Zero-CPU events count toward
   the time range. This lookup cannot change usage or the wallet debit.

   Within a fully paid period, actors share spend in proportion to sampled
   usage. If order remains ambiguous, detail exceeds 10,000 rows, or a revised
   sample falls short of a paid interval, discard that meter's partial weights.
   UserMeter combines the latest verified split for each meter with the others
   it retained for this UTC month. A partial replay can only raise counters. A
   complete replay replaces all counters. The local D1 fallback follows the same
   coverage rule and assigns observed units without a subject to the org.

3. **D1 `usage_attribution_daily`** (`/@<slug>/-/usage` breakdown): daily units
   per billing id, package and meter. Mixed package rows have no single actor.
   Production reads package and visitor usage independently. If publisher-paid
   visitor units exceed the package sample, divide the package's credits among
   them proportionally. Otherwise leave non-app usage with the package. Visits
   billed to a different org receive none of the publisher's credits. Local dev
   reads its daily D1 upserts.

4. **D1 `usage_connection_daily`** (Agents page): daily units per billing id,
   connection (`credential_kind`, `holder_user_id`, `credential_id` from
   `blob12`), package and type (`execute`, `dynamic_worker_day`,
   `dynamic_worker_invoke`). The hourly lane runs
   `aggregateConnectionUsageDaily` (`usage/connection-usage-rollup.ts`):
   rewrites yesterday and today with absolute sums, writes only changes, deletes
   yesterday's vanished rows only when AE returned rows for yesterday (never
   today's, ingestion lags) and prunes days older than 14. Empty
   `credential_kind` predates tracking. `loadConnectionUsage` serves
   `/@<slug>/-/agents`: everyone sees their own connections; `billing:read` adds
   Automation, others by username only, and untracked units. Packages the viewer
   cannot see (`canSeeResource`) keep a generic label; team packages do not link
   until they have detail pages.

## Agent package conversation uses

D1 `agent_package_conversation_uses` (not `usage_rollups`) counts **distinct
conversations** where a user's agents used a saved package via MCP `execute`
(export runs plus static and dynamic `kody:@…` deps under that call's
`conversationId`).

- Key `(user_id, package_id, conversation_id)`; upserts bump `last_used_at`.
  `conversation_id` is a SHA-256 hex digest (cardinality only).
- MCP instructions never inject popularity rankings from it.
- Writes are best-effort and never throw. Do **not** widen `usage_rollups` for
  conversation cardinality.

Helpers: `usage/agent-package-conversation-uses.ts`.

## Helper contract

```ts
import {
	recordUsage,
	usageAttributionFieldsFromRequest,
} from '#worker/usage/record-usage.ts'

await recordUsage(env, {
	userId: orgBillingId,
	...usageAttributionFieldsFromRequest(requestContext),
	eventType: 'job_run',
	entityId: job.id,
	durationMs,
	outcome: execution.ok ? 'success' : 'error',
})
```

`usageAttributionFieldsFromRequest` stamps the signed-in actor, or
`actorUserId: ''` plus the automation source for Automation.

- **Never throws or rejects.** Sink failures log at warn; expected local
  degradation at debug.
- Emits a `kody.usage.{eventType}` trace span (`kody.user_id`,
  `kody.event_type`, `kody.outcome`, optional `kody.entity_id`,
  `kody.duration_ms`, `kody.bytes`) under the active span, same no-throw rule.
- Accepts any `UsageEnv` (optional `USAGE_EVENTS` / `APP_DB`), so pass `Env`.
- Without AE: `console.debug` plus direct rollup upsert; without `APP_DB` or the
  table, skipped with a debug log.
- Empty `userId` skips the event. Paths that can run anonymously guard with
  `if (userId)`; never invent placeholder ids.
- Resolves quickly: `await` inline, or `ctx.waitUntil(...)` in Durable Objects.

## Recipe: instrumenting a new chokepoint

1. **One event per semantic unit** (run, fetch, send). Adding a metric on an
   already-instrumented layer is fine; recording one `eventType` twice for one
   unit is not.
2. **Add the `eventType`** to `packages/worker/universal/usage-event-types.ts`
   and a row to the [metric table](#metrics-and-their-chokepoints).
3. **Wrap the narrowest span** that has `userId`, entity id, start time and
   outcome:

   ```ts
   const startedAtMs = Date.now()
   let outcome: 'success' | 'error' = 'success'
   try {
   	// existing work
   } catch (error) {
   	outcome = 'error'
   	throw error
   } finally {
   	if (userId) {
   		await recordUsage(env, {
   			userId,
   			eventType: 'my_metric',
   			entityId,
   			durationMs: Date.now() - startedAtMs,
   			outcome,
   		})
   	}
   }
   ```

   A result with an `error` field (like `ExecuteResult`) is `outcome: 'error'`
   even without a throw.

4. **Optional fields only when measured:** `bytes` for transfers, `cpuMs` only
   from the platform (never wall clock). Loader CPU comes from the
   `dynamic_worker_cpu` tail; other chokepoints have no CPU API. Open-source
   workerd reports `cpuTime` 0.
5. **No behavior change:** no new throws, altered returns or latency beyond the
   write (`ctx.waitUntil` in DOs).
6. **Test** ([flavor matrix](../test-runners.md#test-flavor-decision-matrix)).
   In `*.node.test.ts`:

   ```ts
   const usageModule = await import('#worker/usage/record-usage.ts')
   const recordUsageSpy = vi
   	.spyOn(usageModule, 'recordUsage')
   	.mockResolvedValue(undefined)
   ```

   Assert one call per unit with `userId`, `eventType`, `entityId` and `outcome`
   on success and failure, then `recordUsageSpy.mockRestore()` (exemplar:
   `mcp/executor.node.test.ts`). In `*.workers.test.ts` with local D1, call
   `ensureUsageRollupsTestSchema` (`usage/test-schema.ts`) and assert
   `usage_rollups` rows.

## Execute interpretable share (`q`)

The measurement datasets below are **not** `recordUsage()` events, never enter
`usage_rollups`, are not UWD surfaces, carry no identity beyond the listed
fields, never throw, and no-op without their binding. Preview datasets add
`_preview`. Weight queries by `_sample_interval`.

Share of MCP execute modules that are pure glue (for a hypothetical
fixed-interpreter tier; `mcp/execute-interpretable.ts`). Numerator: pure
orchestration over `kody.*` / `kody:runtime` with no `kody:@` imports, bare npm
imports, `node:` builtins, ambient `fetch` / `createAuthenticatedFetch` /
`oauthClientCredentials`, computed `import(expr)` or other specifiers. Type-only
imports are ignored; unparseable source is not interpretable. Dataset
`kody_execute_interpretable_events`, binding `EXECUTE_INTERPRETABLE_EVENTS`
(origin, platform):

| Field     | Value                                                                                                                                                          |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index1`  | `execute_interpretable_q` (shared sampling population)                                                                                                         |
| `blob1`   | `interpretable` or `non_interpretable`                                                                                                                         |
| `blob2`   | `glue`, or first disqualifier: `has_package_import`, `has_npm`, `has_node_builtin`, `has_fetch`, `has_dynamic_import`, `has_unsupported_import`, `unparseable` |
| `double1` | `1`                                                                                                                                                            |

```sql
SELECT
  blob1 AS class,
  blob2 AS reason,
  SUM(_sample_interval) AS executes
FROM kody_execute_interpretable_events
WHERE timestamp > NOW() - INTERVAL '7' DAY
GROUP BY class, reason
ORDER BY executes DESC
```

`q = interpretable / total` from that grouping, or
`sumIf(_sample_interval, blob1 = 'interpretable') / sum(_sample_interval)`.

## Origin workload traces

Use Workers Logs to compare memory outcomes on the same origin isolate. These
traces stay outside Analytics Engine, credit calculations and admission. They
cover authenticated MCP requests, matched HTTP execute operations, canonical
file GETs that enter document dispatch and plain repository reads after ref
resolution. Other traffic can still share an isolate.

1. Match `kody_workload_start` on origin to `kody_workload_end` on the platform
   tail by `attemptId`. Allow time for open streams to end. Count unmatched
   starts separately. Inspect `truncated` and `omittedAttempts` before drawing
   conclusions. At most eight attempts per invocation are reported by the tail.
2. Group by origin `version`, `colo` and `isolateId`. Use the invocation start
   and wall time to check overlap. A random label lasts for the life of the
   isolate. Multiple interrupted streams can be one incident. HTTP status and
   platform outcome describe different stages. Neither proves that the client
   received a final message or that a write committed.
3. Use `workspaceId` from the resolved MCP binding and `resourceOwnerId` from
   the stored repository source. Missing or nonstandard ids stay unknown.
   Neither identifies the actor or implies a payer. A page can perform several
   reads. Count invocation CPU and wall time once per `invocationId`.
4. Inspect `treePhase`, `rawSource`, `upstreamError` and `result` together. An
   empty listing can follow a failed lookup. `fetches` counts Git fetch attempts
   through the final result. Later callbacks from timed-out work cannot replace
   that result. `decodedBytes` counts uncompressed Git blob bytes across
   retries. Incomplete walks report the last checkpoint. Raw `returnedBytes`
   measures bytes handed to the response code. These fields do not measure
   network transfer or peak heap.
5. Compare the native Artifacts phases with the Git fallback. `treeReads` counts
   directory calls including retries. `blobs` and `blobBytes` count returned
   objects and their reported sizes, even if the selected file was too large or
   a media preview skipped decoding. `listedPaths` is the number of paths in the
   view. A workspace file preview can omit unrelated paths. Check for a
   successful result before treating a small count as an improvement. Earlier
   releases omit these fields.

6. Compare `file_browse` and `file_raw` against origin GET outcomes for
   `/@owner/repo/tree`, `/files` and `/raw`. Requests handled upstream and
   server functions can bypass the markers. Starts are anonymous. A redirect or
   early failure may leave `fileSource` unresolved. Resolution supplies the
   stored owner and distinguishes listings, packages and plain repos. Different
   sources or owners in one request produce `mixed` with no owner. `treeLoads`
   counts resolutions and `namedRef` records any named-ref fallback. A plain
   read still has its own `repo_*` attempt under that invocation.
7. `fileReader` is the last tree reader attempted. `readerHit` means it supplied
   a tree or a native result. Check status and outcome separately.
   `snapshotChunks` and `chunkedSnapshotBytes` sum manifest sizes before
   unbounded published snapshot reads open chunks. Inline sizes are unknown.
   `namedGitFetches`, `namedGitFiles` and `namedGitBytes` cover package or
   listing named-ref tree walks including retries. `rawGitFetches` counts
   separate raw fetch attempts, also visible on the plain repo attempt.
   `fileRawSource` and `rawBytes` describe bytes selected before the size check.
   Avoid summing overlapping counters across attempts.
8. `fileView`, `viewPaths` and `viewBytes` describe the last prepared preview
   when available. `viewStartMs` and `headersMs` run from route dispatch to
   preview preparation and the renderer returning a response, respectively.
   `highlightMs` covers preparing highlighted text and fences. Worker clocks can
   stand still during synchronous work. Use tail CPU for compute and tail wall
   time for the full invocation. A request publishes up to twelve progress
   updates plus the response checkpoint. A missing final checkpoint can leave
   partial counts.
9. `api_execute` starts when the origin matches `POST /v1/execute`, before
   authentication and body parsing. It carries no actor or workspace labels.
   Service-binding calls can lack `colo`. Join to MCP by origin version and
   isolate id even when only MCP has a location. Use independent origin and edge
   totals to check coverage. An edge rejection or an interruption before routing
   can leave no start. Overlap alone cannot identify the allocator.
10. `executePhase` is the last reported work checkpoint. The
    [tail](../../../packages/worker/src/usage/workload-tail.ts) records the
    first marker it receives for each reported phase in `executeAtMs` and the
    latest phase offset in `executePhaseMs`. Unreported phases have no entry.
    Times are milliseconds since route match. Some work overlaps.
    `registry_start` marks the start of registry assembly, `registry` the wait
    for it. Only hosted requests that start admission have an `admission`
    checkpoint. `executeActiveStart` and `executeActiveMax` estimate local
    execute handlers including this one at entry and at the busiest observed
    checkpoint. Slots end at handler exit, exclude detached work, cap at 256 and
    age out after three minutes on a new start. Cancellations can leave stale
    slots.
11. `executeRun` and `executeRunMs` distinguish a new local handle (`handle`), a
    successful keyed claim (`claimed`) and reuse (`existing`). A local handle
    can precede persistence. For an eager hosted run, `executeRecorded` and
    `executeRecordedMs` surface a confirmed terminal run-log write and its
    offset. The trace reports a saved error when the run log confirms the write,
    before error subscriptions run. This includes setup and bundling failures.
    The next checkpoint reports a successful write. Detached work can finish
    after the HTTP trace ends. `executeDispatchMs` marks the first call into the
    hosted sandbox, before code is known to have run. Routed execution contexts
    and replays can skip that step. `executeReply` records the tool result
    category, including a follow response while work continues.
    `executeSerializeMs` marks normal JSON preparation and `executeResponseMs`
    includes HTTP error responses. Consult the run log for terminal state. A
    missing checkpoint never makes replaying a mutation safe.
12. `requestBytes` measures a fully read body before decoding. `sourceChars`
    measures the submitted code. Dispatch reuses `moduleChars` and `paramsChars`
    from Dynamic Worker accounting (text modules including the harness, and
    canonical parameters, in UTF-16 code units) at first dispatch.
13. On hosted success, `limit` starts output preparation after the tool event.
    `executeLimitBytes` is the JSON result budget and `executeStringChars` the
    UTF-16 length for a string result. `limited` records `executeTruncated` and
    the limiter's `executeResultBytes` before building the final envelope. The
    latter uses the same count as the tool, including the original size of a
    truncated value. MCP blocks have a separate `executeContentLimitBytes`
    budget. The reported size combines block and companion JSON bytes, so the
    sum can exceed the JSON budget without truncation. Rejected oversized blocks
    report their measured bytes and an error reply. A fresh reply from another
    execution context can supply this count without hosted limiting. These sizes
    exclude HTTP framing and do not measure heap use or delivery. The
    [request trace](../../../packages/worker/src/usage/execute-request-trace.ts)
    publishes at most 24 progress markers (including the initial `access`
    marker) and one exit checkpoint per handler.

Use stable workload and outcome categories for aggregate charts. Keep request
and isolate labels in short-lived operational logs. Never attach names, paths,
URLs, request contents, caller-defined methods or error messages.

## MCP search duration

MCP `search` wall clock and the exclusive tiles that should sum to it
(`mcp/tools/search-observability.ts`; session fields `blob6`, `blob9`,
`double19` in `search-session-metrics.ts`). Search-scope and memory enrichment
mint no `dynamic_worker_day`. Dataset `kody_mcp_search_events`, binding
`MCP_SEARCH_EVENTS` (origin, platform):

| Field                 | Value                                                                                                                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index1`              | `mcp_search` (shared sampling population)                                                                                                                              |
| `blob1`               | `success` or `failure`                                                                                                                                                 |
| `blob2`               | `list`, `entity`, or `entity-batch`                                                                                                                                    |
| `blob3`               | intent task name, or empty                                                                                                                                             |
| `blob4`               | `trimmed` or `intact`                                                                                                                                                  |
| `blob5`               | `offline` or `online`                                                                                                                                                  |
| `blob6`               | `search-confident-match-detail` cohort (`confident-match-detail:on`/`off`, or `n/a`)                                                                                   |
| `blob7`               | `jevOutcome` (or empty)                                                                                                                                                |
| `blob8`               | `jevErrorReason` (or empty)                                                                                                                                            |
| `blob9`               | `followup` for a follow-up `search({ entity })` in the same conversation, or empty                                                                                     |
| `double1`             | `durationMs`                                                                                                                                                           |
| `double2`             | `unaccountedMs`                                                                                                                                                        |
| `double3`             | `loadAndRankMs`                                                                                                                                                        |
| `double4`             | `waitingItemsMs`                                                                                                                                                       |
| `double5`             | `memoryEnrichmentMs`                                                                                                                                                   |
| `double6`             | `rowAndRegistryLoadMs`                                                                                                                                                 |
| `double7`             | reserved (always -1)                                                                                                                                                   |
| `double8`             | intent confidence (`-1` when unknown)                                                                                                                                  |
| `double9`             | `trimmedMatchCount`                                                                                                                                                    |
| `double10`–`double18` | Jev counts, mean confidence, duration, top-1 type code, AI call count, and token counts (`-1` if absent)                                                               |
| `double19`            | running per-session search call count (`0` before a conversation's first ranked search, and on non-ranked list calls such as domain browse and exact package identity) |

```sql
SELECT
  quantile(0.5)(double1) AS p50_ms,
  quantile(0.95)(double1) AS p95_ms,
  avg(double2) AS avg_unaccounted_ms,
  avg(double4) AS avg_waiting_ms,
  SUM(_sample_interval) AS calls
FROM kody_mcp_search_events
WHERE timestamp > NOW() - INTERVAL '1' HOUR
```

## Recap rollups

Monthly person and org summaries (`recap_monthly_rollups` D1, hourly
`RECAP_ARCHIVE` R2, `RECAP_EVENTS` AE) stay separate from billing rollups:
[recap rollups](./recap-rollups.md).

## Onboarding funnel

Signup-to-checkout funnel. First-seen stages also write `users.first_*_at` so
repeats do not re-emit. Dataset `kody_onboarding_funnel_events`, binding
`ONBOARDING_FUNNEL_EVENTS` (origin, platform, runtime):

| Field     | Value                                                             |
| --------- | ----------------------------------------------------------------- |
| `index1`  | stable user id                                                    |
| `blob1`   | stage (`signup_started`, `first_search`, `checkout_completed`, …) |
| `blob2`   | MCP client family, sanitized waiting card id, or plan             |
| `blob3`   | `mcp_connect_failed` error class, otherwise empty                 |
| `blob4`   | sanitized OAuth client id (hostname when the id is a URL)         |
| `double1` | `1`                                                               |

No email, prompt, secret or free-text error.
[Admin insights](https://admin-insights--kody-ops.kody.run/) reads unique users
per stage over 7 and 28 days (`count(DISTINCT index1)`, sampled, so a floor);
empty locally or without credentials.

```sql
SELECT
  blob1 AS stage,
  count(DISTINCT index1) AS users
FROM kody_onboarding_funnel_events
WHERE timestamp > NOW() - INTERVAL '7' DAY
GROUP BY stage
```

## Legacy package-app mount

Hits on the legacy `{username}.kody.run/packages/{name}` mount, to judge removal
(#4119). Dataset `kody_package_app_legacy_events`, binding
`PACKAGE_APP_LEGACY_EVENTS` on runtime only (it serves package-app hosts). AE
creates the dataset on first write, so it is absent from `SHOW TABLES` until a
real hit, and the removal window starts from that hit, not a deploy:

| Field     | Value                                       |
| --------- | ------------------------------------------- |
| `index1`  | owner username                              |
| `blob1`   | `legacy_package_mount`                      |
| `blob2`   | owner username                              |
| `blob3`   | package leaf (`kodyId`)                     |
| `blob4`   | request method                              |
| `blob5`   | `redirect` (HTML 308) or `rewrite` (served) |
| `double1` | `1`                                         |

```sql
SELECT
  blob2 AS username,
  blob3 AS package,
  blob5 AS disposition,
  sum(_sample_interval) AS hits
FROM kody_package_app_legacy_events
WHERE timestamp > NOW() - INTERVAL '30' DAY
GROUP BY username, package, disposition
```

## Reading the data

- **Analytics Engine:** query `kody_usage_events` by `index1`; count with
  `sum(_sample_interval)`, sum with `sum(doubleN * _sample_interval)`. Coalesced
  metrics' `event_count` is
  `sum(if(double3 > 0, double3, 1.0) * _sample_interval)` and `total_bytes`
  stays 0.
- **D1:** `SELECT * FROM usage_rollups WHERE user_id = ?1 AND month = ?2`
  returns every metric for a month (`event_count`, `error_count`,
  `caught_count`, durations, bytes); `caught_count` is 0 outside
  `package_static_call`.
- **Admin drill-down** (admin user and org pages, `adminUserUsage` /
  `adminOrgUsage`): `admin/user-usage-data.ts` and `org-usage-data.ts` cache the
  per-owner read model ~5 minutes in `BUNDLE_ARTIFACTS_KV` (`kv-cachified.ts`,
  prefix `derived-cache:v1:`, owner + month), falling back to D1. Rows show
  `caughtCount` beside `errorCount`. One account per view, so reads stay O(1);
  per-package caught detail stays in AE (`blob3` + `blob4 = 'caught'`).
- **Fleet visibility**
  ([Admin insights](https://admin-insights--kody-ops.kody.run/),
  `admin/fleet-usage-insights.ts`): `LIMIT`-bounded current-month SQL over
  `usage_rollups`: top-10 runtime duration (execute + job_run + workflow_run),
  top-10 event counts (excluding `dynamic_worker_invoke` and DO meters),
  per-metric duration leaders, and an entitlement-pressure panel
  (`readAdminEntitlementConsumption` for the top ~15 by those counts, with
  `orgs.entitlement_ladder` so legacy Standard/Pro uses `legacyPlanLimits`).
- **Launch signals** (`admin/launch-signals.ts`): counts over indexed `users`
  columns and `platform_feedback.status`. Rough MRR maps `orgs.stripe_price_id`
  through the Standard/Pro catalog (public $12 / $120 and $49 / $480, plus
  retired prices), never calling Stripe or paging users; `plan`, `stripe_plan`
  and overlay-aware `effectivePlan` stay separate so gift and referral Pro are
  not MRR. Risk panel: catalog-paid accounts over list MRR, unpaid accounts at
  ≥$1 / 500 unique days (50% of the $2 / 1,000 alert), and Standard/Pro with
  missing or unknown `stripe_price_id`. Free pennies, max and `kentcdodds` are
  untagged; admins skip the unpaid warn bucket but still show as paid
  underwater. Page cache `admin-insights:v11` (5 min); RunLog charts use the
  hourly RunLog KV snapshot.
- **Proactive alerts** (`usage_entitlement_alert`,
  `app/usage-entitlement-alerts.ts`): hourly over the same ~15 accounts, scored
  against the **effective** plan (with gift and referral overlays), except
  `email_receives_per_day`, scored against the base plan like inbound
  enforcement. Emits `fleet.entitlement.crossed` once per first crossing of: 80%
  or 100% of a plan limit; for non-admins, monthly execute + job_run +
  workflow_run duration over `fleetRuntimeDurationAlertThresholdMs` (24h),
  unique-worker cost reaching Free $2 / 1,000 days, Standard $12, Pro $49, or
  100% of `execute_unique_workers_per_day` on three of the last seven UTC days.
  Admin dogfooding can still appear as an entitlement crossing. Claims use
  `fleet-entitlement-crossing:v1`; execute-cap days also write
  `fleet-entitlement-hit:v1` so a later dip does not erase the count. Links use
  `joinAppUrl` (no `//admin`)
  ([admin events](../../guides/admin-events.md#fleetentitlementcrossed-admins)).
- **Fleet package error rate** (same lane): ungrouped AE totals for
  `package_export`, `package_static_call`, `job_run`, `workflow_run`, last hour
  vs prior and 24h vs prior 24h, counting only `blob4 = 'error'` (never
  `caught`). Snapshot `fleet-package-error-rate:v1` feeds insights only. Past a
  volume floor, owners of recent errors are ranked against the anonymous window
  total (so truncated samples cannot look like one account): one account ≥80%,
  or three together ≥80%, is concentrated, else fleet-wide; then package ids
  load for named owners (usernames and leaves only). Paging uses
  `fleet.users_affected.elevated`.
- **Package-owner error spike** (same lane): export and static-call errors go to
  the publisher (`saved_packages.user_id`), job and workflow errors to the
  billing owner (`blob1`). At ≥20 errors and ≥25% in the last hour, org owners
  get one email and `fleet.package_owner_error_spike` fans for audit (not a
  page). `ops-alert:package-owner-error-spike:v1:{ownerId}` stays `alerted`
  until two healthy hours (under 5% or under 5 errors) or 24h inactive
  ([admin events](../../guides/admin-events.md#fleetpackage_owner_error_spike-admins)).
- **D1 replica reads** (5 min, `d1_replica_read_alert`): last 15 minutes of
  `D1_REPLICA_READ_EVENTS`. `d1.replica_reads.alert` (with factory card) fires
  when retries exceed 1% of ≥200 reads, reach 50, or 3 document routes fail; one
  key per spike, 60-minute cooldown in `ops-alert:d1-replica-reads:v1`
  ([admin events](../../guides/admin-events.md#d1replica_readsalert-admins)).
- **D1 pressure and overloads** (5 min, `d1_replica_read_alert`) check the
  previous ten minutes in production. The two signals have independent one-hour
  cooldowns. Skipped subscriptions and offline queues never start a cooldown.
  - With `CLOUDFLARE_OBSERVABILITY_READ_TOKEN`, the Worker looks for at least
    five distinct requests reporting overload within ten seconds. One query
    finds D1 platform messages. Another finds structured runtime storage
    warnings and Open API failures with `errorClass=overloaded`. For
    `open-api-operation-failed` and `open-api-request-failed`, the Worker
    requires both this classification and HTTP 503, even if the log message
    quotes an overload. Both queries filter by production service and warning or
    error level before the 100-event cap per query. The Worker validates and
    deduplicates the results across both samples. The `d1_overload` card
    includes only aggregate counts and timing. Sampling and caps make the peak a
    lower bound. Factory groups these incidents by UTC hour.
  - When log access is absent or a query fails without a confirmed burst, the
    Worker uses Account Analytics read access and the APP_DB identifier from
    `DR_D1_PACED_SOURCES`. A single GraphQL request reads per-second primary
    batch counts and per-second HTTP 503 counts for `kody-production` fetches.
    Restricting this to the origin avoids adding service hops together. The
    check uses only the configured database identifier and never starts a
    backup. It issues an `app_db_primary_pressure` warning at either of these
    levels within the same rolling ten seconds.
    - At least 4,200 primary batches.
    - At least 3,000 primary batches and at least five origin 503 responses.

    The card points to the busiest qualifying 503 window when available. These
    warning levels come from December 29, 2026 observations. Volume can be
    healthy, slower queries can hit limits at lower volumes, and 503s can have
    other causes. Recalibrate against Worker errors after significant changes to
    the query mix. Factory groups pressure warnings by UTC day.

  - Check for `d1-overload-alert-query-failed`,
    `d1-primary-pressure-query-failed`, `d1-overload-alert-no-feed` or
    `d1-overload-alert-failed` warnings when monitoring is unavailable.
- **D1 storage** covers APP_DB and AUDIT_DB hourly
  ([storage measurement](#storage-measurement)).
- **Vectorize accounts** (hourly, `vectorize_account_alert`): live person
  accounts (`adminUserList.total`, one namespace each) file `ops.alert`
  `vectorize_accounts` at 2,500 (P2) and 5,000 (P1, start the split), at most
  weekly per level; namespace-limit upsert failures file
  `vectorize_namespace_limit`
  ([decision 0047](../decisions/0047-vectorize-per-user-namespaces-until-5k-users.md#switch-on-runbook)).
- **Fleet users affected** (15 min, `fleet_users_affected_alert`): distinct
  actors with errored package-runtime events vs active actors, against a
  trailing 7-day median. Elevates after two windows above `max(5, 2× baseline)`
  with a meaningful fraction lift; resolves after two clear windows; fans
  `fleet.users_affected.elevated` / `.resolved` once per transition. State
  `ops-alert:fleet-users-affected:v1`, history
  `ops-alert:fleet-users-affected:history:v1`
  ([admin events](../../guides/admin-events.md#fleetusers_affectedelevated--fleetusers_affectedresolved-admins)).

### Storage measurement

[`readAppDbStorageReport`](../../../packages/worker/src/app-db-storage.ts) reads
the total from `meta.size_after`; table sizes from `dbstat`, or sampled row
lengths when D1 refuses it. Run `adminAppDbStorageReport` off peak because the
fallback counts rows in every APP_DB table.

The hourly `app_db_storage_alert` lane reads only `meta.size_after` from a
single `SELECT 1` on each database, even when the alert fires. It files
`ops.alert` cards at 2 and 4 GB for APP_DB and at 4, 6, 8 and 9 GB for AUDIT_DB.
Each database and threshold has its own seven-day cooldown. At 4 GB check the
most recent paced backup and restore drill against the
[recovery requirements](../disaster-recovery/architecture.md). Plan capacity
before the 10 GB D1 limit. Preserve organization audit history and redaction
cursors when moving data
([decision 0066](../decisions/0066-soft-delete-and-purge.md)).

### Investigating D1 overloads

Use the window on the alert card to compare primary and replica batches, rows
written and total query duration per database. Check rolling ten-second windows
against a quiet period. Hourly query totals can hide a burst. Match the window
to Worker requests, deployment times, scheduled lanes and paced backup progress.
A failing statement identifies an affected request. Use query counts, plans and
timing to identify the work occupying the primary.

Check that the mitigation reduces the primary batches per request at similar
traffic. Track overloads and p95 latency for API, MCP and package apps
separately. Keep live authorization and visit checks on their existing
consistency paths. Avoid unbounded retries and diagnostic table scans during an
incident.

## Usage campaign

The hourly `usage_entitlement_alert` lane also runs
`sendUserUsageCampaignEmails`: one phase per user from a status enum
(`usageCampaignState`, any value may replace any other), chosen from activation
stamps and live reads (paged distinct inbound `clientId`s, enabled jobs and last
run, execute-rollup depth, Stripe paid, entitlement pressure). Not a calendar
drip.

| State                  | Mail                                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VerifiedNoMcp`        | Connect-an-agent template, 2 sends max                                                                                                                   |
| `ConnectedNoPackage`   | Save-a-package template (personalized with `mcp_client_name` when set), 2 sends                                                                          |
| `PackagedSingleClient` | Second-agent / portability template, 1–2 sends. Trial CTA only while the 14-day Pro gift is unreceived (`describeSecondAgentStandardGift` status `none`) |
| `Activated`            | Campaign silence. After ≥7 days, one `advocate_referral_testimonial` mail if not already sent                                                            |
| `Cooling`              | One “home’s still here” poke, then terminal quiet                                                                                                        |
| `LimitAware`           | Campaign silence; entitlement-warning mail owns the nudge                                                                                                |
| `Paid`                 | Campaign silence except the same one-shot advocate mail (1 forever). Billing transactional still owns paid-plan mail                                     |

**State rules**

- `last_active_at` does not bump on `job_run`; enabled jobs and `last_run_at`
  are read separately so quiet users with live schedules stay Activated. Cooling
  needs stale `last_active_at` and no job activity. With both missing, the
  newest of `first_saved_package_at` / `first_mcp_connected_at` is the fallback
  (missing is not 21 days stale). A failed jobs list is not "no jobs": Activated
  and Cooling stay put and Cooling is not mailed.
- First observation uses the stamp-based quiet check, so quiet packaged users
  seed `Cooling` rather than backfilling a poke later.
- After `Activated` or `Cooling`, dips never return to `PackagedSingleClient`
  mail. `ever_activated` survives LimitAware and Paid; a LimitAware snapshot
  with two clients, a live job or strong use sets it too. LimitAware from
  VerifiedNoMcp without those signals does not.
- `cooling_terminal` is sticky: one lifetime poke, re-entry neither retries nor
  stalls the sweep.
- A failed grant listing or execute-rollup read is not 0: packaged users without
  Activated history hold `PackagedSingleClient` and persist without sending, so
  a later good read stays a seed, not an event backfill. Client counts come from
  `loadInboundMcpConnectionState`.

**Advocate mail** is not a drip and does not reopen Activated or Paid caps (they
stay 0). Eligible: currently `Activated` or `Paid`, seven days from
`first_activated_at` (or `entered_at`), a live referral `shareUrl`
(`/?ref=<username>`, `referralSharePath`), and no prior
`advocate_referral_testimonial` ledger row. Seed origin does not block it after
tenure; first observation only persists; tips opt-out suppresses it. CTA is the
referral link; secondary action `mailto:me@kentcdodds.com` (the homepage
carousel has no intake form).

**Sending**

- First sweep of an existing user seeds state without mail (no backfill).
- `GET /verify-email` sends the founder welcome immediately and opens a
  VerifiedNoMcp `event` row with `send_count` 0; connect-agent mail waits for
  the sweep's 24-hour first-send dwell.
- Upsert keeps `MAX(send_count)` and the later `last_sent_at` for an unchanged
  state and never downgrades `event` to `seed`; a real state change resets
  `send_count`. Later sends wait 24h after a transition and 5 days between
  sends.
- Ledger claim is `INSERT OR IGNORE` on `(user_id, state, send_index)`, released
  when the Cloudflare send or unsubscribe-token minting fails (no footerless
  mail); a lost race persists no stale `send_count`. Kit is not involved.
- Gated by each tips kind's Email preference in `notification_preferences`
  ([notifications](./notifications.md)). Sends carry an "Unsubscribe from tips"
  footer and RFC `List-Unsubscribe` / `List-Unsubscribe-Post` headers; signed
  `/unsubscribe/tips` turns every tips kind off. Opt-out skips mail but keeps
  campaign rows.

## Unused package jobs on Free

The production reviewer observes each eligible package for at least 7 days.
Member activity or a package update protects the workspace. A newly enabled
trigger protects its package. Consumer calls, app visits and stored output reads
count as package use. The
[output tracker](../../../packages/worker/src/jobs/output-use.ts) excludes
execution contexts with an enablement ID from consumer calls. It records use at
most once an hour, so the reviewer allows an extra hour for that signal.

After 7 idle days with runnable work, Kody emails the owners. The
[reviewer](../../../packages/worker/src/jobs/unused-jobs.ts) records a warning
when at least one send succeeds. At least 3 full days later it checks for
inactivity and runnable work again before pausing schedules and triggers.
[Workspace owners](../../../packages/worker/src/jobs/idle-job-controls.ts) can
choose **Keep running** or **Resume jobs** in Jobs. Missed events are skipped.

For each of `unused_jobs.warned`, `unused_jobs.paused`, `unused_jobs.kept` and
`unused_jobs.resumed`, count distinct workspaces and sum `details.jobs` in the
organization audit stream.
