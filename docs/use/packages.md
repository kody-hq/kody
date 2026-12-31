# Packages

Repos are Kody's durable home for versioned source; a **package** is a repo with
runtime surfaces activated (see [Repos](./repos.md)). Activation is explicit: a
root `package.json` alone does not make a plain repo a package —
`repoPromoteToPackage` (or creating through the package lanes) does.

A saved package is a repo-backed module rooted at `package.json`. Standard
package fields describe the package surface, and `package.json#kody` holds the
Kody-specific metadata.

### Repositories page vs `package` in the API

In the web UI, the workspace list is **Repositories** (`/@slug/-/repositories`).
It shows plain repositories and packages together. A **repository** is the git
home; a **package** is a repository with a Kody package manifest. The API, CLI,
and ids keep names like `packageList`, `packageSave`, and
`guide:package_authoring`. For package work, open **Library → All work**
(`/@slug/-/library`). Hosted apps (`kody.app.entry`) also appear on **Library →
Apps** (`/@slug/-/apps`). The public catalog at `/community` is titled **Public
packages**; back links name that page when you leave someone else's listing.
Your own package pages link back to **Repositories**.

Packages are not integrations or MCP servers. See
[Packages, integrations, and MCP servers](../guides/packages-integrations-mcp.md)
when those three look interchangeable.

## Mental model

A package (exports, apps, subscriptions, jobs, webhooks) is the saved-entity
unit across search, execute, repo editing and hosting: a repo with the package
extension. State is **source** (`package.json` is the source of truth; Artifacts
plus D1 `entity_sources`), **config** (`package.json#kody`, including declared
needs in `kody.credentials`), **storage** (`packageStorage()`, for durable data
and non-secret knobs) and **jobs** (`kody.jobs`; D1 rows plus a job-scoped
scratch bucket). Open a scoped client with `credential(key)`. Realtime app
facets are internals, not persistence.

