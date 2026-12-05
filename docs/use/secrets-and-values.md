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
([mount rules](../guides/credentials.md#secret-mounts-for-bundled-dependents)).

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
[org OAuth](../guides/oauth.md#connect-your-own-account-through-an-org-s-app).

A connection lets your agent and installed code act as you. Scope it and revoke
unused access. See the [Terms](/terms).

## Requests with credentials

Use
[scoped credential clients](../guides/credentials.md#scoped-clients-credential-key)
for new code. Existing placeholders follow
[legacy substitution](#legacy-placeholders).

## Legacy placeholders

Placeholder references are legacy compatibility syntax. They remain supported
during migration, and runtime and publish diagnostics identify each legacy use.
The gateway resolves a compatible mapped ID first; it uses legacy name lookup
only when there is no applicable mapping. New code declares needs and uses
scoped clients; the replacement for each pattern is in
[Migrating from placeholders](../guides/credentials.md#migrating-from-placeholders).
The rules below apply to existing code only.

### Mentioning placeholders without resolving them

`credential(key).fetch` still expands a legacy placeholder in the URL or body
where the Key's placement allows it (headers-only by default; query, path, and
body only after the owner opts in), and only for approved hosts. For a plain
secret-aware `fetch`, the gateway scans the **final serialized URL, headers, and
body**, so a literal placeholder assembled by any means, including string
concatenation, resolves there. Avoid placing resolvable placeholder tokens into
user-visible or third-party-visible content such as issue bodies, comments,
prompts, logs, or returned strings: sent to a host the credential allows, that
text is filled with the secret.

- To **mention** a placeholder in prose, write the name as an angle-bracket
  marker such as `<name>`. Angle brackets are outside the placeholder name
  charset (`[a-zA-Z0-9._-]`), so that form is inert everywhere - it cannot
  resolve in this request or any later one.
- To send a body that **quotes** the syntax (an issue, comment, or chat
  message), set the **`x-kody-secret-resolution: headers-only`** header on that
  **`fetch`**. Header placeholders still resolve; placeholder text in the URL
  and body is sent as written. Without it the gateway fills that text.
- To deliberately send a **resolvable** literal placeholder to a third party
  (for example, config text that Kody itself will resolve later), set the
  **`x-kody-secret-resolution: off`** header on that **`fetch`**. The gateway
  strips the header and skips all placeholder resolution for that one request.
  Only the calling code can set headers, so data flowing through a URL or body
  can never disable resolution. Use this sparingly: the delivered text is still
  one resolution step away from the real secret if it later flows back through a
  secret-aware **`fetch`**.

## Signing JWTs with saved secrets

Use **`kody.secretJwtSign(...)`** when a workflow needs a JWT signed by a key
stored in a saved secret. The primitive returns **`{ jwt, algorithm }`**:
**`result.jwt`** is a sealed handle for the compact JWT, and
**`result.algorithm`** is the signing algorithm. It never returns key material
or the signed JWT. Put **`result.jwt`** in a fetch header or body (for example
`Authorization: Bearer ${jwt}`) and Kody fills the JWT on egress. The handle
fills on the registrable domain of an https **`aud`** claim or of
**`send_to_host`** (pass it when `aud` is not a URL), never in a URL query or
path, and expires with the JWT's `exp` (at most one hour). Without either, a
call is refused with an error asking for **`send_to_host`**, unless the same org
and package made such a call before 2026-11-10 (America/Denver): those keep an
any-host handle with a deprecation **`warning`** until 2026-12-02. From then,
Kody fills in `send_to_host` when every earlier any-host handle from that org
and package went to one registrable domain (the result's **`warning`** names the
host) and refuses the call otherwise. A token endpoint's `access_token`,
`refresh_token`, and `id_token` come back sealed the same way. They fill on the
token URL's registrable domain and the exact hosts approved on the stored
secrets that minted them, including the key behind a `secretJwtSign` JWT sent to
the token endpoint. A Google service-account token from
`oauth2.googleapis.com/token` fills on `run.googleapis.com` when the
service-account key approves `run.googleapis.com`. An `access_token` JWT also
fills on the exact host of its https **`aud`** (for example
`https://management.azure.com` from `login.microsoftonline.com`), so the client
secret stays approved for the token host only. A refused fill names the secrets
that minted the token, the hosts they approve, and the approval link for the
missing host.

The caller supplies the JWT header and claims, then performs any provider-
specific token exchange with ordinary **`fetch`**. Pass the saved secret as
**`private_key_secret_name`** - a saved secret name **or** a legacy opaque ref
from `packageSecrets.get` (a PEM private key for asymmetric algorithms: PKCS#8
`BEGIN PRIVATE KEY`, PKCS#1 `BEGIN RSA PRIVATE KEY`, or SEC1
`BEGIN EC PRIVATE KEY`; HMAC key material for HS*). For service-account JSON
secrets, pass **`private_key_json_field: "private_key"`** to sign with that
field. Supported algorithms:

- **HMAC:** `HS256`, `HS384`, `HS512` - **`key_encoding`** is **`base64`**
  (default, DoorDash Drive `signing_secret`), **`utf8`**, or **`base64url`**.
  After decoding, the key must be at least 32, 48, or 64 bytes (JWA)
- **RSA PKCS#1:** `RS256` (default), `RS384`, `RS512`
- **RSA-PSS:** `PS256`, `PS384`, `PS512`
- **ECDSA:** `ES256`, `ES384`, `ES512`
- **EdDSA:** Ed25519 PKCS#8 keys (Cursor Origin app JWTs)

A key Kody cannot use (an encrypted, OpenSSH, or public-key PEM, or one that
does not fit the algorithm) fails with a message naming the PEM label it found
and the formats Kody accepts.

HMAC-signed JWTs (`HS256`, `HS384`, `HS512`) use this primitive. Standalone HMAC
signatures, RSA HTTP request signatures (`http-signature`), and owner-opt-in raw
RSA (`rsa-sha256`) use `credential().sign`, not this primitive. See
[Credentials - Signing](../guides/credentials.md#signing).

## Host approval

Use the approval URL from the error. See
[host approval](../guides/credentials.md#host-approval) for the link format and
host rules.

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
