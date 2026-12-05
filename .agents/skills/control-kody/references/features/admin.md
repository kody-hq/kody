## Billing ownership and seat reporting

Billing controls live on organization pages; user details link to the personal
organization and retain only metadata, including credentials/privacy copy.
Personal-org billing MCP tools forward to `adminOrgPlanSet`,
`adminOrgCreditGrant`, `adminOrgCreditEligibilitySet`, and `adminOrgGet`. Seat
sync emits `billing_seat_quantity_synced`, and admins can query aggregate
history with the read-only `adminOrgSeatQuantityReport` capability.

# Admin

## Seed / reach

Non-admin seed (`jane@example.com` / preview `me@kentcdodds.com`) expects 403.
Local admin: `kody@example.com` / `ilikecode`.

```bash
npm run control-kody -- login
npm run control-kody -- request GET /admin 403
npm run control-kody -- request GET /admin/insights/client-versions 403
npm run control-kody -- request GET /admin/insights/client-versions.json 403
```

## Assert

- `/admin/`, `/admin/$`, `/admin/users`, `/admin/orgs`, `/admin/orgs/$orgSlug`,
  `/admin/feature-flags`, `/admin/starter-templates`,
  `/admin/starter-templates/new`
- `/admin/insights/client-versions` switches between install and distinct-user
  curves for CLI and desktop. `/admin/insights/client-versions.json?days=30` and
  `adminClientVersionReport({ days: 30 })` expose the same admin-only
  aggregates.
- Starter templates list existing `@kody` packages with rank, enabled, and a
  Ready or Failed manifest badge. Add validates `package.json#kody.starter` and
  blocks until every check passes.
- Organization inventory and detail reads include lifecycle state, seats,
  budgets, and wallet history. User detail links memberships to their org view;
  Deleted users remain read-only.
- Prefer local admin + unit/Workers tests; do not use the shared preview seed as
  admin
