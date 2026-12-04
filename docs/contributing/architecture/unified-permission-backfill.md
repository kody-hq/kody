# Unified resource permissions: backfill cutover

The Worker writes one page of tagged grants at a time. APP_DB migrations create
the schema and per-org completion markers, but don't write grants. The
production split origin deploy runs apply and parity on the uploaded version
before promoting it. The deploy job fails if the version preview is unavailable
or parity reports unexpected differences. Preview and classic production deploys
run apply and parity after deploy; Admins may briefly lose access until their
grants are written. Owners retain implicit authorization.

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

The jobs inventory uses the JOBS_DB owner key (`jobs.user_id`), including legacy
personal-owner IDs. Package bindings and profile provenance don't change that
key; the recorded person, not the profile, receives any creator grant.

Re-running doesn't re-create revoked backfill grants or repeat audit events. A
completed org no longer receives migration grants; the creator-grant path covers
new resources.

## Cutover checklist

1. Run the dry run against the target environment and review the proposed grants
   and orgs covered. The dry run doesn't write grants or snapshots.
2. Apply APP_DB migrations before the application Worker serves the new code.
   Run apply against the uploaded production version before promotion, or
   immediately after deployment on preview and classic production.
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
delta. The following are the org-wide checks on the integration base; confirm
which calls remain org-wide after the domain changes land.

| Atom and operation                                                                                                                                                                | Admin behavior without the former floor                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Package writes and publishes with unmappable credentials                                                                                                                          | No automatic bypass. Explicit package exceptions still follow the package policy.                                                                                                                                                       |
| `job:execute`, workflow cancellation; `job:write`, run updates and bulk triage                                                                                                    | Authorize against the run's concrete job or package where the domain provides a target. Concrete grants do not authorize an unscoped operation.                                                                                         |
| `job:read`, org run history, summaries and workflow lists                                                                                                                         | A job grant does not authorize the whole-org view; use a permission-filtered view or retain the existing explicit org-wide read requirement.                                                                                            |
| `email:read`, `email:send`, `email:write`, `email:delete`, inbox-less messages; `email:read`, whole-mailbox delivery events                                                       | Authorize against the owning inbox or sender where resolvable. A genuinely targetless message is Owner-only under the cutover decision. A concrete inbox grant does not authorize an unfiltered mailbox event list.                     |
| `secret:use`, `secret:write`, `secret:delete`, provider configuration, including its list and lock/bind/unbind paths                                                              | Grants on individual credentials do not authorize org-wide provider operations. A remaining org-only check no longer passes for an Admin by role.                                                                                       |
| `integration:view` (formerly metadata `integration:read`), `integration:delete`, `integration:write`, `integration:manage_access`, OAuth app configuration and member connections | Grants on individual connections do not authorize org-wide app or connection administration. A remaining org-only check no longer passes for an Admin by role; metadata listing can still use an existing explicit org-wide View grant. |
| `package:read`, `package:write`, org-wide Git and follow paths                                                                                                                    | Exact package grants preserve access where the path resolves a package. They do not replace an explicit grant for an operation across the org.                                                                                          |
