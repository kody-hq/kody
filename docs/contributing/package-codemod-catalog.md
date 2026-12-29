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

### `0016-short-package-app-subdomain-path`

`https://{user}.kody.run/packages/{leaf}` (single-label subdomain, any rest,
query, hash) → `https://{user}.kody.run/{leaf}`. Leaves `/@user/packages/...`,
`/v1/packages/...`, apex `https://kody.run/packages/...` and nested labels;
`needsManual` for bare `/packages/{leaf}` mentions.

### `0017-detect-package-app-visitor-authority`

Detect-only. Apps run as their publisher capped to `kody.app.capabilities` (ADR
0068); this finds apps still assuming visitor authority, with fixed messages:

- `undeclared capability`: a statically named call missing from the app's
  capability list. Both `kody.mcp.<server>.$tools.<tool>()` and the legacy
  direct form count as `mcp:<server>:<tool>`.
- `computed capability`: a top-level Kody capability name chosen at runtime. The
  scan checks the package's own source, not imported packages.
- `kody.mcp`: a computed server or tool name, an unsupported flat MCP call, or
  another `kody.mcp` read the scan cannot resolve to a literal tool call.
- `visitor credential`: credentials without `kody.app.visitorNeeds`, so visitors
  get the publisher's credentials.
- `identity email`: the same module calls `metaGetCurrentUser` and reads or
  destructures an `email` property. The scan does not trace the property back to
  the call or check whether the visitor granted consent.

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
`owner_detail_json`. Read with `adminPackageAppCapabilityMigrationReport`
(`runId`, optional `packageId`), or in the `ownerDetail` of an operator dry run.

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

### `0022-migrate-legacy-credentials`

[Codemod 0022](../../packages/worker/src/package-codemods/codemods/0022-migrate-legacy-credentials.ts)
rewrites supported direct requests in non-app packages. For scoped
`credential(key).fetch` rewrites, it adds missing `kody.credentials`
declarations. The `legacy-credential-placement` host fact supplies
[`checkLegacyCredentialPlacement`](../../packages/worker/src/package-codemods/legacy-credential-placement.ts),
which checks the proposed mappings and the request's host and placement against
saved credentials. It also migrates single-use Bearer strings and structured
handles from JWT signing and OAuth grants to `tokenFormat: 'client'` and
`client.fetch()`. Unsupported or unverifiable uses produce manual findings. If
adding the first needs would leave unresolved legacy uses, the transform returns
the original files for manual review
([transform tests](../../packages/worker/src/package-codemods/codemods/0022-migrate-legacy-credentials.node.test.ts)).

Run `adminPackageCodemodDryRun` with this codemod ID and review the findings and
any `items[].ownerDetail`, such as file locations, need keys, and proposed
request placement, before applying. For manual changes, see
[Migrate legacy credential references](../guides/credential-migration.md).

### `0023-mcp-tools-namespace`

[Codemod 0023](../../packages/worker/src/package-codemods/codemods/0023-mcp-tools-namespace.ts)
moves direct MCP server tool calls under `$tools`: `kody.mcp.home.lights_on()`
and `kody.mcp["home"].lights_on()` become `kody.mcp.home.$tools.lights_on()`. It
follows local names bound to `kody.mcp` or to one server, including computed
server and tool names (`kody.mcp[name][tool]()`), and rewrites call examples in
package Markdown. A file that passes `kody.mcp` or a server to a function,
returns it, or stores it in an object gets a manual finding, and the calls it
could follow are still rewritten
([transform tests](../../packages/worker/src/package-codemods/codemods/0023-mcp-tools-namespace.node.test.ts)).

The direct call still works beside `$tools` so saved packages keep running
between the deploy and the apply run. Run `adminPackageCodemodDryRun`, then
apply with this codemod ID. Remove the direct call in a follow-up once the scan
reports no remaining direct calls.
