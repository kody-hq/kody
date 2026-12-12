# Package app cold starts

Local review of 8860b9614, Dec 11. Scope is a published app on its canonical
wildcard host, anonymous GET / through first byte. All source references below
start at packages/worker/ unless marked otherwise. The original source audit
follows the production measurements. Its estimates use the task brief and are
superseded by the follow-up where available.

## Production follow-up, Dec 11 Mountain time

**Recommendation: combine verification and work start in one primary D1 batch.**
Budget about 50–60 ms on the common path, subject to timing the replacement.
Keep the rest of the authority protocol intact. The evidence supports a material
warm penalty and a minority contribution to the reported cold regression. It
does not support attributing seconds of typical cold latency to visit SQL.

### Two clocks, very different costs

Read-only Cloudflare GraphQL d1QueriesAdaptiveGroups for production database
kody, query_like %package_app_visits%, databaseRole primary, Dec 11 UTC. Sentry
project kody, dataset spans, same date through 23:59:59 UTC, grouped by
span.description matching the table. Values are milliseconds. Counts are sampled
Sentry results, not traffic totals.

| Operation                  | D1 engine p50 | Worker span p50 | Worker p95 | Worker p99 | Sentry count |
| -------------------------- | ------------: | --------------: | ---------: | ---------: | -----------: |
| Mint, purge + insert batch | 0.07 and 0.05 |            69.6 |        159 |        261 |        6,187 |
| Live nonce SELECT          |          0.08 |            57.1 |        175 |        269 |       30,507 |
| Mark work started          |          0.08 |            71.0 |        178 |        283 |        6,233 |
| Mark response done batch   |             — |            73.1 |        169 |        258 |        5,793 |
| Work settled batch         |             — |            70.2 |        168 |        278 |        5,926 |

Both sources returned no matching visit queries on Dec 5 UTC. The SQL is cheap.
The Worker waits on transport, primary coordination, queueing and write
acknowledgement together. These measurements cannot apportion those components.
Cleanup can affect completion, so exclude it from the normal streamed GET
pre-handler budget.

- **Started pair.** Take the latest 100 sampled Dec 11 jsrpc started UPDATE
  spans and match exactly one liveness SELECT by trace and parent_span. All 100
  matched. The SELECT median was 52 ms, UPDATE 70 ms, and the per-pair sum was
  121.5 ms median, 465 ms nearest-rank p95, 504 ms max. This measures serialized
  DB waits within one RPC, excluding the RPC envelope. It is a time-clustered
  cross-app sample.
- **Storage.** Of the latest 100 sampled Dec 11 jsrpc
  kody.usage.durable_object_rows_read markers, seven shared trace and parent
  with a captured live SELECT (25, 43, 44, 44, 49, 102, 125 ms rounded). One
  also captured a sibling DO subrequest, 31 ms alongside 44 ms verification.
  Missing siblings do not imply zero cost. These markers include multiple read
  types. They do not identify a particular key, method or tenant. For a
  ticket-bearing bound get, budget one SELECT, about 44 ms in this small subset
  or 57 ms over all verifications. Source confirms the serial dependency in
  package-app.ts:2610–2644,3339–3371,3405. The direct path at 3276 does not
  incur that check. No evidence supports charging one SELECT to every GratiText
  config hit.
- **GratiText.** Cloudflare Workers Observability events filtered by request
  URL, joined via metadata.traceId to seven Sentry GETs for the exact root URL
  over the six hours ending around 01:02 UTC Dec 12. Mint took 69, 78, 86, 72,
  72, 84 and 84 ms (median 78). On the two longest outer HTTP traces (7,985 and
  7,941 ms), the corresponding mint batches were 78 and 72 ms and nested child
  fetches were 6,014 and 6,262 ms. The bridge jsrpc spans have independent trace
  IDs. Do not infer an exact anonymous three-call total by joining on
  timestamps.

### Anonymous cross-check and attribution

Cookie-free GET https://gratitext--kentcdodds.kody.run/ with curl, new
connection each time, no cache buster. Dec 12 UTC, 01:00–01:02. Grouped by
CF-Ray colo and appIsolate marker. Warm rows all reported cached appBuild.
Residual = entrypoint minus appIsolate, appUserModule and appHandler. It
includes wrapper costs. appLoader includes mint plus other setup. These are
checks on scale, not isolated D1 spans.

| Warm cohort |   n | appLoader median | Residual median | Median of per-request sum | Server total median | Client TTFB median |
| ----------- | --: | ---------------: | --------------: | ------------------------: | ------------------: | -----------------: |
| SLC         |  16 |               70 |           136.5 |                       210 |               221.5 |              305.5 |
| MCI         |   9 |               48 |              84 |                       131 |                 161 |                301 |

