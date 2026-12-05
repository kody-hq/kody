# Secrets and host approval

## Secrets

Credential setup uses **saved secrets**, **`/connect/oauth`** for OAuth,
**`/connect/secret-set`** for API keys and PATs, or execution-time persistence
when a token already exists inside trusted code.

When the user has to type the value, send a prefilled `/connect/secret-set` link
instead of asking for the value in chat or calling `secretSet`, which needs the
value itself. Search finds the URL shape and params as `guide:connect_secret`
([Ask the user to save a secret](../guides/account-secret-setup.md)).

Use **search** first to discover saved secret references or integrations before
switching to **execute**.

During **execute**, **`await kody.secretList({})`** (or a narrowed **`scope`**
such as **`package`**) returns **metadata only**: names, descriptions, allowed
hosts, **`package_id`** for package-scoped secrets, **`expires_at`**, and
remaining **`ttl_ms`** — not plaintext values. Explicit listing includes
caller-owned package-scoped metadata even without a package runtime; using a
package secret still requires package context. **search** does not return or
rank package-scoped secret references. Expired secrets stay in the list with
**`ttl_ms: 0`**. Credential clients and **`resolve`** treat them as missing so
Kody stops sending the value.

The `scope` in `secretList` and `secretSet` is a storage scope (`user`,
`package`, or `session`). It is not the `org` / `personal` scope that
`credentialList` and `credential(key).scope` report: a `user` or `package` Key
in the run's org reads `org` there. See
[Scope in code](../guides/credentials.md#scope-in-code).

Package-scoped secrets belong to one saved package. To create or update one from
**execute**, the Open API, or `kody execute --local`, pass the package:
`await kody.secretSet({ name, value, scope: 'package', package_id })`, where
`package_id` is a saved package of the run's org (from `packageList` or
`search`). This targets package storage, not an org Key.
[`secretSet` authorization](../../packages/worker/src/mcp/capabilities/secrets/authorize-secret.ts)
requires org-level `secret:create` to create the secret or `secret:write` on the
existing secret to update it. The
[target resolver](../../packages/worker/src/mcp/capabilities/secrets/package-scoped-secret-write.ts)
rejects package IDs from another org and restricts hosted package code to its
own package. In a hosted package run, omitting `package_id` uses the package
already attached to the request.

