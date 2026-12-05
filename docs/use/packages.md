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
`guide:package_authoring`. Looking for Packages in the UI? Open
**Repositories**. Hosted apps (`kody.app.entry`) also appear on **Apps**
(`/@slug/-/apps`); packages without an app stay on Repositories only. The public
catalog at `/community` is titled **Public packages**; back links name that page
when you leave someone else's listing. Your own package pages link back to
**Repositories**.

Packages are not integrations or MCP servers. See
[Packages, integrations, and MCP servers](../guides/packages-integrations-mcp.md)
when those three look interchangeable.

## Mental model

Think in terms of:

- packages
- package exports
- package apps
- package subscriptions
- package-owned jobs
- package-owned webhooks

Packages are the saved-entity unit across search, execute, repo editing, and UI
hosting. The package page tabs depend on what you can do. Everyone with access
sees **Repo** and **Files** (`/@username/:name/tree/:ref` — the same URL whether
the package is public or private). Owners also see **Credentials**, **Default
mappings**, and **Triggers**. **Collaborators** needs Manage on access;
**Connected people** needs Manage on a package with an app. Owner **Settings**
live at `/@username/:name/settings` and split three independent controls:
**Visibility** (who can use the hosted app — internet-visible vs signed-in),
**Source sharing** (who can read and fork the source — public vs private), and
**Public release** (which published commit is live). Changing one never changes
the others. Turning on internet-visible for a package that is also listed on
Community asks you to confirm first: listing only shares the source, while
internet-visible lets anyone on the internet use the app as the person it runs
as, usually the owner. Public listings also expose a read-only
[`.git` clone URL](./community-packages.md#clone-a-public-package-read-only-git).
Packages with an app also have a **Package page** setting (off by default;
agents use `packageUpdate` with `changes.redirect_page_to_app`): when on,
browser visitors to `/@username/:name` get a temporary redirect to the hosted
app (its verified custom hostname, else `name--username.kody.run`). People who
can manage the package still see the page with a note that visitors are
redirected, and `?stay` shows the page to anyone allowed to see it. Agents
asking for markdown and API, MCP, and CLI reads are unaffected. For a private
package whose app is internet-visible, signed-out visitors are redirected to the
app without seeing the package; with the setting off they get the usual 404.
Inbound HTTP uses [webhooks](./webhooks.md). To let someone use a package
without getting a copy, [grant them access](../guides/package-sharing.md). To
ship Agent Skills with a package, see
[package skills](../guides/package-skills.md).

## Package state model

A saved package is a repo with the package extension activated: repos are the
durable home, packages add runtime. Four concepts make up its state:

1. **Package source** — repo-backed code and manifest rooted at `package.json`
   (Artifacts repos plus D1 `entity_sources` projections). `package.json` is the
   source of truth.
2. **Package config** — configuration owned by the saved package id: manifest
   metadata (`package.json#kody`) and package-scoped secrets (secret buckets
   keyed by the saved package id, mounted via `kody.secretMounts`).
3. **Package storage** — the package's durable StorageRunner (SQLite) bucket,
   reached via `packageStorage()` from `kody:runtime`. This is the durable-data
   primitive for every package surface: exports/invocations, subscriptions,
   jobs, and package apps. Non-secret knobs and runtime state live here.
4. **Package jobs** — scheduled execution owned by the package
   (`package.json#kody.jobs`): schedule/execution metadata lives in D1 job rows;
   each job run binds a job-scoped scratch bucket; package config stays keyed by
   the saved package id; shared durable data goes through `packageStorage()`.

When to use which:

- Durable package data → `packageStorage()`
- Credentials → package secrets; non-secret knobs → `packageStorage()`
- Scheduled work → a package job
- Per-app realtime internals → app facets (implementation detail, not the
  persistence mechanism)

## `package.json`

Use `package.json` as the source of truth.

Important fields:

- `name` — npm-valid scoped package name (`@scope/<leaf>`). This is package
  identity. Look up a package by that scoped name (or the name leaf). Use the
  saved-package UUID `package_id` only when the name is not known, or for a
  stable ref. Never pass both. The leaf after `/` is the URL slug. Create flows
  pass the `@owner/leaf` name or the name leaf.
- `private` — leftover npm-style field; ignored for catalog listing. **Source
  sharing** on Settings is the repo setting (`packageUpdate`
  `changes.visibility`), default private. **Visibility** on the same page is who
  can use the hosted app, not this field.
- `exports` — authoritative import/export map. Optional: omitting it means no
  exports, the same as `"exports": {}` (e.g. a data-only package with an app)
- `kody.description` — short public tagline for search, detail, community
  listings, and share cards (~80–120 characters ideal; max 200). Prefer outcome
  phrasing (“Send transactional email via Resend”) over feature lists; put API
  surface, auth notes, and longer detail in README / Intent / `searchText` /
  export docs
- `kody.tags` — package tags
- `kody.category` — optional community browse category (`integrations`,
  `examples`, `productivity`, `apps`, or `utilities`). Community publish stores
  this on the listing; when it is omitted, Kody infers a category from
  well-known tags such as `github` or `zero-auth`, or files the listing under
  Other
- `kody.searchText` — optional longer search text beyond the short description
- `kody.dependencies` — map of direct saved package names imported through
  static `kody:@...` imports (`{ "@scope/package": "*" }`)
- `kody.credentials` — optional credential slots the package needs (see
  [Credential slots](#credential-slots-kodycredentials))
- `kody.secretMounts` — optional secret mount declarations kept so stale static
  dependents that bundled `packageSecrets.get` still resolve. See
  [Secret mounts for bundled dependents](../guides/credentials.md#secret-mounts-for-bundled-dependents).
  New code uses `kody.credentials`, not `packageSecrets.get`.
- `kody.secretProvider` — optional `{ id }` declaring this package can serve
  that external secret provider. Metadata alone does not bind the provider; see
  [Custom secret providers](../guides/secret-providers.md)
- `kody.app` — optional hosted package app config
- `kody.subscriptions` — optional event-topic subscriptions with package-local
  handlers
- `kody.emits` — optional package-emitted event topic declarations
- `kody.webhooks` — optional inbound webhook declarations bound to package
  exports (mint a handle with `webhookUrlMint` and register it with
  `webhookUrlApply`; see [Inbound webhooks](./webhooks.md))
- `kody.jobs` — optional package-owned schedules

`package.json` is the manifest.

For predictable package resolution, saved packages must use a scoped
`package.json.name`. The leaf segment is the URL slug. The scope is the account
username. Usernames are permanent (chosen at signup); they also appear in
`{username}.kody.run` package-app URLs and `{username}@` platform email.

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
  ([Credentials](../guides/credentials.md#declare-needs-in-kodycredentials)):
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
  [credentials](../guides/credentials.md#declare-needs-in-kodycredentials). A
  typical need looks like
  `"github": { "description": "Read PRs to summarize them" }`. When the
  `package-credential-suppliers` flag is on, a need can also declare
  `supplier: "publisher"` or `supplier: "executor"`, and executor needs may set
  `required`. See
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
  credential on purpose). `source` says which: `mine`, `org`, or `auto`.
  `yourOptions` lists what you could pick (name, `org` or `personal` scope,
  hosts): the matches plus matching-kind credentials with no provider, which
  resolve automatically once their provider is set (`credentialUpdate`). Only
  credentials you can Use are listed, and needs inherited from a dependency
  carry `from`.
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

A package whose publish stored a credential stamp may use only the credentials
its `kody.credentials` closure declares. That includes a run by the package's
author. It covers `credential(key)` / `credentials(key)`, `secretJwtSign`, and
legacy placeholder and vault references (declare a vault provider with a
`kind: "secret-provider"` slot). An undeclared use fails with
`credential_need_undeclared`, naming the package and the key to add. A slot with
no `kind` covers any of them. A slot declared `kind: "signing"` also fills
`secretJwtSign` and legacy secret references. Literal `kody.mcp.SERVER` calls
and `integrationTokenRefresh` may use only a declared server or integration
name. Slots its imports declare count too. `credential.named()` is refused. This
does not depend on the `credential-need-enforcement` flag.

Publish (and `kody dev check`) can stamp `credential` / `credentials` only where
code calls them with a literal key. Passing the function itself around at run
time (`const open = credential`, `fn(credential)`, `{ credential }`,
`return credential`, a re-export) fails with "passes credential/credentials
around instead of calling it with a literal key". Type-only uses are fine:
`typeof credential` inside a type alias, interface, annotation, generic, or an
`as` / `satisfies` type, `declare` statements, and `.d.ts` files are erased
before the code runs. A runtime `typeof credential === 'function'` check is
allowed too. For a client type, import the one Kody already declares:

```ts
import { credential, type KodyCredentialClient } from 'kody:runtime'

export type LoginClient = KodyCredentialClient
// same type: Awaited<ReturnType<typeof credential>>
```

A package with no stamp uses the unstamped path. Your own unstamped package
needs no declarations: a package in your personal org that is not an unadopted
Community fork and is not internet-visible. When the
`credential-need-enforcement` flag is on, a package anyone else runs may use
only the credentials it declares. The flag is off by default. Design record:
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
  oauth, url, and login credentials), `sign` (signing), or `callTool` (an org
  MCP server). A relative URL resolves against the first host. A header the
  credential places replaces one the code set. `fetch` follows redirects itself
  and keeps the credential off any other host; an OAuth client refreshes once on
  a 401. A `url` credential's client returns a redirect response as it is
  instead of following it, and its request path and query can't carry legacy
  placeholders. A 401 or 403 carries `x-kody-credential-hint` naming only the
  credential's shape (for example `header Authorization Bearer`).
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
- A client works only in the run that opened it. Under `kody execute --local`,
  published `kody:@…` modules and ad hoc / unpublished `--code` / `--file`
  modules both use `credential` / `credentials` from `kody:runtime` with the
  same CapabilityProxy resolution and gateway placement as hosted (secret values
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
signed-out visitor and anyone without Use cannot. While the
`package-credential-suppliers` flag is on, a signed-in visitor (inside or
outside the org) fills an executor need with a credential they pick on consent
and the app reads it with `credential.visitor(key)`. After Allow, someone
outside the org gets a short-lived visit pass that only opens the executor
credentials they approved; storage, capabilities and everything else still treat
them as an anonymous visitor plus identity.

`ownerCredentialForVisitors: true` still parses on a need as a legacy alias for
`supplier: "publisher"`. Omit it on new packages. A visitor who needs their own
credential should declare a `kody.app.visitorNeeds` entry and open it with
`credential.visitor(need)`.

To list credential references that match the detect-only scan, run
`repoRunChecks`. Its `credentials` result lists each file with the codemod 0010
pattern labels it matches (for example `- src/index.ts: literal secret`),
without credential names. `repoPublishSession` and `packageSave` repeat that
list in their output, and `packagePublishExternalPush` includes the result in
`checks`. It never fails a check or blocks a publish. The labels are described
in
[package codemods](../contributing/package-codemod-catalog.md#0010-detect-legacy-credential-patterns).
When the list is shown, it may end with optional credential types that fit
legacy placeholders the list did not already cover with a declared slot: a Key
with an inject for header or query placeholders; an OAuth connection's
`credential(key)` for an integration token sent as `Authorization: Bearer`; a
`url` credential for path or whole-URL placeholders; a `login` credential for a
password, refresh token, or client secret field on a login or token exchange;
and a `signing` credential for `secretJwtSign` or signature keys. They are
suggestions only, without credential names; nothing is suggested for a placement
no type fits, including basic auth that names two secrets.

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

Saved packages may declare runtime npm dependencies in `package.json`
`dependencies` and import them directly when they are compatible with the
Cloudflare Workers runtime.

- Kody bundles those dependencies for package exports, package apps,
  package-owned jobs, and package subscription handlers.
- Dependency resolution happens during package checks and publish-time artifact
  rebuilds, not by ad hoc package installs during normal execution.
- If a declared dependency cannot be resolved or bundled, package checks fail
  with the bundling error instead of allowing a publish that only fails later at
  runtime.
- If bundle validation exceeds the isolated check runner's memory or CPU limits,
  the usual cause is the npm graph, not the package source. Keep the package as
  a thin orchestrator and offload that work; see
  [Offload work that does not fit a Worker isolate](../guides/heavy-work-offload.md).
  If the package runs once built and only publish bundling exceeds the isolate,
  build outside Kody cloud:
  [Publish packages too big for Kody cloud](../guides/publish-large-packages.md).
- After changing `dependencies`, republish the package so Kody can rebuild the
  published runtime bundle artifacts that execution paths use.

Do not rely on `devDependencies` for saved package runtime code. Only
`dependencies` are treated as part of the runtime package surface.

See Cloudflare's
[Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)
for runtime details. Useful starting points include `p-retry`, `mailparser`,
`remark` / `mdast-util-to-markdown`, and `googleapis`; this list is not
exhaustive.

## Package exports

`package.json.exports` is the package's callable and importable surface.

- Cross-package imports use the full package name such as
  `kody:@scope/my-package/export-name`. Static import is **the default for
  package reuse** — from execute and from other packages — whenever the target
  package's name is known when the code is written. Static imports are typed,
  publish-verified, dependency-graph-visible, and add zero per-call platform
  cost.
- **Imports resolve only in your org.** A package from another org (including
  the public community packages from the `@kody` org) cannot be imported from ad
  hoc `execute` or from a saved package, even with a grant. Publish checks
  reject a static import or `kody.dependencies` entry for another org's package,
  and execute fails the same way. Fork the package into your org
  (`communityFork`) and import that copy.
- Static `kody:@...` imports in saved package code are bundled into published
  runtime artifacts as snapshots of the imported package's published bundle.
  Republishing the imported package does not change already-published
  dependents; they keep using the bundled snapshot until they are republished.
  Ad hoc execute code bundles per call, so static imports from execute always
  see the current published version.
- Prefer a static import when the name is known at write time. Use
  `import(specifier)` only when the package name is data, and not in saved
  package server code. See [Package reuse](#package-reuse).
- Every direct static `kody:@...` import must be declared in
  `package.json#kody.dependencies` using the imported package name, for example
  `"dependencies": { "@scope/my-package": "*" }` inside the `kody` object. `*`
  means the dependency's latest published commit, captured when this package
  publishes. Package checks fail when static imports and declarations differ.
  Type-only imports do not count, and declaration files such as `.d.ts` are
  treated as type-only.
- When the target package is not known until runtime, use
  `import(packageSpecifier)` for a caller-owned or forked module from `execute`.
  The credential stamp publish gate refuses a non-literal `import()` in saved
  package server code (exports, jobs, subscription handlers, the app server
  entry, and modules they import).
- `kody:runtime` is always host-owned and request-scoped. Static imports such as
  `import { kody } from "kody:runtime"` stay valid, but saved package artifacts
  do not persist Kody's runtime implementation; execution always uses the
  deployed host runtime.
- Exports are normal modules. They may expose a default export, named exports,
  or both.
- Direct package invocation calls the resolved module's default export when that
  export is a function. Importing a package from `execute` or another package
  can use any named exports that the module provides. A named-only export still
  publishes; invoking it directly fails with an error that names the entry file.
- Packages may also export non-callable helper modules and values for reuse.
- Publish typecheck is opt-in through a root `tsconfig.json`. With one, publish
  fails on TypeScript errors in every `.ts` / `.tsx` file reachable from exports
  (including their `types` targets), jobs, and subscription handlers, using that
  config's compiler options (TypeScript defaults to `strict`). The check has no
  `node_modules`, so bare imports (npm packages, `remix/*`, `kody:@…`, `node:*`)
  are typed as `any`; bundling still verifies that they resolve. Without a
  `tsconfig.json`, publish only checks that job and subscription entrypoints
  default export a function, and the typecheck message says that source files
  and exports are not typechecked. Publish (and `kody dev check`, which runs the
  same checks) is the only typecheck. Running a published export, job, or
  subscription never typechecks, so a package that published keeps running even
  when its artifact is rebuilt later.
- Add JSDoc to every public export. Search Purpose comes from that JSDoc;
  missing comments fall back to `Package export.` See
  [Export JSDoc](../guides/package-authoring.md#export-jsdoc) in the package
  authoring guide for the done criteria (`@param`, `@returns`, and an `@example`
  that imports `kody:@scope/id/export` and calls it). When helpful, point the
  export at a `types` file and put the JSDoc there. Package search detail and
  `packageGet` surface package descriptions, export descriptions, function
  signatures, JSDoc, type definitions, and FYI metadata for associated
  package-scoped secrets (names and `package_id`, never values). Search
  `package:{id}#{subpath}` is the agent-facing door for one export contract.
  `packageGet` returns the full export array and secret FYI. `packageGet` does
  not return `README.md`, `AGENTS.md`, or source files. Open one file with
  `package:{id}#{path}` (`#L165`, `#L165-L180`, or a Markdown heading slug). For
  the tree or edits, open a repo session (`repoOpenSession` + `repoReadFile`,
  same fragments on `path`) or clone with `packageGetGitRemote`.

### Package reuse

Package reuse follows two rules:

1. **Name known when the code is written → static import.** Use
   `import fn from 'kody:@scope/my-package/export-name'` from execute and from
   other packages. This is the default.
2. **Name is data → `import(specifier)`** of a caller-owned (or forked) module.
   Exactly-once work uses [workflows](./workflows.md), not a second invoke
   primitive. This rule is for `execute`: publish refuses a non-literal
   `import()` in saved package server code, and static imports between two
   packages cannot form a `kody.dependencies` cycle. See
   [Saved package composition](../guides/package-lifecycle.md#saved-package-composition)
   for the error text and the supported patterns.

```ts
import handleEvent from 'kody:@kentcdodds/event-subscriber/handle-event'
import profile from 'kody:@kentcdodds/google/profile'

const result = await handleEvent({ event })
const account = await profile({})
```

Declare every static `kody:@` import in `package.json#kody.dependencies`.
Imports resolve only in your org; `communityFork` another org's package first.
`packageStorage()` on a static import reaches the declaring package's bucket.

Interactive MCP `packageSubscriptionDispatch` is the post-publish subscription
smoke test, not a composition primitive. External trusted clients that must call
a named export over HTTP use inbound webhooks: declare one webhook per export,
mint a handle with `webhookUrlMint`, register it with `webhookUrlApply` when a
provider needs the URL, and POST JSON (`inputMode: "params"` and
`Idempotency-Key` for first-party clients). See
[Inbound webhooks](./webhooks.md).

Scoped resolution is exact: `kody:@kentcdodds/google` selects that package only
when it belongs to the caller's org. A package from another org, such as
`kody:@kody/google`, is not runnable until you `communityFork` it into your org.
To run someone else's live package, they
[grant you access](../guides/package-sharing.md) and you connect to their org.

## Package storage

Every saved package owns one durable storage bucket in the org that owns it
(`storageId = package:{encodeURIComponent(packageId)}`), reached via
`packageStorage()` from `kody:runtime`. Every member, job, and app of that org
reads the same bucket. Inspect it with `storageQuery` or `storageExport` using
`storage_id: package:<packageId>`; a bare package id is rejected. One rule per
context:

- **Writing a saved package?** Use `packageStorage()` for the package's own data
  — from package apps, exports, subscriptions, jobs, and workflows.
- **Writing ad hoc `execute` code?** Persist durable state from a saved package
  with `packageStorage()`, or statically import the owning package's export. Ad
  hoc execute has no scratch SQLite helper.
- **Touching another package's data?** Statically import that package's export
  (`import fn from 'kody:@scope/package/export'`) so its stamped
  `packageStorage()` does the reading and writing.

`packageStorage()` returns
`get`/`set`/`list`/`sql`/`sqlBatch`/`delete`/`clear`/`id`, always bound to the
declaring package's own bucket no matter where the code runs:

- In the package's own export/invocation runtime it is the only way to reach the
  package bucket.
- In package apps and jobs it reaches the same shared package bucket. Keep
  run-scoped state in that bucket under run-scoped keys.
- When the module is statically imported (`kody:@scope/package/export`) into an
  ad hoc `execute` call or into another package, each module reads and writes
  the bucket of the package it came from, in the calling user's account. Grants
  are per-bundle, not per-module: statically importing a package grants the
  whole bundle read/write access to that package's bucket, so treat static
  imports of unadopted community forks as a trust decision (adopt after review).

```ts
import { packageStorage } from 'kody:runtime'

export default async function listItems() {
	const bucket = packageStorage()
	const result = await bucket.sql('select name from items order by name asc')
	return result.rows.map((row) => row.name)
}
```

### Atomic SQL batches

Use `sqlBatch` on a writable package storage handle to run several statements in
one transaction and one storage call:

```ts
const [inserted, totals] = await packageStorage().sqlBatch([
	{
		query: 'insert into items (name) values (?) returning name',
		params: ['new item'],
	},
	{ query: 'select count(*) as total from items' },
])
```

Pass 1–50 entries, each with exactly one SQL statement and at most 100 bound
parameters. The results have the same shape as `sql()` and are returned in
statement order. If a statement fails or the batch exceeds a storage or result
limit, the whole batch rolls back. The batch's combined results may not exceed 1
MiB; statement errors identify the zero-based index. A batch of only reads on a
writable handle can still run when the account exceeds its storage-byte
entitlement; see the
[SQL batch tests](../../packages/worker/src/storage-runner.workers.test.ts).

Writable `sql()` can accept semicolon-separated statements, but only the last
statement can have bindings or return rows. Use `sqlBatch()` for all-or-nothing
writes with bindings and results per statement. Interactive read-then-write
transactions across separate calls are not supported: you cannot begin, read,
decide in JavaScript, write, and commit across separate storage calls.

### Read-only package storage

A package app that only reads its data should use `readOnlyPackageStorage()`
from `kody:runtime`. It reaches the same bucket as `packageStorage()` but has
only `get`, `list`, `sql`, `id`, and `readOnly: true`. `sql(...)` runs one read
statement (`SELECT`, `WITH ... SELECT`, `EXPLAIN`, or a schema `PRAGMA`). `set`,
`delete`, `clear`, and `sqlBatch` do not exist on the handle, and every write is
rejected with: "This package storage handle is read-only, so writes are not
allowed."

```ts
import { readOnlyPackageStorage } from 'kody:runtime'

export async function listItems() {
	const result = await readOnlyPackageStorage().sql(
		'select name from items order by name asc',
	)
	return result.rows.map((row) => row.name)
}
```

When every storage use in the app entry's import graph is
`readOnlyPackageStorage()`, the app's approval lists package storage as read
only and the app grant holds `package:read` without `package:write`. The app
worker then rejects every write to that bucket, from any handle. Any other
storage use in the app graph (`packageStorage()`, `storageQuery`,
`storageExport`, computed `kody[...]` access, a bracket key other than
`["readOnlyPackageStorage"]`, or any storage use in a file that does not parse)
keeps the approval at read and write.

The read-only limit applies only to the app. Jobs, webhooks, exports, and ad hoc
execute calls on the same package keep full read and write on the same bucket
through `packageStorage()`. A `readOnlyPackageStorage()` handle is read-only
wherever it runs, so use `packageStorage()` in the code that writes.

`sql(...)` returns at most 1000 rows and sets `truncated: true` when more
matched. Page large reads with `LIMIT`/`OFFSET` (or a keyset). Mutating
statements that yield rows (`INSERT`/`UPDATE`/`DELETE … RETURNING`) still finish
the write when truncated — only the returned row list is capped. A scan of at
least 1,000,000 rows is allowed, metered, and reported on `warning`; a single
read stops after 1,000,000,000 rows examined. See
[Execute → Storage](./execute.md#storage) for the full result shape.

Each `get`, `set`, and `delete` call is an independent request, with no
multi-key transaction or compare-and-swap. For indexes that concurrent writers
share, see
[Concurrency and multi-key updates](../guides/kody-factory.md#concurrency-and-multi-key-updates).

### Storage size limits

A package bucket is one SQLite-backed Durable Object, so it inherits the
[Durable Object SQL limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
on top of Kody's own limits. A write past a limit fails as a whole and stores
nothing.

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

In `sqlBatch`, a statement-level error starts with
`packageStorage().sqlBatch statement index <n>: ` and the whole batch rolls
back. Keep each value well under 8 MiB: split large JSON across rows or keys and
page through it, and pass values as bound parameters instead of inlining them in
the SQL text. A plan-limit error counts every bucket, job, and open repo session
in the account; deleting data you no longer need frees room.

Calls that go through the HTTP API (`storageQuery` over `/v1`, or
`kody execute --local`) also cap one request body at 5 MiB with
`Request body exceeds 5242880 bytes.` The local mock under
`kody execute --target mock` and `kody dev` uses Node's SQLite, which does not
enforce the Durable Object value, statement, or parameter limits; check large
writes against hosted storage.

`packageStorage()` identity comes from the bundler, not from source code: the
publish pipeline stamps each module with the saved package it originated from,
and execution grants bucket access only from that recorded provenance — the
running package itself and the packages the bundle statically imported, directly
or through another imported package's export. Hand-written code cannot claim
another package's id to read its bucket. Two consequences:

- Inline `execute` code has no package provenance, so `packageStorage()` throws
  an actionable error there. Statically import the owning package's export.
- When A's export statically imports B, importing A is enough: B's code keeps
  B's bucket. You do not also import B. Only files reachable from the export you
  import count, so A's unrelated exports grant nothing.

User secrets follow the same stamp. An export that reads a secret locked to its
declaring package (or declared in that package's `kody.secretMounts`) keeps that
authority when another package or ad hoc execute statically imports it. The
importer does not need its own `allowed_packages` grant. The importer's own code
still cannot read that secret, including by passing the declaring package's id
to `kody.packageSecretGet` / `Has`. See
[Package approval](./secrets-and-values.md#package-approval). Publish and save
warn when a package fills a user credential whose `allowed_packages` list is
non-empty and does not include that package, because Kody denies that use at
runtime for every package, including ones you authored or adopted.

### Ambient `storage` is not a `kody:runtime` export

Repo checks fail when package source imports ambient `storage` from
`kody:runtime` (type-only imports and `.d.ts` files are exempt). Use
`packageStorage()` instead. Ad hoc execute has no scratch SQLite helper.

## Package apps

A package app is optional.

When `package.json#kody.app` is present, the package is hosted under the package
app route.

Production-hosted package apps run on per-user subdomains of Kody's separate
`kody.run` domain (`https://{username}.kody.run/<package-name>/...`), or on a
verified custom domain, not on the signed-in app origin.
`/packages/<package-name>/...` on the subdomain resolves to the same app. The
package page links there. People who may run the app still open it through a
short-lived session handoff from kody.codes, because the hosted origin cannot
see the kody.codes session cookie. Package author JavaScript cannot use the
first-party `kody_session` cookie or call authenticated Kody pages as the
signed-in user.

Package app URLs follow the mount contract: when an app is served under a mount
(`/<package-name>` on a shared user subdomain), Kody strips it before
forwarding, so every entry sees `/<path>` and root-relative links such as
`/audio/123` escape the app. A dedicated app host or verified custom domain
serves the app at the root (`appBasePath` is empty). Build in-app links,
redirects, shared links, email links, and OAuth callbacks against
`packageContext.hostedUrl` and `packageContext.appBasePath`. Code outside a
request (execute imports, jobs, webhooks, package invocations, workflows) reads
the same two fields, so links it builds match the app; they are `null` only when
the package has no app. An export imported from another package reads that
package's own URL. See
[Package app routing](../guides/package-authoring.md#package-app-routing) for
the authoring example and [Package apps](../guides/package-apps.md)
(`guide:package_apps`) for the fetch contract, Remix recipe, session handoff,
`appFetch`, asset URLs, and lean forks.

Use the package app model when the package needs:

- interactive UI
- browser-side forms
- hosted callback URLs
- package-owned backend behavior

When a package app depends on OAuth, saved secrets, or a third-party API, run
the integration bootstrap first: use `search` for the saved integration or
secret reference, open `search({ entity: "guide:integration_bootstrap" })`, and
complete a minimal authenticated `execute` smoke test before treating the app as
ready.

A package app is a hosted Worker entry:

- app code lives in the package repo
- the entry module is declared by `kody.app.entry` and default-exports a fetch
  handler (a function, `{ fetch }`, or a named `fetch` export). The host strips
  the app mount before forwarding. There is no runtime field; publish rejects
  `kody.app.runtime`. A leftover field on a published snapshot is ignored. Remix
  is a recipe (`guide:package_apps#remix-recipe`): declare `remix` in
  `dependencies` like any other package; the platform does not supply frameworks
- Kody's runtime is available from `kody:runtime` (`packageStorage()`,
  `packageSecrets`, `kody`, `createAuthenticatedFetch`, `workflows`, and
  `packageContext`). Remix controllers can also `get(KodyRuntime)`
- an optional browser entry is declared by `kody.app.client` (a path, or
  `{ entry, externals }` for import-map packages); Kody bundles it for the
  browser on publish and serves it as a fingerprinted, immutable module under
  `<appBasePath>/_assets/`, with the URL on `packageContext.clientModuleUrl`
- an optional static directory is declared by `kody.app.assets` and served as-is
  under `packageContext.assetBasePath`. The object form can opt content-hashed
  subdirectories into immutable caching (see
  [Browser client and static assets](../guides/package-apps.md#browser-client-and-static-assets))
- durable package data uses `packageStorage()` — the same shared package bucket
  as exports and jobs
- internal Durable Objects or facets are app-only realtime/coordination details
  layered under the package namespace, not the persistence mechanism and not
  separate saved primitives

## Attached MCP servers

Enabled MCP servers from `/@<slug>/-/mcp-servers` are available as
`kody.mcp["name"]` in execute and in package runtimes that build caller context:
package apps (when capabilities or nested package imports need them), package
subscription handlers, package-owned jobs, workflows, and webhook delivery.

## Package subscriptions

Package subscriptions let a saved package react to built-in Kody event topics.
Define them under `package.json#kody.subscriptions` as a record keyed by topic:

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

Each subscription has:

- `handler` — required package-local module path for the event handler
- `description` — optional human-readable purpose surfaced in package detail and
  subscription listings
- `filters` — optional topic-specific metadata reserved for event dispatchers

Subscription handlers run as package runtime modules with the signed-in package
user, package-owned storage via `packageStorage()`, package context, secrets,
and `kody:runtime` helpers. Published bundle artifacts are rebuilt for
subscription handlers during package checks and publish, just like exports,
jobs, and apps.

Use the built-in `packageSubscriptionsList` capability to discover the signed-in
user's saved package subscriptions, optionally filtered by exact topic. This is
the generic discovery step before building fan-out, debugging why an event did
or did not dispatch, or checking which packages subscribe to
`email.message.received`, `run.error.recorded`, `integration.auth.failed`,
`integration.auth.succeeded`, `mcp.server.disconnected`,
`mcp.server.reconnected`, or admin-only topics such as `status.incident.opened`,
`fleet.package_owner_error_spike`, `fleet.users_affected.elevated`,
`fleet.users_affected.resolved`, `fleet.entitlement.crossed`,
`session.stuck_pattern.crossed`, `session.category.merged`, `auth.denial.burst`,
`email.delivery.burst`, `user.created`, `user.deleted`, `user.guest_claimed`,
`user.email_verification.failed`, `user.email_verification.stalled`,
`user.email_outbound.paused`, and `email.system-message.sent`. After publish,
smoke-test one declared handler from interactive MCP with
`packageSubscriptionDispatch`
([Synthetic event dispatch](./synthetic-event-dispatch.md)). Reuse another
package with a static `kody:@` import ([Package reuse](#package-reuse)).

For accepted stored inbound email, the topic is `email.message.received`.
Quarantined inbound email dispatches `email.message.quarantined` instead. Both
payloads are metadata-first: handlers receive the stored message id, recipient
and sender metadata, timestamps, processing status, and attachment metadata.
Fetch parsed bodies or attachment bytes only when needed with `emailMessageGet`,
`emailAttachmentGet`, or the `email` helper from `kody:runtime`. `email.reply`
refuses a quarantined message (`quarantined_inbound_reply`) until
`emailMessageClassify` releases it. Operator system-inbox mail dispatches the
separate `email.system-message.received` topic to packages saved by admin users
when the message is accepted (quarantined system mail is stored but not
dispatched); its payload adds an `admin_url` link to the message in the admin
interface. Successful operator sends from reserved system senders dispatch
`email.system-message.sent` with the sent correspondence (recipients, subject,
and bodies) so an admin archive package can record mail that did not go through
a utility wrapper. See [Email primitives](./email-primitives.md) for the full
payload shapes.

When a run in your Activity finishes with an error, Kody dispatches
`run.error.recorded` to your packages that declare that topic. The payload is
metadata-first (run id, surface, identifiers, truncated error fields, and an
`activity_url` deep link). Fetch logs and full detail with `runGet` when needed.
See [Activity](./activity.md) and the
[package subscriptions guide](../guides/package-subscriptions.md).

When host-side OAuth token refresh fails with reconnectable caller state, Kody
dispatches `integration.auth.failed` to your packages that declare that topic.
Successful refreshes and successful `/connect/oauth` persists dispatch
`integration.auth.succeeded`. Both payloads are metadata-first (connection name,
account label, scopes, timestamps, and for failed: reason, optional provider
error fields, and trusted `reconnect_url` / `account_url`; for succeeded:
`source` and a trusted `account_url`). Every classified attempt emits; notifier
packages store working ↔ failed in package storage if they want edge-triggered
pings. See the
[package subscriptions guide](../guides/package-subscriptions.md).

When a saved MCP server leaves the ready state and stays down after a
lightweight hub retry — or parks in `authenticating` after a prior ready because
token refresh failed — Kody dispatches `mcp.server.disconnected`. Waiting and
search peeks dispatch that pending event; they do not wait for an account-page
snapshot. Recovery to ready dispatches `mcp.server.reconnected` with the same
episode id. The payload is metadata-first (server id/name/state, `account_url`).
See the [package subscriptions guide](../guides/package-subscriptions.md).

Artifacts-backed plain repos and packages also emit `repo.pushed`,
`repo.created`, and `repo.deleted` when Cloudflare Artifacts reports those
lifecycle events. Session workspace branch pushes (`sessions/<id>`) and publish
git-notes (`refs/notes/commits`) do not fan out. See [Plain repos](./repos.md)
and the [package subscriptions guide](../guides/package-subscriptions.md) for
payloads and the distinction between live HEAD and package publish.

## Package webhooks

Inbound HTTP webhooks are declared under `package.json#kody.webhooks` and bound
to a package export. Declaring a webhook does not open ingress — mint a handle
with `webhookUrlMint` first, then `webhookUrlApply` to register a destination
(`type: "http"` with `{{webhookUrl}}`; GitHub repo hooks use the Hooks API over
the same path). Full contract, signature examples, and payload shape:
[Inbound webhooks](./webhooks.md).

## Package-owned jobs

Recurring schedules belong on a saved package:

- Define them under `package.json#kody.jobs`
- Reference package-local entry modules
- Schedule and execution metadata are package-owned config (D1 job rows keyed to
  the package)
- Each job run binds a job-scoped scratch bucket
  (`job:package-job:{packageId}:{encodeURIComponent(jobName)}`); that bucket is
  run-local
- Package config (secrets and manifest mounts) stays keyed by the saved package
  id
- Shared durable data goes through `packageStorage()`
- Each run, including `jobRunNow`, gets a 5-minute sandbox budget on every plan,
  including package exports the job imports. Outbound `fetch` keeps its own
  5-minute deadline and 60s idle timeout

Jobs are part of the package definition and recur on a cron or interval
schedule. For a one-shot run at a specific time, use a durable workflow from
`execute` or package runtime:

```ts
import { workflows } from 'kody:runtime'

await workflows.create({
	exportName: './my-export',
	runAt: '2027-01-01T16:00:00Z',
	idempotencyKey: 'my-export:2027-01-01',
	params: {},
})
```

From `execute` (outside the package), also pass `packageId`.

See [Workflows](./workflows.md) for `code`-based runs, retries, and run
inspection.

`jobUpdate` adjusts metadata on an existing job: schedule, timezone, enabled
state, kill-switch state, params, `expires_at` (UTC ISO auto-disable; null
clears). Jobs keep name and source in the package repo — change, add, or remove
the job entry there and publish. `jobRunNow` triggers an existing package job
immediately for debugging. When `expires_at` is reached the platform stops
scheduling and auto-disables the job. The scheduler also turns a recurring job
off, and emails the org owners, when it cannot compute the next run from the
schedule. The job stays off until someone turns it back on (`/@<slug>/-/jobs`).

## Save and edit packages

When creating a package or publishing a new version, include non-empty root
`README.md` and `AGENTS.md`. `README.md` is human-focused (what it does,
prerequisites, setup, done-when) and includes a concise `## Intent` section.
`AGENTS.md` is agent-focused (imports, smoke tests, edge cases). Publish checks
fail if either file is missing or empty. Already-published packages keep running
as published; the next author-driven publish requires both files. This is a
file-layout contract, not a manifest field. Ask the user if intent is unclear,
and update Intent only when you are confident the goal changed or the user
expands the scope.

Use:

- `packageGetGitRemote` and `packagePublishExternalPush` when you have a normal
  git client: mint a remote (pass `create: true` with the new `@scope/leaf`
  name, or the name leaf, to register a stub package first), clone, edit, push,
  and then ask Kody to reconcile the pushed Artifacts HEAD. Existing packages
  use the scoped name, or `package_id` when the name is not known.
- `packageSave` to create or replace a saved package from a complete UTF-8 text
  file set when no local git client is available
- `search({ entity: "package:{id}#{subpath}" })` for one export's import
  specifier, types, and execute snippet; `packageGet` and `packageList` for
  saved package metadata (full export array, secret FYI). They do not return
  files. For `README.md`, `AGENTS.md`, and source, open a repo session
  (`repoOpenSession` + `repoReadFile`) or clone with `packageGetGitRemote`
- `packageDelete` to permanently remove a saved package the owner typed the name
  of (`confirm_name` must match the package name)
- `packageUpdate` to change mutable package settings such as hidden search
  discovery state or to lock publishes (`changes.locked: true`). Unlocking is
  website-only.
- `repoOpenSession`, `repoReadFile`, `repoEditFiles`, `repoApplyPatch`,
  `repoCommit`, `repoRunChecks`, and `repoPublishSession` to inspect, edit,
  validate, and publish repo-backed package source through the file-level
  session API

### Platform maintenance migrations (codemods)

When the platform's package API changes, Kody may migrate your published package
source with a **package codemod**: a versioned, deterministic, code-reviewed
transform that ships in the open-source repository. An applied codemod runs the
normal checks, records a `codemod(<id>): ...` commit in your package's git
history, keeps a revert snapshot, and dispatches a `package.codemod.applied`
event your packages can subscribe to. Unlocked packages also advance
`published_commit`. On a protected (locked) package the migration lands on a
`kody/codemod-<id>` branch with a merge request for you to merge or reject;
rejecting or closing it declines that codemod, and later runs skip it. A package
opted out of codemods is skipped. Ambiguous matches are never rewritten — they
surface as findings for you instead. Codemods applied before mid-November 2026
committed with no parent. On a public listed package Kody may add one repair
merge commit that reconnects the earlier history (files unchanged, nothing
rewritten); a locked package gets it as a merge request. What this does and does
not expose to deployment admins is covered in
[Privacy → Platform maintenance](./privacy.md#platform-maintenance-package-codemods).

## Hidden packages

Use **`packageUpdate`** with the scoped name (or **`package_id`** when the name
is not known) and **`changes: { hidden: true }`** to hide a package from
ordinary ranked search. Set **`hidden: false`** inside `changes` to show it
again. The result includes the persisted package summary so callers can verify
the new state.

`packageUpdate` only accepts mutable settings. Canonical metadata including
name, description, tags, app presence, and source projection remains derived
from `package.json` and changes through save or publish.

Hiding is a discovery preference, not deletion. The package stays saved,
executable, and editable. Hiding is separate from **visibility**
(`packageUpdate` `changes.visibility`, which lists or unlists the catalog) and
from entitlement or access grants.

## Delete a package

Deleting a package removes it from the account. It is permanent.

Use:

- The **Delete package** control under `/@username/{package-name}/settings`. A
  modal asks you to type the package name to confirm.
- **`packageDelete`** with the scoped name (or **`package_id`** when the name is
  not known). Show the owner the package name and what will be destroyed, wait
  for them to type that name, then pass **`confirm_name`** matching the package
  name exactly (`package.json` `name`, for example `@you/my-package`). The
  capability refuses the delete and names the expected value when `confirm_name`
  is missing or wrong.

Delete removes the package from discovery, stops its jobs, clears package
storage and package-scoped secrets, and unlists a public catalog entry if one
exists. Artifact repos are cleaned up best-effort. Existing forks keep their
copies.

Hiding and making a package private are not deletion. Use those when the package
should stay saved.

**`packageList`** and **`packageGet`** return a **`hidden`** boolean on each
package summary. Ranked **search** excludes hidden packages unless the caller
passes **`includeHiddenPackages: true`**. Known-id **`entity`** lookups still
resolve hidden packages.

## Publish lock

A package with a **`locked_at`** timestamp on its
`/@username/{package-name}/settings` page (and on `packageList` / `packageGet`)
keeps serving its current published tree. Agents and the five-minute reconcile
job cannot advance `published_commit`. Use **`packageUpdate`** with
**`changes: { locked: true }`** to lock a package. Agents cannot unlock. If an
agent needs the package unlocked, it should send the owner to
`/@{username}/{package-name}/settings` so they can click the lock icon.
`packageUpdate` rejects **`changes.locked: false`** and returns that URL.

When an agent pushes or saves a locked package, the commit still lands on
Artifacts HEAD. Publish tools then return **`locked`** with an
**`approval_url`** that names that commit:
`/@{username}/{package-name}/approve-publish?commit=<sha>`. `<sha>` is the full
40-character SHA-1 object id. A shorter prefix is rejected with "Use the full
commit SHA (40 characters)". Opening that URL shows a file-by-file diff of the
current published tree versus that commit. Clicking **Promote this commit** runs
the real publish (checks, bundle artifacts, projections) for that SHA. Promoting
one commit does not unlock the package.

Unlocked packages use the same review page. When default-branch HEAD is newer
than the last publish, owners see **Publish changes** on the Repo tab and a
**Publishing** panel on Settings. Both open
`/@{username}/{package-name}/approve-publish?commit=<sha>`, where `<sha>` is the
full 40-character SHA-1 of the resolved default-branch HEAD, to publish with
**Publish HEAD**. Visitors may still see a non-interactive status when HEAD is
ahead. The five-minute reconcile job still auto-publishes unlocked packages;
this page is the explicit website path. Reconcile starts a durable publish run
for the pushed HEAD and moves on, so a publish that takes minutes still lands.
The run builds on Kody cloud and counts toward the account's concurrent workflow
limit like any publish; when no slot is free, reconcile tries again on a later
tick. A HEAD whose run fails its checks or dies is skipped for six hours; push a
fix, or publish it yourself with `kody package publish` or
`packagePublishExternalPush`. Both start a durable run at once. Unless the call
brings a build (the CLI's `--build local` and `--build context` prepare one
first), the run picks where it builds (an execution context or Kody cloud) after
that. `packagePublishExternalPush` returns the workflow id; the CLI follows the
run to its result.

Package source lookup for Git remotes and external publish uses the org bound to
the connection. If a leaf or package id is missing there, the
[lookup hint](../../packages/worker/src/package-registry/other-org-package-hint.ts)
can name a readable match in another org when the caller's credential can select
that org. Bind to that org before retrying. A fully scoped name does not trigger
the other-org hint.

Reconcile attributes the publish to the recorded Git pusher or uses the
`packageGetGitRemote` write-token holders to resolve attribution. See
[Who the app runs as](../guides/package-apps.md#who-the-app-runs-as) for how
that affects app authority.

Once a package is listed, publishing or promoting advances the public community
listing with the runtime — see
[Listing vs publish and promote](./community-packages.md#listing-vs-publish-and-promote).
`packagePublishExternalPush` may still include a `listing` hint if auto-sync has
not caught up yet.

Fleet package-codemod apply for `head-and-published` codemods does the same HEAD
write on locked packages: the transform commits and pushes so you can review it
the next time you publish. It does not skip locked packages, and it does not
move `published_commit`. Codemods with `applyMode: 'published-only'` (today:
`0012`) finalize `published_commit` even when locked (`allowLockedPublish`). If
that leaves pending HEAD as a sibling of the new published tip, **Publish HEAD**
/ approve-publish still promotes that commit (`allowForce` with the owner click
as overwrite confirmation).

When a provider token is coarser than the job — Gmail has `gmail.send` but no
drafts-only scope — the lock is the real grant. Worked example:
[Gmail drafts without send](../guides/locked-gmail-drafts.md).

Publish lock does not shrink an OAuth token or an MCP connector. To keep a
connected MCP server off execute and other packages, lock the **server** to this
package instead:
[Lock an MCP server to a package](../guides/locked-mcp-server.md).

## Approval when credential needs change

An **internet-visible** package pauses a publish whose credential needs change,
even when it is not locked. Private packages publish without that pause; turning
internet-visible on still goes through
[Approval when a package goes internet-visible](#approval-when-a-package-goes-internet-visible),
which lists declared credentials. A change is a need key the new needs closure
adds, or a key whose `kind`, `provider`, or `multiple` changes. A dependency can
cause it: the closure includes the needs of the packages it statically imports.
Dropping a need, editing a description, and a package's first publish never
pause.

A paused publish keeps the previously published commit serving and is never
published again automatically. A paused `repoPublishSession` or `packageSave`
leaves Artifacts HEAD on the published commit and keeps its session, which holds
the paused commit until approval; an idle session is swept after seven days, so
publish again then. A pushed commit (`packagePublishExternalPush`) is already on
HEAD. `repoPublishSession` and `packagePublishExternalPush` return
**`approval_required`** with `pending_commit`, `credential_need_changes`, and an
**`approval_url`**; `packageSave` fails with the same message and URL. The URL
opens `/@{username}/{package-name}/approve-capabilities`, the package's one
approval page. The decision bar at the top shows each paused publish with its
reason (**Credential needs changed**) and the needs that changed. **Approve and
publish** needs `package:publish` and runs the real publish (checks,
fast-forward) for that exact commit, with the paused publish's overwrite
options; it also counts as the locked-publish approval. A later publish replaces
the pending request, and a request whose published base moved, or whose pushed
commit is no longer HEAD, can no longer be approved, so publish again. A locked
package keeps its locked-publish flow first: approving that publish on
approve-publish runs this check and pauses there if the needs changed. Platform
codemods do not pause.

## Approval when a package goes internet-visible

Turning on internet-visible serving in package settings, or with `packageUpdate`
(`internet_visible: true`), sends you to the same approval page. It lists what
the package and each of its dependencies declare or were given:

- credentials that fill a `kody.credentials` need: the org's credentials for
  that provider and kind (including members' personal credentials shared with
  the org), plus any credential mapped to that need in the package's credential
  settings
- credentials named in `kody.secretMounts`
- the package's own package-scoped credentials
- credentials you granted that package
- package storage, when the published source uses `packageStorage()` or a
  storage capability (or when the source cannot be read). For an app whose entry
  graph only uses `readOnlyPackageStorage()`, this is read only
  (`package:read`); see [Read-only package storage](#read-only-package-storage)

Account credentials a package could read only because you wrote it are not
listed; they are not a declaration. A package that declares nothing shows **This
package uses no credentials or other capabilities.**

One **Approve and make internet-visible** click approves that capability set and
turns internet-visible serving on. Each of the two decisions is still checked
and recorded in the org activity log on its own. If the capability set was
already approved, `packageUpdate` and the settings toggle turn internet-visible
on immediately without another Approve click.

### Security audit and self-publish

When a request to make the package internet-visible is pending and the published
version has no [security audit](#security-audit), `packageUpdate` with
`internet_visible: true` returns `security_audit` next to `approval_url`. The
**Internet-visible** settings toggle returns `securityAudit` next to
`approvalUrl`. Each names the operation (`packageSecurityAuditRecord`), its Open
API route, and the exact `package_id`, `published_commit`, and `fingerprint` to
record. The agent runs the audit, records it, and then hands you the approval
link.

The
[self-publish checks](../../packages/worker/src/package-capabilities/self-publish.node.test.ts)
require `package:publish`, an empty capability set, and no capability
declarations in the package or any dependency (no `kody.credentials` slots or
`secretMounts`, `secretProvider`, `subscriptions`, `emits`, `jobs`, or
`webhooks`), plus a recorded security audit whose computed verdict is `pass` for
the current published version. `packageUpdate` (and the settings toggle) then
turn serving on right away; `packageUpdate` returns `self_published: true`. If
the audit is missing, the request waits (`self_publish_blocker: 'not_audited'`);
a `fix_first` or `do_not_approve` audit waits with
`self_publish_blocker: 'audit_not_passed'`. Recording a passing audit with
`packageSecurityAuditRecord` re-evaluates it and self-publishes then, and so
does calling `packageUpdate` again. The org activity log records it as
`package.went_public.self_publish`. The
[self-publish credential guard](../../packages/worker/src/credentials/self-published-package-guard.node.test.ts)
blocks credential resolution while the package stays public this way. To give it
credentials, declare them, publish, turn internet-visible off, and approve
turning it on again. When something blocks self-publish, `packageUpdate` returns
the `approval_url` and a `self_publish_blocker` that says why (`unpublished`,
`stale_dependencies` (a dependency republished since this package was published;
publish it again), `declares_credentials`, `declares_capabilities`,
`not_audited`, `audit_not_passed`, or `not_permitted` when the caller cannot
publish the package).

### Held publishes

Republishing an approved internet-visible app does not interrupt anyone.
Everyone keeps the approved version until the new one finishes building. If the
new version asks for the same capabilities or fewer, its approval carries
forward and the serving commit advances. If it asks for more or the capability
check fails, the publish stays on hold and the approved commit keeps serving.
See
[how Kody advances the serving commit](../contributing/internet-visible-packages.md#republishing-an-approved-app).

A publish in that state is held, not published. Every publish surface reports it
with the status `held_for_approval` instead of `published`, `already_published`,
or `ok`:
[`repoPublishSession`](../../packages/worker/src/mcp/capabilities/repo/repo-publish-session.node.test.ts)
and
[`packageSave`](../../packages/worker/src/mcp/capabilities/packages/save-package-entitlements.node.test.ts)
in their own result, and
[`packagePublishExternalPush`](../../packages/worker/src/mcp/capabilities/packages/publish-external-push.node.test.ts)
in the result of its durable run. That call answers `dispatched` with a
`workflow_id` first; poll `packageRunResult`, whose run ends errored with the
reason in `last_error` and whose `result` is the `held_for_approval` result. The
result carries the commit everyone still runs (`serving_commit`), the commit
that waits (`held_commit`), `approval_url`, and a `message`.
`kody package publish` follows the run, prints the message and the approval link
on stderr, and exits 1. `held_for_approval` is not `locked` or
`approval_required`. Those two pause a publish before it starts (`locked` for a
locked package, `approval_required` for changed credential needs), while a held
publish is already built and only waits to go live.

[`packageGet`](../../packages/worker/src/mcp/capabilities/packages/get-package.ts)
keeps the two commits apart. `serving_commit` is the live commit, `held_commit`
is the commit that waits, and `approval_url` is the link to approve it.
`held_commit` and `approval_url` are null when nothing is held or the caller
lacks `package:write`. `published_commit` is the latest publish that was not
held, so it never names the held commit, and the rest of the record (exports,
credential needs) describes the serving commit. After approval `held_commit` is
null again and `serving_commit` is the commit that was held.

Kody tells the account owners when a publish is held, whoever caused it: a
direct publish, an agent, a teammate, or an automatic republish. Kody sends each
owner one email per held commit with the serving commit, the held commit, and
the approval link, and the package appears on **Waiting** (and in
`waitingSummary`) until it is approved. The email is sent once and is not
retried, so Waiting is the list to trust if a message does not arrive. The
package page shows **Held for approval: your latest publish is not live** with
an **Approve to update everyone** link. Approving moves everyone to the new
version. Jobs, subscriptions, webhooks, events, and skills stay on the approved
version too: a job the new version removes keeps running as it was, a job it
adds starts only after you approve (enabled as you), and no job runs the new
code until then. The **Public release** panel shows the commit everyone is on
and the held commit that waits for approval. To try the new version before you
approve it, use local dev or a dev check.

Apps that are not internet-visible switch to each new version as soon as it
finishes building.

## Approve many changes at once

When several approvals wait on you, an agent can put them on one page. The
recipient can review them together, use [Approve all](#how-approve-all-runs), or
choose **Approve** or **Deny** per item.

### Create an approval page

**`approvalPendingList`** (`GET /v1/approvals`) lists what waits on the
signed-in person and what they can decide:

- paused publishes (`publish`): credential needs changed, or the package goes
  public
- internet-visible packages whose credentials or storage changed since you
  approved them (`capabilities`)
- credential picks an agent proposed with `credentialMappingPropose`
  (`credential-picks`)

Each item says in plain words what approving grants: the credential, its kind,
provider, and hosts, plus what you approved before.

**`approvalBundleCreate`** (`POST /v1/approval-bundles`) takes item keys from
that list, or everything pending (narrowed by `types` and `packages`), plus an
optional note. It returns a URL, `/@{org}/-/approvals/{bundleId}`. Only the
signed-in recipient in that org can open the bundle or decide its items.
[Recipient access test](../../packages/worker/src/approval-bundles/approval-bundles.node.test.ts).

The create call prepares the page for the recipient to act on. It rejects calls
from package code.
[Bundle creation and caller tests](../../packages/worker/src/approval-bundles/approval-bundles.node.test.ts).

A bundle holds at most 100 items and opens for 30 days. When a publish pauses
and other paused publishes wait on the same person, `repoPublishSession`,
`packagePublishExternalPush`, and `packageSave` also return an
**`approval_bundle_url`** (or name it in the message) for reviewing them
together.

### How Approve all runs

Each item uses the same approval path as its package page. **Approve all** runs
up to four groups in parallel and streams progress and errors per item. Within a
package, it handles credential picks, capabilities, then the paused publish.
Kody puts related packages in the same group when their current published
artifacts record a dependency between them, and processes the dependency first.
If a package lookup errors, Kody processes the items serially by type. The
server uses `waitUntil` to keep the batch running when the tab closes.
[Batch ordering](../../packages/worker/src/app/approval-bundle-decisions.ts) and
[progress stream](../../packages/worker/start/server/approval-bundles.ts).

### What a decision records

Denying a paused publish supersedes its approval request. Other denials are
recorded on the bundle. While a decision is in flight, its 10-minute claim
blocks competing bundle decisions for the same item in the org. After expiry, a
request may claim the item again. Kody records a finalized decision on that
bundle item and queues its org audit entry in the same batch.
[Decision claims and finalization](../../packages/worker/src/approval-bundles/repo.ts)
and
[concurrent decision tests](../../packages/worker/src/approval-bundles/approval-bundles.node.test.ts).

## Security audit

The approval page has a **Security audit** field. It reads **No security audit
performed** until an audit is recorded for the package's current published
commit and capability fingerprint. Click it to copy a prompt for your agent. The
prompt names the package, commit, fingerprint, and approval link, then teaches a
graded rubric. An agent that moves a package toward internet-visible gets the
same prompt as the `security_audit` next step (see
[Approval when a package goes internet-visible](#approval-when-a-package-goes-internet-visible)).

### Rubric

The agent grades every criterion `pass`, `fail`, `not_applicable`, or
`not_checked`. A `fail` needs `evidence` (`file:line` or similar) and one
concrete `fix` step. The audit prompt lists the criteria and their severities
from the
[shared rubric](../../packages/worker/universal/package-security-audit-rubric.ts).

The server computes the overall verdict; the agent never sends one:

- Any critical `fail`: **Do not approve** (`do_not_approve`).
- Any high `fail`, or a critical or high criterion left `not_checked`: **Fix
  first** (`fix_first`).
- Otherwise: **Pass** (`pass`). Medium fails stay visible and do not block it.

### Recording an audit

The agent records the result with **`packageSecurityAuditRecord`**
(`POST /v1/packages/{package_id}/security-audits`, `package:write` plus
`package:read`). It passes `package_id`, `published_commit`, `fingerprint`, a
plain-language `summary`, a grade for every criterion, and optional `metadata`:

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

Optional `metadata` is self-reported: `model`, `harness_name`,
`harness_version`, `started_at`, and `source_coverage` (`full_source`,
`partial`, `minified`, or `unknown`). Anything left out is stored as `unknown`.
With `source_coverage: 'minified'`, `reviewability` must be `not_checked` or
`fail`. The server fills the rest: rubric version, the verified commit and
fingerprint, the package version when a community listing has one, the recorded
time, who recorded it, and the reviewer (`agent` for an MCP or OAuth client,
`user` for a signed-in web session, otherwise `unknown` with the request
source).

The capability rejects a commit or fingerprint that no longer matches the
current version, rejects a record missing any criterion, and redacts
token-shaped strings from every text field. Its response includes the grades,
computed verdict, rubric version, metadata, `approval_url`, and a `next_step` to
send the owner that link. Each record is audit-logged. The field shows the
latest audit matching the current commit and capability fingerprint, or reads as
not audited if there is no match. The field covers only the published version,
not a paused publish waiting on the same page. Capability items on an approval
bundle page show the same state and link to the package's approval page.

### Reading an audit

The field shows the verdict badge and **Audited {date} by {auditor}**. Click it
for the summary, the metadata, and the grade table; open a row for its evidence
and fix step. An audit recorded before the rubric keeps its verdict (an old
`concerns` reads as **Fix first**) and says it has no per-criterion grades, with
a prompt to re-audit for the full rubric. It still counts as the audit for that
version.

When a package is internet-visible, its package page shows the audit for the
commit and capability fingerprint its app serves, which may differ from the
latest published version. The public view includes the verdict, rubric version,
grades, model, harness, source coverage, audited commit, and date. That holds
for the community listing and for a signed-in visitor who cannot open an
unlisted package (the "You don't have access" page next to **Open the app**). It
never shows the owner prompt, summary, or recorder. Packages that are not
internet-visible show no audit publicly
([public audit test](../../packages/worker/src/package-capabilities/security-audit-state.node.test.ts)).

The audit is informational. It never approves capabilities or makes a package
internet-visible; Approve stays the owner's own click, except for self-publish
of a package that declares nothing.

## Community fork provenance

**`packageList`** and **`packageGet`** return community-fork provenance on each
package summary (`source_listing_id`, `listing_current`, `listing_name`,
`origin_commit`, `listing_pinned_commit`, `listing_published_at`,
`listing_ahead`). Those fields are `null` for self-authored packages.
`listing_ahead` is true only when the listing pin is not an ancestor of the fork
tip. When `listing_ahead` is true, the owner profile, the listing page, package
search, and `package:{package-name}` entity detail surface a **Fork outdated** /
absorb next step. Full workflow:
[Public packages → Forking a listing](./community-packages.md#forking-a-listing).

`origin_commit` is always in the history the listing's Git remote serves, so you
can see what changed upstream since your last absorb with plain git:

```sh
git fetch <listing git remote>
git diff <origin_commit> <listing_pinned_commit>
```

Absorbing an explicit commit (`absorbed_upstream_commit`) is rejected unless it
is the listing pin or one of its ancestors.

## Package size limits and `.kodyignore`

`kody dev check` checks your working tree the way a `git push` publish checks
the commit it clones, so a dev check result is the best predictor of a publish:

- **Same snapshot.** The CLI sends every file `git` would commit, binary files
  included byte for byte. `.kodyignore` is applied first, then the checked-out
  tree cap below.
- **Same checks and limits.** Lint, credential stamp scan, docs, dependencies,
  and typecheck run in the same kind of throwaway isolate with the same limits.
- **Same bundling.** Like a `git push` publish, the checks only do the cheap
  bundle pre-check; every runtime artifact (app, client, exports, importable
  modules, jobs, subscriptions) is then built the way the publish rebuild builds
  it: the same targets and builders, 4 targets per throwaway isolate, 2 isolates
  at a time, stopping after a failed wave. Nothing is saved. Targets whose
  inputs are unchanged since the published commit are skipped, because publish
  copies those artifacts instead of building them.
- **Same run.** Like publish, the server checks run as a durable workflow, not
  inside the request. The CLI uploads the tree
  (`POST /v1/packages/check-uploads`, streamed to short-lived storage), starts
  the run with `packageCheck({ upload_id })`, which answers
  `{ status: "dispatched", workflow_id }` right away, and polls
  `packageRunResult({ workflow_id })`. It prints each phase and artifact chunk
  count as the run reports it, and the same answer carries the full result once
  the run finishes. Each phase is a durable step in its own throwaway isolate.
  Ctrl-C cancels the run (`workflowRunCancel`). Checking the same upload again
  while its run is active returns that run. Following a run needs only
  `package:read`, so a token with package scopes alone works. Cancelling needs
  `job:execute`: without it Ctrl-C stops the CLI and says the run keeps going on
  Kody.
- **Same retries.** A durable publish retries an attempt that hit a compute
  limit or timed out, so `kody dev check` runs the server checks up to 3 times
  (a fresh upload and run each time) when a check reports a memory or CPU limit,
  the server answers 502/503/504, or it sends no answer before the request times
  out.

`packageCheck` takes an upload ID, not an inline tree. Clients that send the
tree inline receive HTTP 426 with `upgrade_required` and
`details.minimum_cli_version` (3.46.0). To run a fresh check after it finishes,
upload the tree again. The workflow deletes its staged tree on cleanup; results
and abandoned uploads expire after one day.

What a dev check cannot run, and says so in its output: cloning the pushed
commit from Artifacts. `git push` (and the Artifacts push limit) happens before
publish, and the clone only reads what was pushed, so commit and push to catch
pack-size or history problems. The CLI sends the package root; a `git push`
publish also counts the rest of the checked-out repo toward the 32 MiB cap.

The publish clone downloads every file git tracks at the commit, before
`.kodyignore` applies, so keep the tracked tree under the 20 MiB clone limit.
Over it, the publish stops during the clone and names the largest tracked files.
Remove media and other large files the package does not need from git
(`git rm --cached <path>`, then add them to `.gitignore`) and host them outside
the repo. `git ls-tree -r -l HEAD | sort -k4 -n | tail` lists the largest
tracked files. Commit the files a tracked symlink points to in its place: the
clone holds only tracked files, so a symlink to an untracked or outside path
stops the publish and names the symlink.

| Limit                                     | Value                       |
| ----------------------------------------- | --------------------------- |
| Files under the source root               | 2,000                       |
| Total bytes under the source root         | 15 MiB                      |
| Any single file                           | 10 MiB                      |
| Tracked files a `git push` publish clones | 20 MiB download             |
| Checked-out tree for `git push` publishes | 32 MiB                      |
| JS/TS source scanned in the main isolate  | 256 KiB (more gets its own) |
| Code the credential stamp scan reads      | 450,000 syntax nodes        |

The credential stamp scan parses every JS/TS module the runtime can import,
committed build output included, and its cost grows with the amount of code in
them. Past the limit the scan stops before it reads the rest and names the
heaviest modules. Import less from the server entry points, or list code the
runtime never imports in `.kodyignore`.

Each check isolate also has a fixed memory and CPU budget. When a step runs out,
the error names the step (cloning, staging the package files, reading the source
tree, the credential stamp scan, package checks, lint, bundle validation,
typecheck, finalizing, or the artifact rebuild), what to shrink, and the largest
files under the source root that runtime code does not import. Memory and CPU
use vary a little between runs (garbage collection timing and other work sharing
the isolate), so a tree close to the limit can pass one attempt and fail the
next. Shrink what the checks read rather than retrying. A `git push` publish
clones only the commit it publishes (plus the history it needs to confirm a
fast-forward), so a long history does not count against the check budget.

To keep fixtures, generated data, notes, or other non-runtime files in the repo
without paying for them at publish, list them in a `.kodyignore` file at the
package source root (next to `package.json`). It uses `.gitignore` syntax:

```gitignore
fixtures/
docs/drafts/
*.generated.ts
!src/schema.generated.ts
**/__tests__/
!types/__tests__/
```

Matching files are dropped before the tree is staged for the publish checks:
they are never read by the checks (credential scan, lint, typecheck, bundle
validation), do not count toward the source limits above or the checked-out tree
cap, and are left out of the published snapshot. They are still part of the git
pack and the publish clone, so the clone limit above and the Artifacts push
limit below still apply; move very large files out of the repo instead.
`package.json` and `.kodyignore` itself are always kept. Ignoring a file that
runtime code imports fails bundle validation, so `.kodyignore` cannot hide code
that runs. Kody does not read `package.json` `files`, because that field usually
describes an npm build output that Kody does not publish.

Broad patterns also match declaration files: `**/__tests__/` hides
`types/__tests__/*.d.ts` too, and the typecheck then runs without those types.
The typecheck result warns when `.kodyignore` hides `.d.ts` files that
`tsconfig.json` or a `/// <reference>` may rely on. Re-include them with a
negation after the broader pattern, as in the last line above. As in
`.gitignore`, a file inside an excluded directory cannot be re-included on its
own, so negate the directory (`!types/__tests__/`), not just the file.

## Author a saved package via direct git push

Saved package source is backed by a Cloudflare Artifacts git repository. You can
create and edit it with a normal git client without round-tripping each file
change through `packageSave` or the file-level repo session capabilities
(`repoEditFiles`, etc.). This lane supports binary assets, which `packageSave`
and repo sessions do not.

Individual files may be at most 10 MiB (10,485,760 bytes), measured as the
file's stored byte length — UTF-8 bytes for text files, raw bytes for binary
assets. Publish checks reject any file over that per-file limit (and any source
root over the aggregate publish caps) with guidance to host the file on storage
you manage — for example Cloudflare R2, Amazon S3, Dropbox, or Google Drive —
and commit a small link or pointer file instead. Kody never rewrites your files
into pointers for you. The Artifacts remote itself also fails pushes above
roughly 32 MiB of pack content with a raw HTTP 413 before Kody is involved, so
oversized files can fail at `git push` with an unhelpful error even before
publish checks run.

1. Mint a short-lived remote credential:

   ```json
   {
   	"package_id": "pkg_123",
   	"scope": "write",
   	"ttl_seconds": 1800
   }
   ```

   Call `packageGetGitRemote` with the scoped `@owner/leaf` name for an existing
   package (or `package_id` when the name is not known). The result includes the
   plain remote URL, an authenticated one-line clone URL, an
   `Authorization: Bearer ...` extra header, `git_author` (the signed-in Kody
   account email and display name), and setup commands that use
   `git -c http.extraHeader=...` so the token does not need to be saved in shell
   history or `.git/config`. Those commands also set local `user.email` /
   `user.name` from `git_author`. Use that identity for commits; do not invent
   an email.

   To start a **new** package in this lane, pass `create: true` with `name` set
   to the new `@owner/leaf` name (or the name leaf) and an optional
   `description` (at most 200 characters; a short public tagline):

   ```json
   {
   	"create": true,
   	"name": "@you/new-package",
   	"description": "What this package is for"
   }
   ```

   Kody registers a private stub saved package (minimal `package.json`,
   `README.md` with an Intent placeholder, `AGENTS.md` with import/smoke-test
   placeholders, and a stub root export) and returns the minted remote in the
   same call. Replace the stub content in your first push.

2. Clone and edit:

   Run every `setup_commands` entry from the `packageGetGitRemote` result, in
   order, before creating commits. That sequence clones the repo, `cd`s into it,
   and sets local `user.email` / `user.name` from `git_author`. Then edit,
   commit, and push:

   ```bash
   git add .
   git commit -m "fix: update package behavior"
   git -c http.extraHeader='Authorization: Bearer art_v1_...' push origin HEAD:<defaultBranch>
   ```

   Use the default branch returned by `packageGetGitRemote` for
   `<defaultBranch>`.

3. Publish the pushed Artifacts HEAD:

   ```json
   {
   	"package_id": "pkg_123"
   }
   ```

   Call `packagePublishExternalPush` (CLI: `kody package publish`). Kody checks
   the pushed tree server-side before recording the new published version,
   writing the published source snapshot, rebuilding package bundle artifacts,
   and refreshing search projections. When the package is too large to bundle in
   a Worker isolate, `kody package publish --build local` or `--build context`
   builds outside Kody cloud. See
   [Submit an off-cloud publish build](#submit-an-off-cloud-publish-build) for
   the underlying build API. Results for uploaded builds can report
   `build_origin.origin` as `cli` or `context`. `packageGet` also returns
   `provenance` for each stored artifact of the published commit, with the build
   origin and a SHA-256 of its modules. See
   [upload verification](../guides/publish-large-packages.md#what-runs-where)
   for what the build checks cover. Builds outside Kody cloud need the
   `publish-offload` feature flag. See
   [Publish packages too big for Kody cloud](../guides/publish-large-packages.md).
   If the package tip already matched HEAD before this request began, the tool
   returns `already_published` (true no-op tip). That result still runs the
   artifact rebuild and sets `artifacts_rebuilt` true when any target needed
   rebuild or a forced snapshot repair ran. If `published_commit` moved relative
   to that pre-request tip, including when an earlier attempt of the durable run
   already advanced the tip, the status is `published` with `previous_commit`
   set to the baseline tip, even when the repo session already saw tip==HEAD. If
   the package is locked, it returns `locked` with a `pending_commit` and
   `approval_url` after checks pass and leaves `published_commit` unchanged. If
   it is internet-visible and its credential needs changed, it returns
   `approval_required` the same way (see
   [Approval when credential needs change](#approval-when-credential-needs-change)).
   If checks fail before promotion, it returns `checks_failed` with the failed
   check entries and leaves the underlying storage state unchanged. The CLI
   follows the run to its end and exits **0** for `published` and
   `already_published` (including `artifacts_rebuilt: true`); it exits **1** for
   a run Kody failed, and for refusal statuses (`checks_failed`, `locked`,
   `approval_required`, `not_fast_forward`) and prints the API `message` (or a
   checks summary) to stderr — same convention as npm. Auth and permission
   failures also exit 1. Full check-time esbuild is deferred to the later
   published artifact rebuild (callable and importable targets stay distinct).
   That rebuild copies unchanged callable, importable, app, job, and
   subscription artifacts from the previous published commit when the target's
   entry, reachable source, and bundler root config (`package.json`, wrangler
   config, vendored `node_modules`) match the new snapshot; a shared-module
   change dirties every dependent target. Stale captured `kody:@` dependency
   commits also force a rebuild, so republishing a stale dependent still
   refreshes inlined snapshots. Missing prior artifacts or snapshots, first
   publish, force, and `already_published` snapshot-mismatch repairs still
   rebuild. A published commit always has a complete target set — reuse writes
   the prior modules under the new commit key rather than leaving holes. A
   rebuild failure after promotion also returns `checks_failed` with a bundle
   check. The publish did not succeed: Kody drops that commit's publish-checks
   seal and moves `published_commit`, the package projection, and job pins back
   to the last good commit (a first publish has no earlier commit, so only the
   seal is dropped). Re-run the publish capability to repair artifacts.
   Successful `published` responses, and `already_published` responses when the
   metadata is available, include a bounded `static_dependents` summary of
   direct saved packages whose published bundle artifacts statically reference
   this package. Stale entries mean the dependent bundle captured a dependency
   commit that differs from the current published commit. Kody does not
   automatically republish those dependents; inspect and republish only the ones
   whose static snapshot should reference the current published commit. Those
   same success results include `phase_timings` with optional millisecond fields
   `clone_ms`, `checks_typecheck_ms`, `checks_bundle_ms`, `rebuild_ms`,
   `dependents_ms`, and `total_ms`. Omitted keys did not run on that attempt.
   `checks_bundle_ms` is the publish bundle-check and is omitted when that
   esbuild pass is deferred to rebuild; `rebuild_ms` is the later artifact
   rebuild — they stay separate. Read `phase_timings` on the stored result. A
   publish never runs inside the request: the tool always returns
   `status: "dispatched"` with a `workflow_id`, and the publish runs as a
   durable workflow. `dispatched` includes `phase_timings.total_ms` as
   time-to-dispatch. Poll with `packageRunResult({ workflow_id })` (CLI:
   `kody api packageRunResult --params '{"workflow_id":"<id>"}'`), which needs
   only `package:read`, until its `status` is terminal. It carries `progress`
   (`phase`, `message`, and `done` / `total` while artifacts build),
   `last_error`, and, once the run finishes, the full answer in `result`
   (manifest, static dependents, hints, or the refusal), kept for one day. A run
   that ends `errored`, `terminated`, or `cancelled` always has a `last_error`.
   When Kody itself failed (a lost connection to package source storage, a
   restarted server, a stopped workflow), `retryable` is `true` and `retry_hint`
   says how to retry; a refusal or a code error is not retryable.
   `workflowRunList({ workflow_id })` shows the same run, with the same fields,
   to a caller with `job:read`. Do not retry the same publish while the run is
   active. `kody package publish` does all of this for you: it prints progress,
   prints the stored result, and Ctrl-C cancels the run.

   A durable publish run that ends `complete` (its run in `runList` / `runGet`
   has status `success`) means the publish finished as `published` or
   `already_published`, and checks passed. The run's `published_commit` is the
   package tip it left, and `metadata.result` (also `result` on `runGet`) holds
   a compact summary: `status`, `previous_commit`, `published_commit`,
   `enqueued_commit` (the commit the publish was asked to ship), `checks_rerun`,
   and `phase_timings`. It never includes the manifest, so it stays small for
   packages with many exports. If `published_commit` differs from
   `enqueued_commit`, another publish moved the tip; read `packageGet` for the
   current state. Any outcome that did not publish ends the run `errored`
   instead (see below).

   If the CLI or client loses the HTTP response (for example
   `fetch failed: UND_ERR_SOCKET`) before you see `dispatched` or a terminal
   status, the outcome is unknown until you check. Prefer
   `packageRunResult({ workflow_id })` when you still have the id; otherwise
   list recent runs with `workflowRunList` (CLI: `kody api workflowRunList`),
   optionally filtering with `package_id`, `status`, or `since`. Re-calling
   publish for the **same** commit is safe: an active durable run for that
   commit is deduped and returns the existing `dispatched` handle; a completed
   publish returns `already_published`. A durable run whose publish did not
   publish (`checks_failed`, `not_fast_forward`, `locked`, or
   `approval_required`) ends `errored` with the reason in `last_error`, so
   retrying the same commit starts a fresh attempt instead of returning that run
   again. When the stored check/stamp was sealed under an older checker (or a
   prior attempt never sealed success), that same-commit publish re-runs checks,
   refreshes the stamp, and sets `checks_rerun: true` with a status message — a
   true no-op (same commit, current checker, prior success) skips checks.
   Connect-phase failures (`UND_ERR_CONNECT_TIMEOUT`, `ECONNREFUSED`,
   `ENOTFOUND`, `EAI_AGAIN`, `ENETUNREACH`, `EHOSTUNREACH`, and the CLI's
   `did not connect within …ms` timeout) never reached the server — republish is
   the right next step. The CLI surfaces that distinction as `sent: false` vs
   `sent: "unknown"` on `--json` errors.

Computed `import(specifier)` (from `execute`; saved package server code cannot
use it) and other runtime package loads resolve the current published package at
call time instead of embedding a source snapshot in the dependent bundle. Those
loads do not require republishing a dependent just because the called package
was republished. Static `kody:@` imports inside a saved package still snapshot
at that dependent's publish.

Choose the narrowest token scope that fits the task. Use `read` for inspection
or local diffing, and `write` only when the git client needs to push. Keep TTLs
short for autonomous agents and CI-style helpers; the tool accepts 60 seconds to
24 hours and defaults to 4 hours.

### Submit an off-cloud publish build

Prefer `kody package publish --build local` or `--build context`. The CLI
prepares a build, then calls `packagePublishExternalPush` with its build ID.

1. Call `packagePublishBuildCreate` (`POST /v1/packages/publish-builds`) with
   the package and build origin. Kody selects the pushed Artifacts HEAD. If you
   supply `expected_commit`, it must match that HEAD before Kody creates a
   build. The response includes `build_id`, `commit`, and `upload_path`.
   [Build creation handler](../../packages/worker/src/mcp/capabilities/packages/publish-build-create.ts).
   - **`origin: "cli"`** returns `status: "uploading"` and the build ticket so
     the local builder can upload chunks and seal the build.
   - **`origin: "context"`** uses the named context or your execution chain. The
     call returns `status: "sealed"` and `context_name` after a context builds
     and seals the upload.
     [Context dispatch](../../packages/worker/src/publish-offload/context-dispatch.ts).
2. Call `packagePublishExternalPush` with the package reference and the sealed
   `build_id` as `publish_build_id`, using the publisher's credentials. Kody
   checks the file manifest against the pushed commit, validates the uploaded
   target set and module metadata, and links published dependencies during
   finalization. See
   [What runs where](../guides/publish-large-packages.md#what-runs-where).

Both origins require `publish-offload`. The context origin also requires
execution contexts to be enabled.

## Search and discovery

Search returns packages as the saved-entity unit.

Ranked package search hits may include a concise README excerpt when the saved
package has a root README so agents can learn usage, examples, and maintenance
notes without separately cloning the package repository.

Exact package detail includes nested exports, nested jobs, tags, app presence,
and README content when a root README exists. Search should not frame exports or
jobs as separate top-level saved entities.