An earlier SLC cold response (ray a688c9300a6b75e3) reported 4,287 ms server
total, 1,520 isolate, 1,401 config, 966 limiter, 2,367 handler, 122 loader
including 57 template, and 139 residual. Two MCI cold probes had 3,495 and 6,801
ms TTFB. The latter (a688cc2d6bda5031) reported 4,762 server total, 3,197
isolate, 146 config, 43 limiter and 1,218 residual. The other had **negative 83
ms residual**. Cross-isolate timestamps and unmeasured wrapper time make cold
subtraction unreliable. Do not assign the 1,218 ms residual or the client/server
gap to D1. These probes came from a different network than the original VM.

**Scale against the supplied baseline.** A representative 70 ms mint plus 121.5
ms paired start gives ~192 ms before the handler. One bound read brings it to
~236–249 ms. That is roughly 2.8–3.7% of 6.8 s or 5.6–7.3% of the 3.4 s
increase, assuming comparable placement and fully exposed serial waits. This is
a modeled contribution from measured components, not a matched before/after
effect. The bound check is already inside config if used. The original isolate
(1.69 s) and limiter (1.86 s) are outside these three waits, and config (1.19 s)
would still have about 1.13 s after subtracting a typical check. No matched Dec
5 component traces establish which phase caused the remaining increase. The
larger practical impact is warm latency, where even the three waits alone can
exceed the target.

### Smallest patch to test, no authority changes made

**Use the batch in step 4** in place of the single UPDATE in step 2. Steps 2–3
explain why the original RETURNING proposal needs that adjustment.

1. In package-app-visit-ticket.ts:665–731 extract the existing local
   verification through audience matching into a private helper returning
   validated stored claims and the same now. Keep both ticket purposes, HMAC,
   decoding, claim shape, future-expiry bound, binding and audience checks.
   Preserve normal verify and its primary SELECT on all other paths. Do not
   reject solely because signed exp has passed while tracked work is live.
2. In package-app.ts:2546–2564 keep the timing-safe package token and state
   checks. Only for started, require a nonempty ticket and trusted audience,
   call the private validation via a dedicated exported start helper, then
   execute the following on runOnD1Primary with stored nonce and now. Require a
   returned row via first(), otherwise throw PackageAppVisitTicketError.
   Propagate database failures. Avoid a second started UPDATE. Keep settled
   verification and cleanup unchanged.

```sql
UPDATE package_app_visits SET work_pending = 1
WHERE nonce = ? AND live_until > ? AND response_done = 0
RETURNING 1 AS started
```

3. The primary statement linearizes start against completion, preserves
   duplicate starts while open, never extends live_until and cannot resurrect a
   deleted nonce. A completed response with work still pending currently passes
   SELECT then silently updates zero rows. The proposed start rejects that late
   start explicitly. This is a stricter return behavior. Verify no legitimate
   late starts in HTTP and realtime before rollout. Existing pending work still
   uses normal verification until settlement or the fixed cap. Keep per-use
   grant checks, executor-only and anonymous treatment, streaming, HEAD,
   cancellation and waitUntil behavior unchanged.
4. **Recommended for exact compatibility** — use a single primary D1 batch of
   the existing live SELECT and the UPDATE with both live_until and
   response_done predicates. Require SELECT success, allow zero updates only
   under the existing completed-response behavior. This preserves the old no-op
   response and one round trip without relying on RETURNING support. Prefer this
   variant when exact behavior is mandatory.
5. Local in-memory SQLite with migrations 0392 and 0397 passed missing nonce,
   exact cap, past cap, open start, duplicate start, completed-but-pending
   refusal, unchanged deadline and deletion after settlement for the RETURNING
   form. A separate SQLite transaction test of the recommended SELECT plus
   guarded UPDATE preserved the expected live result and pending flag for
   expired, open, duplicate and both completed states. Source review covered
   package-app-visit-ticket.node.test.ts:76,137,310,424,455,483,526. Before
   implementation acceptance run both start/completion orders in workerd, test
   D1 result handling and failure, forged token, wrong audience, anonymous
   credential isolation, cross-isolate replay, realtime and disconnect. No
   runtime code or live D1 rows were changed. Repeat paired traces after a
   separately authorized rollout.

## Original architectural ranking

**First investigate the Dec 9 visit change. Also shrink the scripts running the
DOs.** A tiny edge script can still wake the entire runtime behind a small read.
A warm child can still pay multiple serialized trips to the D1 primary. Either
can defeat the target independently.

## Budget and attribution

