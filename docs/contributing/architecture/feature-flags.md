# Feature flags

Admin-managed toggles answering one question: "is this feature shipped for this
user yet?" RBAC answers who may do what; entitlements answer how much.

| Module                                        | Role                                                                                                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `universal/feature-flags/registry.ts`         | Typed registry (`featureFlagDefinitions`, `FeatureFlagKey`); flags exist only via code review here, gate sites are compile-checked. Declare a `successMetric`; optional `defaultAudience` (`everyone`). |
| `universal/feature-flags/types.ts`            | Dependency-free transport types shared with the client.                                                                                                                                                 |
| `src/feature-flags/service.ts`                | `isFeatureEnabled`, `getFeatureFlagsForUser`, `getFeatureFlagEvaluationsForUser` (with sources); admin mutations (global, user overrides, stale cleanup).                                               |
| `src/feature-flags/exposure.ts`               | Success-metric exposure recording.                                                                                                                                                                      |
| `src/feature-flags/success-metric-readout.ts` | On/off cohort readout for admin surfaces.                                                                                                                                                               |

## The registry-owns-existence invariant

D1 stores **state**, never **existence** (`0001-squashed-init.sql`, extended by
`0065-experiments-opt-in.sql` and `0148`):

- `feature_flags`: at most one global row per key (`enabled`, nullable
  `rollout_percent`, `audience` `everyone` | `experiments_opt_in`, `note`,
  `updated_by`, `updated_at`). No row means registry default and
  `defaultAudience`, which is also the first-insert audience when an operator
  enables without one.
- `feature_flag_user_overrides` `(flag_key, user_id)`: forced on/off,
  cascade-deleted with the user, in export and deletion targets.
- `feature_flag_repo_overrides` `(flag_key, source_id)`: per-repo on/off with no
  foreign keys (a table rebuild cannot cascade away rollout state; deleted
  sources are inert).
- `users.experiments_opt_in` (0/1) from `/account/experiments`.

Every entry declares `removeWhen` (retiring issue or metric) and/or `reviewBy`
(`YYYY-MM-DD`). Review the flag by that date and either remove it or update its
lifecycle. The date is a reminder, not a CI cutoff. Removing a key breaks the
build at remaining gates; leftover rows show as **stale** in admin, delete-only
via UI or `adminFeatureFlagDeleteStale` (`deleteStaleFeatureFlag` refuses
registry keys).

## Evaluation precedence

1. Per-user override (wins over the audience and the rules below; explicit off
   works).
2. Org row for the org context (`feature_flag_org_overrides`, stable `orgs.id`),
   on or off, over global and audience; only for live members of an active org
   or the personal org's owner
   ([ADR 0084](../decisions/0084-org-feature-flag-rows.md)).
3. Global row: off → off; on with `rollout_percent` → FNV-1a bucket of
   `key:userId` (anonymous excluded); on otherwise → on.
4. Registry `defaultEnabled`.
5. **Audience gate:** if the result is on and the effective audience (global
   row, else `defaultAudience`) is `experiments_opt_in`, the user needs
   `users.experiments_opt_in = 1`, else off with the same assignment source.

For [opt-in-only flags](../../../packages/worker/src/feature-flags/service.ts)
such as `mcp-tasks`, an explicit global off takes precedence over both user and
org overrides. Otherwise the flag uses those overrides and stays off if neither
applies: global on, percentage rollout and registry defaults do not enable it.

Evaluation failures for authenticated users **fail closed** (all off), so a
default-on flag never bypasses a kill switch when D1 is down.

### Org context

`evaluateFeatureFlag(db, key, userId, { orgId })`,
`getFeatureFlagEvaluationsForUser(db, userId, { orgId })` and
`isFeatureEnabled(...)` evaluate against one org only, never every membership;
`null` (default) means org rows do not apply. Caches key on user and org
(`stableUserId` + org id in the MCP resolver; page org slug in the app cache and
shell query key).

