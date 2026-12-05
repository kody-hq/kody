---
id: secrets
title: Secrets
summary:
  How agents use stored API keys, tokens, and private keys through declared
  needs and `credential(key)`: what the API returns, what echo redaction masks,
  and how host approval, package approval, and expiry work. The Credentials
  guide covers all credential kinds.
category: platform
---

# Secrets

Save a Key for an API token or webhook signing secret, and give your agent the
name, not the value. See [Credentials](./credentials.md) to declare a need, map
its ID, and use a scoped client.

## The rule: there is no `secret_get`

The secrets capabilities are `secretList`, `secretSet`, `secretSetMany`,
`resourceLock`, `secretDisconnect`, `secretDelete`, and `secretJwtSign`. No
capability returns a secret value. `secretList` returns metadata only: names,
descriptions, approved hosts, expiry, remaining time to live, `disconnected`
(value cleared, row kept), and `package_id` for package-scoped secrets.
`secretDisconnect` clears the value but keeps the credential row, placement,
hosts, and grants so reconnect with `secretSet` restores the same record.
`secretDelete` removes the credential and every record of it. Explicit listing
includes caller-owned package-scoped metadata even from execute; using a package
secret still requires package context. Search does not return or rank those
rows. `resourceLock({ kind: 'secret', name, package_id })` returns grant-status
metadata and an `approval_url` for the owner to click; it does not apply the
grant. External vaults use [custom secret providers](./secret-providers.md)
(`secretProvider*` capabilities and vault-backed Keys).

Give the agent the secret's name rather than pasting its value into a prompt.

## How code uses a secret

Use a [scoped client](./credentials.md#scoped-clients-credentialkey). SDKs that
accept a custom fetch can take `fetch: client.fetch`. For JWT signing with a
sealed handle use
[`secretJwtSign`](../use/secrets-and-values.md#signing-jwts-with-saved-secrets);
scoped [Signing](./credentials.md#signing) instead returns the signature.

- **Saving a token from a token exchange**: a token response (`access_token`,
  `refresh_token`, `id_token`) to a request Kody filled a credential into comes
  back as a sealed handle, good only in that run for up to an hour. To keep a
  long-lived one (Plaid's `access_token` from `/item/public_token/exchange`),
  pass it to `secretSet({ name, scope: 'user', sealed_token })` in the same run.
  Kody opens it and saves the real token as a Key, never returned to code. The
  Key goes only to the token endpoint's host, the exact hosts approved on the
  credentials that minted it, and its JWT audience host, in a header or the body
  (never the URL). Saving over an existing Key keeps its narrower hosts and
  placement. `secretSet` refuses a sealed token passed as `value`, one from
  another run, an expired one, and a signed JWT. Saving works from ad hoc
  execute (hosted, `--local`, or Open API with a run), not from package code: a
  package that holds a refresh token uses a
  [login credential](./credentials.md#login) instead.

## Two approvals, both yours

Review [host approval](./credentials.md#host-approval) for where a Key may go
and [package approval](./credentials.md#package-approval) for which packages may
use or mutate it. These are separate: a package allowed to use a Key still needs
approved hosts.

## Scopes

- **User secrets** belong to the org they were saved in (your personal org or a
  team org) and can be approved for any package. `user` is a storage scope, not
  ownership by a person: in that org, `credentialList` and
  `credential(key).scope` report a user secret as `org`. Only a personal
  credential granted to another org reads `personal` there. See
  [Scope in code](./credentials.md#scope-in-code).
- **Package secrets** belong to one saved package. They are package config,
  keyed by the package id, and can be used only with package context.
  `secretList` and `packageGet` expose their metadata with `package_id` even
  outside an active package run. Search does not return or rank those
  references. To create or update one from execute, the Open API, or
  `kody execute --local`, pass `package_id` to `secretSet` (a saved package in
  this org); Kody applies the same permission check as the website. Details:
  [Local CLI execute](./local-execute.md#failure).

A Use collaborator running your package in **your** org uses **your** org's
secrets and integrations under the same host and package allowlists - they still
cannot read secret values. Details:
[Share a package](/docs/package-sharing#secrets-and-integrations-on-a-granted-run).

OAuth access and refresh tokens are different: they live on the integration,
refresh inside `credential(key).fetch` on an OAuth need, and do not appear in
the secrets list. A pasted API key is a secret; a Slack login is an integration.
See [Packages, integrations, and MCP servers](./packages-integrations-mcp.md).

## Expiry

A secret can carry an expiry (`expires_at`). Expired secrets stay listed with
`ttl_ms: 0`, and Kody treats them as missing so it stops sending the value.
Agents prefilling `/connect/secret-set` can set `expiresAt` in the query string
so the person pastes the token without typing a date.

## When a token is coarser than the job

Providers do not always offer the scope you want. Gmail has a send scope and no
drafts-only scope. When the token can do more than the job should, publish the
narrow behavior as a package, lock the package, and lock the integration to it.
After that, `execute` cannot borrow the token and a later publish cannot quietly
add a send path. Push changes to a branch and open a merge request for the owner
to merge on the website. See
[Gmail drafts without send](./locked-gmail-drafts.md) and
[Lock an MCP server to a package](./locked-mcp-server.md) for the same pattern
on connected tool servers.

## Adding a secret

- Pasting a key or PAT: the agent sends you a prefilled `/connect/secret-set`
  link; you paste the value into the page, never into chat. URL shape and
  parameters: [Ask the user to save a secret](./account-secret-setup.md).
- Building an integration around one or more secrets:
  [Secret-backed integrations](./secret-backed-integration.md).
- Using a password-manager item without pasting it into Kody:
  [Custom secret providers](./secret-providers.md).
- A token that already exists inside trusted code (a key the package just
  minted): `secretSet` persists it without returning it.

## Renaming a secret

Edit **Name** on the website or use
[`credentialUpdate`](./credentials.md#renaming-a-credential). ID mappings keep
working; update name-based lookups.

## Where to go next

- [Credentials](./credentials.md) - every credential kind, scoped clients, and
  `kody.credentials` needs.
- [Secrets and host approval](../use/secrets-and-values.md) - the MCP-level
  reference with the exact host, placement, and approval semantics.
- [Custom secret providers](./secret-providers.md) - vault-backed Keys, account
  binding, and package grants. Watch:
  [Kody secret providers: use password manager items without exposing them](https://www.youtube.com/watch?v=ZB9ex2SFVK4).
- [Integration bootstrap](./integration-bootstrap.md) - the sequence before a
  secret-backed package is saved.