The matched raw median of 317 ms leaves 183 ms to reach 500 ms. At 300 ms we
would have to improve on the control. Measure a warm control separately. The
reported phase estimates sum to about 6.27 s including admission at 450 ms, but
are neither paired samples nor independent. Once reads overlap, the slower
branch determines the gain. Treat the estimates below as experiment budgets,
never sum them.

| Priority and owner                                            | Potential wall time removed                                                                                                                              | Risk and relationship                                                                    |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 1. Remove global visit coordination from the common path      | 3 primary round trips before user code, plus one per bound read. At 30–150 ms per trip, 90–450 ms before code and 30–150 ms per read. Actual RTT unknown | High authority risk. New work, separate from loader CPU and front caching                |
| 2. Keep large scripts out of both DO calls                    | Limiter up to ~1.7–1.8 s gross, config ~0.8–1.16 s gross against controls. Residual after Wave 1 unknown, possibly zero                                  | High migration risk. Extend Devin's placement work, avoid a second move without evidence |
| 3. Separate child launch from application import              | ~1.49–1.56 s gap to raw startup, shared with #4438 and Devin                                                                                             | Medium. Coordinate controlled variants with existing child instrumentation               |
| 4. Give the wildcard Worker ownership through dispatch        | ~0.98 s front gap, less any work moved to another synchronous script                                                                                     | Medium to high. Design constraint for Devin's split                                      |
| 5. Resolve an immutable launch descriptor before loading code | Part of the 400–500 ms setup phase. Target 50–250 ms on misses, near zero on build hits                                                                  | High freshness risk. Beyond admission memoization                                        |
| 6. Reduce repeated misses and background contention           | Zero on a true forced cold start. Each avoided repeat saves the measured cold minus warm delta for the layer reused                                      | Medium. Diagnose after stable identities and tails land                                  |

## 1. A regression candidate with a concrete call count