**`packageGet`** includes their metadata as an FYI when you are inspecting that
package. User-scoped secrets follow the bundler stamp: code that originates from
package A authorizes as A, including when B statically imports A's export. B's
own code still cannot read a secret locked only to A — including by passing A's
id to `kody.packageSecretGet` / `Has`. Only A's stamped `packageSecrets` binding
carries that authority. Access rules are covered in
[Package approval](#package-approval).

Declare a need in `kody.credentials` and map it to a credential ID. Use
`(await credential('need-key')).fetch(url, init)` so Kody places the value at
the network boundary. Existing mounts still work during migration and return an
opaque reference, not a value. Keep the mount until all callers use its
replacement.

**`kody.secretSet(...)`** persists a value that is already available inside
execution (for example an API key the package just minted). It does not return
secret values. Do not use it for OAuth access or refresh tokens —
`/connect/oauth` and **`createAuthenticatedFetch`** /
**`integrationTokenRefresh`** persist those on the connection. Optional
**`expires_at`** is a UTC ISO timestamp (or `YYYY-MM-DD` at midnight UTC). Omit
it to leave an existing expiry unchanged; pass `null` to clear. Updates that
only change description or expiry may omit **`value`**. Package runtimes cannot
change expiry on a user secret.

Pass **`sealed_token`** instead of **`value`** to save a sealed token from the
same run — an `access_token`, `refresh_token`, or `id_token` the gateway
returned after filling a credential. Kody opens it and stores the real token as
a Key. That Key fills only on the token endpoint's host, the exact hosts
approved on the credentials that minted it, and its JWT audience host, in a
header or the body (never the URL). Saving over an existing Key keeps its
narrower hosts and placement. `secretSet` refuses a sealed token passed as
**`value`**, one from another run, an expired one, and a signed JWT. Saving
works from ad hoc execute (hosted, `--local`, or Open API with a run), not from
package code; a package that holds a refresh token uses a
[login credential](../guides/credentials.md#login). See
[Secrets](../guides/secrets.md).

### Opt-in credential fields

A saved secret is a **Key** by default. Keys are sent through
`credential(key).fetch` and use host approval as described here. A user-scope
**`secretSet`** from execute or the API (not from a package runtime) can also
set fields for the opt-in credential types (ADR 0068):

- **`kind`**: `secret` (a Key, the default), `url` (a whole webhook URL),
  `login` (a JSON object of login fields), or `signing` (a signing key). The
  opt-in kinds are never placed by a legacy placeholder; a package reaches them
  only through a scoped credential client.
- **`hosts`**: where an opt-in kind may be sent, as bare exact hosts or one
  wildcard level under a registrable domain (`*.example.com`, not
  `*.github.io`); a scheme, port, or path is refused. Required for `url`,
  `login`, and `signing`; a `url` value's own host must be one of them. Keys
  refuse `hosts` and keep using host approval.
- **`login_exchange`**: for `login`, how the fields become a session token. Its
  url must be on one of the hosts and carry no username or password.
- **`provider`** and **`inject`**: which package credential needs the credential
  can satisfy (for example `github`), and how a scoped client places it (a
  header with a `{value}` format, basic auth, or a query parameter; a `login`
  session token uses a header or query parameter). The default placement is
  `Authorization: Bearer {value}`. Placeholders ignore both.

`kind`, `hosts`, and `login_exchange` are set only together with a value:
whoever supplies the value decides where it may go. A new value for an existing
opt-in credential is checked against its stored hosts. Setting `kind: "secret"`
turns an opt-in credential back into a Key and clears its hosts. The value and
these fields are saved together or not at all. **`provider`** and **`inject`**
can change without a value (in a call of their own; the secret's value and
`updated_at` stay as they are), and **`credentialUpdate`** sets them by
credential id on secrets, OAuth connections, and MCP servers (OAuth connections
and MCP servers always use `Authorization: Bearer`, so only their provider
changes). Every change needs Write on the credential and is audited. Change
inject or widen placement on the credential detail page or with MCP `api`
`credentialUpdate`. `execute` (hosted or `--local`), package, and app code
cannot widen placement or change inject; those calls are refused with a link to
the credential's page. Narrowing placement and provider changes work everywhere.

Each Key also stores a **fill placement** (headers, optionally named; query;
path; and/or body). New Keys default to headers-only. Query, path, and body also
need the owner's opt-in on the credential page, which warns that the host may
store a value sent there. A refused query, path, or body fill can include a
placement approval link for an org Key or a package's own Key. See
[Requests with credentials](../guides/credentials.md#requests-with-credentials)
for approval links and the agent capability.

### Who can add team credentials

In a team org, Members can add secrets, OAuth connections, and MCP servers by
default, and get full access to what they add. An Owner turns this off with
**Members can create credentials** in organization settings (or grants
`secret:create` / `integration:create` to specific people or teams on the Grants
page instead). Changing or deleting an existing credential still needs Write on
it. See [Organizations](../guides/organizations.md#member-permissions).

In an activated organization, the Owner and Admin roles do not grant See, Use,
or Reveal on a credential. Owners and Admins can use the Access page to find the
name and type of an organization-owned credential and grant specific
permissions, including to themselves. The inventory does not show values or
grant permission to use them. Reveal is required for local reads.

### Personal credentials in a team org

A secret, OAuth connection, or MCP server in your personal org is a personal
credential. Grant it to a team org you belong to with **`credentialOrgGrant`**
(`credential_id`, and `org` as a slug; `org` defaults to the org the request is
bound to). It then works in that org only in your own runs: through scoped
`credential(key)` clients (see [Packages](./packages.md)), and through legacy
name references during migration. An org credential with the same name wins
first. Nobody else in that org can use it, Owners and Automation included.
**`credentialOrgRevoke`** removes one org's grant at once, and
**`credentialOrgGrantList`** lists your grants, with `active: false` when one
stops working (an expired value, a disconnected OAuth connection, a disabled MCP
server, or you left the org). Leaving an org deletes your grants there. Granting
and revoking need a live person (not a job, webhook, or package code) and Write
on the credential; grants and revokes are audited in your personal org.
Credentials stay in the org that created them. See
[Personal credentials](../guides/credentials.md#personal-credentials).

An OAuth connection you make through a team org's own OAuth app (**Connect your
own account** on the org app's page) is a personal connection pinned to that
org. It is granted to that org when you connect, `credentialOrgGrant` refuses
any other org, and it never works in your personal org. Only you can see its
details or disconnect it from the org app page. Org Owners and Admins only see a
count on the Members page. Leaving the org detaches the connection and revokes
its work tokens without deleting its row from your private vault.

The account create/edit form has the same optional expiry field. Agents
prefilling **`/connect/secret-set`** can set **`expiresAt`** as a query
parameter so the human pastes the token without typing the date. See
[Ask the user to save a secret](../guides/account-secret-setup.md).

A connection authorizes _your_ agent — and any code you run or install — to act
as you on that provider. Kody does not control or supervise what your agent does
with the access you grant; scope connections deliberately and revoke unused
ones. See the [Terms](/terms).

## Requests with credentials

Use the need's scoped `fetch` client for HTTP requests. Kody enforces the Key's
approved hosts and placement, always sends credentials over HTTPS, and redacts
direct echoes before your code reads the response. For a webhook URL that is
itself a secret, use a URL credential. For a token exchange, choose a Login
credential. See [Credentials](../guides/credentials.md) for setup and examples.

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
  charset (`[a-zA-Z0-9._-]`), so that form is inert everywhere — it cannot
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
**`private_key_secret_name`** — a saved secret name **or** a legacy opaque ref
from `packageSecrets.get` (a PEM private key for asymmetric algorithms: PKCS#8
`BEGIN PRIVATE KEY`, PKCS#1 `BEGIN RSA PRIVATE KEY`, or SEC1
`BEGIN EC PRIVATE KEY`; HMAC key material for HS*). For service-account JSON
secrets, pass **`private_key_json_field: "private_key"`** to sign with that
field. Supported algorithms:

- **HMAC:** `HS256`, `HS384`, `HS512` — **`key_encoding`** is **`base64`**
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
[Credentials — Signing](../guides/credentials.md#signing).

## Host approval

If a request fails because a host is not approved for that secret, use the
approval path the error provides. Host approval lives on the dedicated
**`/@<org-slug>/-/connect/secrets`** page — the same kind of focused page as
**`/connect/oauth`**. A link looks like
`/@acme/-/connect/secrets?name=cloudflareToken&hosts=api.cloudflare.com`. The
org slug in the path selects the credential workspace. When several hosts (or
several secrets) need approval together, Kody can send one link with
comma-separated **`names`** and **`hosts`**. That page lists every valid host
and approves them in one click. Values that are not hostname-shaped (a truncated
token such as `api.ope`, a path such as `api.openai.com/v1`, empty or
whitespace) are shown as invalid and are not written to the allowlist — copy the
link again if a client wrapped it.

Saving a secret does not by itself approve new hosts. Self-authored and adopted
packages do not skip this gate: an empty host allowlist blocks secret-bearing
fetch even when package read/use is automatic.

## Package approval

User-scoped secrets are available automatically for **reading and using**
(mounts, fetch placeholders, named capability lookups including `secretList`) to
packages the user authored themselves and adopted community forks, as long as
the secret's `allowed_packages` list is empty. A non-empty list is enforced for
every package: a package that is not on it is denied, including packages you
authored or adopted, and the error names the credential and the package with an
approval link. Only the account owner can adopt, on the package settings page
after a real source review; `communityForkAdopt` returns that link and agents
cannot adopt. Unadopted community-forked packages need explicit **package**
approval (`allowed_packages`) before those read/use paths. Approval is checked
against the **stamped** package — the module that originated the call — not the
importing run. Dependents statically import the owning export; they do not need
their own grant for secrets locked to that owner. Updating, disconnecting, or
deleting a user secret from package code (`secretSet`, `secretDisconnect`,
`secretDelete`) always needs the grant on the stamp package, including for
self-authored and adopted packages. Disconnect clears the value but keeps the
row, placement, and grants; Delete removes the credential. Only the account
owner can add a package to that grant on `/@<slug>/-/secrets/user/:name` or
`/@<slug>/-/secrets/approve`.
**`resourceLock({ kind: 'secret', name, package_id })`** returns an approval URL
for the owner to click (one-click Allow, same spirit as
`/@<org-slug>/-/connect/secrets`); it does not change `allowed_packages`. Send
the link and wait. Removing a grant is also website-only. `secretSet` cannot
change `allowed_packages`. Official OAuth token rotation
(`createAuthenticatedFetch` 401 retry via `integrationTokenRefresh`) persists
host-side and does not need that write grant.

Publish and save warn when a package fills a user credential whose
`allowed_packages` list is non-empty and does not include that package, because
that use is denied at runtime; publishing and saving still succeed. Approve the
package on the secret's page (or via the approval link in the warning), or move
the credential use into a package that is already on the list.

**Host approval is separate and is never automatic**, including for
self-authored and adopted packages. An empty host allowlist blocks every
credential fetch even when package read/use is automatic. Saving a secret or
succeeding in an ad hoc execute smoke test does not approve a host or grant
package write access.

When several secrets need the same package approved, Kody can provide a bulk
approval URL shaped like
`/@<slug>/-/secrets/approve?package_id=...&names=secretA,secretB`. That page
lists every pending secret and approves them in one click. A single-secret link
grants one package on one secret. For community forks, reviewing the source and
sending the owner the `communityForkAdopt` adoption link is an alternative to
sending those approval links only when the secret's `allowed_packages` list is
empty; a non-empty list still needs the fork approved on it. Agents and package
runtimes cannot adopt.

## Package config vs package storage

Package-scoped secrets are **package config**: they are keyed by the saved
package id. They hold credentials, not application records.

Durable package data — rows, documents, checkpoints — lives in the package
storage bucket via `packageStorage()`. See
[Package state model](./packages.md#package-state-model).

## Named state

Durable facts and preferences belong in memories. Package runtime state and
knobs belong in `packageStorage()`. Versioned config belongs in a repo.
Credentials belong in secrets. OAuth client ids belong in integrations. OAuth
access and refresh tokens, and a user-registered app's client secret, live on
the integration — they do not appear in the Secrets list. PATs, API keys, and
provider-issued webhook HMAC secrets live in the secret store. GitHub-style
package-owned HMAC lives on the webhook URL record, not in the Secrets list.
