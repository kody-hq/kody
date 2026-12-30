---
id: credentials
title: Credentials
summary:
  What a Kody credential is and every kind it comes in (Key, OAuth, MCP server,
  URL, login, signing), how scoped `credential(key)` clients place a value at
  the network boundary, how packages declare needs in `kody.credentials`
  (including publisher and executor credential recipes, using
  `credential.visitor(key)` for visitors), how callers pick between credential
  IDs with call maps, the `credential_ambiguous` / `credential_unbound` errors,
  and webhook verification. Load this when someone asks how credentials work,
  which kind to use, or why a credential did not resolve.
category: platform
---

# Credentials

Choose a credential for the service, declare what the package needs, and map the
need to a saved credential ID. Code requests an operation through
`credential(key)`; Kody fills the credential at the network boundary.

1. [Choose a kind](#the-kinds) and
   [create the credential](#creating-credentials).
2. [Declare the need](https://kody.codes/docs/credentials#declare-needs-in-kody.credentials)
   and [map or substitute a credential](#picking-a-credential).
3. [Review host and package approval](#requests-with-credentials).
4. [Open a scoped client](https://kody.codes/docs/credentials#scoped-clients-credential-key)
   and make a small read-only test request.

> [!WATCH] https://www.youtube.com/watch?v=YlbJd-amFoQ Watch: declare, map, and
> lock credentials

## App credential recipes

Put the JSON snippet inside `kody.credentials` in `package.json`. Import
`{ credential, hasScope }` from `kody:runtime` in your server handler. The
examples use Keys (`kind: "secret"`); set the saved Key's provider to match the
need key or add a matching `provider` to the need.

| I want…                                    | Add to `kody.credentials`                                                         | In the app's request handler                                                                           |
| ------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Public app using my Key**                | `"shared-api": { "kind": "secret", "supplier": "publisher" }`                     | `const api = await credential("shared-api")`                                                           |
| **Public app with optional visitor login** | `"personal-api": { "kind": "secret", "supplier": "executor", "required": false }` | `const api = hasScope(request, "need:personal-api") ? await credential.visitor("personal-api") : null` |
| **Private app using the visitor's Key**    | `"personal-api": { "kind": "secret", "supplier": "executor", "required": true }`  | `const api = await credential.visitor("personal-api")`                                                 |

- **Public, publisher Key:** Map the need to the publisher org's Key ID in the
  package's **Credentials** tab, approve the destination host, and
  [approve internet-visible serving](../contributing/internet-visible-packages.md)
  with access to that credential.
- **Public, optional login:** Use
  [optional Sign in with Kody](./package-apps.md#auth-with-kody-oauth). The
  visitor can pick a Key at consent or skip it. With no scope, show the public
  view; use a separate publisher need if that view needs your Key. A signed-in
  visitor without an app grant is offered consent.
- **Private, visitor Key:** Keep the app private and use
  [required sign-in](./package-apps.md#auth-with-kody-oauth). Give the visitor
  app Use access; they pick their Key at consent before the app runs.

Use the resulting client with `api.fetch(url)` on an approved HTTPS host.

The
[consent picker](../../packages/worker/src/credentials/app-visitor-credentials.ts)
lists usable personal credentials. For visitors who belong to the app's team, it
can also list their own usable connections pinned to that team. The
[credential client](../../packages/worker/src/credentials/credential-client.ts)
rechecks that ownership and pin when the app uses a team credential handle.

**Direct run vs. app:** For the same executor need, a direct package run uses
`credential("personal-api")`. In an app that call fails with
`credential_denied`; use `credential.visitor("personal-api")`. See
[app supplier and consent rules](#choose-who-supplies-a-package-credential).

## The kinds

| Kind       | What it holds                                                | How code uses it                             |
| ---------- | ------------------------------------------------------------ | -------------------------------------------- |
| Key        | An API key, personal access token, or webhook signing secret | `credential(key).fetch`                      |
| OAuth      | A connection you signed in to (GitHub, Google, Slack, …)     | `credential(key).fetch`                      |
| MCP server | A remote MCP server connection                               | `credential(key).callTool`                   |
| URL        | A whole secret URL (a chat webhook, a `/bot<token>` base)    | `credential(key).fetch` with a relative path |
| Login      | Login fields Kody exchanges for a session token              | `credential(key).fetch`                      |
| Signing    | A signing secret or private key                              | `credential(key).sign`                       |

Secrets (the Key kind) and integrations (the OAuth kind) are both credentials.
The kind names in manifests and APIs are `secret`, `oauth`, `mcp`, `url`,
`login`, and `signing`.

Custom secret providers (vaults such as 1Password) are not a credential kind.
Granting Kody access to a vault is a separate trust decision, so they have their
own page; see [Custom secret providers](./secret-providers.md). A saved package
declares a provider it uses with a `kind: "secret-provider"` need (see
[Legacy provider placeholders](./secret-providers.md#legacy-provider-placeholders)).
No saved credential ever fills that need.

Map by stable ID, not the editable name. Automatic matching uses the need's
provider and kind. An
[explicit saved pick](../../packages/worker/src/credentials/credential-need-fit.ts#L56-L107)
may have no provider; if it sets one, it must match the need's provider. The
credential must match a declared kind, or be fetch-capable if the need omits it.
The credential owns the HTTPS hosts and injection settings; changing a manifest
cannot widen them. See [scope in code](#scope-in-code) for the difference
between org ownership and personal grants.

## Requests with credentials

Declare and map the need, then call `credential(key).fetch()`. A Key defaults to
`Authorization: Bearer {value}`. Use a URL credential for a secret URL prefix
and Login for token exchange.

### Host approval

The
[Key client](../../packages/worker/src/credentials/client-resolver.ts#L140-L157)
rejects non-HTTPS requests and requests to hosts outside the Key's allowlist.
The same check rejects requests when the Key's allowlist is empty.

Share the approval URL from a fetch denial unchanged and wait for approval. To
get a link before fetching or when a denial has no link, pass the destination
hostname in `requested_hosts`:

```ts
const { secrets } = await kody.secretList({
	scope: 'package',
	requested_hosts: ['api.example.com'],
})
const approvalUrl = secrets.find(
	(secret) =>
		secret.name === 'exampleKey' && secret.package_id === owningPackageId,
)?.host_approval_url
```

`secretSet` also accepts `requested_hosts` when saving a Key. Pass exact
hostnames, not wildcards, ports, or paths. Kody uses `requested_hosts` to build
the review link, including the owning package or session ID when scoped. It does
not change `allowed_hosts`. If the result has no `host_approval_url`, follow its
`host_approval_hint`. URL credentials return a hint instead of a link even with
`requested_hosts`.

Use **Edit hosts** to update the list separately from the Key value.
[Host review applies additions and removals to the stored lists](../../packages/worker/src/secrets/repo.ts)
and leaves the batch unchanged if any named Key is missing.

For OAuth connections, do not build a `/connect/secrets` link. Send the error's
**Edit hosts** link, or link to
`/@<org-slug>/-/credentials/<credential-id>#edit-hosts` using the exact OAuth
credential ID. Send the link to someone who can edit that connection. For a
member connection through a team app, use the team org and the member's
credential ID, not the shared connection's ID.

OAuth retains the API base and token hosts; built-in apps retain their fixed
hosts. Edits are audited and unavailable to agents.

[Echo redaction](../../packages/worker/src/secrets/echo-redaction.node.test.ts)
masks substrings only for values with at least 12 characters and 5 distinct
characters. Weaker values get standalone matching; embedded text and JSON
numbers can remain visible. Look for `x-kody-secret-redaction-warning` and the
run log.
[Run output redaction](../../packages/worker/src/secrets/execution-secret-redactor.node.test.ts)
also matches standalone weak values in results and logs; errors mask tracked
values even inside longer text.

### Package approval

For a user-scoped Key with an empty `allowed_packages` list, self-authored
packages and adopted forks get automatic read/use. Unadopted forks need approval
or reviewed adoption. With a non-empty list, every package must be listed.
Mutation always needs a grant, even for packages you authored or adopted.
Approval follows the stamped module that made the call, not the importing run.
Host-side official OAuth refresh does not need the mutation grant.

Run
[`resourceLock({ kind: 'secret', name, package_id })`](../../packages/worker/src/mcp/capabilities/secrets/resource-lock.node.test.ts)
to get the approval URL, not to apply the grant. The owner grants or removes
access on the website. `secretSet` cannot alter `allowed_packages`. Use the
returned link or:

- Single:
  `/@<slug>/-/secrets/user/{secretName}?package_id={savedPackageId}&package={kodyId}`
- Bulk:
  `/@<slug>/-/secrets/approve?package_id={savedPackageId}&package={kodyId}&names={secret1},{secret2}`

Check `pending_secret_package_approvals` after save or publish. Prefer
`bulk_approval_url` if several Keys are pending. When the list is empty and
source review supports adoption, `communityForkAdopt` returns an adoption link
instead. The
[website checks adoption authority](../../packages/worker/src/app/account-package-adopt.ts)
before recording the adoption. The non-blocking
[publish and save warning](../../packages/worker/src/credentials/credential-allowed-packages-publish-warning.node.test.ts)
checks declared untyped or secret needs by name or prefix, not actual use.
[Runtime denies](../../packages/worker/src/secrets/package-access.node.test.ts)
use of a user-scoped Key with a non-empty list that excludes the package,
including for self-authored and adopted packages. Wait for approval or adoption
as applicable, then test a read-only export via a static package import.

### Approve an exact request

For body fields, URL path segments, and requests with several credentials, use
an [approved request profile](../contributing/credential-request-profiles.md).
Save the typed JSON under **Approve an exact request** as an org Owner with
Write on the Key. This is separate from its allowed hosts and **Fill placement**
(named headers, query, path, body). The
[client resolver](../../packages/worker/src/credentials/client-resolver.ts) also
checks the placement for approved body or path fields.

If several endpoints use the same JSON body field, method, and package, set
`endpoints` instead of `endpoint` on a body profile. List each exact HTTPS URL
that may receive the Key. Keep each host on the Key's allowed hosts list.

For org Keys,
`kody api credentialPlacementApprovalLink --params '{"name":"partnerKey","parts":["body"],"hosts":["api.example.com"]}'`
returns a review link. The placement handler requires Write. A
`scope=package&packageId=<package-id>` link targets the package's own Key. If
the error gives a link to `/@<org>/-/credentials/<credential>#fill-placement`,
use that form.

### Temporary changes

When a person adds an allowed host, an allowed package, or a fill placement part
to a Key or a connected account on the website, **Keep what this adds** can set
an expiration of up to a year. The default keeps the change until someone
removes it. At the expiration Kody removes only the items that change added and
keeps every later edit. A Key whose first allowed package was temporary goes
back to an empty list, and a connected account goes back to any package.
Removing a temporary item early ends its expiration. Code and agents cannot set
one.

<a id="scoped-clients-credentialkey"></a>

## Scoped clients: `credential(key)`

The **credential** decides where its value goes. Code gets an opaque client
handle, not a value. The credential's hosts and placement determine where Kody
sends the value.

```ts
import { credential } from 'kody:runtime'

const github = await credential('github')
const response = await github.fetch('https://api.github.com/user/repos')
```

The client has `name`, `scope`, `kind`, and `hosts`, plus one of:

- `fetch` for Key, OAuth, URL, and login credentials,
- `callTool` for MCP servers,
- `sign` for signing credentials.

A relative URL uses the credential's first exact host. A configured injected
header replaces any same-named caller header. The credential is sent only to its
own hosts on redirects; see the exceptions for [URL](#url) and [Login](#login).
A 401 or 403 can carry `x-kody-credential-hint` with the inject shape, not the
value.

Use `credentials(key)` for a `multiple: true` need. Pass clients as
`KodyCredentialClient` from `kody:runtime`. Open them at a literal key; the
[publish stamp](../use/packages.md#declare-what-a-stamped-package-may-use)
checks runtime aliases of `credential`, `credentials`, and `credential.visitor`,
not type-only references.

### Scope in code

`client.scope` and `credentialList` report ownership relative to the run's org.
`secretSet` and `secretList` instead report storage scope (`user`, `package`, or
`session`).

| Credential                                                                                      | Client scope                         |
| ----------------------------------------------------------------------------------------------- | ------------------------------------ |
| Key saved with `scope: 'user'` or `scope: 'package'` in the run's org; OAuth or MCP in that org | `org`                                |
| Your credential in your personal org, used there                                                | `org`                                |
| Your credential granted from your personal org to a team org, used there                        | `personal`                           |
| Session Key                                                                                     | Not available through `credential()` |

Use scope to label results. To require a specific account, map its ID rather
than branching on scope.

<a id="declare-needs-in-kodycredentials"></a>

### Declare needs in `kody.credentials`

List every credential the package uses in `package.json#kody.credentials`, with
a description for each. The publishing agent is responsible for certifying the
list is complete. Kody stamps the declared needs at publish and rejects
undeclared use at runtime. For example:

```json
{
	"kody": {
		"credentials": {
			"github": { "description": "Read pull requests" },
			"calendar": {
				"provider": "google",
				"kind": "oauth",
				"multiple": true,
				"description": "Calendars to include"
			}
		}
	}
}
```

`provider` defaults to the key; a description explains why the package needs it.
Omit `kind` to accept a matching Key, OAuth connection, or Login. Name the kind
for signing, MCP, URL, or provider-specific OAuth. For two named accounts from
the same provider, use two need keys with the same `provider`.

Hosts and inject belong to the credential. A need's optional `placement` sets
the initial fill placement of a new package-scoped Key with that name.
Disconnect preserves the existing setting; delete then recreate uses the current
default. Edit existing placement on the credential page.

### Choose who supplies a package credential

Without a supplier, ordinary [mapping order](#picking-a-credential) applies.

| `supplier`  | Who maps it                                           | App code                    |
| ----------- | ----------------------------------------------------- | --------------------------- |
| `publisher` | Package org default                                   | `credential("key")`         |
| `executor`  | Visitor's live Sign in with Kody grant (`need:<key>`) | `credential.visitor("key")` |

For a publisher need, Kody tries the org default, then auto-resolution, after
any qualifying stored legacy overrides. The recorded publisher's own usable
personal credentials can qualify for the org default or auto-resolution when
running as that person, except for personal MCP servers. See the
[selection rules](../contributing/contracts/credential-mappings-api.md#resolution-order)
and
[resolver](../../packages/worker/src/credentials/resolve-declared-credential-need.ts).

For setup, start with the [app recipes](#app-credential-recipes).
[App executor selection](../../packages/worker/src/credentials/credential-client-suppliers.node.test.ts)
uses the visitor's grant mapping, not the publisher's Key, and checks for a live
grant when using an already-open client. An absent grant mapping returns
`credential_unbound`. Executor needs are required by default; direct runs
without a required credential fail before execution with `credential_required`.
Only executor slots accept `required: false`.

If several connections match an app's request and one is OAuth, choose which
account to share. Kody keeps your previous choice for that app and need while
the connection remains available. Check the account before approving.

Use `kody.app.visitorNeeds` for capability needs; a credential entry may alias
an executor need, never a publisher need. Executor needs already get the consent
scope.

In `packageGet`, fix `credentials.invalidSlots` and republish. An unbound need's
`nearMisses` lists same-named credentials excluded by `no_provider`,
`provider_mismatch`, or `kind_mismatch`. Use `credentialUpdate` to set provider
or `credentialMappingPropose` to map by ID. A name alone fills a need only for a
Key stored for that package, not an org Key locked to it.

For publisher needs, see
[sharing restrictions and overrides](./package-sharing.md#unmappable-credentials).

## Renaming a credential

Edit **Name** on a Key, choose **Rename** for an OAuth connection or MCP server,
or call `credentialUpdate({ credential_id, name })` with Write. Send the rename
on its own, not with provider, inject, or placement. The audit log records
`credential.renamed`. Grants, mappings, ID picks, histories, and tokens stay on
the same ID.

Name picks, `credential.named()`, and legacy name lookups do not follow a
rename. Review `rename.known_references` for secret provider settings and search
your code separately. For stable scripts use
`--credential key=id:<credential id>`.

Rename enforces name validity, a shared OAuth/MCP namespace, and fixed names for
vault bindings.

## Each kind through `credential()`

### Key

Configure `provider` and `inject` on the credential page or with MCP `api`:

```json
{
	"operationId": "credentialUpdate",
	"params": {
		"credential_id": "<credential-id>",
		"provider": "anthropic",
		"inject": { "kind": "header", "name": "x-api-key", "format": "{value}" }
	}
}
```

Call the service through the mapped `credential(key).fetch`. Injection defaults
to Bearer; choose `{ kind: "header", name, format }` (one `{value}`),
`{ kind: "query", param }`, or
`{ kind: "basic", valueAs: "password" | "username", other }`. Basic `other` is a
literal and defaults to empty. Code can narrow placement, not widen it or change
inject.

[Exact request profiles](../contributing/credential-request-profiles.md) cover
JSON, URL-encoded form, and multipart fields, as well as GraphQL selectors, path
segments, sealed-box output, and multi-Key composition. For composition save the
same profile on every participating Key, map the entry Key, omit protected
fields, and set `publicBody: "application/json"` when the request carries only
public JSON. To combine a secret path segment with a separate Bearer token, use
a `path` site and an `Authorization` header site, and pass the approved endpoint
with its literal `:credential` segment. Review each Key's **Fill placement**.

For vault-backed Keys see
[Custom secret providers](./secret-providers.md#use-a-vault-backed-key).

### OAuth

Follow [OAuth setup](./oauth.md) to connect an account through a built-in app, a
team app or your own app. A built-in app handles client registration. Use
`credential(key).fetch` with the saved connection. Bearer auth is fixed. A 401
triggers one refresh/retry.

### MCP server

Add the server to the org, declare `kind: "mcp"`, and set provider with
`credentialUpdate` for matching. Call
`(await credential('linear')).callTool('create_issue', { title, teamId })`. If
the server asks for input, the request comes back in `structuredContent` with a
`resume` value; call again with `{ resume, responses }` as the third argument,
as with `$tools`. The same slot covers literal
`kody.mcp.<server>.$tools.<tool>(input)` calls if the slot key matches the
server name.

### URL

For a secret URL such as `https://api.telegram.org/bot<token>`, call
`(await credential('alerts-bot')).fetch('/sendMessage', options)`. Pass
path/query only. Stored HTTPS URL must be on an approved host; escape from the
origin or base path is refused. Redirects are returned, not followed.

### Login

Use `login` to exchange saved fields for a session token, never for direct Basic
auth or webhook HMAC (use a Key). The exchange URL must be on an approved host.
`bodyFormat` is `json` or `form`, `{field}` substitutes saved fields, and
`tokenPath` is a dot path in the JSON response. The client sees neither login
fields nor the token.

For Bluesky, post to `https://bsky.social/xrpc/com.atproto.server.createSession`
with JSON `{ identifier: "{identifier}", password: "{password}" }` and
`tokenPath: "accessJwt"`.

A login also keeps a refresh token. The value holds the token as a field, and
the exchange is the token request:

```ts
await kody.secretSet({
	name: 'token-demo',
	scope: 'user',
	kind: 'login',
	hosts: ['auth.example.com', 'api.example.com'],
	value: JSON.stringify({ refresh_token: '<refresh token>' }),
	login_exchange: {
		url: 'https://auth.example.com/oauth/token',
		bodyFormat: 'form',
		body: {
			grant_type: 'refresh_token',
			client_id: '<client id>',
			refresh_token: '{refresh_token}',
		},
		tokenPath: 'access_token',
		expiresInPath: 'expires_in',
		refreshToken: { path: 'refresh_token', field: 'refresh_token' },
	},
})
```

Body values without a `{field}` token (`grant_type`, `client_id`) are sent as
written. Without `expiresInPath`, a session lasts `ttlSeconds` (default 3600, at
most 24 hours). The session goes in an `Authorization: Bearer` header unless the
credential's `inject` says otherwise. The package declares the need with
`"kind": "login"` in `kody.credentials` and calls
`(await credential('token-demo')).fetch('https://api.example.com/v1/items')`; it
never sees the refresh token or the access token. The owner creates or rotates
the credential on the website or with `secretSet` outside a package: package
code cannot set `kind`, `hosts`, or `login_exchange`.

#### One request per login

For one operation per session, set `login_exchange.singleRequest` to
`{ logoutUrl, headers: [{ name, field }] }`. Use header inject; extra headers
name login body fields. The
[schema](../../packages/worker/src/credentials/login-resolver.ts) rejects
`refreshToken` with this profile. Kody sends one request and attempts logout
POST on completion, cancellation, or failure.

Without `singleRequest`, `refreshToken: { path, field }` rotates the saved field
with the session if the revision is unchanged; audit omits the value.

Reusable sessions are encrypted and shared per credential revision, expiring 30
seconds early. Edits to value, exchange, hosts, or inject and deletion
invalidate them. A bodyless 401 retries after one exchange; requests with a body
return unchanged.

| Error                   | Recovery                                                                                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `login_failed`          | The exchange failed. Wait `retryAfterSeconds`.                                                                                                                  |
| `login_retry_later`     | Shared cooldown: 30 seconds, doubling to 15 minutes; provider `Retry-After` may extend it up to an hour. Cooldown skips 401 replay; success clears the failure. |
| `login_needs_reconnect` | Provider `invalid_grant` requires the owner to save a new value. **Needs attention** appears; retry does not call the provider.                                 |

[Login session coordination](../../packages/worker/src/credentials/login-session-store.ts)
covers revisions and reuse.

To migrate package refresh/access secrets, declare `kind: "login"` and use
`credential('<key>').fetch(...)`. Create and map the Login outside package code.
From the execute run that minted a sealed refresh token, call
`secretSet({ name: 'token-demo', scope: 'user', sealed_token: tokens.refresh_token, login_exchange })`.
Kody stores `refreshToken.field` (default `refresh_token`); use an exchange URL
within the sealed token's save hosts. Publish and verify, then `secretDelete`
the old values. The exchange sends only `content-type` and `accept`. A package
cannot save a sealed access token; without Login, mint and use it per run.

### Signing

For a
[sealed JWT](../../packages/worker/src/mcp/capabilities/secrets/jwt-sign.ts) in
place of a plaintext signature, request a client. It supplies Bearer
authorization by default. For a form assertion, specify the placement when
signing.

```ts
const client = await kody.secretJwtSign({
	tokenFormat: 'client',
	placement: { kind: 'form', field: 'assertion' },
	private_key_secret_name: 'example-signing-key',
	claims: { iss: 'example-client', aud: 'https://auth.example.com/token' },
})
const grantResponse = await client.fetch('https://auth.example.com/token', {
	method: 'POST',
	headers: {
		'x-kody-oauth-grant': 'structured',
	},
	body: new URLSearchParams({
		grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
	}),
})
if (
	!grantResponse.ok ||
	grantResponse.headers.get('x-kody-oauth-grant') !== 'structured'
) {
	throw new Error('Token exchange did not return a sealed grant.')
}
const { access_token } = await grantResponse.json()
```

For an Authorization header, use `placement: { kind: 'bearer' }`. The
[gateway](../../packages/worker/src/mcp/fetch-gateway.ts) bypasses legacy
placeholder scanning on this path. The
[sealed-token placement code](../../packages/worker/src/mcp/sealed-token-gateway.ts)
replaces that header or the named form field, requires HTTPS and a destination
allowed by the seal, and uses manual redirects
([gateway contract tests](../../packages/worker/src/mcp/fetch-gateway-sealed-token.node.test.ts)).
For form placement use an uncompressed URL-encoded form of up to 64 KiB. The
legacy `jwt` field is a sealed placeholder string.

For a credential-bearing token exchange, set `x-kody-oauth-grant: structured`
and check that the response echoes that header before consuming it. The gateway
replaces non-empty top-level `access_token`, `refresh_token`, and `id_token`
strings with opaque handles
([token sealing code](../../packages/worker/src/credentials/sealed-token.ts)).
Pass one back to scoped fetch in the same `x-kody-credential-client` envelope.
Prefer `oauthClientCredentials({ ...options, tokenFormat: 'client' })` and
`client.fetch(url, init)`. Kody checks the acknowledgment and keeps the handle
inside the client. The default sealed strings are deprecated. The same opt-in
works for `credential(key)` signing clients with `sign({ type: 'jwt', ... })`.

In structured mode, the
[gateway redacts echoes of substituted credentials](../../packages/worker/src/mcp/fetch-gateway-sealed-token.node.test.ts)
in the provider's JSON fields and response headers without redacting the
generated handles. The echo-matching rules above still apply, including
standalone matching for weak values.

For APIs that want a signed JWT, an HMAC, or an RSA-signed HTTP request. Code
gets the signature, never the key. Declare `kind: "signing"` for JWT key
material. HMAC also works through `sign({ type: "hmac", ... })` on an ordinary
Key (`secret`) - the same Key a webhook `verification.secretName` already uses -
so you do not need to re-kind a webhook consumer secret as `signing`.

```ts
const appleMusic = await credential('apple-music')
const client = await appleMusic.sign({
	tokenFormat: 'client',
	host: 'api.music.apple.com',
	type: 'jwt',
	algorithm: 'ES256',
	header: { kid: keyId },
	claims: { iss: teamId, iat: now, exp: now + 3600 },
})
await client.fetch('https://api.music.apple.com/v1/catalog/us/songs/203709340')
```

```ts
const signature = await partner.sign({
	type: 'hmac',
	algorithm: 'hmac-sha256',
	message: body,
	encoding: 'hex',
	prefix: 'sha256=',
})
```

JWT supports `RS*`, `PS*`, `ES*`, `EdDSA` and `HS256`/`HS384`/`HS512`. Pass an
approved `host` or it uses the first exact host. HMAC supports
`hmac-sha256`/`hmac-sha1` and `hex`/`base64`. Pass exactly one of `message` or
`payload`; for signed webhook inputs use
[timestamp/body or URL/sorted form](../use/webhooks.md#url-and-sorted-form-fields).
Use `ArrayBuffer` for exact bytes. Payloads:
`{ type: 'timestamp.body', timestamp, body }` or
`{ type: 'url.form-sorted', url, body, formFields }`. Omit `formFields` to
preserve repeated values; use `'dedupe'` to sort and deduplicate.

For APIs that sign whole HTTP requests with an RSA key, like Oracle Cloud, use
`http-signature`. Code describes the request; Kody builds the draft-cavage
signing string, checks the url host is one of the credential's hosts, and
returns only the headers to add. The signature always covers `(request-target)`
and `host`, so it is not valid for any other request.

```ts
const oci = await credential('oracle-api-key')
const url = `https://iaas.us-ashburn-1.oraclecloud.com/20160918/instances?compartmentId=${compartmentId}`
const headers = await oci.sign({
	type: 'http-signature',
	keyId: `${tenancyOcid}/${userOcid}/${fingerprint}`,
	method: 'GET',
	url,
})
await fetch(url, { headers })
```

`profile: 'oracle'` (the default) signs `date (request-target) host`, and for
`POST`, `PUT`, and `PATCH` also `content-length content-type x-content-sha256`
over `body`, and puts the signature in `Authorization`. `profile: 'generic'`
signs `(request-target) host date` plus `digest` for a body, in a `Signature`
header. `signedHeaders` picks other headers, and `placement` picks the header.
Kody adds `date`, the body digest, and the length when missing, and refuses a
digest or length that does not match the body. Send the body exactly as signed.
The key is an unencrypted RSA PEM (`BEGIN PRIVATE KEY` or
`BEGIN RSA PRIVATE KEY`). A redirect to another URL needs a new signature, and
Kody signs it only if that host is one of the credential's hosts.

`sign({ type: 'rsa-sha256', message })` uses `base64`, `base64url`, or `hex`.
Off by default;
[only an owner signed in on the website can enable **Raw signing**](../../packages/worker/src/credentials/signing-resolver.node.test.ts#L562).
It can sign outside approved hosts. The credential page audits attempts for 90
days (actor, surface, package, message size; no key, message, or signature).
Disabling stops new signatures immediately. See
[ADR 0099](../contributing/decisions/0099-rsa-request-signing.md).

## Creating credentials

Open **Credentials → Add credential** and choose **Copy prompt** for agent setup
or **Create one manually**. A prefilled link opens the form directly:

```txt
https://kody.codes/@<org>/-/credentials/new?kind=url&name=alerts-bot&provider=telegram&allowedHosts=api.telegram.org
```

`kindMode=required` locks the kind. `name`, `provider`, `description`, and
`allowedHosts` prefill editable fields. Enter values on the page, not in chat.
OAuth and MCP open their own connect flows. Add a package-only Key from its
Credentials tab or pass `scope=package&packageId=<package-id>`. For an org Key,
**Which packages can read it** defaults to any package subject to the
[approval rules](#package-approval); choose **Only these packages** to set
`allowedPackages`.

For agent handoff use the [prefilled Key form](./account-secret-setup.md). Code
holding a newly minted value uses `secretSet`; the
[capability schema](../../packages/worker/src/mcp/capabilities/secrets/secret-set.ts)
documents kind, hosts, provider, inject, and login exchange options.

## Picking a credential

Kody checks these in order:

1. Per-run execute map, e.g.
   `{ credentials: { github: { id: "<credential-id>" } } }`, or
   `--credential github=id:<credential-id>` in the CLI.
2. Mapping on the trigger that started the run.
3. Your personal default, then the org default, on the **entry package**.
4. For eligible direct and trigger runs, your remembered pick for this package
   and need, then a unique live package Key named for the need, then your
   provider default in this organization when the key matches the provider.
5. Automatic selection of an exact-name package Key or a sole matching provider
   credential.

For example, a
[remembered pick](../../packages/worker/src/credentials/credential-client.node.test.ts)
for `mail` takes precedence over a new provider default. If that pick becomes
unavailable, choose a replacement on the package’s **Credentials** tab. See
[when preferences apply](../contributing/contracts/credential-mappings-api.md#resolution-order).

Get IDs with `credentialList` or **Credentials**. For a `multiple` need, pass an
array of picks; `[]` intentionally selects none. An unknown map key warns on
execute. A pick requires Use; it does not grant access.

Use the entry package's **Credentials** tab or have the agent call
`credentialMappingPropose` and send the approval link. Inherited needs also use
the entry package's mapping (the first matching entry in a multi-entry run
unless the caller is itself an entry). A dependency's mapping applies only when
it is run directly. A package-scoped Key only fills calls by its owning package.
For several independent callers, see [Shared packages](./shared-packages.md).

### Errors

Every credential error is structured: it has a `code`, a message, and
`retryWith`, a list of ready-to-retry picks.

| Code                         | Meaning                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `credential_unbound`         | No credential you can use matches the need                                              |
| `credential_required`        | A required executor need has no connected credential before a direct run                |
| `credential_ambiguous`       | More than one matches; `options` lists them by name/scope                               |
| `credential_not_found`       | The named credential is missing or not usable by you                                    |
| `credential_need_unknown`    | The map names a key no package in the invoked run declares                              |
| `credential_need_undeclared` | A stamped package uses a credential it does not declare in `kody.credentials`           |
| `credential_denied`          | Authorization failed                                                                    |
| `credential_rate_limited`    | An app's visitors used an owner's credential too often; try again shortly               |
| `login_failed`               | A login's exchange failed; `retryAfterSeconds` says when Kody runs it again             |
| `login_retry_later`          | A login's exchange failed recently and is cooling down; retry after `retryAfterSeconds` |
| `login_needs_reconnect`      | The provider rejected the login's refresh token; the owner saves a new value            |
| `host_not_allowed`           | The request's host is not one of the credential's hosts                                 |
| `insecure_transport`         | The request is not HTTPS                                                                |

Use `retryWith` for ready-to-retry picks. `credential_ambiguous` includes
`options` by name and scope. Unbound, ambiguous, and missing credentials include
a prefilled `createUrl`. `credential.named(name)` is for ad hoc code and
unshared personal packages.

## Webhook verification

Inbound webhooks verify the sender before any package code runs. Declare it on
the webhook in `kody.webhooks`.

A provider that issues its own signing secret uses a Key mapped to the need
named by `verification.secretName`. For example:

```json
"verification": {
	"type": "hmac-sha256",
	"header": "sentry-hook-signature",
	"secretName": "sentryWebhookSecret",
	"encoding": "hex"
}
```

Declare `sentryWebhookSecret` in `kody.credentials` as a `kind: "secret"` need,
then choose the Key in the package's **Credentials > Triggers** or set the org
default. A newly minted sibling URL has its own Triggers editor. Save its
verification and challenge picks there, then approve that URL separately. Saving
those picks does not turn it on or change the other URLs. The webhook's
enablement mapping wins over that default. Verification and subscription
challenge proofs require a usable mapping. Missing mappings, explicit **None**,
and unusable mappings all fail closed.

For Twilio-style packages that both call an API and receive signed webhooks,
declare two needs: a Key with an inject rule for `credential(key).fetch`, and a
separate HMAC need referenced by `verification.secretName`. Map each need to its
credential ID. See the
[two-need manifest example](../use/webhooks.md#url-and-sorted-form-fields).

Omit `secretName` for GitHub-style hooks where Kody mints the signing secret
onto the webhook URL itself. A sender that cannot sign uses the secret path
segment of the minted URL as its credential:

```json
"verification": { "type": "url-secret" }
```

A sender that signs each delivery with an OIDC bearer JWT needs no stored
credential: Kody checks the token against the issuer's public keys. New or
changed `oidc-jwt` verification must pin the claim that identifies the token
sender. Prefer `sub`, which OIDC Core requires in every ID token. The `email`
claim is optional in OIDC, but pinning it also satisfies this rule. Existing
unchanged unpinned verification keeps running with a warning.

For example, this Google Pub/Sub push configuration pins the push service
account's email:

```json
"verification": {
	"type": "oidc-jwt",
	"issuer": "https://accounts.google.com",
	"jwksUrl": "https://www.googleapis.com/oauth2/v3/certs",
	"audience": "https://hooks.example.com/acme-pubsub-push",
	"email": "pubsub-push@acme-project.iam.gserviceaccount.com"
}
```

Treat a minted webhook URL like any other credential. Details:
[Inbound webhooks](../use/webhooks.md).

## Personal credentials

Use `credentialOrgGrant` to allow your Key or OAuth connection from your
personal org in your own runs in a team org. The grant does not transfer
ownership or let other users use it. For a package need, if both an org and a
personal credential match and you can use both, choose a credential ID or a name
with its scope. Without a pick or a stored mapping, the need is ambiguous. List
or remove grants with `credentialOrgGrantList` and `credentialOrgRevoke`. For
operation details see
[personal credentials in a team org](../use/secrets-and-values.md#personal-credentials-in-a-team-org).
Add an MCP server to the team org for scoped clients.

If you saved a credential in the wrong workspace, recreate or reconnect it in
the right org. A Kody site admin can instead move a secret between orgs you own
without re-entering it, with `adminCredentialTransfer` (see
[package transfer](../contributing/package-transfer.md#moving-credentials)); it
keeps the credential's id, host approvals, and placement. OAuth connections and
MCP servers do not move. Otherwise recreate or reconnect it in the right org
(select the Credentials page, `--org`, or `?org=`). When the team owns the OAuth
app, use
[**Connect your own account**](./oauth.md#connect-your-own-account-through-an-orgs-app)
to create, reconnect, or disconnect your own credential from that team org. It
works only for you in that org and does not replace its shared connection.

## Large bodies on local execute

`kody execute` accepts strings, buffers/views, Blobs, and streams. Binary and
streams use backpressure; other bodies up to 3 MiB use JSON, larger ones stream.
Limits: 100 MiB, five minutes total, and 60 seconds idle. Read or cancel with
`response.body?.cancel()`.

HTTP statuses return `Response`, including manual 308 with `Location` and
`Range`. OAuth replays a 401 once for in-memory bodies. Streams do not replay;
after token refresh or a redirect that needs replay, resend yourself.

| Error                                                             | Meaning                                             |
| ----------------------------------------------------------------- | --------------------------------------------------- |
| `AbortError`                                                      | Your signal stopped the upload and gateway hop.     |
| `KodyGatewayError` with `payload_too_large` or `host_not_allowed` | Kody rejected the hop; `status` is its HTTP status. |
| `gateway_fetch_failed` / `gateway_failed`                         | The CLI could not finish the hop.                   |
| `stream_host_missing`                                             | Upgrade `@kodycodes/cli`.                           |

If `mayHaveReachedOrigin` is true, check origin state before resending. Use
resumable chunks in 256 KiB multiples; start at 8 MiB.

## Limits

- Using a personal MCP server through `credential()`. Add the MCP server to the
  org instead.
- A `verify` operation on signing credentials for inbound webhooks. Keys verify
  webhooks.
- Declaring OAuth scopes on a need. A missing scope shows up as a 401 or 403
  with `x-kody-credential-hint`.

## Secret mounts for bundled dependents

See
[how to retire legacy secret mounts](./credential-migration.md#secret-mounts-for-bundled-dependents).

## Migrating from placeholders

See
[how to replace legacy placeholders](./credential-migration.md#migrating-from-placeholders).

## Where to go next

- [Migrate legacy credential references](./credential-migration.md): replace
  placeholders, name picks, and bundled secret mounts.
- [Secrets](./secrets.md): the Key kind in depth, host and package approval, and
  expiry.
- [Secrets and host approval](../use/secrets-and-values.md): MCP-level reference
  for `secretSet` fields, host and package approval, and personal grants.
- [Packages](../use/packages.md): the full `kody.credentials` and `credential()`
  reference.
- [OAuth](./oauth.md) and [MCP servers](../use/mcp-client-servers.md): connect
  each kind.
- [ADR 0068](../contributing/decisions/0068-credentials-own-placement-scoped-clients.md):
  the design record for the credentials model.
