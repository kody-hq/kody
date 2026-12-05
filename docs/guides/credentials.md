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

A credential is anything Kody uses to reach a service for you: an API key, an
OAuth connection, an MCP server, a webhook URL, a username and password, or a
signing key. Credentials belong to an org (or to you, as personal credentials)
and show up together on your org's **Credentials** page.

Code names a credential and requests an operation rather than reading the stored
value. For a fetch, the gateway fills the outgoing request; see
[Requests with credentials](#requests-with-credentials) for host checks and the
limits of echo redaction. A
[signing credential](../../packages/worker/src/credentials/credential-client.ts)
returns a signature, not the key. Treat a signed bearer token like any other
bearer token.

> [!WATCH] https://www.youtube.com/watch?v=YlbJd-amFoQ Watch: Kody packages and
> credentials: declare, map, and lock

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

Every credential has:

- **name**: a label, such as `work` or `personal`.
- **ID**: the stable identity used in picks and mappings. Renaming a credential
  does not change its ID.
- **scope**: who owns it, seen from the run's org. `org` means the run's org
  owns it: every Key, login, OAuth connection, or MCP server stored in that org
  reads `org`, including a credential saved with `secretSet({ scope: 'user' })`
  and a Key bound to the package. `personal` means it is the caller's own
  personal credential, stored in their personal org and granted to this org one
  org at a time. In your personal org, your own credentials read `org`. See
  [Scope in code](#scope-in-code).
- **provider**: an optional slug such as `github`. Package needs match on it.
- **hosts**: the only hosts the value may be sent to, over HTTPS. Hosts live on
  the credential, never in a package manifest, so publishing or forking a
  package cannot widen them.
- **inject** (Keys used through `credential()`): where the value goes, a header,
  Basic auth, or a query parameter. The default is
  `Authorization: Bearer {value}`.

## Requests with credentials

Declare a credential need for each service the package uses. The owner maps the
need to a credential ID, then Kody supplies the value only at the network
boundary. Use a Key for header, Basic auth, or query placement; a URL credential
for a webhook URL or fixed secret URL prefix; and a Login credential for a token
exchange.

Existing packages that use legacy placeholder references keep running during
migration; see [Migrating from placeholders](#migrating-from-placeholders). New
code declares needs and calls `credential(key)`.

```ts
import { credential } from 'kody:runtime'

export default async function listRepos() {
	const github = await credential('github')
	const response = await github.fetch('https://api.github.com/user/repos')
	return response.json()
}
```

- The request must be HTTPS and its host must be one of the credential's hosts.
  Otherwise the client throws `host_not_allowed` or `insecure_transport`; the
  value is never sent.
- You approve a Key's hosts on the approval link your agent sends
  (`/@<org-slug>/-/connect/secrets`). A Key with no approved hosts sends
  nowhere.
- To change a Key's or an OAuth connection's hosts later, open it on the
  Credentials page and choose **Edit hosts**. Enter host names only (such as
  `content.dropboxapi.com`); Kody sends credentials only over HTTPS, with no
  wildcards, ports, or paths. An OAuth connection always keeps its API base and
  token hosts; a connection to a built-in app keeps the hosts Kody sets for it.
  Each change is recorded in the org audit log. Agents cannot edit hosts.
- The gateway
  [redacts echoed credential values](../../packages/worker/src/mcp/secrets/echo-redaction.node.test.ts)
  in the response. A value with at least 12 characters and 5 distinct characters
  is eligible for substring redaction. For a shorter or repetitive value, the
  gateway matches standalone occurrences and leaves embedded occurrences (such
  as digits within an ID) intact. For a full JSON body it matches these weak
  values inside strings, not JSON numbers. A response to a request filled with a
  weak value carries an `x-kody-secret-redaction-warning` header, which
  sandboxed runs copy to the log.
- [Run output redaction](../../packages/worker/src/mcp/secrets/execution-secret-redactor.node.test.ts)
  applies to values tracked by the run. It matches standalone weak values in
  results and logs, including inside strings in JSON text. It warns when
  standalone matching leaves an occurrence intact. In errors it masks tracked
  values even inside longer text.

The client places the value where the credential says (its **inject**: a header,
Basic auth, or a query parameter, or the URL, login, or OAuth flow of its kind).
Code never decides where a value goes. Each Key also stores a **fill placement**
(headers, optionally named; query; path; and/or body), which the owner edits on
the credential detail page. An approved request profile that puts a Key in the
body or path needs that part allowed there too.

A placement refusal can include a link such as
`/@<org-slug>/-/connect/secrets?name=<key>&placement=body`. The page shows the
credential, requested parts, and the "host may store this" warning. The
[approval handler](../../packages/worker/src/app/credential-placement-approval.ts)
requires Write on the credential. A link with
`scope=package&packageId=<package-id>`
[targets that package's own Key, not a same-named org Key](../../packages/worker/src/credentials/secret-placeholder-request-placement-package-scope.node.test.ts).

For an org Key, agents can ask for approval using the
[read-only `credentialPlacementApprovalLink` capability](../../packages/worker/src/mcp/capabilities/secrets/credential-placement-approval-link.ts)
(MCP `api`, or
`kody api credentialPlacementApprovalLink --params '{"name":"plaidSecret","parts":["body"],"hosts":["production.plaid.com"]}'`).
Include `hosts` to ask for host approval on the same page. Other refusals link
to the credential's fill placement setting
(`/@<org>/-/credentials/<credential>#fill-placement`).

### Approve an exact request

For new Key integrations that need a JSON body field, a URL path segment, or
several credentials in one request, use an approved request profile and
`credential(key).fetch()`. A profile describes the package, destination, method,
and credential locations. It is separate from the Key's allowed hosts and **Fill
placement** settings. The
[credential client](../../packages/worker/src/credentials/client-resolver.ts)
refuses a body or path profile request until the owner also allows the matching
part under **Fill placement**.

An org Owner with credential Write access saves or removes the JSON profile
under **Approve an exact request** on the Key's page
([approval handler](../../packages/worker/src/app/credential-placement-mutation.ts)).
See [approved request profiles](../contributing/credential-request-profiles.md)
for the three profile types.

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

A relative URL resolves against the credential's first exact host. An absolute
URL must be on one of its hosts. If code sets the header the credential injects,
the credential's value replaces it. Redirects are followed by the client, and
the credential only travels to its own hosts. A 401 or 403 response carries an
`x-kody-credential-hint` header naming the inject shape (for example
`header Authorization Bearer`), never the value.

`credentials(key)` returns an array of clients for a need declared with
`multiple: true`.

The client's type is `KodyCredentialClient`, exported from `kody:runtime`
(`import type { KodyCredentialClient } from 'kody:runtime'`). Use it to type a
helper that takes a client, and call `credential('key')` with a literal key
where the client is opened (the same goes for `credential.visitor('key')`):
publish refuses code that passes `credential`, `credentials`, or
`credential.visitor` itself around at run time, but type-only uses such as
`typeof credential` are fine
([stamp rule](../use/packages.md#declare-what-a-stamped-package-may-use)).

### Scope in code

`client.scope` uses the same two values as `credentialList` and call maps: `org`
or `personal`, relative to the run's org. `secretSet` and `secretList` use a
different word, the storage scope (`user`, `package`, or `session`), which says
where a Key is stored, not whose it is. A `user`-scope Key is an owner-level Key
of the org it was saved in; `user` alone does not make it a personal credential.
It reads `personal` only when its owner grants it from their personal org to a
team org and it runs there (see the table).

| Credential                                                                   | `secretList` scope            | `client.scope`                 |
| ---------------------------------------------------------------------------- | ----------------------------- | ------------------------------ |
| Key saved with `secretSet({ scope: 'user' })` in the run's org               | `user`                        | `org`                          |
| Key saved with `secretSet({ scope: 'package' })` for the running package     | `package`                     | `org`                          |
| OAuth connection or MCP server in the run's org                              | not listed                    | `org`                          |
| Your `user`-scope Key in your personal org, run in your personal org         | `user`                        | `org`                          |
| Your `user`-scope Key in your personal org, granted to and run in a team org | `user` (in your personal org) | `personal`                     |
| Key saved with `secretSet({ scope: 'session' })`                             | `session`                     | never opened by `credential()` |

Most package code should not branch on `scope`. Kody already picked the
credential and checked that the run may use it, and both scopes fetch the same
way. Use it for labels, logs, or results that say whose account was used:

```ts
import { credential } from 'kody:runtime'

export default async function checkPortal() {
	const login = await credential('portal')
	// Do not refuse a login because scope is 'org': a credential saved with
	// secretSet({ scope: 'user' }) in the run's org reads 'org'.
	const response = await login.fetch('/api/me')
	return {
		account: login.scope === 'personal' ? `${login.name} (yours)` : login.name,
		ok: response.ok,
	}
}
```

To require one specific credential, declare the need with a `provider` and
`kind`, and let the caller map it by `{ id }` (see
[Picking a credential](#picking-a-credential)) instead of checking `scope` in
code.

### Declare needs in `kody.credentials`

A package lists the credentials it needs in `package.json`. Each need has a
provider (which defaults to the key) and a required description that tells the
person choosing a credential why the package wants it.

```json
{
	"name": "@you/pr-digest",
	"exports": { "./summarize": "./src/summarize.ts" },
	"kody": {
		"description": "Summarize open pull requests every morning.",
		"credentials": {
			"github": { "description": "Read pull requests to summarize them" },
			"slack": { "description": "Post the summary to a channel" }
		}
	}
}
```

`kind` is optional. Without it, any credential for that provider that can make
requests matches: a Key such as a personal access token, an OAuth connection, or
a login. `credential('github')` picks the right path for whichever one is used
(placing the Key's header, refreshing an OAuth token once on a 401, or running
the login exchange), so the package code is identical for a PAT and for OAuth.

Declare `kind` only when the package needs a specific shape:

```json
"credentials": {
	"github": { "description": "Read pull requests to summarize them" },
	"apple-music": { "kind": "signing", "description": "Sign developer tokens" },
	"linear": { "kind": "mcp", "description": "Create issues for failing checks" },
	"alerts-bot": { "kind": "url", "provider": "telegram", "description": "Post alerts" },
	"google": { "kind": "oauth", "multiple": true, "description": "Calendars to include" }
}
```

- `signing` for `sign()`, `mcp` for `callTool()`, `url` for a whole-URL secret,
  or `oauth` when the provider only works through OAuth (Google user data, for
  example).
- A second account from the same provider gets its own key with an explicit
  `provider`.
- `"prefix": true` makes a need also cover names that are its key, a hyphen,
  then a purpose: `"google": { "prefix": true, ... }` covers `google` and
  `google-work`, not `googlework` or `github`. It exists for legacy code that
  takes an account name at run time and references the credential by that name
  (see [Migrating from placeholders](#migrating-from-placeholders)).
  `credential(key)` still takes the exact key; new code declares one need per
  account and lets the caller pick with a call map. It is valid with no `kind`,
  or `secret` or `oauth`. There is no wider wildcard.
- Write these slots by hand for a legacy package that builds names at run time
  from `account` or `secretName` parameters. Publish checks that each slot has a
  description and a valid `prefix`, and that the static scanner's
  [recognized names and conventions](../../packages/worker/src/credentials/credential-stamp.node.test.ts)
  match an exact or prefix slot. At run time a package subject to credential
  declaration enforcement
  [cannot use a name outside its slots](../../packages/worker/src/credentials/credential-need-enforcement.node.test.ts).
  Callers can keep passing `account` or `secretName`.
- Needs have no hosts or inject fields (those belong to the credential). An
  optional `placement` on a need is the reviewable default for package-scope
  secrets that need inserts as that name (Connect / `secretSet` when no row
  exists yet), instead of headers-only. Disconnect clears the value but keeps
  the row and placement; reconnect fills the same record so placement wins over
  the manifest default. Delete removes the credential entirely; a later Connect
  is a new insert. Package runtimes cannot set placement themselves; the owner
  can edit it on the credential detail page.

### Choose who supplies a package credential

When the `package-credential-suppliers` flag is on, a need can declare
`supplier: "publisher"` or `supplier: "executor"`. A publisher need is set by
the package publisher with an org-level mapping. It cannot be set by a
per-person or per-trigger mapping, and a visitor cannot resolve it from their
own credentials. An app uses it with `credential("key")`.

An executor need is chosen by each person who uses the app. Its consent scope is
`need:<key>`. The app resolves only the credential IDs selected for that need in
that person's live Sign in with Kody grant. It does not fall back to the
publisher's credentials, the visitor's personal defaults, or automatic matching.
A mapped credential is rechecked for live Use access on every call.

`kody.credentials` is where a credential need and its supplier are declared. An
executor need gets its own `need:<key>` consent scope from that declaration and
needs no `kody.app.visitorNeeds` entry. A `kody.app.visitorNeeds` entry whose
`credential` names an executor need is accepted as an alias for it; it cannot
name a publisher need. Use `kody.app.visitorNeeds` for capability needs.

In app code, open an executor need with `credential.visitor("key")`. Plain
`credential("key")` never reads the visitor's pick. Inside an app it is refused
with `credential_denied`, naming `credential.visitor`. In a direct run (execute,
a job, or another package calling it) the person running it is the executor, so
`credential("key")` resolves their own credentials.

To check whether the flag is on for an org, call `packageGet` on one of its
packages: `credentials.suppliersEnabled` is `true` when it is. While it is
`false`, `supplier` and `required` are ignored and needs resolve without a
supplier.

`packageGet` also lists `credentials.invalidSlots`: published `kody.credentials`
slots that fail the current slot schema, each with its validation message.
Nothing fills those slots; fix them and republish.

When a need is `unbound`, its `packageGet` entry lists `nearMisses`: credentials
you can use that are named exactly like the need but did not fill it, each with
the reason (`no_provider`, `provider_mismatch`, or `kind_mismatch`) and the fix,
such as setting the credential's provider with `credentialUpdate` or mapping it
with `credentialMappingPropose`. Name alone fills a need only for a Key stored
for that package; a Key that is merely locked to the package still needs the
need's provider or a mapping. An unbound `credential("key")` error names the
same near misses. Values are never included.

Executor needs default to required. Set `required: false` to make a need
optional. Required needs cannot be skipped in consent, and the app does not
serve until the visitor has connected a usable credential. A direct run that
cannot resolve a required executor need fails before execution with
`credential_required`, naming the need. Inside an app, an executor need without
its grant mapping fails with `credential_unbound`; it never falls back to the
publisher's credential. `required` is valid only for executor-supplied needs.
The older `ownerCredentialForVisitors: true` setting keeps its meaning as a
publisher-supplied alias. A need with no supplier keeps the existing package
behavior.

### Publisher-supplied credentials in apps

Package apps use the publisher's credentials for every visitor.
`ownerCredentialForVisitors: true` still parses on a need as a leftover alias
for `supplier: "publisher"`. Omit it on new packages. See
[Packages](../use/packages.md#publisher-supplied-credentials-in-apps).

Publisher-supplied needs and needs shared with visitors are **unmappable**: they
always act as your org. While a package has one, only org Owners can push,
publish, or change it, and sharing Contribute or Manage warns by credential
name. An Owner can allow a specific collaborator per grant. See
[Unmappable credentials](./package-sharing.md#unmappable-credentials).

## Renaming a credential

Secrets, OAuth connections, and MCP servers rename in place. Rename a secret by
editing **Name** on its page; rename an OAuth connection or MCP server with
**Rename** on its credential page. Or call `credentialUpdate` with the
credential id and a new `name`:

```json
{
	"operationId": "credentialUpdate",
	"params": {
		"credential_id": "cred_…",
		"name": "work-google"
	}
}
```

The credential keeps its id, so grants, package credential mappings, trigger
overrides, `--credential key=id:<credential id>` picks, read history, and audit
history stay attached. OAuth tokens and MCP OAuth state carry over; nothing
needs reconnecting. The
[`credentialUpdate` handler](../../packages/worker/src/mcp/capabilities/secrets/credential-update.ts)
requires Write on the credential and records the rename as `credential.renamed`
in the audit log.

Rules for the new name:

- Secrets: letters, numbers, dots, underscores, hyphens; unique in the scope.
- OAuth connections: lowercase letters, numbers, dots, underscores, hyphens, up
  to 100, not starting or ending with a hyphen. The `kody-sealed.` prefix is
  reserved.
- MCP servers: lowercase letters, numbers, and dashes, up to 64.
- OAuth connections and MCP servers
  [share one namespace in the org](../../packages/worker/src/credentials/credential-rename.node.test.ts),
  so a name either already uses is refused.

References by name do not follow, and there is no alias for the old name:
`--credential key=<old name>` picks, `credential.named('<old name>')`,
name-based legacy placeholders, and package or execute code that names the
credential fail until you update them, or resolve to a different credential if
another usable credential takes the old name. Mappings, `credential(key)` needs,
and legacy secret placeholders that resolve through a mapping use the ID and
keep working. Pick by id (`--credential key=id:<credential id>`) in scripts so a
rename, or a new credential that later takes the old name, never changes what
they resolve to.

Vault bindings
[cannot be renamed](../../packages/worker/src/credentials/credential-rename.node.test.ts):
their name is the provider id that the provider package declares
(`kody.secretProvider.id`).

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
Key (`secret`) — the same Key a webhook `verification.secretName` already uses —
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

- `{ type: 'timestamp.body', timestamp, body }` — signs the exact timestamp
  token (a string), a period, and the raw body.
- `{ type: 'url.form-sorted', url, body, formFields }` — signs the exact URL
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

Your agent sends a creation link, and you paste the value into the page, never
into chat. Links carry your org in the path:

```txt
https://kody.codes/@acme/-/credentials/new?kind=url&name=alerts-bot&provider=telegram&allowedHosts=api.telegram.org
```

`kind` preselects a kind; add `kindMode=required` to lock it. `name`,
`provider`, `description`, and `allowedHosts` prefill the form. The page saves
Key, URL, login, and signing credentials in place, and hands OAuth and MCP
servers to their own connect flows.

The **Add credential** button on the Credentials page opens the page without a
link. It leads with **Copy prompt**, a short prompt you paste into your agent so
it works out the kind, name, and hosts and hands back a prefilled link. **Create
one manually** opens the same form in place. A link with any prefill skips
straight to the form.

On that form, **Which packages can read it** is **Any package in this org** (the
default) or **Only these packages**, which locks the credential to the packages
you pick (`allowedPackages`). A key that belongs to one package is made from
that package's own **Credentials** tab (**Add a key only this package can
read**), or from a link that names the package (`scope=package&packageId=...`).

Code that already holds a value (a key the package just minted) can store it
with `secretSet`, which also takes `kind`, `hosts`, `login_exchange`,
`provider`, and `inject`. Whoever supplies a value decides where it may go, so
`kind` and `hosts` are set together with the value.

## Picking a credential

You can have several credentials for the same provider, such as `work` and
`personal`. When code calls `credential(key)`, Kody uses the first of these that
applies:

1. The caller's credentials map for this run.
2. A stored mapping for the trigger that started the run.
3. Your default mapping for the package, then the org's default.
4. The one credential you can Use that matches the need.

Kody never guesses between two matches. Zero matches is `credential_unbound` and
two or more is `credential_ambiguous`.

Pass a map on `execute` next to its `code`:

```json
{
	"code": "import action from 'kody:@you/pr-digest/summarize'\nexport default (params) => action(params)",
	"credentials": {
		"github": { "id": "github-credential-id" },
		"slack": { "id": "slack-credential-id" }
	}
}
```

Get IDs from the Credentials page or `credentialList`. For a `multiple` need,
provide an array of ID picks; `[]` picks none on purpose. On `execute`, a key
that no package in the run declares gets a warning, not a failure. The CLI takes
the same picks:

```bash
npx @kodycodes/cli execute --invoke kody:@you/pr-digest/summarize \
  --credential github=id:github-credential-id --credential slack=id:slack-credential-id
```

A pick grants nothing. It chooses only among credentials you can already Use.
Running code through a client needs your Use on the credential; a package's
identity never grants access on its own.

Defaults and trigger mappings are stored on the package you run (the entry
package), including needs it inherits from its dependencies. When a dependency
calls `credential(key)` in that run, it uses the entry package's mappings (the
first entry that has the need when one run has several, and a caller that is
itself an entry uses its own), and a creation link names the entry package. A
mapping stored on the dependency applies only when you run the dependency
itself. Agents propose changes with `credentialMappingPropose`; you approve them
on the package's approval page or its **Credentials** tab.

To build one shared package that many callers use with their own accounts, see
[Shared packages for many accounts](./shared-packages.md).

A Key bound to one package fills only that package's own `credential()` calls,
so map an org or personal credential for a need the entry package inherits.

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

When a need has no usable credential, or more than one, the error carries
`createUrl`: a link to the creation page prefilled for that need, so an agent
can hand you a link instead of a bare error. A name that matches nothing
(`credential_not_found`) carries one too.

```ts
try {
	const github = await credential('github')
} catch (error) {
	if (error.code === 'credential_ambiguous') {
		// error.options: [{ name: 'work', scope: 'org', … }, { name: 'personal', … }]
		// error.retryWith: [{ credentials: { github: { name: 'work', scope: 'org' } } }, …]
	}
	if (error.code === 'credential_unbound') {
		// error.createUrl: https://kody.codes/@acme/-/credentials/new?provider=github&…
	}
	throw error
}
```

`credential.named(name)` picks by exact name in ad hoc code and in unshared
packages in your personal org. Shared packages declare needs instead.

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

A Key, OAuth connection, or MCP server in your personal org is a personal
credential. Grant it to a team org with `credentialOrgGrant`. It then works in
that org only in your own runs, through `credential(key)` (and legacy name
references during migration). For name lookups, an org credential with the same
name wins first; a call-map `id` pick always selects that exact credential.
Nobody else there can use it, Owners and Automation included.
`credentialOrgRevoke` removes the grant.

There is no "assign to org" control that moves a credential from one workspace
to another. If a connection or secret was created under the wrong workspace,
reconnect or create it under the right org (use that org's Credentials / Connect
pages, or pass `--org` / `?org=`). Granting a personal credential into a team
org shares it for your own runs there; it does not transfer ownership.

Grant APIs (`credentialOrgGrant`, `credentialOrgRevoke`,
`credentialOrgGrantList`) are in
[Personal credentials in a team org](../use/secrets-and-values.md#personal-credentials-in-a-team-org).

When a team org has registered an OAuth app, each Member can connect their own
account through it (**Connect your own account** on the app's page, or
`/connect/oauth?org=<org>&app=<app>&mode=personal`). The connection is yours and
lives in your personal org, but it is pinned to that org: it is granted there
automatically, can never be granted anywhere else, and works only in your own
runs in that org. The org's client secret stays with the org. Org Owners can see
who connected (member, account label, date) and revoke a connection, but never
use it or read its tokens. Revoking, leaving the org, or deleting the app wipes
it and revokes it with the provider where the provider supports that. See
[OAuth](./oauth.md#connect-your-own-account-through-an-orgs-app).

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
