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

A package is done when:

1. Root `README.md` (with `## Intent`) and `AGENTS.md` exist and are non-empty.
   Publish checks fail otherwise.
2. Every public export has [JSDoc](#export-jsdoc).
3. Exposed exports that change external state
   [check input at runtime](#runtime-input-checking).
4. [Verify your publish](#verify-your-publish) passes for each declared surface
   (or the user skips one).

Which lane, validation gates and local testing:
[Package lifecycle](./package-lifecycle.md). Apps:
[Package apps](./package-apps.md). Cost model:
[Platform efficiency](./platform-efficiency.md) (not repeated in package docs).

> [!WATCH] https://www.youtube.com/watch?v=6t1a5cdgzY4 Watch: Kody package
> publishing: push to save, publish to ship

## Choose an authoring lane

- **Git lane (preferred).**
  `packageGetGitRemote({ create: true, name: '@owner/leaf', description })`
  registers a stub and returns an authenticated remote and `setup_commands`.
  Push, then `packagePublishExternalPush`, or open a merge request for a
  protected package
  (`kody package mr open <package> --branch <branch> --title "<title>"`, using
  the scoped package name or saved package ID); `published_commit` confirms
  publication.
- **Tool-only lane.** `packageSave`, then `repoOpenSession`, `repoEditFiles`,
  `repoCommit`, `repoRunChecks`, `repoPublishSession`. A `publish:bundle`
  failure usually means
  [out-of-package imports or missing snapshot files](../contributing/packages-and-manifests.md#relative-imports).

Steps for both:
[Choose an authoring lane](./package-lifecycle.md#choose-an-authoring-lane).

## Package docs (`README.md` + `AGENTS.md`)

Two layers of agent guidance (see
[Where agent guidance lives](./agent-guidance.md)):

- **`README.md`**: for people. What it does, who it is for, prerequisites,
  setup, how to tell it works, and a short `## Intent`.
- **`AGENTS.md`**: for agents. Imports, smoke-test calls, edge cases.

The `docs` check in `repoRunChecks`, `repoPublishSession` and
`packagePublishExternalPush` rejects a missing or empty file. Community installs
and codemods skip the gate, so old listings stay forkable; the next author
publish must add both. `packageGetGitRemote` stubs ship placeholders: replace
them before the first real publish.

## README Intent section

`## Intent` says in a few sentences why the package exists and what success
means. Ask the user when the goal is unclear; update it only when the goal or
scope changed. Do not add a manifest field or other primitive to track intent.
Search shows Intent next to an Exports Purpose column that comes from JSDoc, not
from Intent.

## Minimal shape

```md
# Package Name

## Intent

This package exists to ...
```

`AGENTS.md` stub:

````md
# Package Name

## Imports

```ts
import main from 'kody:@scope/id'
```

## Smoke tests

Before publish: `guide:package_lifecycle#validate-and-test-before-publish`.
After publish: `guide:package_authoring#verify-your-publish`.

## Edge cases

Exposed exports that publish or send reject unknown keys
(`guide:package_authoring#runtime-input-checking`).
````

## Export JSDoc

Each public export needs one line saying **what** it does and **when** to call
it, then `@param`, `@returns`, and an `@example` that imports
`kody:@scope/id/export` and calls it. Search's Exports **Purpose** column reads
it; without JSDoc Purpose is `Package export.`, which is unfinished work.
Placement rules (types files, re-exports):
[Write export JSDoc](./package-export-jsdoc.md).

## Runtime input checking

Applies to **exposed exports** that agents call with plain objects through
`execute`. TypeScript does not run at call time. For exports that publish, send,
write remote records or otherwise act:

1. **Reject unknown keys.** Parse the input with a strict schema. Prefer
   [`remix/data-schema`](https://www.npmjs.com/package/@remix-run/data-schema)
   (smaller than Zod in Worker isolates); its `object()` strips unknown keys
   unless you pass `{ unknownKeys: 'error' }`.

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

2. **Never silently drop a key that could change intent** (reply vs new post,
   send vs draft, update vs create). Name the unknown key and the accepted shape
   in the error.
3. **One contract, no alias sprawl.** If you accept a synonym, map it in code
   and document it in JSDoc.
4. **Show intent-critical mode in `dryRun` and confirmation results** so the
   human confirms what will happen
   ([dryRun](./package-lifecycle.md#test-the-scheduled-wrapper-before-enabling-its-schedule)).

Document the shape in JSDoc `@param` / `@example`; put gotchas in `AGENTS.md`.

## Package app routing

Hosted apps live at `https://<package-name>--{username}.kody.run/<path>`
(non-production may serve at `/@{username}/packages/<package-name>/<path>`). The
handler sees `/<path>` with the mount stripped, so root-relative links escape
it. Build links, redirects, share URLs and OAuth callbacks from
`packageContext`:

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

`hostedUrl` is the full mount URL; `appBasePath` is its path (empty when the app
owns `/`). Both follow renames and forks; never hard-code them. Remix:
[Remix recipe](./package-apps.md#remix-recipe). Everything else about apps:
[Package apps](./package-apps.md).

## `kody.description` (short public tagline)

80 to 120 characters (max 200), outcome phrasing ("Send transactional email via
Resend"). Catalog and Open Graph cards reuse it. Feature lists go in
`README.md`, `AGENTS.md`, `kody.searchText` and JSDoc.

## `kody.category` (community browse)

One of `integrations`, `examples`, `productivity`, `apps`, `utilities`. When
omitted, Kody infers one from tags such as `github` or `zero-auth`, or uses
Other. `kody.tags` stay freeform keywords.

## Package visibility

New packages are **private**. Visibility is a repo setting (`packageUpdate`
`changes.visibility` or `repoUpdate`), not `package.json#private` (ignored).

- Public: default-branch HEAD is world-readable, forkable and listed on
  `/community`.
- Private: owner-only; public URLs 404; existing forks keep their copies.
  Confirm with the slug (`confirm_name` for agents).
- No platform license, logo or Intent gate for public. Run the hygiene pass
  below; the Worker does not scan for it.

### Personal-details hygiene before going public

Before `changes.visibility: "public"` or `communityPublish`, review source,
README, Intent, description, tags, examples and hardcoded IDs for:

- home addresses, private emails, phone numbers, family names
- personal Discord or channel IDs, private calendar habits
- automation that only makes sense for one household
- secrets, tokens, internal-only URLs

If you find any, do not publish. Tell the user, suggest how to generalize
(parameterize IDs, use secrets or integrations, rename examples, keep a private
fork for personal wiring), and wait for explicit go-ahead.

## `kody.wasm` (external WebAssembly)

Pin a WebAssembly binary that is too big for the repo (or built by someone else)
to an https URL:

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

Import it like a repo file: `import engine from './vendor/engine.wasm'`. The
[publish fetcher](../../packages/worker/src/package-runtime/package-wasm-externals.ts)
fetches without credentials, checks the URL and every redirect, verifies
`sha256` (15-second timeout, 16 MiB cap) and reuses the stored copy for the same
pin. The path must not also exist in the repo. `target`: `"server"` (default),
`"client"` (import with `?url`) or `"both"`.

Declare provenance with `source` (repo and commit, or URL) and `build` (one-line
recipe). An entry with only those two describes a committed `.wasm`. Checks show
`no provenance declared` when both are missing.

## Work that does not fit a Worker isolate

Checks and publish bundle every npm dependency in a short-lived isolate. Large
graphs (PDF.js / `unpdf`, native addons, browsers, big WASM) can hit memory or
CPU resets even when the import works in ad hoc `execute`. Do not vendor, switch
to dynamic import, or skip checks. Keep the package as a thin orchestrator:
`guide:heavy_work_offload`, or `guide:publish_large_packages` when only bundling
is too big.

## Secret-using packages

Before publishing, list every credential the package uses in
`package.json#kody.credentials`, with a description explaining each need.
Include every possible credential name selected at runtime. As the publishing
agent, you certify by publishing that the list is complete. Kody validates the
declarations, does not infer needs by scanning code, and stores a credential
stamp even when the package declares none. Undeclared credential use is refused
at runtime.

The owner picks the credential by ID and approves hosts and placement. Call
`(await credential('service')).fetch(url, init)`. Vault items map the same way
([Credentials](./credentials.md)). Smoke-test with a read-only authenticated
export before calling it ready.

Packages still on legacy placeholders or `kody.secretMounts`:

1. Make sure each secret exists (`guide:connect_secret`,
   `guide:secret_backed_integration`). New secrets default to headers-only
   placement ([legacy credential migration](./credential-migration.md)).
2. Read `pending_secret_package_approvals` after save or publish. It is set for
   unadopted forks, and for any package a non-empty `allowed_packages` list
   excludes
   ([tests](../../packages/worker/src/secrets/package-access.node.test.ts)).
   `secretSet`, `secretDisconnect` and `secretDelete` from a package need
   explicit grants.
3. Send `bulk_approval_url` or each `approval_url`. For an unadopted fork you
   can also send the `communityForkAdopt` link
   ([adoption requires an Owner or Admin of the package's org](../../packages/worker/src/app/account-package-adopt.ts)).
4. After approval, smoke-test a read-only or dry-run export that reads the
   secret. Dependents that statically import it use the owner package's grants.

Host approval (from an ad hoc `execute`) is separate from package approval;
unadopted forks may need both.

## Cross-package composition

- **Name known when writing code**: static import, declared in
  `package.json#kody.dependencies`:

  ```ts
  import sendMail from 'kody:@scope/mailer/send'
  await sendMail({ to, subject, text })
  ```

- **Name is data**: `await import(specifier)`,
  [`execute` only](./package-lifecycle.md#saved-package-composition).
- **Exactly-once**: [workflows](../use/workflows.md).
- **External HTTP clients**: [inbound webhooks](../use/webhooks.md).

Declare the capabilities you call in `kody.capabilities` (apps:
`kody.app.capabilities`); publish and `kody dev check` warn on gaps
([ADR 0089](../contributing/decisions/0089-packages-declare-capabilities.md),
[details](./package-apps.md#who-the-app-runs-as)). Docs and `@example` blocks
import and call; never demo a `packages` helper. Codemod
`0008-packages-invoke-to-static-import` rewrites literal call sites; fix keyed
ones by hand.

## Ship Agent Skills

Put `skills/<name>/SKILL.md` (with `name` and `description` frontmatter) in the
package; a malformed skill fails publish. See
[Ship Agent Skills in a package](./package-skills.md).

## Verify your publish

After publish (and any approvals), confirm each export's Purpose is real JSDoc,
then smoke every declared surface. Synthetic runs are real runs with real side
effects; guard irreversible effects.

1. Use `test_hints` on the publish result when present (copy-paste calls for
   apps and topics).
2. **Exports**: statically import `kody:@scope/package/export` from `execute`;
   use a read-only or dry-run export that exercises approved secrets.
3. **Apps**: `appFetch` with `app: "@org/app"` (or `package_id`),
   `synthetic: true`, path, method, body. Check
   `{ status, headers, body, truncated }` and storage effects
   ([App fetch](../use/app-fetch.md)).
4. **Subscriptions**: `packageSubscriptionDispatch` with the package, `topic`,
   and exactly one of `params` or `email_message_id`
   ([Synthetic dispatch](./package-subscriptions.md#synthetic-dispatch)).
5. **Webhooks**: `webhookSyntheticDispatch`
   ([Synthetic smoke test](../use/webhooks.md#synthetic-smoke-test)).
6. **UI** (optional): open `hosted_app_url`; synthetic fetches do not cover
   layout, OAuth redirects or websockets.

## Package icon

Put the list mark at `.kody/icon.png` (or `.svg`, `.webp`, `.jpg`, `.jpeg`):
square, legible at 56 pixels, under 2 MiB and 16 megapixels. For a product or
service package, use its official logo. Kody stores a 256-pixel WebP (or a
generated swirl when there is no icon). App PWA icons (`icons/icon-192.png`,
`public/`) stay in the product tree.

Publish or push indexes the mark from the published commit. First match wins:
`.kody/icon.*`, root `icon.*`, root `community-icon.*` (svg, png, webp, jpg,
jpeg each), then `icons/icon-192.png` for apps. When changing format, delete the
old file in the same commit. `packageSave` is text-only; binary icons go through
git.
