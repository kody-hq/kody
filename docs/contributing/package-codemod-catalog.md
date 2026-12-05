# Package codemod catalog

One section per codemod registered in
`packages/worker/src/package-codemods/registry.ts`: what it rewrites, what it
leaves alone, and what it reports as `needsManual`. The contract, engine, and
rollout rules live in [Package codemods](./package-codemods.md).

## Codemods

### `0001-ambient-storage-to-package-storage`

Permanent repair: ambient `storage` (rejected at publish) becomes
`packageStorage()` at each call site (`storage.get(...)` →
`packageStorage().get(...)`, no module-scope binding), renaming or dropping the
`kody:runtime` specifier.

- `needsManual`: aliased imports, value-passing uses, re-exports, multiple
  runtime imports, binding sites, verification failures, and parse failures in
  files mentioning `kody:runtime` and `storage`.
- **Manifest gate:** any non-empty `kody` `app`, `jobs`, `subscriptions` or
  `webhooks` makes every candidate file `needsManual`, because ambient and
  package storage use different buckets there and a rewrite would silently
  repoint data.

### `0002-static-first-invocation`

Permanent repair to the publish-time static-first contract
([invocation guardrails](./architecture/invocation-overhead-guardrails.md)).
Rewrites `packages.invokeChecked` / `packages?.invokeChecked` to
`packages.invoke`, then composes `0006` in the same run. That stage is
all-or-nothing: any manual finding restores the tree and returns
`changed: false`. `needsManual` for `packages.check(...)`, literal dynamic
`import("kody:@...")`, and parse failures; verifies no `invokeChecked` remains.
Detection reuses `package-runtime/deprecated-invocation-usage.ts`, so findings
match publish lint.

### `0006-invoke-object-to-specifier`

Permanent repair for the publish-blocked object form:
`packages.invoke({ kodyId: "target", exportName, params, idempotencyKey, topic })`
→
`packages.invoke("kody:@owner/target", { exportName, params, idempotencyKey, topic })`,
owner from the caller's `package.json.name` (preserving caller-owned lookup).
Handles `packages?.invoke`, keeps options and keyless behavior, rewrites
complete JS/TS Markdown examples, and is idempotent.

- `needsManual`: `packageId` targets, dynamic or indirect objects, missing
  `exportName`, computed properties, spreads, comments in the removed field,
  parse failures, unscoped manifests, untyped or partial fences.
- File-level `needsManual` when the manifest scope is not the package's org,
  since the old bare id resolved in the org.

### `0007-prefix-packages-invoke-specifiers`

Permanent migration: `packages.invoke("@owner/package[/export]", options)` →
`"kody:@owner/package[/export]"`; options are preserved byte-for-byte.
Non-object dynamic first arguments go through a marked inline normalizer IIFE
(evaluated once; prefixes only a trimmed leading `@`, passes anything else
through for the runtime parser). Covers JS/TS modules and parseable Markdown and
MDX examples (TypeScript return assertion; JSDoc in JavaScript). Idempotent.
Fixed privacy-safe `needsManual` messages (never interpolating values) for
ambiguous bindings, spread or missing args, unparseable source (no textual
fallback) and call-shaped examples outside JS/TS ranges. Object calls belong to
`0006`. Prefixless calls still publish; this is a migration aid.

### `0008-packages-invoke-to-static-import`

Permanent migration removing author-facing `packages.invoke` (decision 0037):
literal specifiers become `import export from "kody:@owner/package/export"` plus
`export(params)`, adding `kody.dependencies` in modules only (not Markdown);
computed specifiers become `(await import(specifier)).default(...)`
(name-as-data only). `needsManual` for `idempotencyKey` (use workflows),
ambiguous options and prose naming `packages.invoke`. Idempotent.

Fleet scan `803e3045`: no executable findings; three private README-only
findings remain as aggregate owner-action debt (never publish their ids) and do
not block prefix removal.

### `0010-detect-legacy-credential-patterns`

