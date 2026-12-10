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

Open a
[scoped client](https://kody.codes/docs/credentials#scoped-clients-credential-key).
SDKs with custom fetch accept `fetch: client.fetch`. Use
[`secretJwtSign`](../use/secrets-and-values.md#signing-jwts-with-saved-secrets)
for a sealed JWT handle, or [Signing](./credentials.md#signing) for a signature.

Token endpoint handles last up to one hour in their minting run. Save a
long-lived token with `secretSet({ name, scope: 'user', sealed_token })`; see
[storage and host restrictions](../use/secrets-and-values.md#secrets).

## Two approvals, both yours

Review [host approval](./credentials.md#host-approval) for where a Key may go
and [package approval](./credentials.md#package-approval) for which packages may
use or mutate it. These are separate: a package allowed to use a Key still needs
approved hosts.

If a `credential(key).fetch` denial includes a host-approval URL, share it with
the owner unchanged. If the error has no URL, call `secretList` with
`requested_hosts: ['api.example.com']` (using the denied hostname) and share the
matching Key's `host_approval_url`. You can also pass `requested_hosts` to
`secretSet` while saving the Key to get a link before fetching. This input is
only for the link; it does not change the allowlist. If Kody has no hosts to put
in the link, it returns a `host_approval_hint`. If the result has no
`host_approval_url`, follow the returned `host_approval_hint`, including for URL
credentials, which return a hint even when you pass `requested_hosts`.

An unscoped link targets a user-owned Key. Package-owned Keys need
`scope=package&packageId=<owning-package-id>`; session-owned Keys need
`scope=session&sessionId=<owning-session-id>`. Use the returned URL rather than
building one yourself.

## Scopes

User Keys belong to the current org. Package Keys belong to a package and use
its runtime context; see [package config](../use/secrets-and-values.md#secrets).
Neither scope means another caller can read the value. On a
[granted run](/docs/package-sharing#secrets-and-integrations-on-a-granted-run),
the owning org's approval rules still apply. OAuth tokens stay on the
integration and refresh inside scoped fetch.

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
