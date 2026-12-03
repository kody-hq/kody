---
id: secrets
title: Secrets
summary:
  How agents use stored API keys, tokens, and private keys through
  `{{secret:name}}` placeholders: what the API returns, what echo redaction
  masks, and how host approval, package approval, and expiry work. The
  Credentials guide covers all credential kinds.
category: platform
---

# Secrets

A secret is a credential stored on your Kody account, such as an API key, token,
or private key. A successful
[`packageSecrets.get` call](../../packages/worker/src/credentials/package-secret-get-never-returns-value.node.test.ts)
returns an opaque `{{secret:…}}` placeholder, not the stored value. Secret-aware
operations such as `fetch`, `secretHeaders`, and `secretJwtSign` resolve the
placeholder.

If a remote service echoes a value the gateway filled,
[echo redaction](../../packages/worker/src/mcp/secrets/echo-redaction.node.test.ts)
can redact strong values inside surrounding text. For short or repetitive values
it redacts only standalone matches; a weak value embedded in longer text or
returned as a JSON number in a full JSON response can remain visible. See
[Requests with credentials](./credentials.md#requests-with-credentials) for the
redaction rules.

Watch:
[Make your agent safe and autonomous](https://www.youtube.com/watch?v=_EJTrJFLa3g)
for the locked Gmail drafts loop, written up in
[Gmail drafts without send](./locked-gmail-drafts.md).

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
(`secretProvider*` capabilities and `{{secret/<provider>:<ref>}}` placeholders).

Give the agent the secret's name rather than pasting its value into a prompt.

## How code uses a secret

Code refers to a secret by name. Kody substitutes the value at the network
boundary, on the final serialized request, and only for hosts you approved.

- **Placeholders in `fetch`** — `{{secret:githubAccessToken}}` in an outbound
  HTTPS `fetch` (a header, the URL path or query, or a text body) resolves when
  the request leaves Kody, if the host is one you approved for that secret. Each
  credential also stores a **fill placement** (headers, query, path, and/or
  body). New credentials default to headers-only. Set placement on create/edit
  (`secretSet` / `credentialUpdate`, the credential detail page, or
  `/connect/secret-set`). The gateway refuses a fill outside the placement, and
  query, URL path, and body also need the owner's opt-in on the credential page.
  A credential that already filled query, path, or body keeps those parts. A
  path fill is one encoded segment: store only the token for webhook URLs, with
  the path prefix literal in code (see
  [Secrets and host approval](../use/secrets-and-values.md#placeholders-in-fetch)).
  On plain `http://` or an unapproved host the request is refused with an error
  naming the secret and host; a placeholder is never sent unfilled. External
  providers use the same boundary; see
  [Custom secret providers](./secret-providers.md). This is not general string
  interpolation; it works only in secret-aware `fetch`.
- **Derived headers** — when an API wants Basic Auth built from two secrets,
  `secretHeaders.basic({ usernameSecret, passwordSecret })` from `kody:runtime`
  produces the header without exposing either half. Each secret argument accepts
  a saved secret name **or** an opaque `{{secret:…}}` ref from
  `packageSecrets.get`.
- **Signed JWTs**: `secretJwtSign` signs a JWT with a stored key and returns a
  sealed handle for the compact token, never the key or the token. Put the
  handle in a fetch header or body and Kody fills the JWT on egress. HMAC
  (`HS256` / `HS384` / `HS512`) reads key material from the saved secret
  (`key_encoding` defaults to `base64`) and rejects keys shorter than 32, 48, or
  64 bytes (JWA). `RS*`, `PS*`, `ES*`, and `EdDSA` use a PEM private key
  (PKCS#8, PKCS#1 RSA, or SEC1 EC). Pass the secret as `private_key_secret_name`
  (a saved secret name **or** the opaque ref from `packageSecrets.get`). When
  `aud` is not an https URL, pass **`send_to_host`** (bare host) so the sealed
  JWT fills on that host's registrable domain. An https `aud` already names the
  fill domain. A token a token endpoint returns for the JWT (Google's
  `oauth2.googleapis.com/token`) fills on the exact hosts approved on the
  signing key; `send_to_host` does not change where that token goes. See
  [Signing JWTs with saved secrets](../use/secrets-and-values.md#signing-jwts-with-saved-secrets).

- **Saving a token from a token exchange**: a token response (`access_token`,
  `refresh_token`, `id_token`) to a request Kody filled a credential into comes
  back sealed (`{{integration-token:kody-sealed.…}}`), good only in that run for
  up to an hour. To keep a long-lived one (Plaid's `access_token` from
  `/item/public_token/exchange`), pass it to
  `secretSet({ name, scope: 'user', sealed_token })` in the same run. Kody opens
  it and saves the real token as a Key, never returned to code. The Key goes
  only to the token endpoint's host, the exact hosts approved on the credentials
  that minted it, and its JWT audience host, in a header or the body (never the
  URL). Saving over an existing Key keeps its narrower hosts and placement.
  `secretSet` refuses a sealed token passed as `value`, one from another run, an
  expired one, and a signed JWT. Saving works from ad hoc execute (hosted,
  `--local`, or Open API with a run), not from package code: a package that
  holds a refresh token uses a [login credential](./credentials.md#login)
  instead.

Placeholders are live tokens. Do not paste one into an issue body, a comment, a
log line, or a returned string — write `{{secret:<name>}}` with angle brackets
when you need to mention the syntax in prose.

## Two approvals, both yours

Saving a secret does not by itself let anything use it.

- **Host approval** decides which destinations a secret may be sent to. A secret
  with an empty host allowlist blocks every placeholder fetch, including from
  packages you wrote yourself. Approve hosts on `/@<org-slug>/-/connect/secrets`
  — one link can cover several secrets and several hosts at once. Hosts that are
  not valid hostname shapes (truncated tokens, paths, empty values) are flagged
  on that page and are not written to the allowlist. Kody never approves a host
  automatically; an ad hoc smoke test that happened to work does not widen the
  allowlist.
- **Package approval** decides which saved packages may read and use a
  user-scoped secret. Approval is checked against the stamped package — the
  module that originated the call — so dependents statically import the owning
  export instead of needing their own grant. Packages you authored and community
  forks you adopted after reviewing the source get read/use automatically while
  the secret's `allowed_packages` list is empty. A non-empty list is enforced
  for every package, including ones you authored or adopted. Unadopted forks
  need an explicit grant. Updating, disconnecting, or deleting a user secret
  from package code always needs the grant. Only the account owner can add a
  package to that grant on `/@<slug>/-/secrets/user/:name` or
  `/@<slug>/-/secrets/approve` — a focused Allow page, the same spirit as host
  approval on `/@<org-slug>/-/connect/secrets`.
  `resourceLock({ kind: 'secret', name, package_id })` returns that approval URL
  for the owner to click; it does not change `allowed_packages`. Send the link
  and wait. Removing a grant is also website-only.

Bulk approval URLs (`/@<slug>/-/secrets/approve?package_id=…&names=a,b`) let you
approve several pending secrets for one package in a click.

Publish and save warn when a package fills a user credential whose
`allowed_packages` list is non-empty and does not include that package, because
that use is denied at runtime. Approve the package or move the use into an
already-allowed package.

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
secrets and integrations under the same host and package allowlists — they still
cannot read secret values. Details:
[Share a package](/docs/package-sharing#secrets-and-integrations-on-a-granted-run).

OAuth access and refresh tokens are different: they live on the integration,
rotate through `createAuthenticatedFetch`, and do not appear in the secrets
list. A pasted API key is a secret; a Slack login is an integration. See
[Packages, integrations, and MCP servers](./packages-integrations-mcp.md).

## Expiry

A secret can carry an expiry (`expires_at`). Expired secrets stay listed with
`ttl_ms: 0`, and placeholders treat them as missing so Kody stops sending the
value. Agents prefilling `/connect/secret-set` can set `expiresAt` in the query
string so the person pastes the token without typing a date.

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

Rename a secret on its page on the website (edit **Name** and save), or rename a
user-scope secret with `credentialUpdate` and a new `name`. The secret keeps its
credential id and value, so grants, package credential mappings, read history,
and audit history stay attached, and the token does not need rotating. The
rename needs Write on the secret, is recorded as `credential.renamed` in the
audit log, and is refused when the name is taken in the same scope or uses
characters a placeholder cannot reference (allowed: letters, numbers, dots,
underscores, hyphens).

```json
{
	"operationId": "credentialUpdate",
	"params": {
		"credential_id": "cred_…",
		"name": "kodyCloudflareWorkersAiToken"
	}
}
```

References by name do not follow the rename, and there is no alias for the old
name: `{{secret:<old name>}}` placeholders, package secret mounts, package and
execute code that looks the secret up by name, and scripts keep resolving the
old name and fail until you update them. The `credentialUpdate` response returns
`rename.known_references` for the settings Kody stores by name (webhook
verification secrets, secret provider door keys). Kody does not index package or
execute source, so search your packages for the old name too. Send `name` on its
own call, not with `provider`, `inject`, or `placement`. OAuth connections and
MCP servers rename the same way; see
[Renaming a credential](./credentials.md#renaming-a-credential).

## Where to go next

- [Credentials](./credentials.md) — every credential kind, scoped clients, and
  `kody.credentials` needs.
- [Secrets and host approval](../use/secrets-and-values.md) — the MCP-level
  reference with the exact placeholder, header, and approval semantics.
- [Custom secret providers](./secret-providers.md) — vault placeholders, account
  binding, and package grants. Watch:
  [Kody secret providers: use password manager items without exposing them](https://www.youtube.com/watch?v=ZB9ex2SFVK4).
- [Integration bootstrap](./integration-bootstrap.md) — the sequence before a
  secret-backed package is saved.