| Surface                                       | Org context                                                      |
| --------------------------------------------- | ---------------------------------------------------------------- |
| MCP, `execute`, Open API (caller resolver)    | `callerContext.request.org` (org binding, else the personal org) |
| Website session flags (`/session`, SSR shell) | the matched route's org scope (`/@slug/-/...`); none elsewhere   |
| Execution contexts                            | the request org, or the `/@slug` org of the page                 |
| Credential suppliers                          | the org that owns the credential                                 |
| Repo-scoped flags                             | the org that owns the repo (personal org for personal repos)     |
| MCP event fan-out                             | none (user only)                                                 |

### Repo-scoped flags

`evaluateRepoFeatureFlag(db, key, { sourceId, ownerId })`
(`src/feature-flags/repo-flags.ts`): per-repo override (allowlist, wins over
audience) → owner's user override → owning org row → global row bucketed by
`key:sourceId` (stable, unlike names) → `defaultEnabled` → audience gate against
the owner. Operate with
`adminFeatureFlagRepoOverride({ key, sourceId, enabled })` (or `clear: true`)
and `adminFeatureFlagRepoCheck({ key, sourceId })`, admin-only, audited and
execute-only like every `admin` capability (`kody api` rejects them; call
`kody.adminFeatureFlagRepoCheck(...)` from `execute`). `sourceId` is the `{id}`
in `/git/sources/{id}.git` (`repoGetGitRemote` `source_id`), not `repoList`'s
`repo_id`.

### Experiments audience

Users opt in at `/account/experiments` (`updateExperiments` with
`{ experimentsOptIn: boolean }`). Operators target it in `/admin/feature-flags`
→ Audience → "Experiments opt-in", or
`adminFeatureFlagSet({ key, enabled: true, audience: "experiments_opt_in" })`.
Values: `everyone` (default) | `experiments_opt_in`.

## Surfaces

- **Admin UI** `/admin/feature-flags` (server functions in
  `admin-mutations.ts`): admin-role gated, audited via `logAuditEvent`
  (`feature_flag_*`). Searchable `RecordTable` with rollout and metric status;
  expanded rows hold the global form, metric panel, org overrides (by handle),
  user overrides and guarded stale deletion.
- **MCP:** `adminFeatureFlagList`, `adminFeatureFlagSet`,
  `adminFeatureFlagOverride`, `adminFeatureFlagOrgOverride` (`{ key, orgId }` or
  `{ key, org }` with `enabled` and optional `note`, or `clear: true`),
  [`adminFeatureFlagDeleteStale({ key, dryRun? })`](../../../packages/worker/src/mcp/capabilities/admin/admin-feature-flag-delete-stale.ts)
  (`dryRun: true` counts global, user, org and repo rows without deleting; both
  modes return per-table counts and the pre-delete flag; admin,
  `contextRuns: 'deny'`).
- **Client:** evaluated in `loadSessionInfo` (per-request cache
  `request-feature-flags-cache.ts`) as `session.featureFlags`; gate with
  `isFeatureFlagEnabled(session, key)` (`client/feature-flags.ts`).
- **Execute fetch gateway:** each `KodyFetchGateway` call has fresh props, so
  request memos miss. The host sets `executionId` and
  `feature-flags/execution-scope.ts` reuses `evaluateFeatureFlag` results per id
  (KODY-CS). Only settled reads are shared (awaiting another call's in-flight
  read is cancelled as hung).
- **Capability gating:** `featureFlag: <key>` on a definition makes
  `access-control.ts` hide it from search and deny execution when off. Requires
  a stable id resolving to `users.id`; anonymous, unresolvable, missing map and
  evaluation failure all fail closed. The map resolves only when a gated
  capability exists.

**Permanent flag:** `demo-indicator` (app chrome badge) keeps the system
exercised. Experiments are removed by deleting the definition and every gate.

**`execute-bundle-message-batching`** (default **off**). Hosted `execute` builds
a module that imports npm packages with that build's messages to the bundler
delivered in batches that start in microtasks
(`package-runtime/esbuild-message-batching.ts`), not one `setTimeout` each. The
built modules are the same bytes either way; only the waiting between messages
goes. Off: the bundler calls `setTimeout` for every message. Other builds
(publish, saved packages, an execute module with no npm import) never read this
flag; publish builds have `publish-bundle-message-batching`, below.

