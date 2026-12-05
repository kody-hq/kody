---
id: credentials
title: Credentials
summary:
  What a Kody credential is and every kind it comes in (Key, OAuth, MCP server,
  URL, login, signing), how scoped `credential(key)` clients place a value at
  the network boundary, how packages declare needs in `kody.credentials`
  (including publisher and executor credential needs that app visitors fill with
  `credential.visitor(key)`), how callers pick between credential IDs with call
  maps, the `credential_ambiguous` / `credential_unbound` errors, and webhook
  verification. Load this when someone asks how credentials work, which kind to
  use, or why a credential did not resolve.
category: platform
---

# Credentials

Choose a credential for the service, declare what the package needs, and map the
need to a saved credential ID. Code requests an operation through
`credential(key)`; Kody fills the credential at the network boundary.

1. [Choose a kind](#the-kinds) and
   [create the credential](#creating-credentials).
2. [Declare the need](#declare-needs-in-kodycredentials) and
   [map or substitute a credential](#picking-a-credential).
3. [Review host and package approval](#requests-with-credentials).
4. [Open a scoped client](#scoped-clients-credentialkey) and make a small
   read-only test request.

> [!WATCH] https://www.youtube.com/watch?v=YlbJd-amFoQ Watch: declare, map, and
> lock credentials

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
[Use a provider in a saved package](./secret-providers.md#use-a-provider-in-a-saved-package)).
No saved credential ever fills that need.

Map by stable ID, not the editable name. A need matches on provider and kind.
The credential owns the HTTPS hosts and injection settings; changing a manifest
cannot widen them. See [scope in code](#scope-in-code) for the difference
between org ownership and personal grants.

## Requests with credentials

Declare and map the need, then call `credential(key).fetch()`. A Key defaults to
`Authorization: Bearer {value}`. Use a URL credential for a secret URL prefix
and Login for token exchange.

### Host approval

The
[client's host and transport checks](../../packages/worker/src/credentials/credential-hosts.node.test.ts)
reject unapproved or insecure destinations. A Key with no allowed hosts sends
nowhere. Use the error's approval URL or
`/@<org-slug>/-/connect/secrets?names=<name1>,<name2>&hosts=api.example.com`.
One link can review multiple Keys and hosts. Enter exact host names, not
wildcards, ports, paths, or truncated links. An agent sends the link and waits;
a successful smoke test does not add hosts.

To edit a Key or OAuth connection, choose **Edit hosts** on its Credentials
page. OAuth retains the API base and token hosts; built-in apps retain their
fixed hosts. Edits are audited and unavailable to agents.

[Echo redaction](../../packages/worker/src/mcp/secrets/echo-redaction.node.test.ts)
masks substrings only for values with at least 12 characters and 5 distinct
characters. Weaker values get standalone matching; embedded text and JSON
numbers can remain visible. Look for `x-kody-secret-redaction-warning` and the
run log.
[Run output redaction](../../packages/worker/src/mcp/secrets/execution-secret-redactor.node.test.ts)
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
source review supports adoption, `communityForkAdopt` returns an owner-only
adoption link instead. Publishing can succeed with a warning even though runtime
denies a Key; wait for approval or adoption, then test a read-only export via a
static package import. Legacy mounts resolve on the package's own job, app,
subscription, or HTTP surface.

### Approve an exact request

For body fields, URL path segments, and requests with several credentials, use
an [approved request profile](../contributing/credential-request-profiles.md).
Save the typed JSON under **Approve an exact request** as an org Owner with
Write on the Key. This is separate from its allowed hosts and **Fill placement**
(named headers, query, path, body). The
[client resolver](../../packages/worker/src/credentials/client-resolver.ts) also
checks the placement for approved body or path fields.

For org Keys,
`kody api credentialPlacementApprovalLink --params '{"name":"partnerKey","parts":["body"],"hosts":["api.example.com"]}'`
returns a review link. The placement handler requires Write. A
`scope=package&packageId=<package-id>` link
[targets the package's own Key](../../packages/worker/src/credentials/secret-placeholder-request-placement-package-scope.node.test.ts).
If the error gives a link to
`/@<org>/-/credentials/<credential>#fill-placement`, use that form.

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

### Declare needs in `kody.credentials`

List each service in `package.json`:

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

For legacy runtime names, `prefix: true` on `google` covers `google` and
`google-work`, not `googlework`; it works with no kind, `secret`, or `oauth`.
`credential(key)` still takes the exact key. The
[stamp tests](../../packages/worker/src/credentials/credential-stamp.node.test.ts)
and
[runtime enforcement](../../packages/worker/src/credentials/credential-need-enforcement.node.test.ts)
define which names are accepted.

Hosts and inject belong to the credential. A need's optional `placement` sets
the initial fill placement of a new package-scoped Key with that name.
Disconnect preserves the existing setting; delete then recreate uses the current
default. Edit existing placement on the credential page.

### Choose who supplies a package credential

Check `packageGet.credentials.suppliersEnabled`. When false, `supplier` and
`required` are ignored. Without a supplier, ordinary
[mapping order](#picking-a-credential) applies.

| `supplier`  | Who maps it                                                      | App code                    |
| ----------- | ---------------------------------------------------------------- | --------------------------- |
| `publisher` | Publisher's org default only; no per-person or trigger overrides | `credential("key")`         |
| `executor`  | Visitor's live Sign in with Kody grant (`need:<key>`)            | `credential.visitor("key")` |

Executor selection never falls back to the publisher, defaults, or automatic
matching. Kody rechecks Use each call. An app's plain `credential("key")`
returns `credential_denied` for an executor slot; an absent grant mapping
returns `credential_unbound`. On direct runs, use plain `credential("key")` to
resolve the executor's own credential. Required executor needs are the default:
the app waits for consent; direct runs fail before execution with
`credential_required`. Only executor slots accept `required: false`.

Use `kody.app.visitorNeeds` for capability needs; a credential entry may alias
an executor need, never a publisher need. Executor needs already get the consent
scope.

In `packageGet`, fix `credentials.invalidSlots` and republish. An unbound need's
`nearMisses` lists same-named credentials excluded by `no_provider`,
`provider_mismatch`, or `kind_mismatch`. Use `credentialUpdate` to set provider
or `credentialMappingPropose` to map by ID. A name alone fills a need only for a
Key stored for that package, not an org Key locked to it.

### Publisher-supplied credentials in apps

`ownerCredentialForVisitors: true` is the legacy publisher alias.
Publisher-supplied credentials always act as the owning org and cannot be
substituted by a visitor. See
[sharing restrictions and overrides](./package-sharing.md#unmappable-credentials).

## Renaming a credential

Edit **Name** on a Key, choose **Rename** for an OAuth connection or MCP server,
or call `credentialUpdate({ credential_id, name })` with Write. Send the rename
on its own, not with provider, inject, or placement. The audit log records
`credential.renamed`. Grants, mappings, ID picks, histories, and tokens stay on
the same ID.

Name picks, `credential.named()`, and legacy name lookups do not follow a
rename. Review `rename.known_references` for webhook and secret provider
settings and search your code separately. For stable scripts use
`--credential key=id:<credential id>`.

The
[rename checks](../../packages/worker/src/credentials/credential-rename.node.test.ts)
enforce name validity, a shared OAuth/MCP namespace, and fixed names for vault
bindings.

## Each kind through `credential()`

### Key

Any saved Key can be used through a client. Set its provider so needs match it,
and its inject if the service does not take `Authorization: Bearer`. This is
one-time setup on the credential's page on the website, or with the MCP `api`
tool (`credentialUpdate`). Changing inject or widening placement is refused from
`execute` (hosted or `--local`), package, and app code, with a link to the
credential's page; narrowing placement and setting the provider still work
there. `credentialUpdate` also renames a Key in place with `name`; see
[Renaming a credential](#renaming-a-credential). `credentialList` returns each
credential's `id`:

```json
{
	"operationId": "credentialUpdate",
	"params": {
		"credential_id": "cred_…",
		"provider": "anthropic",
		"inject": { "kind": "header", "name": "x-api-key", "format": "{value}" }
	}
}
```

```ts
import { credential } from 'kody:runtime'

const anthropic = await credential('anthropic')
const response = await anthropic.fetch(
	'https://api.anthropic.com/v1/messages',
	{
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			'anthropic-version': '2023-06-01',
		},
		body: JSON.stringify({ model, max_tokens: 512, messages }),
	},
)
```

The inject options are `{ kind: 'header', name, format }` (the format holds
`{value}` once), `{ kind: 'basic', valueAs: 'password', other: 'api' }` (the
saved Key is the password and `other` is the literal username), and
`{ kind: 'query', param }`. An owner can also approve typed JSON body fields for
an exact package, HTTPS endpoint, and method. Leave the protected fields out of
the request body. Kody rejects any caller-supplied value at those paths and does
not follow redirects. A GraphQL rule also binds the document and operation, with
selectors to constrain the target resource. An owner can choose sealed-box
output to encrypt the value to the approved recipient key.

For Basic auth, `valueAs: 'username'` instead makes the Key the username and
`other` the literal password. `other` defaults to an empty string; it is never a
credential reference. Configure these fields on the Key, not in the manifest
need, then use the mapped Key through `credential(key).fetch`.

In the credential detail page, **Approve an exact request** accepts a typed JSON
profile. A body profile names `kind: "body"`, `packageId`, `endpoint`, `method`,
`mediaType: "application/json"`, and protected `fields`, as arrays of field
names or array indexes. Use `selectors` to bind public resource identifiers. A
path profile uses an approved origin and route, with one credential segment and
optional slug, integer, or UUID parameters.

A composition profile pins multiple IDs and their exact locations to one
package, HTTPS endpoint, and method. Save the same profile on every
participating Key. Map the package need to the entry Key and call its scoped
fetch. Omit approved headers, query parameters, and body fields from the
request. An owner can include two Keys for Basic auth, several values in one
header, or an approved OAuth or Login connection with another Key in the JSON
body. Keep secret values out of profiles and review **Fill placement** for each
Key. For a request with no protected body fields, approve caller-supplied JSON
explicitly with `publicBody: "application/json"` on the composition profile.

To create a vault-backed Key, choose a provider binding, item ID, and field in
**Secret providers**. Map the resulting Key by ID like any other. The package
needs its provider item grant, and the destination must match both the approved
hosts and the item's website allowlist. The package receives neither the vault
reference nor the value.

### OAuth

Connect the service once (your agent sends a `/connect/oauth` link, with
`org=<slug>` for a team organization). Kody keeps the token fresh. Code looks
exactly like the Key example:

```ts
const github = await credential('github')
const response = await github.fetch('https://api.github.com/user')
```

On a 401 the client refreshes the token and retries once. OAuth connections
always use `Authorization: Bearer`. Legacy `createAuthenticatedFetch(name)`
calls also resolve the same OAuth connection during migration.

### MCP server

An MCP server you added to the org is a credential with `callTool`:

```ts
const linear = await credential('linear')
const result = await linear.callTool('create_issue', {
	title: 'Nightly build failed',
	teamId: 'ENG',
})
```

The need must declare `kind: "mcp"`. Set the server's provider with
`credentialUpdate` so it auto-resolves.

### URL

For services whose secret is the URL itself, such as a Telegram bot
(`https://api.telegram.org/bot<token>`) or a chat webhook. Code passes only a
path and query; Kody appends them to the stored URL.

```ts
const alerts = await credential('alerts-bot')
await alerts.fetch('/sendMessage', {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify({ chat_id: chatId, text: 'Deploy finished' }),
})
```

The stored URL must be HTTPS and on one of the credential's hosts. A path cannot
name another origin or climb out of the stored path. A URL client returns
redirects as they are instead of following them.

### Login

Use `login` only for a token exchange: Kody posts the saved login credential to
obtain a session token and places only that token in a header (the default) or
query parameter. The login response never reaches code. Use a Key for direct
Basic authentication or webhook HMAC verification instead.

```ts
const reports = await credential('acme-reports')
const response = await reports.fetch('https://api.acme.example/v1/reports')
```

The credential's `login_exchange` says how to log in: the exchange `url` (on one
of the credential's hosts), `bodyFormat` (`json` or `form`), a `body` template
where `{field}` is replaced by a login field, and `tokenPath`, the dot path to
the token in the JSON response.

For example, a Bluesky login holds the handle and an app password, and Kody
signs in with `com.atproto.server.createSession`:

```ts
await kody.secretSet({
	name: 'bluesky',
	scope: 'user',
	kind: 'login',
	hosts: ['bsky.social'],
	value: JSON.stringify({ identifier: '<handle>', password: '<app password>' }),
	login_exchange: {
		url: 'https://bsky.social/xrpc/com.atproto.server.createSession',
		bodyFormat: 'json',
		body: { identifier: '{identifier}', password: '{password}' },
		tokenPath: 'accessJwt',
		ttlSeconds: 3600,
	},
})
```

The package then calls
`(await credential('bluesky')).fetch('https://bsky.social/xrpc/app.bsky.feed.searchPosts?q=kody')`.

Use a login credential instead of putting a password or token in a sign-in body
yourself. Publish refuses a legacy placeholder in the body of a request to a
login, session, or token path and names a login credential as the fix.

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

For providers that require sign-out after each operation, the credential owner
can add a single-request profile to `login_exchange` with `secretSet`:

```ts
singleRequest: {
	logoutUrl: 'https://api.example.com/v1/logout',
	headers: [{ name: 'X-Client-Key', field: 'clientKey' }],
},
```

Set the session header with the credential's `inject` option (use a header, not
a query parameter). Each optional extra header names a field already used in the
login body. Omit `refreshToken`; the
[single-request schema](../../packages/worker/src/credentials/login-resolver.ts)
rejects that combination. Kody logs in, sends exactly one request, then attempts
a POST to the logout URL when the response ends, the caller cancels, or the
request fails. Both requests use the approved session and extra headers on the
login's HTTPS origin. The
[single-request fetch test](../../packages/worker/src/credentials/login-rotation.node.test.ts)
covers cleanup, manual redirects, and the one protected request. Use this
profile directly with `credential().fetch()`.

`refreshToken` is for providers that rotate refresh tokens: `path` is where the
response carries the new one, and `field` is the login field it replaces (a
field the body sends). When the response has a new one, Kody saves it in place
of the old one together with the new session, only if the credential did not
change meanwhile, and records a value replacement in the audit log without the
value.

For a reusable login session, Kody keeps the session, encrypted, for this
credential and its current value, exchange, hosts, and inject, until it expires
(including a 30-second early margin). Isolates share the durable session and
[coordinate exchanges by credential and revision](../../packages/worker/src/credentials/login-session-store.ts).
Editing the value, exchange, hosts, or inject, or deleting the credential,
invalidates that session. When one of the credential's hosts answers 401 to a
request without a body, Kody drops the session, runs the exchange once more, and
retries the request once (with the same host and placement checks). A request
with a body is returned as is.

When the exchange fails, Kody records the failure for the credential's current
revision and does not run the exchange again until a cooldown passes, so apps
and jobs sharing one credential never hammer the provider's token endpoint. The
caller that ran the exchange gets `login_failed`, and so does any caller in the
same isolate that was sharing that pending exchange. Callers that arrive during
the recorded cooldown, in any isolate (including ones that were waiting on the
exchange's lease), fail fast with `login_retry_later` without contacting the
provider. Both carry `retryAfterSeconds`: wait that long, then retry. The
cooldown is 30 seconds after the first failure and doubles for each failure in a
row, up to 15 minutes (or longer when the provider's `Retry-After` asks for it,
up to an hour). Network errors, timeouts, 5xx, and 429 recover on their own:
after the cooldown the next request runs the exchange again, and a success
clears the failure. While a cooldown is running, the 401 retry is skipped and
the host's 401 is returned; a freshly exchanged session that the host refuses
again also backs off the next 401 retry the same way.

When the token endpoint answers `invalid_grant` (the refresh token was revoked
or is invalid), retrying cannot help: requests fail with
`login_needs_reconnect`, the credential shows **Needs attention** in the
credentials list, and Kody stops running the exchange. The owner reconnects it
by saving a new value (for example a new refresh token, on the website or with
`secretSet`). Saving a new value, or editing the exchange, hosts, or inject,
starts a new revision with no failure state.

A refresh token that a token request in an execute run returned sealed
(`kody-sealed.…`) can become a login credential without code reading it: pass it
as `sealed_token` together with `login_exchange`, as in
`secretSet({ name: 'token-demo', scope: 'user', sealed_token: tokens.refresh_token, login_exchange })`.
Kody opens it on the host and stores it as the login field the body sends
(`refreshToken.field`, or `refresh_token`). The credential's hosts are the
sealed token's save hosts, and the exchange URL must be one of them. This works
from execute in the run that minted the token, not from package code.

Moving a package off a package-scoped refresh secret and a stored access token:

1. Declare the need in `kody.credentials` with `"kind": "login"`, and replace
   the package's token handling with `credential('<key>').fetch(...)`.
2. The owner creates the login credential on the website, or with `secretSet`
   outside a package (`value` holding the refresh token field, or a
   `sealed_token` from a token request in the same execute run, so no code reads
   the value), and maps it to the need.
3. Publish, check a request works, then delete the old package secrets (the
   refresh token and the stored access token) with `secretDelete`.

Limits: the exchange sends only `content-type` and `accept` headers. Package
code cannot save the sealed `access_token` from its own token request as a Key
(`sealed_token` saving works from execute only); without a login credential, use
the sealed token in the run that minted it and mint it again next run.

### Signing

For APIs that want a signed JWT, an HMAC, or an RSA-signed HTTP request. Code
gets the signature, never the key. Declare `kind: "signing"` for JWT key
material. HMAC also works through `sign({ type: "hmac", ... })` on an ordinary
Key (`secret`) - the same Key a webhook `verification.secretName` already uses -
so you do not need to re-kind a webhook consumer secret as `signing`.

```ts
const appleMusic = await credential('apple-music')
const token = await appleMusic.sign({
	type: 'jwt',
	algorithm: 'ES256',
	header: { kid: keyId },
	claims: { iss: teamId, iat: now, exp: now + 3600 },
})
await fetch('https://api.music.apple.com/v1/catalog/us/songs/203709340', {
	headers: { Authorization: `Bearer ${token}` },
})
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

JWTs support `RS*`, `PS*`, `ES*`, `EdDSA` (PKCS#8, PKCS#1 RSA, or SEC1 EC PEM
private keys), and `HS256` / `HS384` / `HS512`. Kody signs only for one of the
credential's hosts; pass `host` to pick one, or it uses the first exact host.

HMAC supports `hmac-sha256` and `hmac-sha1`, with `hex` or `base64` encoding.
Pass exactly one of `message` or `payload`. To sign the same input as an
incoming webhook verifier, pass one of these payloads. Use a string for UTF-8
text or an `ArrayBuffer` to preserve the exact body bytes.

- `{ type: 'timestamp.body', timestamp, body }` - signs the exact timestamp
  token (a string), a period, and the raw body.
- `{ type: 'url.form-sorted', url, body, formFields }` - signs the exact URL
  string followed by the decoded, sorted form fields. Pass the raw URL-encoded
  body. Omit `formFields` to preserve repeated values in received order, or set
  it to `'dedupe'` to sort and deduplicate them.

See [URL and sorted form fields](../use/webhooks.md#url-and-sorted-form-fields)
for how the verifier builds the signed input.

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

Raw signing, `sign({ type: 'rsa-sha256', message })`, signs any string with the
key and returns the RSA-SHA256 signature (`encoding` is `base64`, `base64url`,
or `hex`). It is off for every credential. Only an owner of the account or org,
signed in on the website, can turn it on, under **Raw signing** on the
credential's page, because a key that signs anything can impersonate its
identity for requests outside the credential's hosts. Agents, API tokens, MCP,
and packages cannot turn it on. Every raw signature and refusal is listed on
that page for 90 days, with who, how, the package, and the message size; never
the key, the message, or the signature. Turning it off stops new signatures at
once. See [ADR 0099](../contributing/decisions/0099-rsa-request-signing.md).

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
4. A single usable credential matching the need.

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
| `credential_need_undeclared` | A package someone else runs uses a credential it does not declare in `kody.credentials` |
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

## Keys and placeholders

Use a [scoped Key client](#key) for new code. See
[migration](#migrating-from-placeholders) and the
[legacy field reference](../use/secrets-and-values.md#legacy-placeholders) for
existing code.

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
then select the credential ID in Approve or set the org default. The webhook's
enablement mapping wins over that default. During migration only, if neither
mapping exists, Kody can fall back to the old secret-store name. An explicit
**None** or unusable mapping does not fall back.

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

A sender that signs each delivery with an OIDC bearer JWT, such as Google
Pub/Sub push, needs no stored credential: Kody checks the token against the
issuer's public keys. Set `email` to the sender's identity, because an issuer
like Google signs tokens for every service account with any audience the caller
asks for:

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
ownership or let other users use it. An org credential wins same-name lookups;
an ID pick selects exactly one. List or remove grants with
`credentialOrgGrantList` and `credentialOrgRevoke`. For operation details see
[personal credentials in a team org](../use/secrets-and-values.md#personal-credentials-in-a-team-org).
Add an MCP server to the team org for scoped clients.

If you saved a credential in the wrong workspace, recreate or reconnect it in
the right org (select the Credentials page, `--org`, or `?org=`). When the team
owns the OAuth app, use
[**Connect your own account**](./oauth.md#connect-your-own-account-through-an-orgs-app)
for an org-pinned connection.

## Large bodies on local execute

`kody execute --local` sends a `credential()` fetch through Kody's gateway
without copying or base64-encoding the body. This is what a resumable upload can
rely on:

- **Body types**: `ArrayBuffer`, typed arrays, `DataView`, `Blob`,
  `ReadableStream`, and `string`. Binary and stream bodies stream with
  backpressure through the gateway stream hop as the object you passed. Other
  bodies up to 3 MiB take a JSON hop (base64 plus envelope fits the 5 MiB API
  limit); larger ones stream.
- **Size and time**: up to 100 MiB per request (the Worker upload limit; above
  it the request throws `payload_too_large`). The gateway allows 5 minutes per
  request and aborts after 60 seconds with no bytes.
- **Memory**: the transport holds no copy of an in-memory body and a fixed
  socket-buffer window for a stream, so memory does not grow with body size or
  with how many requests run in a row.
- **Responses**: the body streams back. Read it or call
  `response.body?.cancel()`; the transport cancels the copies it makes itself.
- **Statuses**: every HTTP status from the service (including `308`, `401`,
  `429`, and `5xx`) comes back as a `Response`. With `redirect: 'manual'`, a
  `308` comes back as it is, `Location` and `Range` included.
- **Retries**: none, except the one OAuth refresh replay on a `401`. That replay
  resends in-memory bodies (any size, the same object). A `ReadableStream` body
  is sent once: the client refreshes the token and returns the `401`, so resend
  it yourself. A redirect that would resend a stream body also comes back to
  you.
- **Errors**: a failure that is not an HTTP status throws one of:

| `name`             | `code`                                                         | When                                                              |
| ------------------ | -------------------------------------------------------------- | ----------------------------------------------------------------- |
| `AbortError`       | (none)                                                         | Your `AbortSignal` fired. The upload and the gateway hop stop.    |
| `KodyGatewayError` | Kody's error code (`payload_too_large`, `host_not_allowed`, …) | Kody refused or failed the hop. `status` is Kody's HTTP status.   |
| `KodyGatewayError` | `gateway_fetch_failed`, `gateway_failed`                       | The CLI could not finish the hop to Kody (network, disconnect).   |
| `KodyGatewayError` | `stream_host_missing`                                          | The CLI is too old to stream this body. Upgrade `@kodycodes/cli`. |

Each has `mayHaveReachedOrigin` (boolean). `false` means no byte of this request
reached the service, so it is safe to resend. `true` means some may have: ask
the service for its state (for a resumable upload, query the session's received
range) before resending.

Use chunks that are a multiple of 256 KiB; 8 MiB is a good default. Bigger
chunks mean fewer requests but more to resend after a failure, and each must
stay under 100 MiB.

## Limits

- Using a personal MCP server through `credential()`. Add the MCP server to the
  org instead.
- A `verify` operation on signing credentials for inbound webhooks. Keys verify
  webhooks.
- Declaring OAuth scopes on a need. A missing scope shows up as a 401 or 403
  with `x-kody-credential-hint`.

## Secret mounts for bundled dependents

Secret mounts are legacy. New packages declare needs in `kody.credentials` and
call `credential(key)`. Packages that declare `kody.secretMounts` and read them
with `packageSecrets.get` get an opaque legacy reference. A dependent that
statically imported the package bundled that call. The bundled copy still
resolves the alias against the dependency's **current** published manifest, not
the commit it was built from.

Publish may keep those mount declarations when the package's own source uses
`kody.credentials` and does not call `packageSecrets.get`. A kept mount grants
nothing new:

- Resolution still reads only the mounts on the current manifest. There is no
  alias fallback, no history of old mounts, and no commit-pinned lookup.
- The mounted secret **name** must also be a `kody.credentials` slot of kind
  `secret` or `signing` (or a slot with no kind). The alias is not a stamp key.
  A kept mount whose name is not declared fails closed
  (`credential_need_undeclared`) once the package has a credential stamp. A
  `package` or `session` scope on the mount does not skip that check.
- Actor Use, package approval, and a fresh secret lookup still run. Deleting the
  secret cuts off old code on its next call. Old code cannot keep using a
  deleted secret.
- New source that calls `packageSecrets.get` or `packageSecretGet` still fails
  the publish gate. A newly published dependent cannot borrow the dependency's
  mount: its own `packageSecrets.get` runs as the dependent, which does not
  declare that mount.

The credentials check says which aliases were kept. Publish results,
`static_dependents`, locked-publish approval, and the approve-publish page name
the stale static dependents that still read each mount. They also warn when a
publish **removes** an alias those dependents bundled: removing the mount or
deleting the secret will break those named packages.

Retire a mount only after `static_dependents` shows no stale bundle still
calling `packageSecrets.get` for it (dependents republish onto the credential
slot). Then delete the mount. Deleting the underlying secret is the other
revocation lever and works even while the mount declaration remains.

## Migrating from placeholders

Placeholder references (secret and integration-token templates written into a
request, with or without a scope suffix), `kody.secretMounts` with
`packageSecrets` refs, `createAuthenticatedFetch(name)`, vault provider
templates, and name-based webhook and provider settings are **legacy**. They
still work during migration, and publish and runtime warn on each legacy use.
When a need is declared and mapped, a legacy reference resolves that mapped
credential ID first and falls back to the name only when no mapping applies.
Removal is a separate, later step
([ADR 0068 sunset amendment](../contributing/decisions/0068-credentials-own-placement-scoped-clients.md#amendment-2026-11-19-credential-reference-sunset)).
Do not add new legacy references, and do not paste the old template into docs,
prompts, or examples.

To move a package: declare each service in `kody.credentials`, map each need to
a credential ID (`credentialMappingPropose`, or the package's **Credentials**
tab), replace each reference with `credential(key)`, publish, and check one
request. The `0010` codemod lists the legacy sites publish found
([package codemods](../contributing/package-codemod-catalog.md#0010-detect-legacy-credential-patterns)).

| Legacy use                                                                 | Replacement                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A secret filled into a request header                                      | `credential(key).fetch(url, init)`; set the Key's **inject** when the header is not `Authorization: Bearer` ([Key](#key))                                                                                                                                                                         |
| A secret filled into the query string                                      | Key inject `{ kind: 'query', param }`                                                                                                                                                                                                                                                             |
| A secret filled into the URL path                                          | A URL credential for a secret URL prefix ([URL](#url)), or an approved path profile ([Approve an exact request](#approve-an-exact-request))                                                                                                                                                       |
| A secret filled into a JSON body field                                     | An approved body or composition profile on the Key ([Approve an exact request](#approve-an-exact-request)); form-encoded bodies have no profile yet                                                                                                                                               |
| An integration token, or `createAuthenticatedFetch(name)`                  | `credential(key).fetch` on an OAuth need; the client refreshes once on a 401 ([OAuth](#oauth))                                                                                                                                                                                                    |
| A password or refresh token in a login, session, or token body             | A Login credential; Kody runs the exchange ([Login](#login))                                                                                                                                                                                                                                      |
| `secretJwtSign`, `secretHeaders.basic`, or an HMAC over a secret           | `credential(key).sign(...)` ([Signing](#signing)); Key inject `{ kind: 'basic', ... }` or a composition profile for Basic auth from two values. Unlike the sealed handle from `secretJwtSign`, `.sign` returns the signed JWT to code, so keep `secretJwtSign` where code must not read the token |
| A webhook signing secret looked up by its stored name                      | Map the `verification.secretName` need to a Key; see [Webhook verification](#webhook-verification).                                                                                                                                                                                               |
| A vault provider template                                                  | A vault-backed Key used through `credential(key)` ([Custom secret providers](./secret-providers.md#use-a-vault-backed-key))                                                                                                                                                                       |
| `x-kody-secret-resolution` on a fetch that quotes template text            | Legacy expansion still applies where the Key permits URL or body fill; quote template text only as described in [Mentioning placeholders without resolving them](../use/secrets-and-values.md#mentioning-placeholders-without-resolving-them)                                                     |
| `kody.secretMounts` and `packageSecrets.get`                               | A `kody.credentials` need and `credential(key)` ([Secret mounts](#secret-mounts-for-bundled-dependents)). `credential()` never opens a session-scope Key, so save a session-scope value as an org Key first                                                                                       |
| Name picks (`credentials: { github: 'work' }`, `--credential github=work`) | ID picks (`{ github: { id } }`, `--credential github=id:<credential id>`) so a rename never changes the result                                                                                                                                                                                    |

The gateway rules that existing legacy code still relies on are in
[Legacy placeholders](../use/secrets-and-values.md#legacy-placeholders).

## Where to go next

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
