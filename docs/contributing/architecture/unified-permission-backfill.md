# Unified resource permissions: backfill cutover

The Worker writes one page of tagged grants at a time. APP_DB migrations record
the global cutover and the privileged memberships at that instant, but don't
write grants. A production split origin deploy runs apply and parity against the
uploaded version if it has a Version URL; a failed parity check blocks
promotion. Without a Version URL, the production workflow runs the gate on the
live origin immediately after promotion, as it does for classic and preview
deploys. Owners and Admins may briefly lose resource access until the grants are
written.

| Input                                                                                                                            | Authoritative source                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Members, existing grants, packages and apps, org credentials, memories, inboxes, execution contexts and attachments, enablements | APP_DB                                                                                                                                                               |
| Jobs                                                                                                                             | JOBS_DB, through the JOBS service in the application. APP_DB's jobs table was dropped by `0010-drop-jobs-tables.sql`.                                                |
| Files                                                                                                                            | The per-org FileStore Durable Object catalog. APP_DB file quotas and existing grants are not a file inventory.                                                       |
| Historical package and credential creator attribution                                                                            | AUDIT_DB. The creator backfill uses the earliest first-publish or credential-created audit event in the org; APP_DB's audit outbox is a delivery queue, not history. |

Use `adminUnifiedPermissionsBackfill` as an Owner who is also a site admin. It
defaults to a dry run of the active org. Pass `apply: true` to write; continue
with each returned `nextCursor`. Pass `verify: true` to inspect parity and
enablement eligibility without writing. Active enablements retain their recorded
users, scopes, profiles and approvals.

Deployment automation (and local operators with the environment's
`COOKIE_SECRET` already in the environment) can use the origin maintenance route
via the following script. Omit `--org` to walk all active orgs.

```sh
node tools/unified-permissions.ts --url "$ORIGIN_URL" --org "$ORG_ID"
node tools/unified-permissions.ts --url "$ORIGIN_URL" --org "$ORG_ID" --apply
node tools/unified-permissions.ts --url "$ORIGIN_URL" --org "$ORG_ID" --verify
```

Apply stages a per-org plan on the first request and reads the saved pages on
subsequent requests; it does not re-read JOBS_DB, AUDIT_DB, or FileStore on each
page. Dry run returns the whole org plan without staging it. The verifier
re-reads the authoritative stores, compares compiled holdings in both directions
(including grant keys absent from inventory), and runs the same enablement gate
under the legacy floor and current access. It reports lost and gained
eligibility and the dependencies seen by the gate; event-specific audience and
sender checks still need an actual event. Cutover fails on lost eligibility, not
when an enablement was ineligible under both models.

### Reproduce the pre-paging request on a preview

Use a fresh, disposable **branch preview**. The fixture advances its global
cutover timestamp after seeding, so do not run it on a shared preview. Draft PRs
don't create a preview automatically; dispatch the preview workflow against the
diagnostics branch instead:

```sh
gh workflow run preview.yml --ref <diagnostics-branch> \
  -f action=deploy -f target=branch -f preview_name=up-repro
```

Wait for the preview deployment to succeed. Dispatch the repro at the same
branch SHA, before pushing any changes to the diagnostics branch. The workflow
uses the existing CI Cloudflare credential and derives a cookie secret scoped to
this dedicated preview and commit. No local credentials are needed.

```sh
gh workflow run preview.yml --ref <diagnostics-branch> \
  -f action=repro-unified-permissions -f target=branch -f preview_name=up-repro \
  -f repro_scale=0.01
```

Use the small scale for a wiring check, then rerun without `repro_scale` for a
fresh full-sized fixture (400 packages and cron enablements, 2,000 jobs, and
2,000 credentials, memories, and files each). The script refuses any other
worker name or deployed SHA in CI. The job log and step summary show elapsed
time and the server error separately for dry run and the first apply page. If
both fail, focus on inventory or plan compilation; if only apply fails, focus on
staging or grant writes. Correlate with Workers outcomes and the stable Sentry
title `Unified permissions maintenance failed`. A preview failure demonstrates
that failure under the reproduced workload, not necessarily the original
exception.

The jobs inventory uses the JOBS_DB owner key (`jobs.user_id`), including legacy
personal-owner IDs. Package bindings and profile provenance don't change that
key; the recorded person, not the profile, receives any creator grant.

Re-running doesn't re-create revoked backfill grants or repeat audit events. A
completed org no longer receives migration grants; the creator-grant path covers
new resources. The legacy floor applies only to orgs and resources that existed
at the global cutover and to people who were Owners or Admins at that cutover
and remain privileged. A later promotion does not create resource access. Within
a legacy org the verifier still compares explicit permissions on new resources
in both directions. The live grant indexes are scoped by org, so a shared
execution context can have independent grants in its owning org and its attached
orgs. Operator access to that context and its machine capabilities is
compiler-derived in both sides of the comparison, not persisted by the backfill.
The backfill never grants machine capability Use, context Execute, or context
Command to a person just because of their role.

## Cutover checklist

1. Run the dry run against the target environment and review the proposed grants
   and orgs covered. The dry run doesn't write grants or snapshots.
2. Apply APP_DB migrations before the application Worker serves the new code.
   Run apply against the uploaded production version before promotion when a
   Version URL exists, or immediately after deployment otherwise.
3. Require no unexpected parity changes in either direction and no lost
   enablement eligibility. If verification fails, stop promotion on a split
   deploy. On an already-serving deploy, investigate the reported org, user,
   resource, and permission before treating cutover as complete. Resume an
   interrupted apply with its cursor; don't delete grants or completion markers
   or change member roles to make a report pass.
4. In preview, confirm that an Admin without a grant can't manage a private
   package. In **Collaborators**, check that Owners and Admins without a direct
   grant are selectable and appear in the list after a grant. Verify that a
   previously eligible enablement still runs under its recorded enabler.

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
