# Unified resource permissions: backfill cutover

Do not deploy the explicit-resource-only compiler until the backfill covers the
authoritative inventory and the parity check succeeds. The preview and
production workflows run APP_DB migrations before deploying the application
Workers. That ordering gates code on rows written by the migration; it does not
make a partial inventory complete.

| Input                                                                                                                            | Authoritative source                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Members, existing grants, packages and apps, org credentials, memories, inboxes, execution contexts and attachments, enablements | APP_DB                                                                                                                                                               |
| Jobs                                                                                                                             | JOBS_DB, through the JOBS service in the application. APP_DB's jobs table was dropped by `0010-drop-jobs-tables.sql`.                                                |
| Files                                                                                                                            | The per-org FileStore Durable Object catalog. APP_DB file quotas and existing grants are not a file inventory.                                                       |
| Historical package and credential creator attribution                                                                            | AUDIT_DB. The creator backfill uses the earliest first-publish or credential-created audit event in the org; APP_DB's audit outbox is a delivery queue, not history. |

An APP_DB migration cannot query JOBS_DB, AUDIT_DB, or FileStore. To keep the
audited grant writes in SQL, the cross-store inputs must be collected before the
migration and staged in APP_DB, with a completion check. Do not infer creators
or a complete list of resources from current grants, pending audit events, or
enabled jobs. Keep active enablements' recorded users, scopes, profiles and
approvals unchanged. Verify coverage at cutover, including resources created by
the old Worker between inventory capture and activation.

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
