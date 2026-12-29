# Invocation overhead guardrails

Static package imports add no per-call platform overhead. Keyless package export
runs have a budget of tens of milliseconds; keyed runs pay for durability.
Package-app HTTP shares the keyless performance constraints. These budgets cover
platform work, not user code.

- Changing a hot path? See the [per-call budgets](#per-call-overhead-budgets)
  and
  [budget justification for awaited D1 writes](#new-awaited-d1-writes-need-a-budget-justification).
- Changing how calls resolve? See
  [per-isolate caches and staleness bounds](#per-isolate-caches-and-their-staleness-bounds).
- Investigating latency? See
  [package-app Server-Timing](#package-app-server-timing), the
  [cold first-dispatch sample](#cold-first-dispatch-sample), and
  [which percentiles to watch](#watch-the-percentiles).

For how authors compose packages, see
[ADR 0037](../decisions/0037-no-author-packages-invoke.md).

## Per-call overhead budgets

- **Static imports** add zero platform cost at invocation time by construction:
  no dispatch, no contract check, no bookkeeping per call. Their costs are paid
  when the caller is bundled — at publish time for packages (typecheck, repo
  checks, artifact rebuild), and inside the per-call bundle step that ad hoc
  execute already pays regardless of imports. Do not add per-call bookkeeping to
  the static import path.
- **Keyless package export runs** (`invokePackageExport` / host
  `runSavedPackageModule` without an idempotency key) are the lean/ephemeral
  mode: contract check plus dispatch into the target package's own runtime, no
  idempotency ledger row, run records on-failure-only. Their hot path budget is
  **tens of milliseconds** of platform overhead per call. Work that would push
  them beyond that (extra D1 round trips, eager run-record writes, synchronous
  vector or KV lookups) belongs in the keyed mode or off the hot path
  (`waitUntil`).
- **Keyed package export runs** deliberately pay for durability: a ledger claim,
  eager run records, and a bounded response snapshot for replay. That cost is
  the feature; it must never silently leak into the keyless mode. The ledger
  lives in the per-user `RunLog` Durable Object (see
  [Run records](./run-records.md)), so the durability cost is **one awaited DO
  call for claim + run-record begin and one for terminal response + run-record
  finish** — no D1 round trips at all.
- **Package-app HTTP** (`servePackageAppRequest` / `app_fetch`) is the same
  class of hot path as keyless export runs: a hello-world `fetch` that returns
  `ok` should not pay tens of milliseconds of platform overhead on a warm
  isolate. The serve path shares the invoke freshness/commit caches, and must
  not await the run-record begin RPC before user `fetch`. Finish already upserts
  a complete row, so a dropped `running` insert is harmless. Every awaited phase
  records into the request context's `Server-Timing` bag, and the origin
  boundary writes it once (see
  [Package-app Server-Timing](#package-app-server-timing)). WebSocket upgrades
  skip `Server-Timing`: Durable Object 101 responses have immutable headers, and
  rebuilding them without the paired `webSocket` is invalid.

### Package-app Server-Timing

Phases, in request order (a phase appears only when its work ran):

| Phase                 | Work                                                                                               |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `retiredSlug`         | retired-slug 308 check on a user subdomain                                                         |
| `appSession`          | host-only session cookie read                                                                      |
| `appTicket`           | signed access-ticket read (signed-in visitor fast path)                                            |
| `owner`               | org + visitor authorization when no ticket                                                         |
| `org`                 | internet-visible serve: org owner by handle                                                        |
| `appSlug`             | internet-visible serve: saved package by slug                                                      |
| `approvedCommit`      | internet-visible serve: approved published commit                                                  |
| `identity`            | Sign in with Kody identity for a signed-in visitor who cannot run the app                          |
| `resolveSavedPackage` | saved package for the slug (serve)                                                                 |
| `manifest`            | cached invoke manifest                                                                             |
| `billing`             | cross-org billing context (ADR 0094), in parallel with `manifest`                                  |
| `credentialNeeds`     | published credential needs                                                                         |
| `executorGrant`       | outsider grant for executor needs                                                                  |
| `usageGate`           | compute include / credits gate                                                                     |
| `appLoader`           | worker build (cached) + loader stub; nested `appTemplate` on a cold build, `visitorGrant`          |
| `assets`              | `/_assets/*` client module or declared asset file                                                  |
| `appBuild`            | marker (`dur=0`): `desc` is `built` when this request built the worker options, `cached` otherwise |
| `appIsolate`          | dispatch to the start of the Dynamic Worker wrapper                                                |
| `appUserModule`       | authored module import (the `kody.app.user_module` span)                                           |
| `appHandler`          | authored fetch handler through response creation (the `kody.app.handler` span)                     |
| `entrypoint`          | entire Dynamic Worker fetch, including wrapper setup and response work                             |
| `total`               | origin boundary entry to response headers                                                          |

The `appIsolate` gap includes lazy loader work, scheduling, and wrapper startup,
not just isolate creation. Its `desc` is `cold` on that isolate's first fetch
and `warm` on later fetches. These three measurements are nested within
`entrypoint`. They are estimates from the Workers clock, which advances only
across I/O. CPU-only work can report `dur=0`; these values are not complete
phase durations or CPU measurements. A phase is omitted if the worker didn't
report it (for example, an import failure omits `appHandler`). WebSocket
upgrades still skip Server-Timing.

Parallel and nested phases overlap, so subtracting their sum from `total` does
not measure unaccounted time. Work before the runtime receives the request is
outside `total`.

### Package-app response rewrite

Kody's header changes to a package-app response (package cookie prefix filter,
`HttpOnly` enforcement, Set-Cookie Domain scrub, run-id strip, `Cache-Control` /
`Vary: Cookie`, `Cross-Origin-Resource-Policy`, ticket `Set-Cookie`,
`Server-Timing`, visit-nonce body watch) are applied in one pass by
`applyPackageAppResponseRewrite` (`package-app-response-rewrite.ts`). Inside
`handlePackageAppOriginRequest`, serve and the origin layers register their
parts with `deferPackageAppResponseRewrite` and the boundary builds at most one
`Response`. Outside that scope (RPC `servePackageApp`, inline routes) the same
call applies immediately. A layer between serve and the boundary must defer too:
wrapping the response in a new `Response` drops the deferred rewrite.

## Per-isolate caches and their staleness bounds

The keyless package-export contract check (saved-package row, entity-source row,
manifest, bundle artifact) and package-app HTTP serve (saved-package row,
entity-source row, manifest) are cached per isolate so a warm call of an
already-warm package+commit performs **zero D1/KV loads** before dispatch. The
caches come in two tiers with different correctness arguments (see
`packages/worker/src/package-invocations/invoke-contract-cache.ts`):

- **Freshness tier** — saved-package row and entity-source row (the row that
  carries `published_commit`), TTL **15 s**. This TTL is the republish staleness
  bound: after a republish, rename, or delete, another isolate may serve the
  previous contract for at most 15 s. The isolate that runs the projection
  refresh / delete invalidates eagerly, so it observes the change immediately.
  Cache misses (unknown package) are never retained, so a just-saved package is
  visible on the next lookup. The anonymous app admission read can reuse a
  settled source row. A combined admission read seeds the source cache with the
  read's start time and skips the write if the key already has a newer entry.
- **Approved commit** — the commit an internet-visible app may serve
  anonymously, same 15 s tier. Publish finalize runs the lookup itself
  (`warmInternetVisibleApprovedCommit`), so a republish whose capability set the
  owner already approved is accepted and pinned before the first visitor instead
  of on that visitor's request. Every approval write drops the entry; anonymous
  serve still refuses a live commit that differs from it.
- **Commit tier** — manifest and prepared bundle artifact, keyed by
  `published_commit` taken from the freshness tier. A commit's artifacts are
  immutable, so these entries are never a staleness source; their TTL only
  bounds isolate memory.
- **App request prefetch** — on eligible anonymous requests, serving overlaps
  manifest work with an anonymous usage-denial KV read and cold build reads for
  the selected commit. The usage gate can reuse the started read and the build
  path can reuse the reads for the matching worker cache key.
- **Registry source lists** — enabled MCP-server refs, per-user TTL **30 s**
  with eager invalidation on mutation, matching the existing MCP hub snapshot
  bounds. Package-app entrypoints preload that list only when authored modules
  statically reference `kody.mcp`; hello-world and other non-MCP apps pass a
  lazy loader so `listMcpServerNames` runs only if author code first touches
  `kody.mcp`.
- **Package-app worker template** — publish writes
  `package-app-template:v1:{sourceId}:{commit}` (the `app` bundle) and
  `package-app-client:v1:{sourceId}:{commit}` (the client module name) when it
  writes those bundles (`writePublishedBundleArtifact`). A cold worker build
  reads both in one parallel KV round trip instead of two D1 identity rows plus
  two bundle reads. Template, client pointer, and app-serving credential-needs
  reads request a **120 s** KV edge cache. The keys are per commit; the bound
  matters for cached misses and same-commit repairs. Manifest snapshots do not
  request an extended TTL: publish repair can rewrite the same key before
  listing build targets. Runtime-module refresh, dynamic `kody:@…` imports, the
  mount, binding token, and visitor stay per build, so dependency and platform
  updates still reach the app. Packages published before templates (or a
  pre-binding bundle) miss and fall back to the identity-row path. A same-commit
  snapshot repair (`invalidateExistingArtifacts`) deletes both keys until the
  rebuild rewrites them.
- **Package-app owner row** — per-`stableUserId` user snapshot for
  `resolvePackageAppOwnerByStableUserId`, TTL **15 s** (same clock as invoke
  freshness). Each request still re-applies suspend, deletion-fence, and
  password-change checks against the cached row; account-state and identity
  writes invalidate eagerly (admin suspend/unsuspend, deletion fence, password
  stamp, username/email change, user hard-delete). Cache misses (unknown user)
  are never retained.
- **Asset visit authorization**: an agent visit session (`appOpenLink`) has no
  access ticket, so each request checks access live. Concurrent `/_assets/*`
  reads of one visit session share one in-flight membership, epoch and
  permission check (`authorizePackageAppAssetVisitorForOrg`), so a membership or
  grant change made during that check applies to the reads after it settles. The
  [API token is read for every request](../../../packages/worker/src/app/package-app-origin.workers.test.ts),
  so a pending check never admits a read made after its token is revoked.
  Nothing is retained. The reads retry a transient D1 failure through
  `retryAuthorizationRead`.
- **Runtime D1 metadata** — package-app admission reads from primary because the
  same query checks public visibility and selects the approved serving commit. A
  replica could return pre-revocation data after local invalidation. The build
  metadata (capability allowances, read-only storage IDs, and root location) is
  retained in the **5 min** build cache, not the **15 s** metadata cache.
  Package-app runtime does not opt these reads into replicas.

Rules for touching these paths: publish and rebuild flows must keep using the
uncached row/manifest loaders (`loadPackageManifestBySourceId`,
`loadPackageSourceBySourceId`) so a rebuild can never run against a stale
`published_commit`; package-app HTTP serve must keep using the cached invoke
loaders (`resolveSavedPackage`, `loadInvokeManifestSource`); every cache key
must start with the owning `userId` (per user isolation is inviolable); and new
caches on invocation paths need an explicit staleness bound documented here.

## Cold first-dispatch sample

The first `kody.*` capability RPC in an isolate logs
`kody-first-capability-dispatch-slow` when wall time is at least 250ms. That
probe is for production isolate logs. Workers-unit keeps per-file isolation
([decision 0011](../decisions/0011-workers-unit-pool-harness.md)), so the same
threshold is not a test assertion. Vitest skips the warn so CI load cannot fail
the console spy.

## Run a bounded local publish workload

From the repository root with Node 26 and the lockfile installed, run twice on
an otherwise quiet host. Record the revision and the two JSON lines per run
privately. The Worker test pool uses isolated local storage and synthetic
principals. The fixture needs no provider credentials.

```sh
git rev-parse HEAD
node --version
VITE_KODY_ORG_LOAD=1 node_modules/.bin/vitest run --project 'workers-unit*' --maxWorkers=1 --reporter=verbose concentrated-publish.workers.test.ts
```

Each case starts with fresh teams, two built exports and one completed keyed
call per team. During a four-export batch build and D1/KV write for the busy
team, issue 24 calls in waves. The busy team has 12 independent keys and eight
replays of the completed key. The other team has four independent keys. Steady
waves contain two calls with 25 ms between waves. Burst waves contain six with
no pause. The caller never retries. The test reads the resulting SQL rows per
team, then forces a missing import and verifies the previous artifact and call.

Compare elapsed time, overlap, quiet team progress and nearest-rank call
latencies in milliseconds. With four quiet samples both tail percentiles are the
maximum. These are local service calls. The test measures the artifact build and
persistence phase, leaving Git transport, publish orchestration, network
latency, internal retry counts and provider limits unmeasured. Check those
separately in an isolated cloud environment before drawing capacity conclusions.
Shared CI skips the workload.

## Watch the percentiles

Every invocation surface is metered through `recordUsage()` (see
[Usage metering](./usage-metering.md)); events land in the `kody_usage_events`
Analytics Engine dataset with per-surface `eventType` values. The mapping that
matters here: keyless package-export target runs are saved-package bundled runs,
so they land under the `package_export` event type (`entityId` = package id),
while the calling surface reports its own event type (`execute`, `job_run`,
`workflow_run`). When touching an invocation path, watch the `durationMs`
percentiles (p50/p95/p99) of the affected event types before and after the
change rather than reasoning from a single local timing. A regression in the
`package_export` or `execute` percentiles is a release blocker for the change
that caused it, not a follow-up.

## New awaited D1 writes need a budget justification

Any change that adds an **awaited D1 write** to a hot invocation path (ad hoc
execute, keyless package export runs, subscription dispatch) must include an
explicit budget justification in its PR description: what the write costs at
p95, why it cannot be deferred with `waitUntil`, batched, or moved to the
keyed/durable mode, and which surface percentile it is expected to move.
Reviewers should treat an unexplained new awaited write on these paths as a
defect.

Failure-path writes (error run records) and keyed-mode writes (ledger claim,
eager run records) are already part of their respective budgets and do not need
per-PR justification.

## Telling package-app failures apart in Worker logs

| Response                                                     | Worker log                                                                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `503` with `X-Kody-Transient-Overload: d1` and `Retry-After` | JSON warning with `event: "runtime_storage_unavailable"`, `method`, `hostname`, `route`, `errorClass` and `attempts` |
| `429` (write rate limit or include used up)                  | Request line only                                                                                                    |
| `503` without that header                                    | `package-app-http-error` with `phase` `not-published`, `runtime-bundle-pending` or `credential-needs-missing`        |
| `500` from host setup of an asset                            | `Package app asset handler failed:` with the error, plus `package-app-http-error` with `phase: 'host-setup'`         |

`errorClass` comes from `classifyRetryableD1Error`, for example `overloaded`.
`attempts` is null when the failing read had no retry.
