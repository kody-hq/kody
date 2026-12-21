# Secrets and host approval

For new code,
[declare, map, and approve a credential](../guides/credentials.md). Use this
reference for storage scopes, API fields, sealed signing, and legacy
compatibility.

## Secrets

Search for a saved credential first. For a value the user must enter, send the
[prefilled setup link](../guides/account-secret-setup.md); use
[OAuth](../guides/oauth.md) for provider logins. Do not take values in chat.

`kody.secretList({})` returns metadata, not plaintext. Expired entries report
`ttl_ms: 0` and cannot be used. Search does not rank package-scoped entries.
Storage `scope` is `user`, `package`, or `session`;
[credential scope](../guides/credentials.md#scope-in-code) is `org` or
`personal`.

From execute or the API, write package config with
`kody.secretSet({ name, value, scope: 'package', package_id })`. Hosted package
runs default to their own package. See the
[authorization check](../../packages/worker/src/mcp/capabilities/secrets/authorize-secret.ts)
and
[same-org target resolver](../../packages/worker/src/mcp/capabilities/secrets/package-scoped-secret-write.ts).
`packageGet` includes metadata. Package mounts authorize by the module's stamp,
not the importing package or its input ID
([mount rules](../guides/credential-migration.md#secret-mounts-for-bundled-dependents)).

`secretSet` stores values already in trusted execution. `expires_at` accepts UTC
ISO or a date at midnight UTC; omit to preserve, `null` to clear.
Description/expiry-only edits can omit `value`. A package cannot change user Key
expiry. The setup form takes `expiresAt`.

For token endpoint handles use `sealed_token` from the same ad hoc run, not
`value`. Expired handles, signed JWTs, or handles from another run fail. Save
hosts are limited to the endpoint, minting credential's approved hosts, and JWT
audience; placement is header/body. Overwrites preserve tighter restrictions.
Packages should use a [Login credential](../guides/credentials.md#login) for
refresh exchanges.

### Opt-in credential fields

Use `secretSet` from execute or API to save an opt-in `url`, `login`, or
`signing` value with its `kind`, `hosts`, and optional `login_exchange`
together. A Key (`secret`) uses host approval instead of `hosts`. Rotating an
opt-in value checks stored hosts; changing kind back to `secret` clears them.
See [creating credentials](../guides/credentials.md#creating-credentials) and
[host and placement approval](../guides/credentials.md#host-approval) for exact
constraints. Changing provider or narrowing placement does not require a new
value; changing inject or widening placement requires the credential page or MCP
`api` `credentialUpdate`. Write is required and changes are audited.

### Who can add team credentials

In a team org, Members can add secrets, OAuth connections, and MCP servers by
default, and get full access to what they add. An Owner turns this off with
**Members can create credentials** in organization settings (or grants
`secret:create` / `integration:create` to specific people or teams on the Grants
page instead). Changing or deleting an existing credential still needs Write on
it. See [Organizations](../guides/organizations.md#member-permissions).

### Personal credentials in a team org

See [personal credentials](../guides/credentials.md#personal-credentials) for
`credentialOrgGrant`, `credentialOrgRevoke`, and `credentialOrgGrantList`.
Personal connections made through a team's OAuth app are pinned to that org; see
[org OAuth](https://kody.codes/docs/oauth#connect-your-own-account-through-an-org-s-app).

A connection lets your agent and installed code act as you. Scope it and revoke
unused access. See the [Terms](/terms).

## Requests with credentials

Use
[scoped credential clients](https://kody.codes/docs/credentials#scoped-clients-credential-key)
for new code. Existing placeholders follow
[legacy substitution](#legacy-placeholders).

## Legacy placeholders

See [migration](../guides/credential-migration.md#migrating-from-placeholders).
Runtime and publish warn on legacy use. The mapped ID wins; name lookup only
applies without a mapping.

### Mentioning placeholders without resolving them

Without `x-kody-secret-resolution`, scoped fetch defaults to `on` and scans the
serialized headers, URL, and body for placeholders, including tokens assembled
by concatenation. An unknown name in a header or URL throws an error such as
`Secret "foo" was not found.` Over HTTPS, body references without a matching
credential are sent as written. Where declarations are enforced, undeclared body
references are also sent as written. The streaming scanner can refuse a
reference with a literal or percent-encoded opener if it exceeds the 4096-byte
inspection window or is still unclosed at the end of the body. JSON-escaped
openers do not trigger those checks. JSON-escaped closing braces do not close a
literal opener for these checks, so mixed encodings can still be refused.

For example, if a vault provider binding, backing package, or door secret is
[missing](../../packages/worker/src/secrets/secret-providers/service.ts), the
[gateway](../../packages/worker/src/secrets/legacy-placeholder-gateway.ts) can
leave a body-only reference unfilled rather than failing the request.

Over plain HTTP, the gateway refuses references in scanned URLs and headers, and
body references it would otherwise try to resolve: literal references and
percent-encoded references in URL-encoded forms. Subject to the streaming checks
above, JSON-escaped body references and percent-encoded references outside
URL-encoded forms are forwarded as written without resolving a credential. A
saved secret fills only where its placement allows; other placements are
refused. New secrets allow only headers by default.

- Write `<name>` for inert documentation.
- When sending user-authored text in the URL or body, set
  `x-kody-secret-resolution: headers-only` to scan only headers, or `off` to
  skip scanning entirely. The gateway strips this header; URL and body data
  cannot set it. A later secret-aware request can still fill the token.

## Signing JWTs with saved secrets

`kody.secretJwtSign(...)` returns `{ jwt_handle, jwt, algorithm }`. Use
`jwt_handle` with [scoped fetch](../guides/credentials.md#signing) to place the
JWT without scanning for placeholders. Existing callers can use the sealed `jwt`
placeholder in a fetch header or body, never in the URL. Both forms bind to the
registrable domain of HTTPS `aud` or `send_to_host` and expire at `exp` (maximum
one hour). Pass `send_to_host` if `aud` is not an HTTPS URL. If neither
specifies a destination, Kody infers the host only when the caller's historical
fills went to one registrable domain and returns a `warning` asking for an
explicit host. Otherwise, Kody refuses the call. Sealed JWTs cannot fill on
arbitrary hosts.

A token endpoint's `access_token`, `refresh_token`, and `id_token` are sealed
too. They fill on the endpoint's registrable domain and exact hosts approved on
minting secrets (including a signing Key). JWT access tokens also fill on their
exact HTTPS audience host. A refusal names the minting secrets, their hosts, and
the missing host's approval link.

Supply claims and header plus `private_key_secret_name` (name or legacy
`packageSecrets.get` ref). For service-account JSON use
`private_key_json_field: "private_key"`. PEM: PKCS#8, PKCS#1 RSA, or SEC1 EC;
EdDSA needs Ed25519 PKCS#8. The validation error names an unsupported PEM label
and accepted formats. Algorithms: `RS256` (default), `RS384`, `RS512`,
`PS256`/`PS384`/`PS512`, `ES256`/`ES384`/`ES512`, `EdDSA`, and
`HS256`/`HS384`/`HS512`. HMAC `key_encoding` is `base64` (default), `utf8`, or
`base64url`; minimum decoded sizes are 32/48/64 bytes respectively.

Use [`credential().sign`](../guides/credentials.md#signing) for standalone HMAC,
HTTP signatures, or opt-in raw RSA.

## Host approval

See [host approval](../guides/credentials.md#host-approval) for scoped review
links from fetch errors, `secretSet`, and `secretList`.

## Package approval

Use the [package approval procedure](../guides/credentials.md#package-approval)
for stamps, allowlists, adoption, and bulk approval.

## Package config vs package storage

Package-scoped secrets are **package config**: they are keyed by the saved
package id. They hold credentials, not application records.

Durable package data - rows, documents, checkpoints - lives in the package
storage bucket via `packageStorage()`. See
[Package state model](./packages.md#package-state-model).

## Named state

Durable facts and preferences belong in memories. Package runtime state and
knobs belong in `packageStorage()`. Versioned config belongs in a repo.
Credentials belong in secrets. OAuth client ids belong in integrations. OAuth
access and refresh tokens, and a user-registered app's client secret, live on
the integration - they do not appear in the Secrets list. PATs, API keys, and
provider-issued webhook HMAC secrets live in the secret store. GitHub-style
package-owned HMAC lives on the webhook URL record, not in the Secrets list.
