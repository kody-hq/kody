# Unified resource permissions: backfill cutover

Backfill runs in a per-org Cloudflare Workflow, not in deploy CI and not inside
the request that starts it. Owners and Admins keep the legacy floor until an
operator activates that org after verification. New orgs start activated. The
Owner/Admin floor for packages, jobs, runs, logs, and settings survives
activation. It does not grant credential See, Use, or Reveal.

| Input                                                                                                                            | Authoritative source                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Members, existing grants, packages and apps, org credentials, memories, inboxes, execution contexts and attachments, enablements | APP_DB                                                                                                                                                               |
| Jobs                                                                                                                             | JOBS_DB, through the JOBS service in the application. APP_DB's jobs table was dropped by `0010-drop-jobs-tables.sql`.                                                |
| Files                                                                                                                            | The per-org FileStore Durable Object catalog. APP_DB file quotas and existing grants are not a file inventory.                                                       |
| Historical package and credential creator attribution                                                                            | AUDIT_DB. The creator backfill uses the earliest first-publish or credential-created audit event in the org; APP_DB's audit outbox is a delivery queue, not history. |

Use `adminUnifiedPermissionsBackfill` as an Owner who is also a site admin. Omit
`apply` to read the ledger. Set `apply: true` to start or resume a Workflow.
Operators can use the origin maintenance route with the environment's
`COOKIE_SECRET`:

```sh
node tools/unified-permissions.ts --url "$ORIGIN_URL" --org "$ORG_ID" --apply
node tools/unified-permissions.ts --url "$ORIGIN_URL" --org "$ORG_ID"
node tools/unified-permissions.ts --url "$ORIGIN_URL" --org "$ORG_ID" --coverage
node tools/unified-permissions.ts --url "$ORIGIN_URL" --org "$ORG_ID" --activate
```

Inventory stages at most 25 resources per page. Grant apply and verification
compile at most eight members for a single resource per page. Enablement
verification pages non-off enablements and batches their trigger-pick lookups.
The ledger tracks phase, cursor, planned/applied grant counts and failure time.
On interruption, start again to resume from the checkpoint. Existing tagged
grants count as processed; revoked grants are never recreated. Old snapshot and
progress rows are not authoritative for the new ledger.

Ambiguous resource identities are marked in staging and skipped, while other
resources continue. The organization cannot activate until verification passes.
Verification checks concrete access and lost enablement eligibility; a change to
the org access epoch during verification restarts the verification pass.
Coverage is recorded at that epoch; activation refuses stale coverage. Mapping
and package publication writes advance the epoch in their database transaction.
For schedules stored in JOBS_DB, APP_DB blocks activation before the write
begins and advances the epoch when Jobs acknowledges completion. If the outcome
is unknown, the org stays blocked. Do not clear a pending write or activate
until an operator confirms that no write remains in flight and reruns
verification against the committed schedule.

Credential preflight reports observed grants, configured dependencies without
qualifying observations, affected member automations, unverified inventories,
and unresolved org-owned dependencies. Only attributable successful Use records
within a window covering the automation cadence can qualify for an audited,
revocable migration Use grant. Configuration alone never qualifies. Member
credentials never receive migration grants.

Owners and Admins can see affected org-owned credential names in the enabler's
Access page. An Owner can grant Use there. Review the counts and rerun preflight
after changing grants. Do not activate while inventory is unverified or
org-owned dependencies remain unresolved.

Apply the schema before deploying the Workflow. In preview, check an Admin
without a direct grant before and after activation, and confirm an eligible
enablement still runs with its recorded enabler. Activate one org or
deliberately run `--activate-all-verified` after review. Never run activation
from deploy CI.

During expand, both legacy scope spellings and their canonical aliases are read,
and new writes keep the rollback-readable spellings. Rewrite to canonical
storage only during a separate contract release. Remove the legacy credential
path in that contract step only after `--coverage` reports `legacy: 0`.
Emergency rollback to an older Worker may temporarily restore implicit
credential access.

## Known compatibility deltas

Do not widen org grants to preserve a former floor. Backfill grants on existing
concrete targets. Operations that have a target should authorize on it; lack of
permission on such a backfilled target is a parity failure, not an expected
delta. The following deltas cover the remaining targetless or org-wide cases,
not runs that resolve a job or package or email operations that resolve an
inbox.

| Atom and operation                                                                                                                                                                | Admin behavior without the former floor                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Package writes and publishes with unmappable credentials                                                                                                                          | No automatic bypass. Explicit package exceptions still follow the package policy.                                                                                                                                                       |
| `job:execute`, `job:read`, `job:write` on targetless runs; run summaries and unscoped bulk triage                                                                                 | Filtered workflows and operations on a job or package use concrete grants. A concrete grant does not authorize targetless inline runs, an unscoped bulk update, or a whole-org summary.                                                 |
| `email:read`, `email:send`, `email:write`, `email:delete` on genuinely targetless messages                                                                                        | Messages and delivery events with a resolvable inbox use the backfilled inbox grants. Delivery-event lists filter by inbox access. A truly targetless message does not inherit access from any inbox grant.                             |
| `file:manage_access`, workspace storage configuration                                                                                                                             | Storage configuration is Owner-only; it has no individual file target.                                                                                                                                                                  |
| `secret:use`, `secret:write`, `secret:delete`, provider configuration, including its list and lock/bind/unbind paths                                                              | Grants on individual credentials do not authorize org-wide provider operations. A remaining org-only check no longer passes for an Admin by role.                                                                                       |
| `integration:view` (formerly metadata `integration:read`), `integration:delete`, `integration:write`, `integration:manage_access`, OAuth app configuration and member connections | Grants on individual connections do not authorize org-wide app or connection administration. A remaining org-only check no longer passes for an Admin by role; metadata listing can still use an existing explicit org-wide View grant. |
| `package:read`, `package:write`, org-wide Git and follow paths                                                                                                                    | Exact package grants preserve access where the path resolves a package. They do not replace an explicit grant for an operation across the org.                                                                                          |