Detect-only (`transform` writes nothing; dry-run and apply return
`needs_manual`; run with `adminPackageCodemodScan`). Lists credential
placeholder patterns in JS/TS modules and the root `package.json`
([credential slots](../use/packages.md#credential-slots-kodycredentials)). Each
message starts with a fixed label:

| Label                  | Matches                                                                                                                                                                                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `literal secret`       | A complete legacy placeholder (secret, two-name Basic secret, vault provider, or integration token), or a known string passed to `createAuthenticatedFetch`, `packageSecrets.get`, `secretHeaders.basic`, or similar helpers, unless it names a declared slot of its kind                |
| `computed secret`      | A secret placeholder built at runtime, or a secret helper called with a runtime name                                                                                                                                                                                                     |
| `computed integration` | `createAuthenticatedFetch`, `integrationTokenRefresh`, or a legacy integration-token placeholder with a runtime name                                                                                                                                                                     |
| `kody.mcp`             | Any `kody.mcp` access, including `const { mcp } = kody`                                                                                                                                                                                                                                  |
| `\|scope=`             | A `\|scope=package` or `\|scope=session` placeholder suffix, a computed scope, or a `scope` option other than `'user'` on a secret helper (`\|scope=user` is the caller's own secret)                                                                                                    |
| `secretMounts`         | `package.json#kody.secretMounts`. Detected, and a manifest-only declaration is a non-failing compat finding: keep mounts stale static dependents still read (`static_dependents`) and delete a mount only once none do. `packageSecrets.get` in new source still fails the publish gate. |
| `webhook secretName`   | `verification.secretName` or `challenge.prove.secretName` on a `kody.webhooks` entry                                                                                                                                                                                                     |
| `plain http`           | A `fetch` or `new Request` of an `http://` URL in a module that uses placeholders                                                                                                                                                                                                        |
| `packageSecrets.get`   | Any `packageSecrets.get` or `kody.packageSecretGet` call                                                                                                                                                                                                                                 |

**Not findings:** references naming a declared slot of their kind (secret names
need a `secret` slot, integration names an `oauth` slot; vault refs name no slot
so always count), angle-bracket markers like `<name>`, and test files
(`*.test.*`, `*.spec.*`, `__tests__/`) unless a runtime entry reaches them
(`exports` import/default, `main` / `module` / `browser`, `kody.app`, jobs,
subscriptions, or their bundler-resolved imports). A known string is a literal,
a top-level `const` string (also imported from a relative module), or a template
or `+` chain of those; shadowing locals are not constants. Helpers match by
name; comments are ignored; unparseable modules fall back to text.

**Stamp gate interplay:** publish seals literal credential uses into a stamp
(#3836) and fails non-literal or unstampable patterns. It reports `non_literal`
for any unparseable server `.js` / `.mjs` / `.cjs` module, and for other
extensions only when they mention `credential`, `credentials` or `kody`; rename
TypeScript-syntax JS to `.ts` / `.tsx`
([scan parser](../../packages/worker/src/module-source.ts)). Literal
`kody.mcp.linear` is reported here but stampable with a `kind: "mcp"` slot;
`kody.mcp[variable]` fails. The
[stamp scanner](../../packages/worker/src/credentials/credential-stamp.ts) skips
unreferenced assets and modules over 256 KiB in assets, client-only or build
output dirs (`dist`, `build`, `out`, `.output`) no server root reaches; server
modules are always walked, large trees in throwaway isolates with per-module
results cached by content and `credentialScanCacheVersion`.

Unsuffixed legacy secret placeholders read a package-scoped secret first, which
no static scan sees, so `|scope=` undercounts; pair the fleet report with
read-only `adminPackageScopedSecretReport`.

Example legacy source (`legacySecretRef` and `legacyPackageSecretRef` stand in
for placeholder strings, which the scan reports):

```ts
import { createAuthenticatedFetch, kody } from 'kody:runtime'

export default async function digest(input: { account: string; key: string }) {
	const google = await createAuthenticatedFetch(input.account)
	await kody.mcp.linear.list_issues({})
	return fetch('https://api.example.com', {
		headers: {
			// legacy placeholder built from input.key
			'x-api-key': legacySecretRef(input.key),
			// legacy placeholder with a package scope suffix
			authorization: `Bearer ${legacyPackageSecretRef('EXAMPLE_TOKEN')}`,
		},
	}).then(() => google('https://www.googleapis.com/calendar/v3/users/me'))
}
```

Publish fails this (`ok: false`) until it is **conversion-ready**: every
credential is a described `kody.credentials` slot; keys are literal
(`credential("SLOT")`, `createAuthenticatedFetch("SLOT")`, a placeholder naming
`SLOT`) or runtime names matching slots; and there is no `|scope=package` /
`|scope=session`, `packageSecrets.get`, vault placeholder, server `eval` /
`new Function` / `Function(...)` (except exactly `Function("return this")()`),
non-literal `import()` or computed `credential()` key.

Runtime-built names pass when the [0013 name tracer](#computed-credential-names)
maps every possible literal to a slot key and each `<name>-<suffix>` to a
`prefix: true` slot `<name>` (description required, kind absent or matching,
`prefix` only `true`). Caller-passed names are refused at run time if
undeclared. These slots pass the example (the `|scope=package` still fails):

```json
"kody": {
  "credentials": {
    "exampleApiKey": {
      "description": "Example API key; account \"work\" uses exampleApiKey-work.",
      "prefix": true
    },
    "google": {
      "description": "Google OAuth; google-<purpose> for more accounts.",
      "prefix": true
    }
  }
}
```

Manifest-only `kody.secretMounts` (no `packageSecrets.get` in source) stays
`ok: true` with a note: removing a mount or its secret breaks the stale static
dependents publish warnings name. Callers choose credentials with the execute
`credentials` map (`{ "SLOT": "credential-name" }`, CLI
`--credential SLOT=name`) or mappings, never by name inside package code.
`credential.named()` is limited to ad hoc runs and unshared personal-org
packages.

Save each scan step result as its own JSON file, then print the report over all
of them:

```bash
node tools/credential-pattern-report.ts .tmp/scan/
```

Takes files or directories (directories read `.json` in natural order; the last
item for a package wins) and counts packages and files per pattern, org and
package plus `skipped_unpublished` and `skipped_drift`. Org and package tables
name private packages: public issues get pattern counts only.

### `0011-owner-scope-follows-registry`

Run after an [org resource transfer](./org-resource-transfer.md), which moves
packages but leaves sources naming the old scope. `context.packageName` comes
from the owning org's scope plus leaf (not `saved_packages.name`, which mirrors
the published manifest). When they differ, every `@<oldScope>/` becomes
`@<newScope>/` in every file (manifest, `kody.dependencies`, imports, docs), via
`rewriteScopedReferences` shared with community fork rewrites. A trailing `/` is
required, so `@oldScopeish/x`, bare handles and emails are untouched; siblings
moved together so they are rewritten too. Matching, unscoped or missing
manifests are clean; idempotent.

After commit: `adminPackageCodemodDryRun`, then `adminPackageCodemodApply` with
`userIds` = new org id. `adminPackageCodemodRevert` restores the old scope (next
scan detects it again) but fails publish checks, leaving it applied, when
old-scope dependencies no longer exist. Re-apply can report
`dry_run_new_failures` while a sibling is still under the old scope; apply again
after the sibling.

### `0012-explicit-webhook-url-secret-verification`

Detect-only recommendation, not a migration: lists `kody.webhooks` entries
without `verification`, which is a permanent supported state treated as
`url-secret`
([senders that cannot sign](../use/webhooks.md#senders-that-cannot-sign-url-secret)).
Dry-run and apply report `needs_manual` and never republish. Manual findings for
invalid `package.json`, non-array `kody.webhooks` or non-object `verification`.
An earlier version added `"verification": { "type": "url-secret" }`, so it keeps
`applyMode: 'published-only'` for reverting those runs.

### `0013-declare-credential-needs`

This codemod adds missing fetch-gateway credential slots to `kody.credentials`
and reports cases that need owner review. It supports credential-need
enforcement ([#3822](https://github.com/kody-hq/kody/issues/3822)). See
[computed names](#computed-credential-names) or
[manual findings and runs](#manual-findings-and-runs).

#### Literal names

The
[declaration codemod](../../packages/worker/src/package-codemods/codemods/0013-declare-credential-needs.ts)
adds a `kody.credentials` slot for each name the package fills through the fetch
gateway by a literal name and does not declare yet: legacy secret and
integration-token placeholders, `createAuthenticatedFetch('NAME')`, and the
secret fields of `secretHeaders.basic` and `oauthClientCredentials`. Names are
resolved through module and imported constants, as in `0010`. A name that
`kody.secretMounts` also mounts still gets a slot, because the stored needs
closure reads only `kody.credentials`.

#### Computed credential names

Codemod `0013` traces names built at run time, declares the literal names and
prefixes it finds, and flags names it still considers unbounded.

It traces names through the package's own source (variables, parameters and
their call sites inside the package, returned values, and object fields). A
variable or parameter is read in the function that declares it, and a helper's
return is read through the call being traced, so a plain string another call
passes to the same helper (`hasHeader(headers, 'content-type')`) is not a name.
Object fields match by spelling across every object, so a literal a field holds
(`{ account: 'default' }`) counts only when it is also a `<name>-<suffix>` head.
The codemod declares each literal the name can be. Where the traced value is a
literal, a hyphen, then anything (`` `${DEFAULT}-${purpose}` ``,
`prefix + '-' + account`, a legacy placeholder naming `stripe-${env}`), it
declares that literal as a `prefix: true` slot, or sets `prefix: true` on the
slot already declared. It never writes a prefix that is not a literal in the
source.

The
[name tracer](../../packages/worker/src/package-codemods/codemods/0013-infer-credential-names.ts)
uses a recognized `name.startsWith(prefix + '-')` check as a hint that an
external value follows the convention; it does not prove the check always runs
before use. A wrapper with a prefix convention and an unchecked override can get
its prefix slot and still be reported, as can a name with only a literal default
(`name || 'slack'`).

#### Manual findings and runs

Each new slot has no `kind` and a fixed description the owner can reword.
Placeholders resolve by name whatever their slot says, so this changes nothing
at run time. Helpers that resolve outside the gateway (`packageSecrets`,
`secretJwtSign`, `integrationTokenRefresh`) get no slot.

`credential('key')` / `credentials('key')` keys (aliased imports and
`kody.credential(...)` included) get no slot. A slot's kind decides what
`credential()` can resolve (a slot with no kind takes only secret, oauth, or
login credentials), and the source cannot say which kind a key takes.

The codemod adds no slot and reports `needs_manual` for an undeclared
`credential()` key, a computed `credential()` key, a computed name its source
does not bound, a vault ref, a name that is not a valid slot key, a declared
slot whose kind cannot fill the use, and `credential` passed around instead of
called (`typeof credential` in a type is not a use). A package whose
`package.json` does not parse is reported too. For a nested package it reads the
manifest at the entity source's `manifest_path` and only the files under its
`source_root`. It uses `applyMode: 'published-only'`, so drifted and locked
packages are updated without moving default-branch HEAD. Publishing stores the
new needs closure with the approval pause skipped, as for every codemod.

Run it with `filters.scope: 'credential-need-enforcement'`. A rescan with the
same filter must come back clean before the enforcement flag is turned on.

### `0014-seal-credential-stamps`

Fleet seal for [issue #3836](https://github.com/kody-hq/kody/issues/3836).
Declares missing `kody.credentials` slots for every stampable literal use
(`credential("KEY")`, placeholders, `createAuthenticatedFetch`, JWT signing
names, and literal `kody.mcp.SERVER` names) and fills an inferred description
when the slot has none. Existing descriptions are never overwritten. Literal MCP
servers get `kind: "mcp"`; OAuth / integration names get `kind: "oauth"`;
signing names get `kind: "signing"`.

Packages with unstampable patterns (non-literal names, `|scope=`,
`packageSecrets.get`, `credential.named`, server eval, dynamic `kody.mcp`) stay
`needs_manual`. Manifest-only `kody.secretMounts` may stay for stale static
dependents and does not block sealing. Prefer `0015-convert-credential-stamps` /
`adminCredentialStampMigrate` for behavior-preserving conversion before leaving
packages on the publish gate. It uses `applyMode: 'published-only'`.

After apply (or for packages that were already seal-ready), run
`adminCredentialStampBackfill` to restamp seal-ready packages that still lack a
KV stamp at the current `published_commit`. A package with a stored stamp is
limited at runtime to its declared credential slots, including a stamp the fleet
still calls `would_restamp` (keys or dependency pins drifted). Packages this
scan reports as `needs_manifest`, `unconvertible`, `deferred_scan_budget`, or
`failed` have no stamp and keep the legacy credential path until a republish
stores one. `missingStampPackages` counts only `would_restamp` rows. It does not
include `unconvertiblePackages`, `needsManifestPackages`,
`deferredScanBudgetPackages`, or `failedPackages`. The legacy path can be
removed when one full dry-run (`nextCursor` null) reports every one of those
counters, plus `missingStampPackages`, as zero. Only `stamped` and
`skipped_unpublished` remain.

### `0015-convert-credential-stamps`

Platform migration for
[issue #3836](https://github.com/kody-hq/kody/issues/3836): convert other
owners' published packages (including `@kody/*`) when the result is
stamp-sealable without disruption. Operator surface:
`adminCredentialStampMigrate` (audited admin mutation; dry-run default).

Safe transforms only:

- Declare allowlisted missing bare npm deps the tree already imports, including
  side-effect imports (today: `remix@3.0.0`).
- Seal inferred `kody.credentials` descriptions (same plan as `0014`).

Does **not** strip `|scope=package` (or any `|scope=`): unsuffixed secret lookup
prefers session before package, so removing the suffix would widen resolution.
Those packages stay on the publish gate. Package-bound Keys can fill that same
package's declared needs (exact name match or sole candidate), which lets owners
convert off `|scope=package` placeholders onto needs without new secrets; this
codemod still does not rewrite those placeholders itself.

Skips without writing when:

- The package is a Kent holdout (`@kentcdodds/raycast`,
  `@kentcdodds/oauth-integration-health`).
- Blocking stamp-gate failures remain (run-time names no slot covers,
  `|scope=package` / `|scope=session`, `packageSecrets.get`, vault placeholders,
  `server_eval`, `credential.named`, …). Manifest-only `kody.secretMounts` does
  not block.

Never emails or notifies owners, never creates credential values, and relies on
the existing republish path so job/trigger enablements stay as they are. Uses
`applyMode: 'published-only'`. After apply pages finish, run
`adminCredentialStampBackfill` to write KV stamps. Leftover cleanup is tracked
in the linked #3836 cleanup issue.

### `0016-short-package-app-subdomain-path`

Rewrites `https://{user}.kody.run/packages/{leaf}` (single-label `kody.run`
subdomain, optional rest of the path, query, and hash) to
`https://{user}.kody.run/{leaf}`.

- Does **not** rewrite app-origin `/@user/packages/...` paths, Open API
  `/v1/packages/...` paths, apex `https://kody.run/packages/...`, or nested
  labels (`https://a.b.kody.run/...`).
- Emits `needsManual` for a bare `/packages/{leaf}` mention that may mean the
  hosted subdomain path.

### `0017-detect-package-app-visitor-authority`

Detect only (writes nothing). Package apps run as their publisher (ADR 0068),
capped to `kody.app.capabilities`. This scan finds published apps that fail or
change because they still assume visitor authority:

- `undeclared capability` / `computed capability`: a `kody.<name>()` call
  missing from `kody.app.capabilities`, or a name picked at run time. The scan
  reads the app's own source only; calls made by imported packages also count
  against the app's list at run time but are not reported here.
- `kody.mcp`: an MCP server tool call from the app.
- `visitor credential`: the app uses credentials and declares no
  `kody.app.visitorNeeds`, so signed-in visitors get the publisher's
  credentials.
- `identity email`: the app reads `email` from `metaGetCurrentUser`, which needs
  the visitor's `email` consent.

Findings carry fixed messages only. Count flagged apps with
`adminPackageCodemodScan` (`codemodId`
`0017-detect-package-app-visitor-authority`).

### `0018-declare-package-app-capabilities`

One-time Phase 1 migration for apps that run as their publisher (ADR 0068).
`applyMode: 'published-only'`, so drifted apps are fixed on their published
tree. Adds to `package.json#kody.app.capabilities` every platform capability the
app calls by a static name:

- directly, in its own modules (the `0017` scanner, `collectModuleKodyCalls`);
- through its import closure: each `kody:@scope/name/export` the app imports is
  followed from that export's entry module along relative imports and into the
  packages those modules import (only what an import reaches counts);
- from the runtime: `capability_not_declared` call names in
  `package_app_authority_rejections` and the app's
  `package_app_capability_allowances` (gap filling for computed names the scan
  cannot see).

Codemods stay pure. The codemod sets `hostFacts: ['package-app-capabilities']`,
and the engine computes those facts with I/O before calling it
(`computePackageAppCapabilityHostFacts` in
`package-codemods/package-app-capability-closure.ts`) and passes them in as
`PackageCodemodContext.packageAppCapabilities`. Only names in the builtin
capability registry are ever added.

Findings stay fixed strings. The exact names added, and per-app counts of what
stays unresolved (computed names, `kody.mcp`, imports that cannot be followed,
non-platform names, observed `credential.named` refusals), go in the transform's
`ownerDetail`, stored on the run item as `owner_detail_json` (admin-only, never
in step results). Read a run with `adminPackageAppCapabilityMigrationReport`
(`runId`): apps and owners affected, capabilities added (total and per
capability), and unresolved apps by package id with counts. Pass `packageId` to
read one app's private list for its owner.

### `0019-detect-package-app-host-migration`

Scan-only inventory for the move of package apps from
`https://{user}.kody.run/{leaf}` to `https://{leaf}--{user}.kody.run` (one host
per app, mounted at `/`). Only looks at packages with `kody.app`; `transform`
never changes a file. `applyMode: 'published-only'`, so an app whose default
branch has moved past its published commit is scanned on its published tree
instead of being `skipped_drift`. Test files, `node_modules`, and lockfiles are
skipped. Each finding is a file path plus one fixed message naming the pattern:

- `old app url`: an absolute `{user}.kody.run/{leaf}` or `/packages/{leaf}` URL
  for this app (also reported in docs and READMEs).
- `hardcoded mount path`: a string literal that starts with `/{leaf}`.
- `build-time base`: a build config, `base`, or router basename set to
  `/{leaf}`.
- `list-unsubscribe`, `oauth form_post`, `oauth redirect uri`,
  `webhook receiver`: addresses that outside services may hold.
- `localStorage`, `sessionStorage`, `indexedDB`, `cache storage`,
  `service worker`: browser data scoped to the old origin.
- `cookie path`, `cookie domain`: cookie scope tied to the mount path or host.
- `origin check`: an origin or hostname comparison in a file that names a
  `kody.run` host.
- `web app manifest`: a `start_url` or `scope`, or a service worker registered
  with a scope.

The matchers are text patterns and deliberately broad: a finding means "review
this file", not "this is broken". Count apps per pattern with
`adminPackageCodemodScan` (`codemodId`
`0019-detect-package-app-host-migration`).

### `0020-package-app-host-urls`

Apply step of the same move. It rewrites full `https://{user}.kody.run/{leaf}`
URLs (and the older `/packages/{leaf}` form) of the package's **own** app to
`https://{leaf}--{user}.kody.run`, keeping the rest of the path, query, and
hash. An absolute URL on the new host is right wherever the page that carries it
was loaded from, so this is the one rewrite that is correct on both addresses
while both still serve.

- Only the package's own owner and leaf match. URLs of sibling apps, other
  owners, longer leaves (`/notes-archive`), and template fallbacks
  (`https://{user}.kody.run${appBasePath}`) are left alone.
- A file that mentions origins or hostnames at all is not rewritten; it is
  reported as `needsManual`, because the rewrite could break a check on the old
  address. The guard is per file: a URL constant compared in a different file is
  still rewritten, so read the dry-run diff before applying.
- Mentions in any other form (no `https://`, `http://`, a path in another letter
  case) are reported as `needsManual` and left as written.
- Packages with no app, profile packages (`@{slug}/{slug}`, which keep the
  owner's bare host), and names with no valid `{leaf}--{handle}` label are
  unchanged.
- Everything else `0019` reports (mount paths, build-time bases, browser
  storage, cookie scope, origin checks, PWA scope) stays with the owner.
- Uses `applyMode: 'published-only'`.

### `0021-detect-fork-upstream-updated-subscription`

Scan-only count of packages whose `package.json#kody.subscriptions` still
declares `community.fork.upstream_updated`. `transform` never changes a file:
the topic's payload and fan-out differ from `follow.published`, so owners move
their handler by hand. `applyMode: 'published-only'`, so a package whose default
branch has moved past its published commit is scanned on its published tree.
Count subscribers with `adminPackageCodemodScan` (`codemodId`
`0021-detect-fork-upstream-updated-subscription`); the topic is removed once a
scan reports zero. See
[planned breaking changes](./planned-breaking-changes.md#communityforkupstream_updated).