It is evaluated with `isOrgRoutingFeatureEnabled` against the request org: a
global row that is off is off for every org, whatever its org overrides say;
otherwise an org override wins, then the global row (on, or its rollout percent
bucketed by org), then the registry default. Audience and user overrides never
apply: a global row limited to `experiments_opt_in` counts as on.
`adminFeatureFlagSet` and `/admin/feature-flags` still store and show an
audience for this key, and it restricts nothing: do not set one to limit the
flag to opted-in users. A failed read, or one slower than 2 seconds, means off.

What the flag promises:

- **Each build goes by its own org.** The answer is taken once, when a build
  starts, and holds for that build. The bundler is one service for every build
  in an isolate, but a build with the flag off sets one timer for each of its
  messages even while a build with the flag on runs beside it, and a build with
  the flag on is batched even while a plain build runs beside it. Their messages
  can reach the bundler in a different order from the one they were sent in; the
  messages of one build always keep their order.
- **How long after a change.** An isolate keeps an org's answer for 30 seconds
  and overlapping builds share one read, so a build that starts up to 30 seconds
  after the change can still use the old answer. A build that started batched
  stays batched until it ends. After that, no build of that org is batched.
- **Reads.** Each isolate caches answers for 30 seconds in 256 entries shared by
  the execute and publish flags, keyed by flag and org. Eviction can cause
  another read before the TTL expires. So can an in-flight read that has not
  settled by the wait deadline.
- **The event loop.** A batched build gives the event loop a turn after every 64
  messages. On a laptop that left other work in the isolate waiting as long as
  it waits with the flag off (longest wait 72 to 92 ms either way, set by one
  long step inside the bundler).

- Dogfood: `adminFeatureFlagOrgOverride` on for one org, with no global row.
- Roll out:
  `adminFeatureFlagSet({ key: "execute-bundle-message-batching", enabled: true, rolloutPercent: 10 })`.
- Roll back:
  `adminFeatureFlagSet({ key: "execute-bundle-message-batching", enabled: false })`.
  That is complete on its own: org overrides that are on stop applying.

Judge it by the `bundle` entry of execute's `serverTiming` for calls with new
source that import an npm package with many files (`date-fns`, `lodash-es`).