**Package page.** Everyone with access sees **Repo** and **Files**
(`/@username/:name/tree/:ref`, public or private). Owners also see
**Credentials**, **Default mappings** and **Triggers**; **Collaborators** needs
Manage on access; **Connected people** needs Manage on a package with an app and
lists grants across that package's apps. **Settings**
(`/@username/:name/settings`) has three independent controls: **Visibility**
(internet-visible versus signed-in app use), **Source sharing** (public versus
private source and forks) and **Public release** (the live commit). Making a
Community-listed package internet-visible asks for confirmation, since anyone
could then use the app as the person it runs as. Public listings expose a
read-only
[`.git` clone URL](./community-packages.md#clone-a-public-package-read-only-git).

**Package page** (off by default) sends browser visitors to the hosted app with
a temporary redirect: its verified custom hostname or `name--username.kody.run`.
Managers still see the page, and `?stay` shows it to anyone with access.
Markdown, API, MCP, and CLI reads are unchanged. Signed-out visitors to a
private package with an internet-visible app go straight to the app if enabled;
otherwise they get a 404. Agents set `packageUpdate` with
`changes.redirect_page_to_app`.

See [webhooks](./webhooks.md), [granting access](../guides/package-sharing.md)
and [package skills](../guides/package-skills.md).

### Package state model

The four state parts above; see [Package storage](#package-storage) and
[Package-owned jobs](#package-owned-jobs).

## `package.json`

`package.json` is the manifest and source of truth.

| Field                 | Meaning                                                                                                                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                | Required scoped identity `@scope/<leaf>`; scope is the permanent account username (also in `{username}.kody.run` and `{username}@` email), leaf is the URL slug. Look up by name or leaf; `package_id` only when unknown or for a stable ref, never both |
| `private`             | Ignored npm leftover. **Source sharing** is `packageUpdate` `changes.visibility` (default private); **Visibility** is hosted-app use                                                                                                                     |
| `exports`             | Import/export map; omitted means none (`{}`), for example a data-only app                                                                                                                                                                                |
| `kody.description`    | Public tagline (80 to 120 characters ideal, max 200), outcome phrasing ("Send transactional email via Resend"); details go in README, Intent, `searchText`, export docs                                                                                  |
| `kody.tags`           | Tags                                                                                                                                                                                                                                                     |
| `kody.category`       | `integrations`, `examples`, `productivity`, `apps` or `utilities`; omitted infers from tags like `github` or `zero-auth`, else Other                                                                                                                     |
| `kody.searchText`     | Longer search text                                                                                                                                                                                                                                       |
| `kody.dependencies`   | Static `kody:@` imports (`{ "@scope/package": "*" }`)                                                                                                                                                                                                    |
| `kody.credentials`    | [Credential slots](#credential-slots-kodycredentials)                                                                                                                                                                                                    |
| `kody.secretMounts`   | Legacy, for stale dependents that bundled `packageSecrets.get` ([secret mounts](../guides/credential-migration.md#secret-mounts-for-bundled-dependents)); new code uses `kody.credentials`                                                               |
| `kody.secretProvider` | `{ id }` this package can serve; does not bind it ([Custom secret providers](../guides/secret-providers.md))                                                                                                                                             |
| `kody.app`            | [Hosted app](#package-apps)                                                                                                                                                                                                                              |
| `kody.subscriptions`  | [Event subscriptions](#package-subscriptions)                                                                                                                                                                                                            |
| `kody.emits`          | Package-emitted topics                                                                                                                                                                                                                                   |
| `kody.webhooks`       | [Inbound webhooks](./webhooks.md) bound to exports (`webhookUrlMint`, `webhookUrlApply`)                                                                                                                                                                 |
| `kody.jobs`           | [Package-owned jobs](#package-owned-jobs)                                                                                                                                                                                                                |
| `kody.machine`        | [Machine access](#machine-access-kodymachine)                                                                                                                                                                                                            |

### Credential slots (`kody.credentials`)

`kody.credentials` names each credential the package needs. Publish validates
the block. A slot does not pick the credential: the owner maps each need to a
credential ID, and code reads it with `credential(key)`. Name each slot after
the service (`github`, `resend`), not after a stored credential name. Every
kind, including the opt-in types (`url`, `login`, `signing`), is in
[Credentials](../guides/credentials.md#the-kinds).

```json
{
	"name": "@acme/calendar-digest",
	"exports": { ".": "./index.ts" },
	"kody": {
		"description": "Email a weekly digest of Google Calendar events.",
		"credentials": {
			"google": {
				"kind": "oauth",
				"provider": "google",
				"multiple": true,
				"description": "Google accounts whose calendars go in the digest."
			},
			"resend": {
				"kind": "secret",
				"provider": "resend",
				"description": "Resend API key that sends the digest email."
			}
		}
	}
}
```

- Slot names start with a letter and use letters, numbers, `.`, `_`, or `-` (max
  64). Prefer naming a slot after its provider (`github`, `resend`); publish
  adds an informational note for a key that is not a provider slug
  (`^[a-z0-9-]+$`) and never fails for it.
- `kind` is optional
  ([Credentials](https://kody.codes/docs/credentials#declare-needs-in-kody.credentials)):
  omit it for any fetch-capable credential for that provider (Key/secret such as
  a PAT, oauth, login); declare it only when a specific shape is needed
  (`secret`, `oauth`, `mcp`, or the opt-in types `url`, `login`, and `signing`).
  When `kind` is omitted, matching accepts any fetch-capable credential for the
  provider; a declared `kind` narrows matching to that kind. `provider` is
  optional and defaults to the key; a second account from the same provider gets
  its own key with an explicit `provider`. `description` is required, never
  affects matching, and says why the package wants access. `multiple: true`
  means the package uses several accounts at once. `prefix: true` makes the need
  also cover names that are its key, a hyphen, then a purpose (`google` covers
  `google-work`) for credentials the package fills by name, including names it
  builds at run time from an `account` or `secretName` parameter (publish checks
  that each name the source can build matches the key or the prefix); see
  [credentials](https://kody.codes/docs/credentials#declare-needs-in-kody.credentials).
  A typical need looks like
  `"github": { "description": "Read PRs to summarize them" }`. A need can also
  declare `supplier: "publisher"` or `supplier: "executor"`, and executor needs
  may set `required`. See
  [Choose who supplies a package credential](../guides/credentials.md#choose-who-supplies-a-package-credential).
- `kind: "secret-provider"` declares a custom secret provider package instead of
  a saved credential: `package` is required and names the saved provider package
  (for example
  `"vault": { "kind": "secret-provider", "package": "@you/onepassword-provider", "description": "..." }`).
  It lets a stamped package use legacy provider placeholders for the provider id
  that package declares, while the org binds that package; each ref still needs
  a per-package grant. It takes no `provider`, `multiple`, `supplier`,
  `required`, `ownerCredentialForVisitors`, or `placement`, and mappings and
  call maps skip it. See
  [Legacy provider placeholders](../guides/secret-providers.md#legacy-provider-placeholders).
  New packages use a vault-backed Key through an ordinary need.
- Publish rejects any other key or a missing required field and names the slot.
  If a later rule rejects a slot in a version that is already published, the
  package still loads with its other slots.
- Each publish stores the package's needs closure: its own slots plus those of
  the packages it statically imports through `kody:@`, as they were at this
  publish. A key that the package and a dependency declare with a different
  `kind` or `provider` fails the publish and names both; give one a different
  key. Omitting `kind` is compatible with a dependency that declares a
  fetch-capable kind (the declared kind is kept).
- `packageGet` returns that closure as `credentials.needs`, each need with how
  it resolves for you: `status` is `ready` (a default mapping, yours and then
  the org's, names a credential you can Use, or exactly one credential you can
  Use matches the need's kind filter and provider, or one Key bound to this
  package is named exactly like the need key; `autoPick` names it), `ambiguous`
  (several match and neither a default mapping nor a package-bound Key named for
  the need picks one), or `unbound` (none, or a default maps the need to no
  credential on purpose). Mapped or automatic picks can report `expired`.
  `source` says which: `mine`, `org`, or `auto`. An executor need instead
  reports `status: "executor_supplied"`, `source: "visitor"`, and
  `autoPick: null`; this is not a check of a visitor's grant. `yourOptions`
  lists usable provider matches (name, `org` or `personal` scope, hosts). For an
  automatically resolved need that is unbound, `nearMisses` explains why a
  same-named credential did not match. Needs inherited from a dependency carry
  `from`.
- To choose which credential a need uses, an agent calls
  `credentialMappingPropose` with org defaults, your own defaults, or mappings
  for your instance of a trigger. It writes nothing and returns an approval
  link. The mappings apply when you open the link and click Approve, which
  applies them all at once and turns on any trigger they map.
- Optional `placement` on a slot declares which request parts that package-scope
  secret may fill (headers, query, path, and/or body). It is reviewable at
  publish and applied when the secret is inserted (Connect or `secretSet` when
  no row exists yet), instead of the headers-only default. Disconnect clears the
  value but keeps the row and placement; reconnect fills the same record so
  preserved placement wins over the manifest default. Delete removes the
  credential; a later Connect is a new insert. Package runtimes cannot set
  placement themselves; the owner can edit it on the credential detail page.
  Without a declaration, new package-scope secrets default to headers-only. See
  [Requests with credentials](../guides/credentials.md#requests-with-credentials).
  The fetch gateway refuses a fill outside the credential's placement; query,
  path, and body also need the owner's opt-in on the credential page.

#### Declare what a stamped package may use

Declare every credential your package uses in `package.json#kody.credentials`.
Each declaration must have a description. The publishing agent certifies that
the list is complete, including names computed at runtime. Publish does not scan
source to infer credentials and always stores a stamp, even for an empty list. A
stamped package may use only the credentials its `kody.credentials` closure
declares. That includes a run by the package's author. It covers
`credential(key)` / `credentials(key)`, `secretJwtSign`, and legacy placeholder
and vault references (declare a vault provider with a `kind: "secret-provider"`
slot). An undeclared use fails with `credential_need_undeclared`, naming the
package and the key to add. For credential selection, a slot with no `kind`
accepts only fetch-capable kinds (Key, OAuth, or login). Declare
`kind: "signing"` to sign JWTs or use other signing-only operations. HMAC
signing works with either a Key or a signing credential. A signing slot can
satisfy the declaration check for `secretJwtSign` and legacy secret references,
but both look up a stored Key (`kind: "secret"`), not a signing credential.
Slots that imports declare count too. `integrationTokenRefresh` may use only a
declared integration name. A limited package cannot use `credential.named()`.

A literal call like `kody.mcp.home.$tools.court_get_status(input)` needs a
`kody.credentials` slot keyed by the server name, `home`. The declaration check
accepts any slot kind except `secret-provider`; use `kind: "mcp"` for a server.

```json
{
	"kody": {
		"credentials": {
			"home": { "kind": "mcp", "description": "Read court status." }
		}
	}
}
```

An unstamped package is limited to declared needs too, except when its author
runs it in their personal org and it is neither an unadopted Community fork nor
internet-visible. Team-org packages, Use collaborators' runs, unadopted
Community forks, and internet-visible packages are limited even without a stamp.
Design record:
[ADR 0068](../contributing/decisions/0068-credentials-own-placement-scoped-clients.md).

#### Credential clients

A package (or ad hoc execute) asks for a client for each declared need. The
client never holds the value: the credential decides where its value goes, and
it is sent only to the credential's hosts over HTTPS.

```ts
import { credential } from 'kody:runtime'

const resend = await credential('resend')
await resend.fetch('/emails', { method: 'POST', body: JSON.stringify(email) })
```

- `credential(key)` picks the one credential you can Use with the need's kind
  and provider (an undeclared key is read as a provider in ad hoc code and your
  own unstamped packages). A stamped package may use only a declared key. The
  call rejects with an Error carrying `code` (`credential_unbound`,
  `credential_ambiguous`, `credential_not_found`, `credential_need_undeclared`,
  `credential_denied`, `credential_rate_limited`, `invalid_request`,
  `host_not_allowed`, `insecure_transport`) and `retryWith`, a list of picks to
  retry with.
- The client has `name`, `scope`, `kind`, and `hosts`, plus `fetch` (secret,
  oauth, url, and login credentials), `sign` (signing credentials and Keys for
  HMAC), or `callTool` (an org MCP server). A relative URL resolves against the
  first host. A header the credential places replaces one the code set. `fetch`
  follows redirects itself and keeps the credential off any other host; an OAuth
  client refreshes once on a 401. A `url` credential's client returns a redirect
  response as it is instead of following it, and its request path and query
  can't carry legacy placeholders. A 401 or 403 carries `x-kody-credential-hint`
  naming only the credential's shape (for example
  `header Authorization Bearer`).
- `credential.named(name, { scope })` picks by exact name. It works only in ad
  hoc execute and in unstamped packages of your personal org that are not listed
  in Community. A stamped package refuses it.
- The caller picks among several matches with a `credentials` map on `execute`:
  `{ github: 'work', google: ['work', 'personal'], x: { name: 'work', scope: 'org' } }`.
  A pick's kind must match when the need declares one, and its provider must
  match when both have one. `credentials(key)` returns every pick for the key
  (`[]` picks none on purpose); without a map entry it returns the one match,
  never "all of them". The map is checked before code runs: on `execute`, a key
  no package in the run declares is a warning. A package's `credential(key)`
  resolves the same need the check used, pinned by the entry package, and a
  dependency's call reads the entry package's stored mappings
  ([how mappings resolve](../guides/credentials.md#picking-a-credential),
  [shared packages for many accounts](../guides/shared-packages.md)). A pick
  with no provider opens with a `hint` to set one. A pick grants nothing; it
  chooses only among credentials you can Use.
- A client works only in the run that opened it. Under `kody execute`, published
  `kody:@…` modules and ad hoc / unpublished `--code` / `--file` modules both
  use `credential` / `credentials` from `kody:runtime` with the same
  CapabilityProxy resolution and gateway placement as hosted (secret values
  never enter local workerd). A CLI whose host `kody:runtime` does not export
  `credential` / `credentials` fails at import time — upgrade `@kodycodes/cli`.
  See the
  [local credential runtime contract](../contributing/contracts/cli-local-credential-runtime.md).

#### Publisher-supplied credentials in apps

Package apps act as their publisher; see
[who the app runs as](../guides/package-apps.md#who-the-app-runs-as). That
person supplies publisher credentials through `credential(key)`. Executor needs
are documented below and in
[Credentials](../guides/credentials.md#choose-who-supplies-a-package-credential).

An internet-visible app acts as its visitor for visitor-owned data: the
signed-in person, or no one for a signed-out visitor or someone outside the org.
A signed-in member with Use can still open org credentials they hold; a
signed-out visitor and anyone without Use cannot. A signed-in visitor (inside or
outside the org) fills an executor need with a credential they pick on consent
and the app reads it with `credential.visitor(key)`. After Allow, someone
outside the org gets a short-lived visit pass that only opens the executor
credentials they approved; storage, capabilities and everything else still treat
them as an anonymous visitor plus identity.

Use `supplier: "publisher"` in authored manifests. Stored versions with the
legacy `ownerCredentialForVisitors: true` still work; publish accepts it with a
deprecation warning. Existing `kody.app.visitorNeeds` entries and their consent
scopes are still supported.

### Machine access (`kody.machine`)

A package whose code uses a machine's named commands, local network destinations
or host folders on an [execution context](./execution-contexts.md) declares them
in `kody.machine`. Each key is the name the machine gives the entry.

```json
{
	"name": "@acme/nas-ops",
	"exports": { ".": "./index.ts" },
	"kody": {
		"description": "Operate the NAS.",
		"machine": {
			"kdocker": {
				"kind": "command",
				"description": "Restart and inspect containers on the NAS"
			},
			"nas": {
				"kind": "lan",
				"hosts": ["192.168.1.10"],
				"ports": [5001],
				"description": "Call the Synology API"
			},
			"runner": {
				"kind": "fs",
				"mode": "rw",
				"description": "Write build output"
			}
		}
	}
}
```

- `kind` is `command`, `lan` or `fs`, and `description` says why the package
  needs it. There is no entry for the unrestricted shell.
- `lan` may list the `hosts` (IP addresses or CIDR ranges, never host names) and
  `ports` it expects, and `fs` gives the `mode` (`ro` or `rw`). These tell the
  person approving what to expect; a run gets what the machine defines.
- A package that uses a named command or local network destination it did not
  declare fails with `machine_need_undeclared`. For host folders the
  [access check](../../packages/worker/src/execution-contexts/commands.ts)
  records missing declarations in the `fs_used` audit event without denying
  access on that basis.
- A machine can give a command, a destination and a folder the same name. To
  declare more than one, use a list with one entry per kind:
  `"nas": [{ "kind": "lan", ... }, { "kind": "fs", ... }]`.
- Declaring grants nothing. The machine defines each entry and its operator
  decides which packages may use it.
- A package declares what its own runs use. Access does not pass through
  imports: the package you run needs the entry, not the helper it imports.
- A package can declare at most 20 entries. `packageGet` returns them as
  `machine.needs`.

### npm dependencies

Runtime `dependencies` (not `devDependencies`) compatible with Workers
([Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/))
are bundled for exports, apps, jobs and handlers during checks and publish
rebuilds, never installed at run time. Unresolvable or unbundlable deps fail
checks. Republish after changing them. Check-runner memory or CPU overruns
usually come from the npm graph: keep the package thin and
[offload](../guides/heavy-work-offload.md), or, if only bundling is too big,
[build outside Kody cloud](../guides/publish-large-packages.md). Known-good:
`p-retry`, `mailparser`, `remark` / `mdast-util-to-markdown`, `googleapis`.

## Package exports

`package.json.exports` is the callable and importable surface. Exports are
normal modules (default, named, or both; helpers and values too). Direct
invocation calls the default export; a named-only export publishes, but direct
invocation fails naming the entry file.

- **Imports.** `kody:@scope/my-package/export-name` resolves **only in your
  org**; another org's package (including `@kody` community packages) is refused
  by publish checks and execute even with a grant. `communityFork` it first.
  Static imports are the default: typed, publish-verified, visible in the graph,
  zero per-call cost. See [Package reuse](#package-reuse).
- **Snapshots.** Saved packages bundle a snapshot of each imported published
  bundle; dependents keep it until they republish. Execute bundles per call and
  always sees current versions.
- **Declarations.** Every direct static `kody:@` import needs
  `"dependencies": { "@scope/my-package": "*" }` in `package.json#kody` (`*` is
  the latest published commit at publish). Mismatches fail checks; type-only
  imports and `.d.ts` files do not count.
- **Dynamic.** `import(packageSpecifier)` only from `execute` for caller-owned
  or forked modules. Use declared static imports for saved package dependencies.
- **`kody:runtime`** is host-owned and request-scoped; artifacts never persist
  it.
- **Typecheck** is opt-in via a root `tsconfig.json`: publish (and
  `kody dev check`) then fails on errors in every `.ts` / `.tsx` reachable from
  exports (including `types` targets), jobs and handlers, with that config
  (TypeScript defaults to `strict`). No `node_modules`, so bare imports (npm,
  `remix/*`, `kody:@…`, `node:*`) are `any`; bundling still resolves them.
  Without it, publish only checks that job and handler entries default export a
  function, and says source is not typechecked. Runs and rebuilds never
  typecheck.
- **Docs.** JSDoc every public export
  ([Export JSDoc](../guides/package-authoring.md#export-jsdoc)); Purpose falls
  back to `Package export.`. Search `package:{id}#{subpath}` returns one export
  contract; `packageGet` returns all exports, signatures, JSDoc, types and
  package-scoped secret FYI (names and `package_id`, never values), not
  `README.md`, `AGENTS.md` or source. Read a file with `package:{id}#{path}`
  (`#L165`, `#L165-L180`, or a heading slug), a repo session, or
  `packageGetGitRemote`.

### Package reuse

1. **Name known when writing → static import**, from execute and packages.
2. **Name is data → `import(specifier)`** of a caller-owned or forked module,
   from `execute` only. Exactly-once work uses [workflows](./workflows.md).
   Static imports cannot form a `kody.dependencies` cycle
   ([Saved package composition](../guides/package-lifecycle.md#saved-package-composition)
   has the errors and patterns).

```ts
import handleEvent from 'kody:@kentcdodds/event-subscriber/handle-event'
import profile from 'kody:@kentcdodds/google/profile'

const result = await handleEvent({ event })
const account = await profile({})
```

`packageStorage()` on a static import reaches the declaring package's bucket.
`kody:@kentcdodds/google` resolves only if it is in the caller's org;
`kody:@kody/google` needs a `communityFork`. To run someone else's live package,
they [grant you access](../guides/package-sharing.md) and you connect to their
org. `packageSubscriptionDispatch` is a smoke test, not composition. External
HTTP callers of an export use [inbound webhooks](./webhooks.md) (one per export,
`webhookUrlMint`, `webhookUrlApply`, `inputMode: "params"`, `Idempotency-Key`).

## Package storage

Each saved package owns one durable bucket in its org
(`storageId = package:{encodeURIComponent(packageId)}`), shared by every member,
job and app of that org. Inspect with `storageQuery` / `storageExport` and
`storage_id: package:<packageId>` (bare ids are rejected).

`packageStorage()` from `kody:runtime` returns
`get`/`set`/`list`/`sql`/`sqlBatch`/`delete`/`clear`/`id`, always bound to the
**declaring** package's bucket:

- Package exports, apps, jobs, subscriptions and workflows use it for their own
  data (run-scoped state under run-scoped keys).
- Ad hoc `execute` has no scratch SQLite; statically import the owning package's
  export, which reads and writes its own bucket in the caller's account. The
  same applies to another package's data.
- Grants are per bundle: importing a package gives the whole bundle access to
  its bucket, so review unadopted community forks before importing.

```ts
import { packageStorage } from 'kody:runtime'

export default async function listItems() {
	const bucket = packageStorage()
	const result = await bucket.sql('select name from items order by name asc')
	return result.rows.map((row) => row.name)
}
```

### Atomic SQL batches

`sqlBatch` runs several statements in one transaction and call:

```ts
const [inserted, totals] = await packageStorage().sqlBatch([
	{
		query: 'insert into items (name) values (?) returning name',
		params: ['new item'],
	},
	{ query: 'select count(*) as total from items' },
])
```

1 to 50 entries, one statement each, at most 100 bound parameters; results match
`sql()` in order. Any failure or limit (combined results 1 MiB) rolls back the
batch; errors name the zero-based index. Read-only batches on a writable handle
still run over the storage entitlement
([tests](../../packages/worker/src/storage-runner.workers.test.ts)). Writable
`sql()` accepts semicolon-separated statements, but only the last may bind or
return rows. Read-decide-write transactions across calls are not supported.

### Read-only package storage

Read-only apps should use `readOnlyPackageStorage()`: same bucket, only `get`,
`list`, `sql` (one `SELECT`, `WITH ... SELECT`, `EXPLAIN` or schema `PRAGMA`),
`id` and `readOnly: true`. Writes fail with "This package storage handle is
read-only, so writes are not allowed."

```ts
import { readOnlyPackageStorage } from 'kody:runtime'

export async function listItems() {
	const result = await readOnlyPackageStorage().sql(
		'select name from items order by name asc',
	)
	return result.rows.map((row) => row.name)
}
```

When every storage use in the app entry's graph is `readOnlyPackageStorage()`,
the approval lists storage as read only, the grant holds `package:read` without
`package:write`, and the app worker rejects all bucket writes. Anything else
(`packageStorage()`, `storageQuery`, `storageExport`, computed `kody[...]`, a
bracket key other than `["readOnlyPackageStorage"]`, or storage use in an
unparseable file) keeps read and write. Jobs, webhooks, exports and execute keep
full access through `packageStorage()`.

**Reads.** `sql(...)` returns at most 1000 rows with `truncated: true`; page
with `LIMIT`/`OFFSET` or a keyset. Truncated `RETURNING` writes still complete.
Scans of 1,000,000+ rows are metered and flagged on `warning`; a read stops
after 1,000,000,000 rows examined ([Execute → Storage](./execute.md#storage)).
Each `get`, `set`, `delete` is independent (no multi-key transaction or
compare-and-swap;
[concurrency patterns](../guides/kody-factory.md#concurrency-and-multi-key-updates)).

### Storage size limits

Buckets are SQLite Durable Objects
([DO SQL limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
plus Kody's). A write past a limit stores nothing.

| Limit                                        | Value                     | Error the caller sees                                                                                                                                                                                                                                                              |
| -------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One string, BLOB, or row (`sql`, `sqlBatch`) | 8 MiB                     | `Storage limit exceeded: one string, BLOB, or row (or one key and value together) can be at most 8 MiB. … string or blob too big: SQLITE_TOOBIG`                                                                                                                                   |
| One key and value together (`set`)           | 8 MiB                     | Same as the row limit                                                                                                                                                                                                                                                              |
| One SQL statement's text                     | 100,000 bytes             | `Storage limit exceeded: one SQL statement can be at most 100,000 bytes. … statement too long: SQLITE_TOOBIG`                                                                                                                                                                      |
| Bound parameters per statement               | 100                       | `sql`: `Storage limit exceeded: one SQL statement can bind at most 100 parameters. … too many SQL variables at offset <n>: SQLITE_ERROR`. `sqlBatch` rejects the entry before it runs with `packageStorage().sqlBatch statement index <n>: Expected at most 100 bound parameters.` |
| `sqlBatch` entries                           | 1–50                      | `packageStorage().sqlBatch allows at most 50 statements.`                                                                                                                                                                                                                          |
| `sqlBatch` combined results                  | 1 MiB                     | `Batch results exceed 1048576 bytes.`                                                                                                                                                                                                                                              |
| Rows returned by one `sql` call              | 1,000                     | No error: `truncated: true`                                                                                                                                                                                                                                                        |
| Rows examined by one read                    | 1,000,000,000             | `storage.sql read stopped…`                                                                                                                                                                                                                                                        |
| All storage in the account (`storage_bytes`) | Your plan's storage limit | `Kody plan limit reached for @<org>: your "<plan>" plan allows at most <limit> storage bytes and you currently have <current>. …`                                                                                                                                                  |
| One bucket                                   | 10 GB                     | SQLite reports the bucket as full (`SQLITE_FULL`)                                                                                                                                                                                                                                  |

Keep values well under 8 MiB (split JSON across rows or keys; bind parameters
instead of inlining). Plan limits count every bucket, job and open repo session.
HTTP calls (`storageQuery` over `/v1`, `kody execute`) cap bodies at 5 MiB
(`Request body exceeds 5242880 bytes.`). The local mock (`--target mock`,
`kody dev`) uses Node SQLite without DO value, statement or parameter limits, so
test large writes hosted.

**Provenance.** Publish stamps each module with its origin package; bucket
access comes only from that record (the running package and its static imports,
transitively through imported exports). Code cannot claim another id. Inline
`execute` has none, so `packageStorage()` throws an actionable error. Importing
A, which imports B, keeps B's code on B's bucket; unrelated exports of A grant
nothing.

**Credentials** follow the same stamp. When A imports B, B's `credential(key)`
resolves against B's declared needs. If B uses a Key stored on B, declaring the
same need on A does not grant A that Key. See
[Package approval](./secrets-and-values.md#package-approval). The
[publish and save warning](../../packages/worker/src/credentials/credential-allowed-packages-publish-warning.node.test.ts)
checks declared untyped or secret needs against user-scope credentials by exact
name or declared prefix. It warns when a match has a non-empty
`allowed_packages` list that excludes the package. This is not a source scan or
a check that the package will actually fill the matched credential.

### Ambient `storage` is not a `kody:runtime` export

Repo checks fail when package source imports ambient `storage` from
`kody:runtime` (type-only imports and `.d.ts` files are exempt). Use
`packageStorage()` instead. Ad hoc execute has no scratch SQLite helper.

## Package apps

Optional. With `package.json#kody.app`, the package is a hosted Worker entry
served on `kody.run` (or a verified custom domain), never the signed-in app
origin, so package JavaScript cannot use `kody_session` or call Kody pages as
the user. **Open app** hands off a short-lived session. Use an app for
interactive UI, browser forms, hosted callback URLs or package-owned backend
behavior. Prove OAuth, secret or third-party API access first
(`guide:integration_bootstrap`).

- `kody.app.entry` default-exports a fetch handler; the host strips the mount.
  Publish rejects `kody.app.runtime`. Frameworks are ordinary `dependencies`
  ([Remix recipe](../guides/package-apps.md#remix-recipe)).
- `kody:runtime` provides `packageStorage()` (the same bucket as exports and
  jobs), `packageSecrets`, `kody`, `createAuthenticatedFetch`, `workflows` and
  `packageContext`.
- Optional `kody.app.client` and `kody.app.assets`
  ([Browser client and static assets](../guides/package-apps.md#browser-client-and-static-assets)).
- Build links from `packageContext.hostedUrl` and `appBasePath`. Code outside a
  request (execute imports, jobs, webhooks, workflows) reads the same fields,
  `null` only without an app; an imported export reads its own package's URL
  ([Package app routing](../guides/package-authoring.md#package-app-routing)).
- Durable Objects and facets are app-internal coordination, not persistence or
  separate primitives.

Everything else: [Package apps](../guides/package-apps.md).

## Attached MCP servers

Enabled MCP servers from `/@<slug>/-/mcp-servers` are `kody.mcp["name"]` in
execute and in package apps, subscription handlers, jobs, workflows and webhook
delivery.

## Package subscriptions

React to built-in Kody topics with `package.json#kody.subscriptions`, keyed by
topic:

```json
{
	"kody": {
		"subscriptions": {
			"email.message.received": {
				"handler": "./src/on-email-message-received.ts",
				"description": "Process stored inbound mail.",
				"filters": {
					"inbox": "support"
				}
			}
		}
	}
}
```

`handler` is required; `description` shows in listings; `filters` is
topic-specific. Handlers run as package modules with `packageStorage()`,
context, secrets and `kody:runtime`, and are rebuilt with the other artifacts.
Discover subscriptions with `packageSubscriptionsList` (optional exact topic);
smoke one with `packageSubscriptionDispatch`
([Synthetic event dispatch](./synthetic-event-dispatch.md)). Topics, payloads
and delivery: [Package subscriptions](../guides/package-subscriptions.md); email
payloads: [Email primitives](./email-primitives.md).

## Package webhooks

Declare inbound webhooks under `package.json#kody.webhooks`, bound to an export.
Declaring opens nothing: `webhookUrlMint`, then `webhookUrlApply`
([Inbound webhooks](./webhooks.md)).

## Package-owned jobs

Recurring schedules live in `package.json#kody.jobs` with package-local entry
modules
([Triggers](../guides/triggers.md#jobs-recurring-schedules-that-travel-with-the-package)).

- The entry's default export receives the job's `params` (set with `jobUpdate`)
  as its first argument on every run, including `jobRunNow`; with none set it
  gets `undefined`.
- Schedule metadata is package-owned (D1 rows keyed to the package); secrets and
  mounts stay keyed by package id; shared data uses `packageStorage()`.
- Each run gets a run-local scratch bucket
  `job:package-job:{packageId}:{encodeURIComponent(jobName)}`.
- Each run (including `jobRunNow`) gets a 5-minute sandbox budget on every plan,
  including imported exports. Outbound `fetch` has its own 5-minute deadline and
  60s idle timeout.
- `jobUpdate` changes schedule, timezone, enabled, kill switch, params and
  `expires_at` (UTC ISO auto-disable; null clears). Name and source change in
  the repo. `jobRunNow` returns `status: "in_progress"` and `run_id` as soon as
  the run starts. Poll `runGet` with that ID instead of starting another run.
  Pass `wait: true` to wait briefly for a `status: "completed"` response with
  the job state and execution result. If the wait expires first, the response is
  still `in_progress`. The same flag works in MCP and the Open API, including
  `kody api jobRunNow --params '{"id":"<job-id>","wait":true}'`. `kody dev job`
  still waits by default; use `--no-wait` with an attached mock dev server to
  get the run ID without waiting.
- The scheduler disables a job at `expires_at`, or when it cannot compute the
  next run (emailing org owners); re-enable at `/@<slug>/-/jobs`.

One-shot runs at a time use a workflow (pass `packageId` from `execute`):

```ts
import { workflows } from 'kody:runtime'

await workflows.create({
	exportName: './my-export',
	runAt: '2027-01-01T16:00:00Z',
	idempotencyKey: 'my-export:2027-01-01',
	params: {},
})
```

See [Workflows](./workflows.md).

## Save and edit packages

Every create or new version needs non-empty root `README.md` (human: what,
prerequisites, setup, done-when, plus a concise `## Intent`) and `AGENTS.md`
(agent: imports, smoke tests, edge cases); publish checks fail otherwise.
Published packages keep running until the next author publish. Update Intent
only when the goal clearly changed; ask if unclear. Details:
[Package authoring](../guides/package-authoring.md).

| Need                  | Use                                                                                                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Git client            | `packageGetGitRemote` (`create: true` with `@scope/leaf` or the leaf registers a stub), clone, push, then `packagePublishExternalPush` |
| No git client         | `packageSave` with a complete UTF-8 file set, or the repo session API (`repoOpenSession` … `repoPublishSession`)                       |
| One export's contract | `search({ entity: "package:{id}#{subpath}" })`                                                                                         |
| Metadata              | `packageGet`, `packageList` (no files; read files via a repo session or clone)                                                         |
| Settings, lock, hide  | `packageUpdate` (unlocking is website-only)                                                                                            |
| Delete                | `packageDelete` with `confirm_name`                                                                                                    |

Existing packages take the scoped name, or `package_id` when unknown.

### Platform maintenance migrations (codemods)

A **package codemod** is a versioned, deterministic, reviewed transform in the
open-source repo. Applying one runs normal checks, commits `codemod(<id>): ...`,
keeps a revert snapshot and dispatches `package.codemod.applied`; unlocked
packages also advance `published_commit`. Locked packages get a
`kody/codemod-<id>` branch and merge request (reject or close declines it for
later runs). Opted-out packages are skipped; ambiguous matches become findings,
never rewrites. Codemods before mid-November 2026 committed without a parent;
public listed packages may get one history repair merge (files unchanged; a
merge request if locked). Admin exposure:
[Privacy → Platform maintenance](./privacy.md#platform-maintenance-package-codemods).

## Hidden packages

`packageUpdate` `changes: { hidden: true }` (or `false`) hides a package from
ranked search and returns the persisted summary. It stays saved, executable and
editable; it is separate from `changes.visibility` (catalog listing) and access
grants. `packageList` / `packageGet` return `hidden`; search includes hidden
packages only with `includeHiddenPackages: true`; known-id `entity` lookups
still resolve. `packageUpdate` accepts only mutable settings: name, description,
tags, app presence and source projection come from `package.json` via save or
publish.

## Delete a package

Permanent. Use **Delete package** on `/@username/{package-name}/settings` (type
the name), or `packageDelete` after showing the owner what is destroyed and
having them type the name: `confirm_name` must equal `package.json` `name` (for
example `@you/my-package`); a missing or wrong value is refused, naming the
expected value. Delete removes discovery, stops jobs, clears storage and
package-scoped secrets, and unlists a public entry; Artifacts repos are cleaned
up best-effort and forks keep their copies. To keep it saved, hide it or make it
private instead.

## Publish lock

A package with **`locked_at`** (Settings, `packageList`, `packageGet`) keeps
serving its published tree; agents and the five-minute reconcile cannot advance
`published_commit`. Lock with `packageUpdate` `changes: { locked: true }`.
Agents cannot unlock: `changes.locked: false` is rejected with the
`/@{username}/{package-name}/settings` URL, where the owner clicks the lock.

**Locked publishes.** Pushes and saves still land on HEAD; publish tools return
`locked` with
`approval_url: /@{username}/{package-name}/approve-publish?commit=<sha>` (full
40-character SHA-1; prefixes fail with "Use the full commit SHA (40
characters)"). The page diffs published versus that commit; **Promote this
commit** runs the real publish. Promoting does not unlock.

**Unlocked packages** use the same page: when HEAD is ahead, owners see
**Publish changes** (Repo tab) and **Publishing** (Settings), leading to
**Publish HEAD**; visitors see read-only status. Reconcile still auto-publishes:
it starts a durable cloud run for HEAD (counts toward concurrent workflows;
retries on a later tick when full). A HEAD whose run fails or dies is skipped
for six hours; push a fix or run `kody package publish` /
`packagePublishExternalPush` (durable run at once; build location chosen after
unless `--build local` / `--build context`). The tool returns the workflow id;
the CLI follows the run.

- **Lookup.** Git remotes and external publish resolve in the connection's org;
  a missing leaf or id may get an
  [other-org hint](../../packages/worker/src/package-registry/other-org-package-hint.ts)
  (not for fully scoped names). Bind to that org and retry.
- **Attribution.** Reconcile uses the recorded Git pusher or
  `packageGetGitRemote` token holders
  ([Who the app runs as](../guides/package-apps.md#who-the-app-runs-as)).
- **Listings** advance with publish or promote
  ([Listing vs publish and promote](./community-packages.md#listing-vs-publish-and-promote));
  `packagePublishExternalPush` may include a `listing` hint.
- **Codemods.** See
  [Codemod apply and revert](../contributing/package-codemods.md#modes) for how
  codemods update the default branch and the served revision.
- **Narrow grants.** When a token is coarser than the job, the lock is the real
  grant ([Gmail drafts without send](../guides/locked-gmail-drafts.md)). It does
  not narrow OAuth tokens or MCP connectors; for those,
  [lock the MCP server to a package](../guides/locked-mcp-server.md).

## Approval when credential needs change

**Internet-visible** packages (locked or not) pause a publish whose credential
needs change: a key added to the needs closure (including statically imported
dependencies), or a changed `kind`, `provider` or `multiple`. Dropping needs,
editing descriptions and first publishes never pause; private packages never
pause (going internet-visible has
[its own approval](#approval-when-a-package-goes-internet-visible)). Platform
codemods do not pause.

- The published commit keeps serving; the paused one never auto-publishes.
  `repoPublishSession` / `packageSave` leave HEAD on the published commit and
  keep the session holding the paused commit (swept after seven idle days; then
  publish again). Pushed commits are already on HEAD.
- `repoPublishSession` and `packagePublishExternalPush` return
  **`approval_required`** with `pending_commit`, `credential_need_changes` and
  `approval_url`; `packageSave` fails with the same message and URL.
- The URL opens `/@{username}/{package-name}/approve-capabilities`, whose
  decision bar shows **Credential needs changed** and the changed needs.
  **Approve and publish** (`package:publish`) runs the real publish for that
  commit with the original overwrite options and also counts as the locked
  approval.
- A later publish replaces the request; a moved base or a pushed commit no
  longer at HEAD cannot be approved (publish again). Locked packages go through
  approve-publish first, which then runs this check.

## Approval when a package goes internet-visible

Turning it on (settings, or `packageUpdate` `internet_visible: true`) opens the
same approval page, listing for the package and each dependency:

- credentials filling `kody.credentials` needs (the org's for that provider and
  kind, including members' shared personal ones, plus mapped credentials)
- credentials in `kody.secretMounts`, package-scoped credentials, and
  credentials you granted it
- package storage when source uses `packageStorage()` or a storage capability
  (or is unreadable); read only for `readOnlyPackageStorage()`-only apps
  ([Read-only package storage](#read-only-package-storage))

Credentials readable only because you wrote the package are not listed. With
nothing declared the page says **This package uses no credentials or other
capabilities.** **Approve and make internet-visible** approves the set and turns
it on (both logged separately). An already-approved set turns on immediately.

### Security audit and self-publish

While going internet-visible is pending without a
[security audit](#security-audit) for the published version, `packageUpdate`
returns `security_audit` (settings toggle: `securityAudit`) next to
`approval_url`, naming `packageSecurityAuditRecord`, its Open API route, and the
`package_id`, `published_commit` and `fingerprint` to record. Agents audit,
record, then hand over the link.

**Self-publish**
([checks](../../packages/worker/src/package-capabilities/self-publish.node.test.ts))
turns serving on without a click (`self_published: true`; logged as
`package.went_public.self_publish`) when the caller has `package:publish`, the
capability set is empty, nothing in the package or its dependencies declares
`kody.credentials`, `secretMounts`, `secretProvider`, `subscriptions`, `emits`,
`jobs` or `webhooks`, and the current version has a `pass` audit. Recording a
passing audit, or calling `packageUpdate` again, re-evaluates. Otherwise it
returns `approval_url` and `self_publish_blocker`: `unpublished`,
`stale_dependencies` (republish), `declares_credentials`,
`declares_capabilities`, `not_audited`, `audit_not_passed` (`fix_first` or
`do_not_approve`), or `not_permitted`. The
[guard](../../packages/worker/src/credentials/self-published-package-guard.node.test.ts)
blocks credential resolution while self-published; to add credentials, declare,
publish, turn internet-visible off and approve again.

### Held publishes

Republishing an approved internet-visible app keeps everyone on the approved
version until the new one builds. Same or fewer capabilities carry approval
forward; more (or a failed check) holds it
([how serving advances](../contributing/internet-visible-packages.md#republishing-an-approved-app)).
Non-internet-visible apps switch as soon as the build finishes.

- **Status** `held_for_approval` (not `published`, `already_published` or `ok`)
  from
  [`repoPublishSession`](../../packages/worker/src/mcp/capabilities/repo/repo-publish-session.node.test.ts),
  [`packageSave`](../../packages/worker/src/mcp/capabilities/packages/save-package-entitlements.node.test.ts),
  and the durable run of
  [`packagePublishExternalPush`](../../packages/worker/src/mcp/capabilities/packages/publish-external-push.node.test.ts)
  (`dispatched` plus `workflow_id`; `packageRunResult` ends errored with the
  reason in `last_error` and the held result in `result`). Fields:
  `serving_commit`, `held_commit`, `approval_url`, `message`.
  `kody package publish` prints the message and link on stderr and exits 1.
  Unlike `locked` and `approval_required`, which pause before building, a held
  publish is built and waiting.
- [`packageGet`](../../packages/worker/src/mcp/capabilities/packages/get-package.ts):
  `serving_commit` is live; `held_commit` and `approval_url` are null when
  nothing is held or without `package:write`; `published_commit` is the latest
  unheld publish and the record describes the serving commit.
- **Notice.** Each owner gets one email per held commit (not retried) and the
  package appears on **Waiting** (`waitingSummary`). The page shows **Held for
  approval: your latest publish is not live** with **Approve to update
  everyone**; **Public release** shows both commits.
- Jobs, subscriptions, webhooks, events and skills stay on the approved version:
  removed jobs keep running, new jobs start only after approval (enabled as
  you). Try the new version with local dev or a dev check.

## Approve many changes at once

### Create an approval page

**`approvalPendingList`** (`GET /v1/approvals`) lists what the signed-in person
can decide, each saying what approving grants (credential, kind, provider,
hosts, prior approvals):

- `publish`: paused publishes (needs changed, or going public)
- `capabilities`: internet-visible packages whose credentials or storage changed
- `credential-picks`: `credentialMappingPropose` proposals

**`approvalBundleCreate`** (`POST /v1/approval-bundles`) takes item keys or
everything pending (narrowed by `types`, `packages`) plus an optional note and
returns `/@{org}/-/approvals/{bundleId}`, openable only by the signed-in
recipient in that org; package code cannot call it
([tests](../../packages/worker/src/approval-bundles/approval-bundles.node.test.ts)).
Bundles hold up to 100 items for 30 days. Paused publishes with others waiting
also return **`approval_bundle_url`**. Recipients use
[Approve all](#how-approve-all-runs) or per-item **Approve** / **Deny**.

**Waiting → Recent approval requests** lists review links from the last 30 days
for the signed-in person in the current workspace, newest first, ten at a time
([listing tests](../../packages/worker/src/approval-bundles/approval-bundles.node.test.ts)).

### How Approve all runs

Each item uses its package page's approval path. Up to four groups run in
parallel with per-item progress; within a package: picks, capabilities, then
publish. Packages whose published artifacts depend on each other share a group,
dependency first (lookup errors fall back to serial by type). `waitUntil` keeps
it running if the tab closes
([ordering](../../packages/worker/src/app/approval-bundle-decisions.ts),
[stream](../../packages/worker/start/server/approval-bundles.ts)).

### What a decision records

Denying a paused publish supersedes its request; other denials are recorded on
the bundle. A 10-minute claim blocks competing decisions on the item org-wide
until it expires. Finalized decisions and their audit entries are written in one
batch ([claims](../../packages/worker/src/approval-bundles/repo.ts)).

## Security audit

The approval page's **Security audit** field reads **No security audit
performed** until one is recorded for the current published commit and
capability fingerprint. Clicking copies an agent prompt (package, commit,
fingerprint, prior audited commit when available, and approval link). The prompt
points to the [agent playbook](../guides/agent-wiki-package-audit.md). Agents
moving a package toward internet-visible get it as the `security_audit` step.

### Rubric

Each criterion in the
[shared rubric](../../packages/worker/universal/package-security-audit-rubric.ts)
is `pass`, `fail` (with `evidence` like `file:line` and one `fix`),
`not_applicable` or `not_checked`. The server computes the verdict:

- Any critical `fail`: **Do not approve** (`do_not_approve`).
- Any high `fail`, or critical or high `not_checked`: **Fix first**
  (`fix_first`).
- Otherwise **Pass** (`pass`); medium fails stay visible.

### Recording an audit

**`packageSecurityAuditRecord`**
(`POST /v1/packages/{package_id}/security-audits`, `package:write` plus
`package:read`):

```ts
await kody.packageSecurityAuditRecord({
	package_id: '…',
	published_commit: '…',
	fingerprint: '…',
	summary: 'What was checked and found.',
	criteria: [
		{ id: 'credentials', grade: 'pass', evidence: 'src/index.ts:12' },
		// …one entry for every criterion id
	],
	metadata: {
		model: 'unknown',
		harness_name: 'unknown',
		source_coverage: 'full_source',
	},
})
```

- Self-reported `metadata`: `model`, `harness_name`, `harness_version`,
  `started_at`, `source_coverage` (`full_source`, `partial`, `minified`,
  `unknown`); omitted values store `unknown`. `minified` requires
  `reviewability` to be `not_checked` or `fail`.
- The server adds rubric version, verified commit and fingerprint, listing
  package version, time, recorder and reviewer (`agent` for MCP or OAuth, `user`
  for web, else `unknown` with the source).
- Rejected: stale commit or fingerprint, missing criteria. Token-shaped strings
  are redacted. The response has grades, verdict, rubric version, metadata,
  `approval_url` and a `next_step`. Every record is audit-logged.
- The field shows the latest match for the published version only (not a paused
  publish); bundle capability items show the same state.

### Reading an audit

The field shows the verdict and **Audited {date} by {auditor}**, opening to the
summary, metadata and grades (rows show evidence and fix). Pre-rubric audits
keep their verdict (`concerns` reads as **Fix first**), note missing grades and
still count. Internet-visible packages publicly show the audit for the serving
commit and fingerprint (verdict, rubric version, grades, model, harness,
coverage, commit, date), including on the listing and the "You don't have
access" page, never the prompt, summary or recorder; others show none
([test](../../packages/worker/src/package-capabilities/security-audit-state.node.test.ts)).
Audits never approve anything; only self-publish skips the owner's click.

## Community fork provenance

`packageList` and `packageGet` return `source_listing_id`, `listing_current`,
`listing_name`, `origin_commit`, `listing_pinned_commit`, `listing_published_at`
and `listing_ahead` (all `null` for self-authored). `listing_ahead` means the
pin is not an ancestor of the fork tip; profile, listing, search and entity
detail then show **Fork outdated** with an absorb step
([Forking a listing](./community-packages.md#forking-a-listing)).
`origin_commit` is always in the listing remote's history:

```sh
git fetch <listing git remote>
git diff <origin_commit> <listing_pinned_commit>
```

`absorbed_upstream_commit` must be the listing pin or an ancestor.

## Package size limits and `.kodyignore`

In a Git checkout, `kody dev check` starts with tracked files and untracked
files that Git does not ignore. It applies `.kodyignore`, sends the remaining
source (binary included), and runs the same checks as publish (lint, manifest,
docs, dependencies, typecheck) in the same kind of isolate. It then builds every
runtime artifact as the publish rebuild does (4 targets per isolate, 2 isolates
at a time, stopping after a failed wave, skipping unchanged targets) and saves
nothing.

If `kody.app.assets` points to a Git-ignored directory, generate those files
before checking. The CLI hashes them locally. The server checks the directory,
immutable prefixes, paths, lengths, and SHA-256 metadata against the same rules
as publish. The files upload only at publish time. Missing or empty output fails
the check. Both `./public` and nested paths such as `./kody/public` work. See
[measuring Git, source, and asset sizes](../guides/publish-large-packages.md#app-assets-outside-git).

**Run shape.** The CLI uploads the tree (`POST /v1/packages/check-uploads`),
calls `packageCheck({ upload_id })` (returns
`{ status: "dispatched", workflow_id }`) and polls `packageRunResult`
(`package:read` is enough). Each phase is a durable step in its own isolate.
Ctrl-C cancels with `workflowRunCancel` (needs `job:execute`; otherwise the run
keeps going). Re-checking an upload with an active run returns that run. Like
publish, it retries up to 3 times (fresh upload) on memory or CPU limits,
502/503/504, or no answer. Inline trees get HTTP 426 `upgrade_required` with
`details.minimum_cli_version` (3.46.0). Results and abandoned uploads expire
after one day.

The working-tree check skips Git transport, the branch-tip check, and history
verification. A real publish reads the requested commit and checks its ancestry.
A retained symlink must resolve to a tracked file in that commit.

| Limit                                     | Value                       |
| ----------------------------------------- | --------------------------- |
| Files under the source root               | 2,000                       |
| Total bytes under the source root         | 15 MiB                      |
| Any single source file                    | 10 MiB                      |
| Retained snapshot across the repo         | 32 MiB                      |
| Encoded check upload (JSON and base64)    | 24 MiB                      |
| Reachable runtime source for cloud builds | 8 MiB                       |
| JS/TS source scanned in the main isolate  | 256 KiB (more gets its own) |

- **Stamp scan.** Parses every importable JS/TS module, committed build output
  included; past the limit it names the heaviest modules. Import less from
  server entries or `.kodyignore` code the runtime never imports.
- **Isolate budget.** Out-of-memory or CPU errors name the step (clone, staging,
  reading the tree, stamp scan, checks, lint, bundle validation, typecheck,
  finalizing, rebuild), what to shrink and the largest unimported files. Usage
  varies between runs, so shrink rather than retry.

**`.kodyignore`** (next to `package.json`, `.gitignore` syntax) filters paths
before publish downloads their contents. Ignored paths stay in Git and count
toward pushes. If a retained symlink points to an ignored file, publish reads
the target and counts its bytes under the symlink's path. To exclude those bytes
too, ignore the symlink. Kody always keeps `package.json` and `.kodyignore`.
Ignoring imported code fails bundle validation. Kody ignores
`package.json#files`.

```gitignore
fixtures/
docs/drafts/
*.generated.ts
!src/schema.generated.ts
**/__tests__/
!types/__tests__/
```

Broad patterns also hide `.d.ts` files; typecheck warns when `tsconfig.json` or
`/// <reference>` may need them. Re-include with a negation after the broad
pattern, negating the directory (`!types/__tests__/`), not just the file.

## Author a saved package via direct git push

Saved package source is a Cloudflare Artifacts git repository, so a normal git
client works without `packageSave` or repo sessions, and supports binary assets.
Steps and lane choice:
[Choose an authoring lane](../guides/package-lifecycle.md#choose-an-authoring-lane).

**Git limits.**
[Artifacts](https://developers.cloudflare.com/artifacts/platform/limits/) allows
64 MiB and 50,000 objects per push, with a 32 MiB per-file ceiling and 1 GB per
new repo. Publish reads the pinned tree in pages and applies `.kodyignore`
before fetching source blobs. You can keep build inputs in Git and
[upload generated assets separately](../guides/publish-large-packages.md). Kody
never rewrites files into pointers.

**`packageGetGitRemote`.** Input: `name` (`@owner/leaf`) or `package_id`,
`scope` (`read` for inspection, `write` to push), `ttl_seconds` (60 seconds to
24 hours, default 4 hours; keep it short for agents). `create: true` with `name`
and optional `description` (max 200 characters) registers a private stub
(minimal `package.json`, placeholder `README.md` with Intent and `AGENTS.md`, a
stub root export); replace it in the first push. The result has the remote URL,
a one-line authenticated clone URL, an `Authorization: Bearer ...` header,
`git_author`, the default branch, and `setup_commands` that use
`git -c http.extraHeader=...` (token stays out of history and `.git/config`) and
set `user.email` / `user.name`. Run them in order; never invent an identity.

```bash
git add .
git commit -m "fix: update package behavior"
git -c http.extraHeader='Authorization: Bearer art_v1_...' push origin HEAD:<defaultBranch>
```

### Follow a build

Open **Repositories → Builds** or press **G**, then **B**. The **Builds** tab on
a package shows just that repository. Search by repository, branch, tag, commit
or workflow ID. **Check** covers an uploaded tree or a saved commit. **Publish**
runs a requested publish. **Push** follows a publish that Kody started when it
detected a new commit. **Local** and **Context** appear when a build starts
before its publish. Use **View publish** to follow the upload into the release.
Plain repositories have no package builds until you promote them.

Select a bar to open a run, then select a stage to see just its log. **Compare
stages** overlays the previous successful build of the same kind. The chart
summarizes the current page. Only successes and failures count toward the pass
rate and median.

- **Executor** shows just the builder's output as it arrives, including console
  messages, compiler batches, errors and artifact targets. Generated assets and
  bundle chunks have separate upload counts. Update the CLI or execution context
  daemon to stream output from your own machine. You need `job:read` for this
  output. **Issues** narrows the log to warnings and errors. A reconnect picks
  up at the last line you received.
- Register secrets before the executor uses them. If you register a secret after
  printing it, Kody removes matching output from the stored build log and
  refreshes open viewers. Someone may already have seen or copied it.
- **Pause scrolling** holds your place while output continues to arrive.
  **Follow log** jumps to the newest line. Search with **Enter** and
  **Shift+Enter**. **Esc** clears the search.
- Select a line number, then Shift-click another number or use **Select range**.
  Copy the lines or their link. **Download log** saves the full available log,
  or just the selected stage's executor output when **Executor** is on. Live
  output and check results expire after one day. The log warns you if it fills
  up. Upload progress continues, and a failed CLI or context build keeps up to
  24 final lines from the failing step. Stage timings and summaries stay for 90
  days. A completed attempt can also have its own retained console log.
- **Run checks** uses the latest commit on the default branch. To check another
  revision, select **Choose a branch or tag**. If it moves before you start,
  Kody asks you to select the new commit.
- **Rerun checks** uses the original commit even if the branch moved. Neither
  action publishes. For uploads, run `kody dev check` again from the working
  tree. For protected packages, open a merge request.
- Select the line number beside a compiler error. If Kody recognizes the file
  and line, open the link above the log to see the source at the checked commit.
- For a successful publish, open **Artifacts** to see entry points, builders and
  hashes, or download the manifest. Cancelling an in-progress publish leaves any
  release that already went live in place.

### Publish results

`packagePublishExternalPush({ package_id })` (CLI `kody package publish`) always
returns `status: "dispatched"` with a `workflow_id` and
`phase_timings.total_ms`; the publish runs as a durable workflow. Poll
`packageRunResult({ workflow_id })` (needs only `package:read`; CLI
`kody api packageRunResult --params '{"workflow_id":"<id>"}'`) until terminal.
It carries `progress` (`phase`, `message`, `done` / `total`), `last_error`, and
`result` (kept one day). `workflowRunList({ workflow_id })` shows the same run
with `job:read`. Do not retry while a run is active. The CLI prints progress and
the result; Ctrl-C cancels.

| Result status       | Meaning                                                                                                                                                                 |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `published`         | Tip moved; `previous_commit` is the pre-request tip.                                                                                                                    |
| `already_published` | Tip already matched HEAD. Still rebuilds artifacts (`artifacts_rebuilt: true` when needed).                                                                             |
| `locked`            | Checks passed; `pending_commit` and `approval_url` returned ([Publish lock](#publish-lock)).                                                                            |
| `approval_required` | Internet-visible and credential needs changed ([approval](#approval-when-credential-needs-change)).                                                                     |
| `checks_failed`     | Failed check entries; storage unchanged. A rebuild failure after promotion also reports this (bundle check) and rolls `published_commit`, projection and job pins back. |
| `not_fast_forward`  | Kody wrote the tip; merge `kody_commit` first.                                                                                                                          |

- CLI exits **0** for `published` and `already_published`; **1** for refusals,
  Kody failures, auth and permission errors, printing `message` to stderr.
- Success results include `static_dependents` (direct saved packages whose
  bundles statically reference this one; stale ones captured an older commit;
  republish them yourself if needed) and `phase_timings` (`clone_ms`,
  `checks_typecheck_ms`, `checks_bundle_ms`, `rebuild_ms`, `dependents_ms`,
  `total_ms`; omitted keys did not run).
- A `complete` run (`success` in `runList`) published; `metadata.result` holds
  `status`, `previous_commit`, `published_commit`, `enqueued_commit`,
  `checks_rerun` and `phase_timings` (never the manifest). Different
  `published_commit` and `enqueued_commit` means another publish moved the tip.
- Any non-publishing outcome ends the run `errored` with `last_error`, so
  retrying the same commit starts fresh. `errored`, `terminated` or `cancelled`
  runs always have `last_error`; Kody-side failures set `retryable: true` and
  `retry_hint`.
- Re-publishing the same commit is safe: an active run is deduped, a finished
  one returns `already_published`. A stamp sealed under an older checker re-runs
  checks (`checks_rerun: true`).
- Lost response (`fetch failed: UND_ERR_SOCKET`): check `packageRunResult` or
  `workflowRunList` (filter `package_id`, `status`, `since`). Connect-phase
  errors (`UND_ERR_CONNECT_TIMEOUT`, `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`,
  `ENETUNREACH`, `EHOSTUNREACH`, `did not connect within …ms`) never reached the
  server: republish. `--json` errors show `sent: false` vs `sent: "unknown"`.

**Artifact rebuild.** Full esbuild runs in the post-promotion rebuild. It reuses
unchanged callable, importable, app, job and subscription artifacts when entry,
reachable source and bundler root config (`package.json`, wrangler config,
vendored `node_modules`) match; shared-module changes dirty every dependent
target, and stale captured `kody:@` commits force a rebuild. First publish,
force, missing artifacts and snapshot repairs always rebuild. A published commit
always has a complete target set. `packageGet` returns `provenance` per artifact
(build origin, module SHA-256).

**Dependents.** Static `kody:@` imports snapshot at the dependent's publish.
Computed `import(specifier)` from `execute` and other runtime loads resolve the
current published package, so they need no republish.

Too large for an isolate: `kody package publish --build local` or
`--build context`
([Publish large packages](../guides/publish-large-packages.md)). Uploaded builds
report `build_origin.origin` `cli`, `context`, or `provider`.

### Submit an off-cloud publish build

Prefer the CLI flags above. The underlying API:

1. `packagePublishBuildCreate` (`POST /v1/packages/publish-builds`) with the
   package and origin. Kody selects the pushed HEAD (`expected_commit` must
   match if given) and returns `build_id`, `commit` and `upload_path`
   ([handler](../../packages/worker/src/mcp/capabilities/packages/publish-build-create.ts)).
   - `origin: "cli"`: `status: "uploading"` plus a ticket to upload chunks and
     seal.
   - `origin: "context"`: a named context (or your execution chain) builds and
     seals; returns `status: "sealed"` and `context_name`
     ([dispatch](../../packages/worker/src/publish-offload/context-dispatch.ts)).
2. `packagePublishExternalPush` with `publish_build_id`, as the publisher. Kody
   checks the manifest against the commit, validates targets and module
   metadata, and links dependencies
   ([What runs where](../guides/publish-large-packages.md#what-runs-where)).

## Search and discovery

Search returns packages as the saved-entity unit.

Ranked package search hits may include a concise README excerpt when the saved
package has a root README so agents can learn usage, examples, and maintenance
notes without separately cloning the package repository.

Exact package detail includes nested exports, nested jobs, tags, app presence,
and README content when a root README exists. Search should not frame exports or
jobs as separate top-level saved entities.
