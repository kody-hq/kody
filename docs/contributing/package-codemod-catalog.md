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
An earlier version added `"verification": { "type": "url-secret" }`, revert
those runs normally.

### `0013-declare-credential-needs`

Adds missing fetch-gateway slots to `kody.credentials` for credential-need
enforcement ([#3822](https://github.com/kody-hq/kody/issues/3822)) and reports
what needs owner review.

#### Literal names

The
[codemod](../../packages/worker/src/package-codemods/codemods/0013-declare-credential-needs.ts)
adds a slot for each undeclared literal name filled through the gateway: legacy
secret and integration-token placeholders, `createAuthenticatedFetch('NAME')`,
and secret fields of `secretHeaders.basic` and `oauthClientCredentials`,
resolving constants as in `0010`. Names also in `kody.secretMounts` still get a
slot, because the needs closure reads only `kody.credentials`.

#### Computed credential names

The
[name tracer](../../packages/worker/src/package-codemods/codemods/0013-infer-credential-names.ts)
follows runtime names through the package's own variables, parameters and
in-package call sites, returns and object fields. Variables are read in their
declaring function and helper returns through the traced call, so unrelated
strings passed to the same helper (`hasHeader(headers, 'content-type')`) are not
names. Object fields match by spelling, so a field literal
(`{ account: 'default' }`) counts only as a `<name>-<suffix>` head.

- Each possible literal is declared; a literal-hyphen-anything value
  (`` `${DEFAULT}-${purpose}` ``, `prefix + '-' + account`, `stripe-${env}`)
  becomes or marks a `prefix: true` slot. Prefixes are only ever source
  literals.
- `name.startsWith(prefix + '-')` is a hint, not proof, so wrappers with an
  unchecked override, or literal defaults like `name || 'slack'`, can get a slot
  and still be reported.

#### Manual findings and runs

New slots have no `kind` and a fixed rewordable description; placeholders
resolve by name, so runtime is unchanged. Out-of-gateway helpers
(`packageSecrets`, `secretJwtSign`, `integrationTokenRefresh`) and
`credential('key')` / `credentials('key')` keys get no slot (the kind decides
what `credential()` resolves, and a kindless slot takes only secret, oauth or
login).

`needs_manual` with no slot: undeclared or computed `credential()` keys,
unbounded computed names, vault refs, invalid slot keys, declared slots whose
kind cannot fill the use, `credential` passed around rather than called
(`typeof credential` is fine), and unparseable `package.json`. Nested packages
read `manifest_path` and files under `source_root`. Drifted and locked packages
follow the engine's [branch lane](./package-codemods.md#drift-and-applymode);
publish skips the approval pause.

Run with `filters.scope: 'credential-need-enforcement'`; a rescan with that
filter must be clean before enabling enforcement.

### `0014-seal-credential-stamps`

Fleet seal for [#3836](https://github.com/kody-hq/kody/issues/3836): declares
slots for every stampable literal use (`credential("KEY")`, placeholders,
`createAuthenticatedFetch`, JWT signing names, `kody.mcp.SERVER`) with kinds
`mcp`, `oauth` or `signing` as appropriate, and fills only missing descriptions.
Unstampable packages (non-literal names, `|scope=`, `packageSecrets.get`,
`credential.named`, server eval, dynamic `kody.mcp`) stay `needs_manual`;
manifest-only `kody.secretMounts` does not block. Prefer `0015` /
`adminCredentialStampMigrate` first.

Then run `adminCredentialStampBackfill` to stamp seal-ready packages lacking a
KV stamp at `published_commit`. A stored stamp limits runtime to declared slots
(even when `would_restamp`). `needs_manifest`, `unconvertible`,
`deferred_scan_budget` and `failed` packages have no stamp and stay on the
legacy path. `missingStampPackages` counts only `would_restamp`. **Remove the
legacy path only when one full dry-run (`nextCursor` null) reports
`missingStampPackages`, `unconvertiblePackages`, `needsManifestPackages`,
`deferredScanBudgetPackages` and `failedPackages` all zero**, leaving only
`stamped` and `skipped_unpublished`.

### `0015-convert-credential-stamps`

Platform migration for [#3836](https://github.com/kody-hq/kody/issues/3836)
converting other owners' packages (including `@kody/*`) when sealable without
disruption, via audited `adminCredentialStampMigrate` (dry-run default). Safe
transforms only: declare allowlisted bare npm deps already imported (today
`remix@3.0.0`, side-effect imports included) and seal descriptions as in `0014`.

- Never strips `|scope=`: unsuffixed lookup prefers session before package, so
  removal would widen resolution. Package-bound Keys can fill that package's
  needs (exact name or sole candidate), letting owners convert manually.
- Skips Kent holdouts (`@kentcdodds/raycast`,
  `@kentcdodds/oauth-integration-health`) and packages with blocking gate
  failures.
- Never notifies owners or creates values; republishes normally so enablements
  stay. Run `adminCredentialStampBackfill` after.

### `0016-short-package-app-subdomain-path`

`https://{user}.kody.run/packages/{leaf}` (single-label subdomain, any rest,
query, hash) → `https://{user}.kody.run/{leaf}`. Leaves `/@user/packages/...`,
`/v1/packages/...`, apex `https://kody.run/packages/...` and nested labels;
`needsManual` for bare `/packages/{leaf}` mentions.

### `0017-detect-package-app-visitor-authority`

Detect-only. Apps run as their publisher capped to `kody.app.capabilities` (ADR
0068); this finds apps still assuming visitor authority, with fixed messages:

- `undeclared capability` / `computed capability`: a `kody.<name>()` missing
  from the list or chosen at run time (own source only; imported packages' calls
  count at run time but are not reported).
- `kody.mcp`: MCP tool calls from the app.
- `visitor credential`: credentials without `kody.app.visitorNeeds`, so visitors
  get the publisher's credentials.
- `identity email`: reads `email` from `metaGetCurrentUser` (needs visitor
  `email` consent).

Count with `adminPackageCodemodScan` (`codemodId`
`0017-detect-package-app-visitor-authority`).

### `0018-declare-package-app-capabilities`

One-time Phase 1 migration (ADR 0089) adding to `kody.app.capabilities` every
builtin-registry capability the app calls by static name: in its own modules
(`collectModuleKodyCalls`), through its import closure (each imported
`kody:@scope/name/export` followed along reached imports), and from runtime
evidence (`capability_not_declared` in `package_app_authority_rejections` and
`package_app_capability_allowances`). It also adds manifest-valid exact MCP tool
names proven within the app entry closure. Computed, invalid, or observed-only
MCP names require manual review; runtime observations alone cannot add an MCP
declaration.

The codemod stays pure: `hostFacts: ['package-app-capabilities']` makes the
engine compute facts with I/O (`computePackageAppCapabilityHostFacts`,
`package-app-capability-closure.ts`) into
`PackageCodemodContext.packageAppCapabilities`. Exact added names and per-app
unresolved counts (computed names, `kody.mcp`, unfollowable imports,
non-platform names, `credential.named` refusals) go to admin-only
`owner_detail_json`, never step results. Read with
`adminPackageAppCapabilityMigrationReport` (`runId`, optional `packageId`).

### `0019-detect-package-app-host-migration`

Scan-only inventory (`kody.app` packages only, skipping tests, `node_modules`
and lockfiles) for the move from `https://{user}.kody.run/{leaf}` to
`https://{leaf}--{user}.kody.run` mounted at `/`. Broad text matchers mean
"review this file":

| Labels                                                                           | Finds                                                                        |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `old app url`                                                                    | Absolute `{user}.kody.run/{leaf}` or `/packages/{leaf}` URL, docs included   |
| `hardcoded mount path`, `build-time base`                                        | Literals starting `/{leaf}`; build `base` or router basename                 |
| `list-unsubscribe`, `oauth form_post`, `oauth redirect uri`, `webhook receiver`  | Addresses outside services may hold                                          |
| `localStorage`, `sessionStorage`, `indexedDB`, `cache storage`, `service worker` | Browser data scoped to the old origin                                        |
| `cookie path`, `cookie domain`, `origin check`, `web app manifest`               | Cookie scope, origin comparisons near `kody.run`, PWA `start_url` or `scope` |

Count with `adminPackageCodemodScan` (`codemodId`
`0019-detect-package-app-host-migration`).

### `0020-package-app-host-urls`

Apply step: rewrites the package's **own** full `https://{user}.kody.run/{leaf}`
(and `/packages/{leaf}`) URLs to `https://{leaf}--{user}.kody.run`, keeping
path, query and hash; absolute new URLs work from both addresses while both
serve.

- Only own owner and leaf: siblings, other owners, longer leaves
  (`/notes-archive`) and template fallbacks
  (`https://{user}.kody.run${appBasePath}`) are left.
- Files mentioning origins or hostnames are `needsManual`, not rewritten (per
  file only, so review the dry-run diff). Other forms (`http://`, no scheme,
  different case) are `needsManual`.
- No app, profile packages (`@{slug}/{slug}`) and invalid `{leaf}--{handle}`
  labels are unchanged; other `0019` findings stay with the owner.

### `0021-detect-fork-upstream-updated-subscription`

Scan-only count of packages still subscribing to
`community.fork.upstream_updated`; owners move handlers by hand because payload
and fan-out differ from `follow.published`. Count with `adminPackageCodemodScan`
(`codemodId` `0021-detect-fork-upstream-updated-subscription`); remove the topic
at zero
([planned breaking changes](./planned-breaking-changes.md#communityforkupstream_updated)).