**`publish-bundle-message-batching`** (default **off**). The same delivery for
the builds of a package publish: the artifact builds of the publish rebuild
(`RepoSession`'s `publishedPackageArtifactBuilders` and its one-target rebuild)
and the bundle check (`validatePackageBundles`, which `packageCheck` and session
publish run in `RepoSession` objects of their own). The stored artifacts are the
same bytes either way. It is a flag of its own so that publish, which writes
durable artifacts, can be turned on and off apart from execute; neither flag
batches the other's builds. Evaluation, the 30 second cache, the read deadline
and the promises above are those of `execute-bundle-message-batching`. The flag
is asked as each target's build starts, not once for a publish: the targets of a
rebuild or a bundle check are built one after another, and a target that starts
more than 30 seconds after the flag was turned off is built plain. The esbuild
builds one target starts (its own, and a shared npm module it is first to need)
follow that target's answer, and each is batched or not as a whole. Asking again
reuses a cached answer when available. Builds that never read it: the publish
builder the CLI runs (`publish-offload/builder-entry.ts`), a saved package's
first build on a call, previews, jobs and the import probe.

Each batched build has a queue and a turn timer of its own, so two builds that
overlap in two Durable Objects of one isolate each deliver their messages from
their own object.

- Dogfood: `adminFeatureFlagOrgOverride` on for one org, with no global row.
- Roll out:
  `adminFeatureFlagSet({ key: "publish-bundle-message-batching", enabled: true, rolloutPercent: 10 })`.
- Roll back:
  `adminFeatureFlagSet({ key: "publish-bundle-message-batching", enabled: false })`.

Judge it by `rebuild_ms` in the `phase_timings` of a publish result, for a
package with npm dependencies, against the same publish from an org with the
flag off. An ordinary publish checks its bundles inside the rebuild, so its
result has no `checks_bundle_ms`; that field appears only when the bundle check
runs as its own phase.

**`execute-warm-bundler-pool`** (default **off**). Hosted `execute` tries one of
`executeBundlePoolSize` build instances per org for a module that imports a
saved or npm package (`package-runtime/isolated-execute-bundle.ts`). New source
can use a bundler that has already started. If all slots are busy or a pool call
resets, fails before returning an outcome, or returns an invalid reply, the
build falls back to the instance named for its source. A pool call deadline is
surfaced immediately; an accepted build that returns an error is not retried.
Off: every build runs on the instance named for its source.

It is evaluated with `isOrgRoutingFeatureEnabled` against the request org, in
this order, and audience and user overrides never apply:

1. Global row off → off for every org, org overrides included.
2. Org override → its value.
3. Global row on → on, or the rollout percent bucketed by org.
4. No global row → off.

Each isolate caches settled answers for 30 seconds unless evicted. Concurrent
misses for one org can read separately. A failed read, or one slower than 2
seconds, means off.

- Dogfood: `adminFeatureFlagOrgOverride` on for one org, with no global row.
- Roll out:
  `adminFeatureFlagSet({ key: "execute-warm-bundler-pool", enabled: true, rolloutPercent: 10 })`.
- Roll back:
  `adminFeatureFlagSet({ key: "execute-warm-bundler-pool", enabled: false })`.
  Within 30 seconds every new build in every org runs on the instance named for
  its source, whatever org overrides exist. A build already running on a pool
  instance is not stopped: it finishes there and answers its caller, and the
  instance gets no further builds.

To dogfood again after a rollback, set the global row on with
`rolloutPercent: 0`, which leaves only org overrides on. Judge the pool by the
`bundle` entry of execute's `serverTiming` for calls with new source.

**`anonymous-html-stale-refresh`** (default **off**). An anonymous marketing
page whose shared copy is older than 60 seconds is rendered again while the
visitor waits. On: a copy 60 to 120 seconds old is served at once and one
background render replaces it
([anonymous marketing HTML cache](./request-lifecycle.md#anonymous-marketing-html-cache)).

In the stale window: pages whose content ships with the deploy or is written by
the Kody team (home, pricing, solutions, use cases, comparisons, `/for/*`,
`/with/*`, integrations, FAQ, about, contact, brand guide, case studies, docs,
blog, onboarding, login, signup, `/llms.txt`, `/docs/llms.txt`).

The
[Community index opts out of the Worker's stale window](../../../packages/worker/start/server/document-cache.node.test.ts),
including searches and filters, because it shows member listings that can be
delisted or unpublished. It still sends the marketing cache directive
`public, max-age=60, stale-while-revalidate=300`, which downstream caches can
honor. Marketing routes whose content follows a moderation or visibility
decision set `staticData.anonymousDocumentStaleWindow: false`. Profile, package
and listing pages use `anonymousDocumentCache: 'visibility'` instead, with
`public, max-age=60` and no stale window.

Anonymous pages answer without a database read, so
`app/anonymous-html-stale-refresh-flag.ts` reads the flag itself: the global row
only, in the background, at most once every 30 seconds in each isolate, started
by a document request. Audience and user or org overrides never apply.
`adminFeatureFlagSet` and `/admin/feature-flags` still store and show an
audience for this key, and it restricts nothing: an enabled row limited to
`experiments_opt_in` is on for every anonymous visitor to a page in the stale
window, so do not set one to limit the flag to opted-in users. A rollout percent
selects pages by path, so a page is in or out for every visitor. It is off until
the first read lands, after a failed read, while a read has gone unanswered for
over 10 seconds, and when the last good read is over 5 minutes old.

- Try on some pages:
  `adminFeatureFlagSet({ key: "anonymous-html-stale-refresh", enabled: true, rolloutPercent: 10 })`.
- Turn on: the same call without `rolloutPercent`.
- Roll back:
  `adminFeatureFlagSet({ key: "anonymous-html-stale-refresh", enabled: false })`.
  An isolate that serves pages without a pause stops within 40 seconds: it
  starts a read 30 seconds after the last one, and a read that fails, or has not
  answered after 10 seconds, means off. One that serves them less often answers
  the old way only until the read its next document request starts has landed or
  has been out for 10 seconds, and never later than 5 minutes after the switch.
  From then on a copy older than 60 seconds is a miss, including copies stored
  while the flag was on.

Judge it by `X-Kody-Cache` on anonymous marketing page loads: `STALE` replaces
`MISS` for a visit that arrives 60 to 120 seconds after the copy was rendered,
by a visitor's miss or a background render, in the same location. A hit does not
restart that window: after a render at 0 seconds and a hit at 59, a visit at 125
is a `MISS`. Watch for `serve-anonymous-html-from-cache-refresh` errors.

**`api-token-one-batch-signin`** (default **off**). An Open API request with an
API or CLI token runs its sign-in, authorization and account checks one database
wait after another. On: `open-api/api-token-preflight.ts` sends the read
statements those checks sent on the last request with the same bearer and
`?org=` that reached its operation, in one batch as the request starts, and the
unchanged checks take their rows from that batch. Every row is read on the
request it decides, so a revoked token, a removed member, a changed role or a
suspended account is refused on the next request.

What differs from the flag being off is when a row is read. Off, each check
reads its row one database wait before it decides. On, the sign-in and
authorization checks of every request, and the account check (account or
personal workspace being deleted) of a read that has no body, decide on rows the
batch read as the request started: up to 250 ms earlier, and 40 to 43 ms earlier
when a database wait takes 40 ms. A change committed inside that time, such as a
deletion marker, is not seen by a request already under way, which gets the
answer a request arriving just before the change gets with the flag off. A
request whose batch is sent after the change sees it. A write, a read with a
body and a streamed gateway call read the account rows again after the batch,
the write and the gateway call on the env's own database.

Between requests the isolate keeps, per bearer and `?org=`, those statements and
nothing else: SQL text and bound values (token, person and org ids, the `?org=`
value, the time of the check) and when they were saved. It keeps no row, no
bearer and no token secret: an entry is filed under the token's id and a SHA-256
digest of the bearer and `?org=`. An entry is dropped:

- 10 minutes after the last request that saved it. Older statements are never
  sent, and the isolate's next request that uses the batch sweeps them out (at
  most once a minute).
- When a flag read says off, fails or runs out of time: every entry. When the
  flag is off for one token only (an override, the rollout percent): that
  token's entries, on its next request.
- When a request with that bearer and `?org=` ends before its operation.
- When 500 newer entries exist, and with the isolate.

A check takes its rows from the batch only when its statement and bound values
are the batch's, and only while all of these hold. Otherwise it reads the
database itself, as with the flag off:

- At most 250 ms have passed since the batch was sent, both when the check asks
  and when the batch's rows reach it. The batch has the same 250 ms to answer,
  so no check waits for it longer and no check decides on a row read more than
  250 ms earlier.
- Nothing has started to read the request body. How long a body takes is the
  client's choice, so the account check of a read that has a body always reads
  the database after the body arrives.
- The request has not written, and the batch did not fail.

After a batch that fails or does not answer within 250 ms, the requests of that
bearer and `?org=` send no batch for 60 seconds and their checks read the
database themselves. Then one batch is tried. Each failure in a row doubles the
wait, up to 15 minutes, and a batch that answers in time ends it. Where a
database wait takes longer than 250 ms the flag saves nothing, and costs one
unused batch per wait.

The batch reads the primary. Statements are saved as the operation starts, once
every check and gate has passed: sign-in, authorization, the CPU budget and
guest gates, reading the input, and the account check, including the one inside
a write lease and the streamed gateway call's own. A request that ends before
that forgets the statements of its bearer and `?org=`, and a request that
overlapped it does not save, so the same refused bearer sent again gets no
batch.

Only those checks read through the batch. Writes a request does not wait for
(client version telemetry, the token's last-used time) and the operation use the
env's own database.

The module reads the flag itself, in this order. Org overrides and audience
never apply:

1. Global row off → off for every token, user overrides included.
2. User override → its value, for that person's API tokens.
3. Global row on → on, or the rollout percent bucketed by token.
4. No global row → off.

`adminFeatureFlagSet` and `/admin/feature-flags` still store and show an
audience for this key, and it restricts nothing: a global on row limited to
`experiments_opt_in` is on for the tokens its rollout percent selects, and a
global on row with no rollout percent is on for every token. Do not set an
audience to limit the flag to opted-in users.

A request under way when a flag read lands does not save its statements, so one
that began before the flag turned off for its token cannot save afterwards.

The flag is read in the background, never on a request's path. An isolate sends
one read at a time, at most one every 30 seconds, and gives each 10 seconds to
answer. A request uses the batch only when the isolate's last read that answered
was sent at most 60 seconds earlier. Until the first read lands, after a read
that failed or ran out of time, and past those 60 seconds, the flag is off. The
read returns at most 2,000 override rows, "off" rows first: when "off" rows may
have been cut, the flag is off for everyone.

- Dogfood: `adminFeatureFlagOverride` on for one person, with no global row.
- Roll out:
  `adminFeatureFlagSet({ key: "api-token-one-batch-signin", enabled: true, rolloutPercent: 10 })`.
- Roll back:
  `adminFeatureFlagSet({ key: "api-token-one-batch-signin", enabled: false })`.
  No request that starts more than 60 seconds after the change uses the batch,
  in any isolate, whether or not its flag reads answer. With reads answering it
  is 30 seconds plus one read.

Judge it by the `auth`, `authorize` and `accountState` entries of the Open API
`Server-Timing` header, which drop to about one wait in total (`preflight_batch`
is the batch itself; a read with a body keeps one wait in `accountState`), and
watch for `api-token-preflight-batch-failed` (a batch that failed or answered
after 250 ms) and `api-token-preflight-flag-read-failed` warnings and a change
in 401, 403 or 5xx rates.

## Success metrics

`successMetric` states in code review what the flag should move:

```ts
successMetric: {
	eventType: 'execute', // a UsageEventType from usage metering
	measure: 'error_rate', // 'event_count' | 'error_rate' | 'avg_duration_ms'
	goal: 'decrease',
	hypothesis: 'One human sentence stating why this flag should move it.',
	// Optional. Same units as the admin comparison measure:
	// event_count is per-user events in the readout window, error_rate is a
	// 0-1 rate, avg_duration_ms is milliseconds.
	target: 0.01,
}
```

With `target`, admin compares the fair on cohort to it (≥ 10 on users), with off
as context; without, it compares fair on vs off (≥ 10 each). `eventType` is
compile-checked against the closed `UsageEventType` union
(`universal/usage-event-types.ts`). Optional for unmeasurable flags
(`demo-indicator`); admin UI and `adminFeatureFlagList` recommend one elsewhere.

### Exposures

Current state cannot reconstruct past rollouts, so measured flags record
**exposures**
`(stable user id, flag key, on/off, assignment source, timestamp)`:

- Write sites: the app session cache (**once per HTTP request**) and the MCP
  caller resolver (on load, at most **once per 15 s TTL per isolate**; stateless
  `/mcp` requests in that window share one write). Lower counts are expected and
  more accurate. Kill switches and overrides can lag by the TTL.
- Evaluation failures are not cached, fail closed without a write, and execute
  refuses before loading a worker with `Error('Feature flag evaluation failed')`
  (`cause` from `callerFeatureFlagEvaluationFailure`), spending no quota.
- Storage mirrors usage metering and never throws: Analytics Engine with the
  `FLAG_EXPOSURES` binding outside local Wrangler dev; otherwise D1
  `feature_flag_exposure_rollups` (90-day retention), one row per flag, user,
  day, enabled state and assignment source.
- Sources `default` / `global` / `rollout` / `override` / `org`: `override` and
  `org` users are hand-picked and excluded from on/off (shown as override and
  org cohorts); `rollout` users are deterministic.

### Readout

`success-metric-readout.ts` joins exposures with the declared `eventType` over
the UTC month to date and aggregates event count, error rate and average
duration per cohort. Override exposures go to `override`, org exposures (no user
override) to `orgOverride`, users who saw both fair values to `mixedUsers`; all
excluded from on/off. Admin UI and `adminFeatureFlagList` attach it to measured,
non-stale flags; the keep-or-kill call stays human. The readout uses two
Analytics Engine SQL queries when the binding is active and D1 otherwise.
`max()` on an Analytics Engine String column rejects the whole query (HTTP 422),
so use `max(timestamp)`, never `max(blob5)`
(`success-metric-readout.node.test.ts`). Missing SQL credentials when the
binding is active, or a query failure, returns `status: 'unavailable'` with the
error in `reason`.
