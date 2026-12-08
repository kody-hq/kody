---
id: secret_backed_integration
title: Secret-backed integrations
summary:
  Default non-OAuth recipe for secret-backed integrations: research auth,
  collect secrets through /connect/secret-set, run a smoke test, build the
  downstream package, then surface package secret approval links (prefer
  bulk) before calling the work complete.
category: platform
audience: agents
---

# Secret-backed integrations

For a provider API key or PAT, save it through the
[Key setup form](./account-secret-setup.md), make one read-only request, then
build the package. Start with
[Integration bootstrap](./integration-bootstrap.md) if you have not verified the
provider's auth contract.

## Default recipe

1. Check official provider docs for auth, API hosts, and any separate readable
   fields. Search for a helper package; verify setup URLs against the provider's
   official domain.
2. Search for saved credentials. Read exact names and IDs with `credentialList`.
   For missing values, send the
   [prefilled setup link](./account-secret-setup.md) and wait for confirmation.
3. Test a cheap read-only endpoint with the same credential placement the
   package will use. In ad hoc code use the provider slug. If blocked, send the
   host approval link and wait before retrying.
4. Build a plain export by default. Follow [Credentials](./credentials.md) for
   declaration, mapping, and approvals. An ad hoc test does not prove a saved
   package has access; verify the published export after necessary
   [package approval](./credentials.md#package-approval).

## Secret names and readable config

Name values by purpose, such as `providerApiKey`. Store readable account IDs,
regions, and defaults in memory, `packageStorage()`, or a repo.

## Using a saved Key with scoped fetch

Use the [scoped Key client](./credentials.md#key). Choose
[Login](./credentials.md#login) for a token exchange or an
[approved request profile](./credentials.md#approve-an-exact-request) for two
protected Basic auth fields or protected JSON data.

## When `/connect/secret-set` is enough

A static token with an approved destination and scoped fetch needs only the
setup form and a smoke test.

## When to avoid package apps

Use a package app only when the provider setup requires browser-side OAuth,
hosted callbacks, a setup wizard, a transformation the Key form cannot
represent, or interactive use. Keep setup UI focused; wait for the provider
smoke test before building the dependent workflow.
