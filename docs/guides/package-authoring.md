---
id: package_authoring
title: Package authoring
summary:
  START HERE when creating or materially changing a Kody package: shape,
  required README.md and AGENTS.md, README Intent, per-export JSDoc, runtime
  input checking, public-visibility hygiene, and secret-using approvals.
category: platform
---

# Package authoring

Use this guide when creating a new Kody package or materially changing an
existing one.

A package is not done until root `README.md` and `AGENTS.md` are both present
and non-empty, README `## Intent` is current, every public export has JSDoc as
specified in [Export JSDoc](#export-jsdoc), and the smoke tests in
[Verify your publish](#verify-your-publish) pass (or the user explicitly skips a
surface). Publish checks fail when either file is missing or empty.
Already-published packages keep running as published; the next author-driven
publish requires both files.

> [!WATCH] https://www.youtube.com/watch?v=6t1a5cdgzY4 Watch: Kody package
> publishing: push to save, publish to ship

The Dynamic Worker cost model is in
[Platform efficiency](./platform-efficiency.md) (`guide:platform_efficiency`);
package README and AGENTS.md files do not repeat it.

## Choose an authoring lane

There are two lanes for writing package source. Pick based on whether you have
local filesystem and git access:

- **Git lane (coding agents — preferred).** Call
  `packageGetGitRemote({ create: true, name: '@owner/leaf', description })` (or
  the name leaf as `name`) to register a stub saved package and mint a
  short-lived authenticated remote in one call (for existing packages, omit
  `create` and pass the scoped name, or `package_id` when the name is not
  known). Use `setup_commands` to clone; they set the signed-in account's
  `git_author` identity. Binary assets and multi-file refactors work. Commit and
  push. Publish unlocked packages with `packagePublishExternalPush`. For
  protected packages, push a branch and open a merge request with
  `kody package mr open <package-id> --branch <branch> --title "<title>"`; the
  owner merges it on the website. `published_commit` confirms publication.
  Isolate-limit bundling: `guide:publish_large_packages`. When the OAuth token
  is coarser than the export (Gmail drafts without send), lock after the first
  publish — see [locked-gmail-drafts.md](./locked-gmail-drafts.md).
- **Tool-only lane.** Without local filesystem/git access (MCP-only agents such
  as ChatGPT / Claude / Grok mobile apps), create with `packageSave` (complete
  UTF-8 text file set; no binary files). If a `publish:bundle` error names a
  relative import outside the package, move or copy the file into the package
  and update the import. If it names a file missing from the publish snapshot,
  add the file, fix the import path, or check `.kodyignore`. Edit through repo
  sessions (`repoOpenSession`, `repoEditFiles`, `repoCommit`, then
  **`repoRunChecks`** before `repoPublishSession`). `repoRunChecks` is the
  pre-publish validate for hosts that cannot run the CLI. When a coding agent
  _can_ run `@kodycodes/cli`, also use `kody dev` / `.kody/mocks.ts` / `--local`
  as optional local surface tests — see `guide:package_lifecycle`.

If a request needs binary assets, many-file changes, or local build/test loops
and you are tool-only, tell the user the task fits a coding-capable agent better
and confirm before proceeding.

## Package docs (`README.md` + `AGENTS.md`)

Publish requires two non-empty root files. They are not interchangeable. Package
docs and export JSDoc are two layers of progressive disclosure for agent
guidance; see [Where agent guidance lives](./agent-guidance.md) before stuffing
package specifics into memories or MCP server instructions.

- **`README.md`** — human-focused. What the package does, who it is for,
  prerequisites, setup, and how a person knows it is working. Include a concise
  `## Intent` section. Do not treat this file as the agent runbook.
- **`AGENTS.md`** — agent-focused. Imports, smoke-test calls, edge cases, and
  other notes an agent needs to use or change the package. Do not dump that
  runbook into `README.md`.

Repo checks (`repoRunChecks`, `repoPublishSession`,
`packagePublishExternalPush`) fail with a `docs` check when either file is
missing or empty. Community install and platform codemods do not apply this
gate, so existing listings stay forkable. The next author-driven publish of a
package must add both files.

New stubs from `packageGetGitRemote` (`create: true`) include placeholders for
both files. Replace those placeholders before the first real publish.

## README Intent section

Package intent is human-authored guidance, not a Kody primitive. Keep it in the
root `README.md` so people (and search detail) see why the package exists.

When you create or materially change a package:

1. Include or maintain a `## Intent` section in `README.md`.
2. Capture the user's goal in a few concrete sentences.
3. Ask the user when the intent is unclear or underspecified.
4. Update the intent only when you are confident the goal changed.
5. If the user expands the package scope, update the section with the new scope.

Do not add a package manifest field, runtime object, saved value, or other Kody
primitive solely to track intent.

README Intent is package-level. It does not replace per-export JSDoc. Search
shows Intent and an Exports Purpose column side by side; Purpose comes from each
export's JSDoc, not from this section.

## Minimal shape

```md
# Package Name

## Intent

This package exists to ...
```

Keep the section concise. It should explain why the package exists and what
success means for the user, not duplicate every implementation detail.

`AGENTS.md` is a separate root file. A typical stub:

````md
# Package Name

## Imports

```ts
import main from 'kody:@scope/id'
```

## Smoke tests

Before publish (`guide:package_lifecycle`): session lane — `repoRunChecks` then
`repoPublishSession`; git lane — local checks, commit, push, then
`packagePublishExternalPush` if unlocked, or a merge request if protected. After
publish, when Node ≥22.19 and the CLI are available, prefer local CLI execute
(`guide:local_execute`) for exported functions. Smoke each declared surface with
its matching post-publish check (`guide:package_authoring#verify-your-publish`):
`appFetch` with `synthetic: true` for package apps,
`packageSubscriptionDispatch`, and `webhookSyntheticDispatch` for webhooks.

## Edge cases

On exposed exports that publish or send, reject unknown input keys; see
`guide:package_authoring#runtime-input-checking`.
````

## Export JSDoc

Every public export needs JSDoc: one line saying **what** it does and **when**
to call it, then `@param`, `@returns`, and an `@example` that imports
`kody:@scope/id/export` and calls it. Search's Exports **Purpose** column reads
it; without it Purpose is the generic `Package export.`, which counts as
unfinished work. Rules for types files, re-exports, and a full example:
[Write export JSDoc](./package-export-jsdoc.md) (`guide:package_export_jsdoc`).

## Runtime input checking

This rule applies to **exposed exports** — the surface agents call through
`execute` with plain objects. Internal code can rely on TypeScript alone.

On those export boundaries, TypeScript types do not run at call time, so a
guessed or mistyped key is easy to ship. For exports that publish, send, write
remote records, or otherwise change external intent, validate inputs at runtime
and prefer one clear contract.

1. **Fail on unknown keys (strict).** At the export entrypoint, parse the call
   object with a schema that rejects unrecognized fields. Prefer
   [`remix/data-schema`](https://www.npmjs.com/package/@remix-run/data-schema)
   over Zod (smaller and faster in Worker isolates). Remix Schema's `object()`
   strips unknown keys by default — pass `{ unknownKeys: 'error' }` for
   agent-facing export inputs:

   ```ts
   import { object, optional, parse, string } from 'remix/data-schema'
   import type { InferInput } from 'remix/data-schema'

   const createPostInput = object(
   	{
   		text: string(),
   		reply: optional(
   			object({ in_reply_to_tweet_id: string() }, { unknownKeys: 'error' }),
   		),
   	},
   	{ unknownKeys: 'error' },
   )

   export type CreatePostParams = InferInput<typeof createPostInput>

   export default async function createPost(raw: CreatePostParams) {
   	const input = parse(createPostInput, raw)
   	// …
   }
   ```

2. **Do not silently strip unknown params when a wrong key could change
   intent.** Examples: reply vs new post, send vs draft, update vs create. If
   the caller meant something the schema does not accept, reject with an error
   that names the unknown key and the accepted shape. Silent drop turns a wrong
   call into a successful action with the wrong meaning.

3. **One documented contract — no alias sprawl.** Prefer a single canonical
   field name. If a package intentionally accepts a synonym, map it explicitly
   in code and document that mapping in export JSDoc (and `AGENTS.md` when it is
   an agent gotcha). Do not invent broad alias or compat layers for guessed
   keys.

4. **Surface intent-critical mode in dry-run and confirm results.** When the
   export supports `dryRun` (or similar preview) or returns a confirmation
   payload, include the fields that show what will happen — for example that
   this is a reply to a specific id, or a new standalone post. Agents and humans
   confirm mode from that result, not from the raw input alone. See
   [Package lifecycle](./package-lifecycle.md) for when to use `dryRun` before
   live mutations.

Document the accepted input shape in export JSDoc `@param` / `@example`. Put
agent-facing gotchas (strict keys, dry-run mode fields) in `AGENTS.md`.

## Package app routing

The rest of hosted apps is the [Package apps](./package-apps.md) playbook
(`guide:package_apps`); this is the mount-prefix recipe they share.

Production-hosted package apps live at
`https://<package-name>--{username}.kody.run/<path>` (empty mount).
Non-production runtimes may serve inline on the app origin at
`/@{username}/packages/<package-name>/<path>` instead.

Every package app receives only `/<path>` after the host strips the mount.
Root-relative links such as `/audio/123` therefore escape the mount. Import
`packageContext` from `kody:runtime` and build every in-app link, redirect,
share/email URL, and OAuth callback against its public base. Remix apps prefix
their route contract with `packageContext.appBasePath`; see
[Package apps](./package-apps.md#remix-recipe). A fetch handler builds those
URLs itself:

```ts
import { packageContext } from 'kody:runtime'

if (!packageContext?.hostedUrl) {
	throw new Error('This module must run as a package app.')
}

const audioUrl = new URL(
	`${packageContext.appBasePath}/audio/123`,
	packageContext.hostedUrl,
)
```

`hostedUrl` is the full public mount URL and `appBasePath` its origin-relative
path (empty when the app owns `/`). Kody derives both from the current username
and package name, including after a rename or fork; never hard-code either
segment.

## `kody.description` (short public tagline)

`package.json#kody.description` is a **short public tagline**, not a feature
dump. Aim for about **80–120 characters** (hard max **200**). Prefer outcome
phrasing such as “Send transactional email via Resend” over inventory lists of
exports, auth, or APIs.

Put feature lists, API surface, auth notes, and longer human guidance in
`README.md` (including `## Intent`), agent runbooks in `AGENTS.md`,
`kody.searchText`, and [export JSDoc](#export-jsdoc) — not in
`kody.description`. Catalog cards and Open Graph share cards reuse this field,
so keep it concise.

## `kody.category` (community browse)

The Community catalog browses public packages by a closed category. Set
`package.json#kody.category` to one of `integrations`, `examples`,
`productivity`, `apps`, or `utilities` before making the package public. When
the field is omitted, Kody infers a category from well-known tags such as
`github` or `zero-auth`, or files the package under Other. Tags stay freeform
search keywords; do not use `kody.tags` as a second category vocabulary.

## Package visibility

New packages are always **private**. Visibility is a repo setting
(`packageUpdate` `changes.visibility` or `repoUpdate`), not
`package.json#private`. Ignore leftover `"private"` in manifests.

- Public means default-branch HEAD is world-readable and forkable and the
  package appears on `/community`.
- Private is owner-only. Going private 404s public URLs; existing forks keep
  their copies. Type the package slug to confirm (`confirm_name` for agents).
- There are no MIT, logo, or README Intent **platform** gates to become public.
  Agents run a personal-details hygiene pass before flipping public (below). The
  Worker does not scan or block on that review. Publishing a version requires
  non-empty root `README.md` and `AGENTS.md` (see
  [Package docs](#package-docs-readmemd--agentsmd)).

### Personal-details hygiene before going public

Before calling `packageUpdate` with `changes.visibility: "public"` or
`communityPublish`, review source, README, Intent, description, tags, examples,
and hardcoded identifiers for overly personal material.

Treat as personal or too household-specific:

- home addresses, private emails, phone numbers, family names
- personal Discord or channel IDs
- private calendar habits
- one-off personal automation that only makes sense for one household
- secrets, tokens, and internal-only URLs

If the package is clean, proceed.

If anything looks personal or hyper-specific to one person or household, **do
not publish yet**. Tell the user what you found. Suggest how to generalize:
parameterize identifiers, use secrets or integrations instead of hardcoded
credentials, rename examples, strip PII, and keep a private fork for personal
wiring. Wait for explicit go-ahead before flipping public.

## `kody.wasm` (external WebAssembly)

Where server `.wasm` imports are enabled, a binary too big for the repo (or
published by someone else) can come from a pinned https URL instead:

```json
{
	"kody": {
		"wasm": {
			"./vendor/engine.wasm": {
				"url": "https://cdn.example.com/engine-1.2.3.wasm",
				"sha256": "<64 lowercase hex characters>"
			}
		}
	}
}
```

Code imports it like a repo file: `import engine from './vendor/engine.wasm'`.
The
[publish fetcher](../../packages/worker/src/package-runtime/package-wasm-externals.ts)
fetches without credentials, validates the HTTPS URL and every redirect for
disallowed hosts, and checks the bytes against `sha256` before storing them
(15-second timeout, 16 MiB cap). Publishes with the same pin reuse the stored
copy. The path must not also exist in the repo. `target` is `"server"` (the
default), `"client"` (import it from the browser client with `?url`), or
`"both"`.

Declare provenance on any entry with `source` (a repo and commit, or a URL) and
`build` (a one-line recipe). For a `.wasm` file committed to the repo, an entry
with only `source` and `build` (no `url` or `sha256`) describes it. Publish
checks and reviews show `no provenance declared` when both are missing.

```json
{
	"kody": {
		"wasm": {
			"./src/engine.wasm": {
				"source": "github.com/example/engine@3f2c1e0",
				"build": "cargo build --release --target wasm32-unknown-unknown"
			}
		}
	}
}
```

## Work that does not fit a Worker isolate

Package checks and publish rebuilds bundle every declared npm dependency inside
a short-lived isolate. A large graph (PDF.js / `unpdf`, native addons, browsers,
big WASM) can fail with an isolate memory or CPU reset even when the same import
works in ad hoc `execute`.

Do not vendor the library, switch to a dynamic import, or skip checks. Keep the
Kody package as a thin orchestrator and run the heavy work in a process the
owner operates. Open `search({ entity: "guide:heavy_work_offload" })` or, when
only publish bundling is too big, `guide:publish_large_packages`.

## Secret-using packages

Declare each credential need in the package manifest. The owner picks the
credential by ID and approves its hosts and placement. Use
`(await credential('service')).fetch(url, init)` for outbound requests.
Password-manager items can be mapped the same way through
[vault-backed Keys](./credentials.md). Smoke-test with an authenticated
read-only export before treating the package as ready.

The steps below apply to existing packages that still use legacy placeholders or
`kody.secretMounts`:

1. Ensure each secret exists (open `search({ entity: "guide:connect_secret" })`
   / `search({ entity: "guide:secret_backed_integration" })`). New secrets
   default to headers-only fill placement
   ([Credentials](./credentials.md#keys-and-placeholders)).
2. Check `pending_secret_package_approvals` after save or publish for user
   secrets that need a grant. Besides unadopted forks, it can flag a
   self-authored or adopted package if a non-empty `allowed_packages` list
   excludes it
   ([tests](../../packages/worker/src/mcp/secrets/package-access.node.test.ts)).
   Package calls to `secretSet`, `secretDisconnect`, and `secretDelete` need
   explicit grants.
3. Send `bulk_approval_url` or each `approval_url`. For an unadopted fork, you
   can also review its source and send the `communityForkAdopt` approval URL
   (the
   [website requires an Owner or Admin of the package's org](../../packages/worker/src/app/package-viewer-access.ts)),
   then check whether any explicit grants are still needed.
4. Wait for approval or adoption (when required), then smoke-test from `execute`
   with a static `kody:@scope/package/export` import. Use a read-only export or
   a package-supported dry-run input that actually reads the approved secret
   (for example an authenticated read-only API call), so the smoke test proves
   secret access without external side effects. Dependents compose the same way:
   they statically import the export; the stamp uses the owning package's grants
   and `kody.secretMounts` without adding the dependent to `allowed_packages`.
5. Only then treat the package as ready to run.

Host approval (from an earlier ad hoc `execute` smoke test) is separate from
package approval. Unadopted community-forked packages may need both;
self-authored and adopted packages still need host approval when outbound calls
require it.

## Cross-package composition

Import another package export, then call it, as search entity detail shows.

- **Name known when you write the code** → static import, declared in
  `package.json#kody.dependencies` in package source:

  ```ts
  import sendMail from 'kody:@scope/mailer/send'
  await sendMail({ to, subject, text })
  ```

- **Name is data** (route table, config string, runtime choice) → computed
  dynamic import,
  [`execute` only](./package-lifecycle.md#saved-package-composition):

  ```ts
  const mod = await import(specifier) // "kody:@scope/package/export"
  await mod.default(params)
  ```

- **Exactly-once** → [workflows](../use/workflows.md), not a keyed invoke.
- **External HTTP clients** → [inbound webhooks](../use/webhooks.md).

**Declare the capabilities you call** in `kody.capabilities` (apps:
`kody.app.capabilities`, covering imports too); publish and `kody dev check`
warn on gaps
([ADR 0089](../contributing/decisions/0089-packages-declare-capabilities.md),
[details](./package-apps.md#who-the-app-runs-as)).

README, `AGENTS.md`, and export `@example` blocks follow the same rules: import
and call; never demo a `packages` helper. Codemod
`0008-packages-invoke-to-static-import` rewrites literal call sites and
parseable Markdown examples; fix ambiguous or keyed sites by hand.

## Ship Agent Skills

Put `skills/<name>/SKILL.md` (with `name` and `description` frontmatter) in the
package. Publish validates it and a malformed skill fails the publish. See
[Ship Agent Skills in a package](./package-skills.md) (`guide:package_skills`).

## Verify your publish

After publish succeeds — and after any required secret approvals — confirm every
export's search Purpose is real JSDoc (not `Package export.`; see
[Export JSDoc](#export-jsdoc)), then run synthetic smoke tests for every
declared surface before calling the package complete. Synthetic invocations are
real-surface runs with real side effects; use a deliberately visible
irreversible-side-effect guard when a smoke test should stay safe.

1. Read `test_hints` on the `packagePublishExternalPush` result when present. It
   lists copy-pasteable calls for declared apps and subscription topics.
2. **Exports and secret mounts** — statically import
   `kody:@scope/package/export` from `execute` against a read-only export or
   package-supported dry-run input that exercises approved secrets (see
   [Secret-using packages](#secret-using-packages) above).
3. **Package apps** — `appFetch` with `app: "@org/app"` (or `package_id`),
   `synthetic: true`, plus the path, method, and body your handler needs.
   Confirm `{ status, headers, body, truncated }` and any `packageStorage()`
   side effects. See [App fetch](../use/app-fetch.md) and the
   [Package apps](./package-apps.md) playbook (`guide:package_apps`).
4. **Subscriptions** — from interactive MCP, `packageSubscriptionDispatch` with
   the scoped name (or `package_id` when the name is not known), `topic`, and
   exactly one of `params` (fixture) or `email_message_id` (stored-mail replay)
   for each declared topic. This verifies the handler you just published. Reuse
   another package with a static `kody:@scope/package/export` import. See
   [Synthetic event dispatch](../use/synthetic-event-dispatch.md) and the
   [package subscriptions guide](./package-subscriptions.md#synthetic-dispatch).
5. Optional UI checks — open `hosted_app_url` when the publish response includes
   one; synthetic app fetches do not replace browser verification for layout,
   OAuth redirects, or websocket facets.

Only after `README.md` + `AGENTS.md`, README `## Intent`, per-export JSDoc, and
these checks pass (or the user explicitly skips a surface) treat the package as
ready to run.

## Package icon

Put the list/identity mark at `.kody/icon.png` (or `.kody/icon.svg`,
`.kody/icon.webp`, `.kody/icon.jpg`, `.kody/icon.jpeg`). Prefer a square visual
with a simple silhouette that remains legible at 56 pixels. Keep it under 2 MiB
and 16 megapixels. For a package that represents a product or service, use that
product's official logo. Kody stores a 256-pixel WebP derivative of that source
(or a generated package-name swirl when the repository has no icon).

`.kody/` is platform metadata, like `.github/`. Keep app PWA icons
(`icons/icon-192.png`, `public/`) in the product tree — they are not the list
mark.

Publishing or pushing the package indexes the mark from the published commit.
The first existing file wins in this order: `.kody/icon.*`, root `icon.*`, root
`community-icon.*` (svg, png, webp, jpg, jpeg in each group), then
`icons/icon-192.png` for package apps. When replacing an icon with a different
format (for example svg → png), delete the superseded file in the same commit or
the earlier path in that list keeps winning. `packageSave` is text-only; binary
icons arrive through the Artifacts git / publish path.
