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
(`YYYY-MM-DD`); `registry.node.test.ts` fails once `reviewBy` passes, forcing
removal or a new date. Removing a key breaks the build at remaining gates;
leftover rows show as **stale** in admin, delete-only via UI or
`adminFeatureFlagDeleteStale` (`deleteStaleFeatureFlag` refuses registry keys).

## Evaluation precedence

1. Per-user override (wins over everything, including audience; explicit off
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

- **Admin UI**: `/admin/feature-flags` (Start server functions in
  `admin-mutations.ts`), admin-role gated, audited via `logAuditEvent`
  (`feature_flag_*` actions). Flags render in a searchable, filterable
  `RecordTable` with per-row rollout and metric status indicators; expanding a
  row opens the global rollout form, metric panel, Organization overrides (by
  org handle), User overrides, and guarded stale deletion.
- **MCP capabilities**: `adminFeatureFlagList`, `adminFeatureFlagSet`,
  `adminFeatureFlagOverride`, `adminFeatureFlagOrgOverride` (`{ key, orgId }` or
  `{ key, org }` with `enabled` and an optional `note`, or `clear: true`),
  [`adminFeatureFlagDeleteStale({ key, dryRun? })`](../../../packages/worker/src/mcp/capabilities/admin/admin-feature-flag-delete-stale.ts).
  Use `dryRun: true` to count the stale key's global row and user, org, and repo
  overrides without deleting them. A deletion uses the same audited path as the
  admin UI. Both return counts per table and the pre-delete flag, if present
  (admin role required, `contextRuns: 'deny'`).
- **Client**: evaluated per-request in `loadSessionInfo` (cached per request in
  `request-feature-flags-cache.ts`) and shipped as `session.featureFlags`; gate
  UI with `isFeatureFlagEnabled(session, key)` from
  `packages/worker/client/feature-flags.ts`.
- **Execute fetch gateway**: each `KodyFetchGateway` call gets freshly
  deserialized props, so request-keyed memos miss across one execution's
  fetches. The host sets `executionId` on the run's gateway props, and
  `feature-flags/execution-scope.ts` reuses `evaluateFeatureFlag`,
  `isFeatureGloballyEnabled`, and the supplier flag's org-owner lookup for that
  id (KODY-CS). The next execution gets a new id and reads D1 again. Only
  settled reads cross gateway calls: each call is its own Workers request, and
  one awaiting another's in-flight read is cancelled as hung.
- **Capability gating**: a capability definition may declare
  `featureFlag: <key>`; `access-control.ts` hides it from search and denies
  execution when the flag evaluates off for the caller. Flag-gated capabilities
  require an authenticated caller whose stable id resolves to a `users.id`;
  anonymous callers, unresolvable identities, missing flag maps, and evaluation
  failures all fail closed. The flag map is only resolved when the registry
  actually contains a gated capability.

The registry ships with one permanent flag, `demo-indicator`, which renders a
small badge in the app chrome and exists so the system stays exercised
end-to-end. Experiment flags live in the same registry and are removed in the
same way: delete the definition and every gate site.

`mcp-events-extension` is an experiment (default **off**, registry
`defaultAudience: experiments_opt_in`) for the draft MCP Events extension
(webhook delivery only; see
[ADR 0059](../decisions/0059-mcp-events-extension-behind-flag.md) and
[ADR 0087](../decisions/0087-mcp-events-no-client-declaration.md)). When on for
an OAuth caller on the stateless lane, `server/discover` advertises
`capabilities.events` and the server answers `events/list`, `events/subscribe`,
and `events/unsubscribe`. Clients declare nothing. Only `kody.emits` topics
declared with `mcp: true` are listed. When off (or the caller is not an OAuth
principal), none of that is registered, and existing subscriptions stop
receiving deliveries. Signed-in users can also turn it on from
`/docs/mcp-events` (a per-user on override). The declared `successMetric` is
`execute` event count, goal increase: event-driven clients follow deliveries
with execute calls. Exposures use `exposureRecording: mcp-events-clients`
(dedicated write from the `registerMcpEvents` `events/*` handlers only), so
execute and other non-events MCP callers stay out of the on/off cohorts.

Because that cohort only counts `events/*` callers, it reads near zero when the
connected hosts cannot use events at all (Claude Code, Codex, and Cursor never
call `events/*`). `adminFeatureFlagList` therefore also attaches a
`clientSupportReadout` for this flag, read from `kody_mcp_protocol_events`
(blob9 records whether a request's client capabilities declare events). It
splits month-to-date MCP users into `doesNotAdvertise` (never declared events
and never called `events/*`), `advertisesNotSubscribed` (declared events or
called an `events/*` method, never `events/subscribe`), and `subscribed`, in
total and per client name. Readout criteria for ending the experiment (#3686):
judge adoption only among users whose clients advertise events
(`advertisesNotSubscribed + subscribed`), not all MCP users. A low on-cohort
count with most users in `doesNotAdvertise` means host support is missing, not
that the feature failed; remove only if events-advertising users stay below 10
for the window, or if they advertise but almost none subscribe. Enable for
experiment members with
`adminFeatureFlagSet({ key: "mcp-events-extension", enabled: true, audience: "experiments_opt_in" })`.
Remove the flag and gate sites when the experiment ends.

## Success metrics

Every flag exists to move something; the `successMetric` field on a registry
definition states what, in code review, alongside the flag itself:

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

When `target` is set, the admin table and expanded editor compare the fair on
cohort against that target (requiring at least 10 fair on-cohort users) and show
progress toward it, with the fair off cohort as secondary context. When `target`
is omitted, the admin UI falls back to comparing the fair on and off cohorts
(requiring at least 10 users in each).

The field is compile-checked against the closed `UsageEventType` union
(`packages/worker/universal/usage-event-types.ts`), so a flag can only be judged
against a metric the usage-metering pipeline already collects. It stays optional
for genuinely unmeasurable flags (like the permanent `demo-indicator`), but the
admin UI and the `adminFeatureFlagList` capability render a notice strongly
recommending one everywhere else.

### Exposures

Current flag state cannot reconstruct who was inside a percentage rollout last
week, so measured flags record **exposures** at their configured write site
`(stable user id, flag key, on/off, assignment source, timestamp)`. Most flags
use the two evaluation chokepoints (the app session flag cache and the MCP
caller flag resolver). The app session cache records **once per HTTP request**.
The MCP resolver records when it loads a user's evaluations, at most **once per
15 second TTL per isolate**, and call sites in that window reuse the evaluation.
Stateless `/mcp` builds a new caller context per request, so a window of
stateless tools/calls still shares that one write. **Lower exposure counts are
expected and more accurate**: they count the assignment the user saw, not each
call site or each stateless request inside the window. A kill switch or override
can be stale until the TTL expires. Evaluation failures are not cached and fail
closed (every flag off) without an exposure write, and execute refuses before
loading a worker with `Error('Feature flag evaluation failed')`. That error's
`cause` is the underlying D1 or evaluation failure from
`callerFeatureFlagEvaluationFailure`, so the refusal never spends daily quota.
Flags with `exposureRecording: 'mcp-events-clients'` write only when an MCP
client calls an `events/*` method, so other MCP callers stay outside that
experiment frame. The write path mirrors usage metering — the `FLAG_EXPOSURES`
Analytics Engine dataset in production/preview, the D1
`feature_flag_exposure_rollups` table (migration `0001-squashed-init.sql`,
90-day retention) in local dev and tests — and never throws.

The assignment source (`default` / `global` / `rollout` / `override` / `org`) is
what keeps the readout honest: `override` and `org` users are hand-picked and
excluded from on/off comparisons (their usage is still shown as the override and
org override cohorts), while `rollout` users are deterministically bucketed.

### Readout

`success-metric-readout.ts` joins exposures with the usage event stream for the
declared `eventType` over the current UTC month to date, splits users into
on/off cohorts, and aggregates event count, error rate, and average duration per
cohort. Users with any override-sourced exposure are excluded from on/off and
aggregated into `override`; users with org-sourced exposures (and no user
override) go to `orgOverride`. Users who saw both fair values inside the window
are counted as `mixedUsers` and excluded from on/off (month-level usage cannot
be split at the switch without contaminating the later cohort). The admin UI
(`/admin/feature-flags`) and `adminFeatureFlagList` attach this readout to every
measured flag. The comparison is decision support for a human — "keep rolling
out or kill it" stays an operator call, not an automated one.

In production the readout is two Analytics Engine SQL queries. Analytics Engine
rejects the whole query (HTTP 422) when `max()` gets a String column, so the
latest exposure per user is `max(timestamp)`, never `max(blob5)`;
`success-metric-readout.node.test.ts` guards this. A failed query degrades to
`status: 'unavailable'` with the underlying SQL/HTTP error in `reason`.