Git blame ties both the anonymous begin and the blocking started signal to
0854108f1 (#6175, Dec 9). Its parent used local nonce maps. The new
cross-isolate liveness requirement is important. Preserve it. This is a
plausible contributor to the change since Dec 5, with no evidence yet that it
explains the full regression.

1. Inside appLoader, after usage gating, even anonymous visits mint a ticket and
   await a primary batch to purge expired rows and insert one nonce. See
   src/package-runtime/package-app.ts:5325–5398 and
   src/package-runtime/package-app-visit-ticket.ts:414–430,632–661,849–863. The
   expiry column already has an index in
   migrations/0392-package-app-visits.sql:6.
2. After fetch entry and before runtime/user import, trackVisitWork awaits an
   RPC. The bridge verifies the ticket via a primary SELECT and then awaits a
   primary UPDATE. See package-app.ts:1476–1479,1759–1762,2244–2255,2546–2564
   and package-app-visit-ticket.ts:462–477,721–731 in that same directory. The
   anonymous verified claims object is truthy. Run recording also starts
   concurrently at package-app.ts:1707,2480–2508. Its promise is awaited for
   errors at 1808,1829.
3. Bound package storage calls requireActingVisit before resolving the bucket,
   even when the result is anonymous (package-app.ts:2263–2266,3339,3371,3405).
   Direct packageStorageGet at 3276 and appRateLimit at 3254 follow different
   paths. Identify the actual GratiText API before assigning its 1.19 s to D1.
4. Work settlement and response completion each issue a primary batch. A normal
   body is wrapped until EOF or cancel. Check both TTFB and last byte, including
   bodyless HEAD (package-app-visit-ticket.ts:437–490,498–557). The successful
   tracked lifecycle alone generates five primary calls containing eight SQL
   statements, before other bridge checks. All tenants share this write traffic.

**First patch to evaluate** — validate signature, audience, binding and lifetime
locally, then combine the started liveness SELECT and UPDATE into one
conditional UPDATE with RETURNING. Require a live matching row, handle duplicate
starts and response completion races explicitly. Save one RTT. Move expired-row
sweeping to bounded scheduled batches with backlog alarms, retaining live_until
checks. Overlap mint with independent template work after admission and ensure
cleanup on every failure. Do not defer a required authorization check.

**Target architecture** — prototype a host-owned request capability passed on
each getEntrypoint call (worker-configuration.d.ts:3220–3230,
src/package-runtime/package-app-serve.ts:1879). Test actual support for RPC
references in props and their lifetime first. An explicit RPC method taking a
host RpcTarget is another experiment if props cannot carry references. Keep the
authority and revocation state with the trusted host. Bind each call to the
current invocation, audience, credential binding and deadline. Reject a retained
handle after completion and prevent substitution across concurrent requests.
Track stream completion and waitUntil independently, including disconnects.
Check platform cancellation semantics. Keep the gateway and realtime on the
existing protocol until they can prove equivalent enforcement. A factory binding
can survive many visits (package-app.ts:4196–4235,5481–5488). Never put the
request capability there.

Start with an explicitly constrained anonymous app profile with no credentials,
grants, gateway access or arbitrary capability calls, only scoped storage and
limiter operations. Enforce the restriction in trusted dispatch and outbound
controls, independent of application declarations. Fall back to the full path
before executing unsupported apps. Verify GratiText eligibility. If request
affinity or revocation cannot be guaranteed, keep D1 and the combined
transition. No TTL-only replay window or isolate-local positive liveness cache.
Extend
src/package-runtime/package-app-visit-ticket.node.test.ts:137,310,424,455,483
with two concurrent visitors sharing a child, retained handles, cross-host and
commit changes, cleanup failure and outstanding work.

## 2. Follow the script at the destination

The current limiter uses a cross-script DO namespace directly
(packages/runtime-worker/wrangler.jsonc:192–194 from repo root,
src/package-runtime/package-app-rate-limit.ts:134–145). Lease hits skip that
call. A 56–148 ms method timer excludes routing, queueing and script startup.
The gap alone does not establish an extra HTTP service hop. Record lease hit,
bucket cold constructor, destination script version and caller elapsed around
the stub.

Storage already binds to runtime (same config:179,
src/runtime-worker.ts:9,60–68). The bridge constructs a metered stub by owner
and storage ID (src/storage-runner.ts:1028–1037,1199–1210). The DO reads one key
at 621–625. Metering wraps the promise and queues usage at
src/usage/durable-object-usage.ts:70–116. There is no mandatory entitlement scan
on get. A remote DO isolate may initialize the same large script independently
of the HTTP isolate. Moving the limiter to that script may trade one cold script
for another.

Benchmark a minimal DO-only script with the same class logic and equivalent
data, separately cold and warm, from the proposed front. If destination startup
dominates, isolate StorageRunner and limiter classes from the execution graph,
or keep them in a genuinely small runtime. Preserve existing namespace identity,
storage, alarms and lease accounting through a supported class transfer with
rollback rehearsal. Never silently create fresh production buckets. Do not proxy
the operations through another Worker. Measure placement by caller colo and DO
location where available. If network distance dominates, use an opt-in versioned
read snapshot for non-sensitive, bounded-staleness config with explicit
invalidation and authoritative fallback. Preserve exact limiter semantics. With
Devin 823f947b's overlap the handler floor is max(config, limiter), so
prioritize the slower residual.

## 3. Separate the loader from everything after fetch entry

src/package-runtime/package-app-serve.ts:1959–1971 times entrypoint.fetch. Lines
919–953 compute appIsolate from parent dispatch to the child's first Date.now at
package-app.ts:1671, clamped to dispatch. **The started checks above cannot
explain that specific 1.69 s metric.** It also excludes the earlier template
build. Clock differences, dispatch and scheduling make it an imperfect proxy for
compilation. The existing header reports only user import and handler after
entry. Add separate spans for started, optional MCP preload (402–404,1722),
runtime import (463–465,736) and response processing. Use platform CPU/tail data
for synchronous work. Workers clocks can stand still during CPU work.

Coordinate with #4438 and Devin 97386522. In the same deployment, vary one
factor at a time on synthetic fixtures with identical compatibility flags,
placement and payload. Start with raw loader and trivial child, add real module
bytes with trivial entry, then the wrapper, loopback bridge and outbound
bindings, tails, runtime import, user import and handler. Record actual factory
invocation, bytes by module kind, module count, child CPU and first fetch
marker. Test identical code with a fresh ID versus reused ID. Keep production
security and billing enabled. If inert modules dominate, emit a reachable
app-only graph at publish. If bindings dominate, reduce duplicated gateway and
caller metadata in props (package-app.ts:4206–4235,5056–5079). If the wrapper
dominates, specialize optional realtime, workflow and MCP helpers by supported
profile. Preserve the allowlisted settle dispatcher at 2094–2113. Avoid
optimizing user import to fix a pre-entry timer.

## 4. Split at the actual execution boundary

src/runtime-worker.ts:1–68 statically links Sentry, storage, run log, realtime,
workflow, gateway, bridge, tail and serving. Direct wildcard traffic can reach
the origin handler at 179–183. A thin script forwarding every request to
RuntimeWorkerService at 75–85 still wakes the runtime. The bridge requires local
exports (src/runtime-worker-service.ts:29 and package-app.ts:4225–4234). The
40.8 MB figure is supplied, with no measured per-import attribution.

Have the small script own canonical host validation, admission, APP_LOADER,
minimal trusted bridge and outbound policy, scoped DO bindings and streaming
response. Extract privileged infrequent capabilities behind narrow authenticated
bindings invoked only on use. Keep the full runtime for unsupported mounts and
features selected before dispatch. Preserve host and cookie isolation, session
handling, consent, limits, usage, error handling and stream cancellation. Do not
rerun a handler on fallback. Start with the import graph of package-app.ts
itself, which combines generated source, builder and privileged methods. Move
source repair and compilation out of the serving graph. Keep local exports
minimal, including tails. Compare actual dry-run artifacts via root
package.json:46 and build metafiles for both scripts, measuring raw JS,
compressed bytes, eager dependencies, startup CPU and first request. Set CI
budgets from the successful control. Dynamic import alone may leave bytes in the
uploaded graph.

## 5. Move resolution and hashing to publish

The owner → slug → approval chain in src/app/handlers/package-app.ts:95–106
precedes serving. src/package-runtime/package-app-serve.ts:1163,1417,1552–1628
has another slug resolution, source loading and parallel prefetch. Count
physical misses before claiming duplicate queries. Usage already prefetches and
defers healthy checks (package-app-usage-breaker.ts:361–388). Keep denial and
probe behavior.

The build cache is consulted **before** APP_LOADER.get
(package-app.ts:5422–5488). A cold front can reconstruct the entire graph even
if the platform can reuse the child. The published template restores linked
groups and reads a client pointer in parallel
(published-runtime-artifacts.ts:1023–1052), verifies against D1 and may hydrate
the indexed client artifact just to compare mainModule
(published-bundle-artifacts.ts:186–226). It then refreshes runtime modules and
resolves dynamic imports in waves (module-graph-hydration.ts:176–235), scans for
waitUntil imports (package-app.ts:5141–5153) and sorts, JSON-encodes, UTF-8
encodes and hashes module contents (4277–4311). Fallback can rebuild and persist
on request at 4634–4680.

Publish a trusted descriptor containing the verified graph digest, client main
module, module hashes, Wasm SHAs, dependency generations, binding schema and
artifact pointer. Atomically associate it with the approved source and commit.
Resolve current dynamic dependency generations before reuse, invalidate on
repair, rollback, transfer and policy change, and preserve the live Wasm deny
check (package-wasm-modules.ts:39–50). Derive the same scoped ID from verified
metadata, initially shadow-comparing old and new identities. Fetch immutable
code only inside the async loader factory on an actual miss. Retain
request-local props and separate billing IDs. Keep a verified slow path for
missing or stale descriptors. Measure whether platform reuse across front
instances actually occurs. Even if it never does, removing graph discovery and
client hydration still benefits cold builds.

## 6. Reuse and eviction

The build key includes owner, slug, package, source, commit and mount URLs
(package-app.ts:4323–4348). The loader digest excludes the wrapper and Kody
runtime but includes binding token and compatibility settings. Tail suffix
changes identity, dev cold mode adds a UUID, and unpublished code uses load
(5409–5419,5456–5488). Keep tail configuration stable across samples. Bump the
runtime version for security changes (src/mcp/dynamic-worker-id.ts:20–27). Never
merge authority domains or cache request-bound stubs.

The default build cache has a five-minute TTL, 50-entry limit, shared 24 MiB
retained-byte budget and a five-second abandoned-promise wait
(src/package-registry/published-package-cache.ts:9–10,41,161–162,188–194,432).
Instrument capacity skips, evictions and in-flight timeouts. Check the 4–5.5 s
repeats against that timeout before changing it. Prefer compact descriptors and
bounded independent retries after owner cancellation. Avoid raising memory
pressure blindly.

Correlate a sampled random front instance marker, colo, deployment, opaque ID
digest, build hit, factory invocation, child first-fetch marker and each DO cold
marker. Same front plus different ID suggests fragmentation. Same ID plus
factory invocation indicates materialization. A new front alone proves neither
child eviction nor its cause. Repeat immediately, after idle windows around five
minutes, under concurrency and across colos. No reliance on keepalive traffic or
guaranteed isolate residence.

## Decision sequence

1. Join parent, child and DO spans by request ID without logging tickets, keys
   or user data. Add primary call counts and duration by operation. Compare Dec
   5 and current code on synthetic data under the same conditions. Never roll
   back production protections for comparison.
2. Run raw, no-op Kody, scoped read only, limiter only and both in randomized
   blocks from the same VM. Match connection reuse, payload, region and app
   version. Separate naturally cold, forced-child-cold, front-only cold and
   fully warm. Report sample counts, p50/p95 TTFB and completion, CPU, errors
   and confidence intervals. Target at least 100 observations per principal
   cohort before interpreting tails.
3. Rebaseline after Wave 1 and #4438. If the visit chain alone exceeds remaining
   slack, prioritize the scoped capability experiment. If DO caller time dwarfs
   method time, run the destination-script test before any migration. If
   pre-entry remains high, bisect the child variants. Stop optimizing a phase
   once paired traces show it is hidden.
4. Require a natural cold median at or below 500 ms and warm at or below 150 ms
   on the same workload, plus no regression in p95, security, correctness or
   usage attribution. Report the fraction of real follow-ups meeting the warm
   goal separately. If the matched warm raw control itself exceeds 150 ms,
   quantify that floor and address placement before promising the target.

## Dec 11 implementation and production checks

### Isolate churn reproduced

Twenty anonymous GratiText root GETs from this machine, five rounds of three
sequential curl requests reusing HTTP/2 followed by a fresh curl connection,
three seconds between rounds. All returned 200. Cloudflare Workers Observability
joined all 20 CF-Ray IDs to runtime version
97eeadab-3216-4c83-8a5c-ce5c4ea020f7. No rollout occurred in the sample. The
three cold responses all reported workerIsolate=new, appBuild=built,
appIsolate=cold. All 17 others reported cached builds and warm children. All ten
connection reuses were warm. Three of ten new connections were cold. This is
descriptive evidence from a short run, not an affinity guarantee.

| Ray and colo         | TTFB ms | Server total | Loader | Child entry delay | Worker CPU in Cloudflare event |
| -------------------- | ------: | -----------: | -----: | ----------------: | -----------------------------: |
| a688f6424a1694c5 SLC |    3845 |         2675 |    190 |              1399 |                           1135 |
| a688f661ded5d873 MCI |    2452 |         1031 |     61 |               909 |                            967 |
| a688f6bb4c224df2 MCI |    5133 |         3140 |    117 |              2760 |                           2237 |

The third came immediately after three warm MCI requests. The next MCI request
was warm. The first-origin marker (src/app/package-app-origin.ts:2252) is
isolate-local and fires once on this path. This is consistent with fan-out to a
different parent and child, even within one colo, with no evidence for a 5 s
in-flight timeout. We cannot distinguish eviction from another process receiving
the request, or retroactively identify the original four requests. Increasing
TTL, memory, connection pinning, periodic pings or reusing RPC stubs would not
solve this. Minimize replicated startup and memory first. Preserve the UTC-day
binding-token rotation (package-app-binding-token.ts:61), all mount/tenant keys,
security version and request-local capabilities.

### Storage and limiter host, preparatory slice

The new packages/worker/src/app-state-worker.ts exports the actual classes with
no HTTP handler. The storage implementation is isolated from client metering,
entitlement orchestration and registry imports, which remain on the caller.
Sentry remains enabled with the same filters. Its source-safety message import
had reached published-runtime-artifacts, package resolution, audit dispatch,
execution, esbuild and resvg. Extracting those pure classifiers reduced the
isolated state build from 17,180 KiB to 243.65 KiB. No replacement shims,
storage ID changes or new production namespaces.

Reproduce from the root after npm ci with the following commands.

```sh
npm run runtime:build
node_modules/.bin/wrangler deploy --dry-run --config packages/app-state-worker/wrangler.jsonc --outdir "$PWD/packages/app-state-worker/.wrangler/state"
node tools/benchmark-app-state.ts
```

Five alternating fresh Miniflare/workerd processes per variant. The same tiny
caller uses a cross-script SQLite namespace and reads a missing key. After the
timed read the fixture writes a value, checks a different object remains empty,
exercises the state host's limiter at limit one (one grant then denial), and
times a warm read. Size includes JS and Wasm, excludes maps. The benchmark
rejects state builds above 350 KiB.

| Destination     | Module bytes | Process start through first read p50 | Ready to first read p50 | Warm read p50 |
| --------------- | -----------: | -----------------------------------: | ----------------------: | ------------: |
| Runtime dry run |   41,781,669 |                            327.63 ms |                 4.01 ms |       0.84 ms |
| App state       |      249,610 |                             53.17 ms |                 3.59 ms |       0.84 ms |

The measured 274 ms local reduction includes Miniflare setup, module transport
and workerd initialization. It cannot be projected directly onto Cloudflare. No
routing or production latency has changed. Both existing runtime and platform
consumers still resolve the original exports. Focused Vitest ran 28 Node tests
and 35 Workers tests. Worker and tools typechecks passed using their typecheck
configs.

**Cutover is separate.** Verify live owners after Wave 1. Transfer StorageRunner
from kody-runtime and PackageAppRateLimitBucket from its then-current owner
using transferred_classes with unchanged class names. Rehearse on seeded
nonproduction namespaces, including outstanding leases, SQL history, alarms,
bookmarks, transfer freeze quiescence and simultaneous old/new clients. Never
create empty replacement namespaces in production. Update generated bindings for
origin, platform and runtime together, preserve preview isolation, provision
only telemetry settings and add state to release verification and rollback.
Confirm the same namespace IDs and read existing canary rows before routing
traffic. Rollback after transfer requires keeping bindings on the new owner or a
reverse transfer. Restoring old code alone is insufficient. The checked-in
config deliberately has no migrations or public route.

### Child ownership

The requested gh pr view 4438 showed an open draft, “Reduce public startup work
and use native route metadata”, on taren/performance-regression-audit. It covers
browser assets, route metadata and loading. It does not change APP_LOADER,
dynamic Worker code, loopback bindings or child tails. The 909–2760 ms pre-entry
delays above remain a separate target. Handler or visit changes cannot directly
fix that metric.

### Cold template index reads

A fresh parent serving a published app with a client pointer previously paid two
serial D1 lookups for the app and client index. The serving reader now uses the
existing owner-scoped batch primitive once per template. The query starts on
first verification, after the KV reads. Both digest checks, the historical
commit rule and client hydration remain in place. No credentials or visitor
state are cached. The regression test counts the SELECT, checks a different
owner and overwrites only client bytes to verify rejection. This reduces miss
cost, not miss frequency. Model one exposed index RTT saved on applicable
misses, zero on hits or server-only apps. The measured loader totals of 61–190
ms bound the entire opportunity in these probes. The focused artifact and
identity suites passed 72 tests and the Worker test typecheck passed with a 12
GiB Node heap.

## Standalone front and Worker Loader experiment, Dec 11

**Take the front split to CI review. Keep the wildcard on its current owner
until a hosted canary proves the binding graph and request latency.** This
branch has no live route, migration or deployment changes. The strongest
measured effect is on starting a fresh parent. The production child pre-entry
gap remains unexplained.

### What changed

- `src/package-app-front.ts:1–7` exposes HTTP and the bridge, gateway and usage
  tail needed for local loopback. `src/package-app-http.ts:31–119` now owns the
  same HTTPS, canonical/custom hostname, Sentry, budget and dispatch logic
  shared with `src/runtime-worker.ts:18–19`. The front never forwards the
  ordinary request to RuntimeWorkerService. The runtime keeps its service,
  workflow and DO exports. Keep Wave 1's additional runtime exports when
  rebasing.
- `tools/build-app-front.ts:24–100` builds independent ESM artifacts, injects
  the publish builder digest and preserves explicitly named lazy modules. Only
  the front defines the optimization flag as true. The build rejects the runtime
  entry, compiler/render engine leaks, unexpected external assets and a front
  entry over 12 MB. Use the dedicated build. Running Wrangler directly on the
  source without its define retains the local implementations.
- `src/app-compute-worker.ts:15–65` is a private named RPC service. The
  compiler, browser bundler, typecheck, retained import probe, SVG renderer and
  workbook transforms move off the hot script. The host retains the promise
  cache and merges the structured-cloned recorder after compilation
  (`src/package-runtime/module-graph-bundle-builders.ts:332–348`). The host
  authorizes both pinned workbook reads and the write
  (`src/files/service.ts:775–825`). Copy-source authorization now precedes
  transformation, which can change which error surfaces first on bad input.
  Compute gets data only. The client build refuses an environment-backed request
  if either Wasm policy binding is absent. No authority, visitor, limiter,
  entitlement, loader ID or waitUntil behavior was relaxed.

### Local measurements

Run `npm run runtime:build` (Wrangler dry run), then
`node tools/benchmark-app-front.ts`. For persistent artifacts use
`node tools/build-app-front.ts .tmp/app-front-build` with a fresh directory. The
benchmark uses Node 26.5, Miniflare/workerd, five fresh processes per cell,
alternating parent order, and reports medians in ms. Module sizes exclude maps.
The rebuilt runtime is 2,384 bytes larger than the original 41,781,669-byte
baseline. Measured against the rebuilt runtime, total front bytes fell 73.1%.

| Artifact                                       | Main JS bytes | All module bytes |
| ---------------------------------------------- | ------------: | ---------------: |
| Runtime                                        |    16,027,052 |       41,784,053 |
| Front                                          |     7,333,115 |       11,241,303 |
| Private compute                                |    14,362,471 |       30,781,197 |
| Generated fixture child, including user module |               |          128,819 |

| Parent and fixture     |  Ready | Through health | First child | Warm same ID | New ID | First pre-entry | Through first child |
| ---------------------- | -----: | -------------: | ----------: | -----------: | -----: | --------------: | ------------------: |
| Runtime with real tail | 325.38 |         330.12 |       15.45 |         1.32 |   5.57 |               4 |              345.34 |
| Front with real tail   | 185.80 |         190.27 |        6.46 |         1.22 |   5.28 |               3 |              196.81 |
| Runtime control        | 323.27 |         327.75 |        5.59 |         1.00 |   5.17 |               3 |              333.34 |
| Front control          | 184.62 |         188.60 |        5.52 |         1.02 |   5.11 |               3 |              193.86 |

The totals are medians of paired times. Local startup through health saves
139.85 ms. Through the following first child response the saving is 148.53 ms.
Miniflare startup includes reading and instantiating scripts. It eagerly loads
configured services, so the independent compute RPC verification runs outside
the timed processes. These numbers cannot be subtracted from the 6.8 s
production figure or compared directly to the 317 ms remote baseline.

### What the child experiment isolates

`tools/benchmark-app-front.ts:19–80,97–230` generates the actual app wrapper and
virtual runtime with a test-only esbuild export, a counter handler, real
compatibility settings, outbound gateway and optional real loopback tail. A
fixture bridge accepts only run start/finish. Anonymous fixture requests have no
ticket, DB, auth, app assets, storage, rate-limit or network work. The harness
checks the factory, counter and wrapper cold marker on first use, reuse and
changed ID. The control omits the tail in memory only. The shipped front always
exports the existing tail. A separate check calls the real bridge with an
unknown method and verifies denial.

The first tailed dispatch saves 8.99 ms. The production-style interval from
immediately before fetch to the child's first clock read only changes by one
integer millisecond
(`src/package-runtime/package-app-serve.ts:919–953,1957–1971`). The control and
changed-ID results point to first-use work associated with the parent/tail, not
a recurring cost per module graph. Moving the existing tail to a factory script
in a discarded experiment pulled in 40,435,985 bytes and moved work into the
following request. Keep the loopback. Do not remove metering or hoist dynamic
imports above the ALS context to chase this timer.

The next discriminating hosted experiment needs the same app artifact, colo,
version and real visit path. Pair first-child samples with fresh IDs on an
already-warm parent and with repeats on the same ID. Join factory invocation,
serialized module count and bytes, tail version, parent instance, dispatch
start, child first clock and child CPU via request ID. Compare a tiny handler
with the same bindings to the real graph. A slow tiny child on fresh parents
points to host startup or placement. A delta that tracks the real graph on warm
parents warrants shrinking the loader payload. Never log props or tickets.
Neither the 150–200 ms hosted child target nor the 300–500 ms app target is
verified by this local test.

### CI handoff

- The scoped index change in f7b2d16e2 can ship independently. The isolated
  state host in ca15ced62 still requires the namespace procedure above. The
  front build and benchmark are reviewable as a non-routing slice. No production
  traffic benefits until release wiring lands.
- Bind APP_COMPUTE only on the trusted front to AppCompute, never on the child.
  Provision matching PACKAGE_WASM and BUNDLE_ARTIFACTS_KV for compute, no public
  ingress, no auth secrets. Preserve runtime loader, service, outbound, rate
  limiter, KV, D1, R2, secret and observability configuration on the front per
  environment. Bind existing DO and workflow owners explicitly by script name.
  Avoid a new namespace. Verify Wave 1's limiter owner first. Keep wildcard and
  custom-domain changes separate. Roll back by restoring the old wildcard route
  while leaving namespace ownership unchanged.
- Before traffic, check compressed upload limits, source maps and version skew,
  maximum-size RPC transfers and compiler error fidelity, real Wasm denial,
  cross-tenant credentials, disconnects, sample persistence and full GratiText
  responses. The front still carries substantial capability code. A compiler
  miss can wake the 30.8 MB companion.
- Focused Vitest passed 956 Node tests in 129 files and 146 Workers tests in 20
  files. Workers logged cancellation and teardown exceptions despite the passing
  exit. Coverage includes package-app, GHSA-5fv3, HTTPS, module graphs, repo
  checks, files, workbooks, icon and CPU sample ownership. Worker source, Worker
  tests and tools tsc all passed with a 12 GiB heap. Wrangler dry run,
  changed-file oxlint and formatting passed. The workerd harness exercised HSTS,
  redirect preservation, invalid host rejection, all lazy imports, compiler and
  client output, sharing metadata, import retention, typecheck, PNG output,
  invalid workbook rejection and missing Wasm policy bindings. Full repository
  validation and hosted CI remain outstanding.
