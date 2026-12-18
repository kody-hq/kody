---
id: publish_large_packages
title: Publish packages too big for Kody cloud
summary:
  When a cloud build hits the worker's memory, CPU, or payload limits, build the
  package on your own machine (`kody package publish --build local`) or on an
  execution context you operate (`--build context`). Local builds push HEAD
  first. Context builds use the pushed commit. Kody checks the upload, links its
  `kody:@` imports, and writes the registry.
category: platform
---

# Publish packages too big for Kody cloud

## Keep your build inputs in Git

Keep originals such as artwork, test fixtures, and design files in the repo.
List the inputs the running package does not need in `.kodyignore` next to
`package.json`. Publish reads that file at the requested commit, pages through
the Git tree, and fetches the files it keeps, including the targets of any
retained file symlinks. A large history or ignored art directory does not need
to fit in a Worker. Git still transfers the inputs when you push or clone.

For example, track `art/` and your Worker in `kody/worker.ts`. Build the browser
output into `kody/public/` and set `kody.app.assets` to `"./kody/public"`. Put
`/art/` in `.kodyignore` and `/kody/public/` in `.gitignore`. Commit both ignore
files. Keep every runtime import and the required package docs in the published
source.

[Cloudflare Artifacts](https://developers.cloudflare.com/artifacts/platform/limits/)
allows up to 64 MiB and 50,000 objects per Git push, with a 32 MiB file limit.
For a large initial import, split changes across pushes. The repository limit is
1 GB for new repos. A shallow clone such as `git clone --depth 1 <remote>` skips
older history.

## App assets outside Git

Public and private apps use the same upload and storage system. Publishing new
assets for a public app requires the `build-providers` flag. Kody checks that
the app is still public and the serving commit is approved before looking up an
anonymous request in the shared cache. Only releases published with public
approval can supply older files to a public app
([immutable asset tests](../../packages/worker/src/package-runtime/package-app-immutable-assets.node.test.ts),
[asset release history tests](../../packages/worker/src/publish-offload/asset-upload.node.test.ts)).
Making an app private cannot recall files people already downloaded or cached in
their browser.

For a prebuilt app, build the browser files on your machine. Declare the output
as `kody.app.assets` in package.json. For example, use `"./dist"` for Vite.
Ignore the directory in Git. If it is tracked, keep the files on disk and remove
them from the index before publishing from the package directory.

```sh
printf '%s\n' '/dist/' >> .gitignore
git rm -r --cached -- dist
git add .gitignore package.json
git commit -m "Keep generated assets outside Git"
git push
kody package publish --dry-run
kody package publish
```

`kody package publish --dry-run` computes these sizes locally without pushing or
publishing.

- `git` describes the committed tip, including paths matched by `.kodyignore`.
  `depth_one_pack_bytes` and `depth_one_objects` measure a self-contained pack
  of HEAD, without its ancestors. Compare these with `push_limit_bytes` and
  `push_limit_objects` for a first import. Actual pushes depend on history and
  the objects the remote already has. `publish_pack_bytes` is zero because Kody
  reads the filtered tree directly. With no commit, `git` is null. If local
  objects are missing, `git.unavailable` explains why the estimate is absent. A
  dry run does not fetch missing objects.
- `files`, `raw_bytes`, and `largest` describe the working tree's filtered
  source. Run the dry run from the package source root, even if it is nested
  inside the Git repository. Compare `files` with the 2,000-file publish check
  limit. It counts text and binary source files, excludes paths matched by
  `.kodyignore`, and does not count separately uploaded assets. `encoded_bytes`
  includes JSON, base64, and the generated asset manifest.
- `external_files` and `external_bytes` count generated files under the
  Git-ignored output directory. `tracked_asset_bytes` reports app assets already
  in Git.

Build the app assets before running `kody dev` or
`kody dev check --build local`. The dev server serves generated files directly
from disk at `/_assets/`. To rebuild them during development, set
`kody.dev.prebuild`. The `kody:build-assets` script runs on a publish builder.

For an ignored output directory, `kody dev check` sends the directory, immutable
prefixes, file paths, byte lengths, and SHA-256 hashes. Publish uploads the
actual files and verifies each digest. Keep original inputs such as `art/`
outside the output directory so the app does not serve them as public assets.

The source checks allow 2,000 files, 10 MiB per file and 15 MiB total under the
source root. The whole retained snapshot can be up to 32 MiB, including files
outside a nested source root. The check upload has a separate 24 MiB limit
including JSON and base64. These budgets apply across builders. Separately
uploaded app assets have their own limits.

Run `kody package publish` again after changing a texture or interrupting a
transfer. Only missing objects upload. Save the printed digest to restore media
with `kody package publish --params '{"assets_manifest_digest":"<digest>"}'`.
Republishing a retained commit without local output reuses its most recently
served manifest. Older immutable chunks remain available for five previous
releases. Each file can be up to 95 MiB, with 512 MiB and 2,000 files per
release. Compress or split larger files.

For a local Worker build use `kody package publish --build local`. For an
execution context push HEAD, then run `kody package publish --build context`
from the machine with the generated files. Both use that machine's output. If
you declare `kody:build-assets`, Kody uses the selected builder's output and
ignores any local output directory. Leave out the separate asset digest when
using this script. MCP-only publishes can reuse hosted media.

## Cloud bundling limits

Cloud publishes bundle in a Worker isolate (about 128 MB). A large npm graph can
exhaust memory or CPU, failing with a resource-limit error that links here.
Before bundling, Kody also stops publishes whose reachable runtime source
(package code only, not npm deps) is over 8 MiB, naming the largest files. Move
bundling off Kody cloud:

```sh
# Build on this machine (commit first; the CLI pushes HEAD for you)
kody package publish @you/big-package --build local

# Build on an execution context you operate
git push
kody package publish @you/big-package --build context
```

- A terminal publish offers `--build local` when cloud runs out; agents and CI
  get the commands instead.
- Needs the Execution contexts experiment
  ([Experiments](https://kody.codes/account/experiments); same switch as
  `--context` and package bindings;
  [try it](./execution-contexts.md#try-publishing-from-a-context)).
- Try first with `kody dev check --build local`: it builds the working tree
  locally and sends the source for online checks. Add `--offline` for local
  checks alone. Neither command requires the experiment.

## Where a publish builds

With the experiment on, a standard publish picks, in order
([tests](../../packages/worker/src/publish-offload/publish-routing.node.test.ts)):

1. **The named context**: `--context build-box` (or `context` on
   `packagePublishExternalPush`); fails if it cannot build. `--context cloud`
   forces cloud.
2. **The package binding**, failing if offline, busy or broken (override per
   publish with `--context`; edit and push to change; `"cloud"` binds cloud):

   ```json
   {
   	"kody": {
   		"publish": { "execution": { "context": "build-box" } }
   	}
   }
   ```

3. **Your execution chain**, in order, possibly Kody cloud.

Auto-publish from a `repo.pushed` handler follows the same rules. With the
experiment off, everything builds on cloud and naming another context is
refused.

## How Kody checks a build

With `build-providers` on, Kody reads the pushed manifest before routing a
publish. It makes one versioned request for the package, commit, public output
directory and expected bundles. The request includes a hash of the bundle list
so the builder and Kody can check that they agree on what to build.

Kody Cloud uses the same request as a Mac or approved package builder. It builds
directly from Kody's files and writes to internal storage. It needs no upload
ticket. Cloud can bundle a package but cannot run a project's
`kody:build-assets` script. For that, select a Mac or approve a package builder.
A Mac advertises asset support only with git, Seatbelt and the operator's
package setting
([build contract tests](../../packages/worker/src/publish-offload/build-contract.node.test.ts)).
The daemon checks the exact package before running its script
([`buildContextAssets`](../../packages/cli/src/execution-context/build-assets.ts)).

Kody checks that all requested bundles were stored before switching the live
version. A cloud retry can reuse eligible cloud bundles. A new upload must
supply all bundles, even if a different builder already built that commit.
Turning the flag off returns new publishes to the existing routing rules.

## What runs where

| Step                                                        | Where                                           |
| ----------------------------------------------------------- | ----------------------------------------------- |
| Typecheck and bundle export, job, handler, and app targets  | Your machine or context (same bundler as Kody)  |
| File manifest, publish checks, notices and credential stamp | Kody                                            |
| Verify the upload and link the published exports it imports | Kody                                            |
| Writing the registry and switching the serving version      | Kody, only after every check and write succeeds |

`--build local` refuses uncommitted changes, pushes HEAD to its upstream on the
Kody remote if needed (never commits), and builds only once Kody confirms that
commit is the repo head. `--build context` builds the commit Kody sees.

[Upload verification](../../packages/worker/src/publish-offload/verify.ts):

- The per-file SHA-256 manifest must match the pushed tree exactly; targets must
  be declared in `package.json` with matching hashes and sizes and no reserved
  module names.
- Kody does not rebuild or prove bundles came from the source; it checks the
  build describes the commit. Package info and results show where each version
  was built. Package-bound calls for another package id and modules at reserved
  placeholder paths are rejected.
- `kody:@` imports stay placeholders and Kody links them to published artifacts
  under cloud access rules, once per imported export per batch (sizes include
  transitive modules).
- ES-module npm packages (such as `xstate`) are bundled once as shared modules
  under `.__kody_shared__/`, stored once per commit by content hash. CommonJS,
  or one reached through several entry files, stays inlined.
- Targets are stored in batches, each in its own isolate, smaller for big
  uploads, split and retried on budget or compute limits; the commit serves
  after all are stored. A retry writes every target from the verified upload,
  even if the commit is unchanged.
- Server Wasm is rechecked (paths, sizes, no shared memory;
  [WebAssembly](./package-apps.md#webassembly)).
- A raw `kody:` import left in a bundle is refused, naming module and import:
  the builder is stale. `kody update` (then `kody daemon restart` on a context),
  rebuild, or `--context cloud`.

## When a build is refused

The result says why; the serving version keeps serving.

```sh
git status        # must be clean
git push          # if the CLI could not push for you
kody package publish @you/big-package --build local
```

Detached HEAD or no upstream is refused; set one with
`git push -u <kody remote> HEAD`. The push uses a write remote minted from your
CLI login, so an expired remote token in the clone still works. Retries reuse
uploaded chunks; rerunning the command makes a new build.

## Limits

- Source stays capped at 32 MiB and each uploaded target at about 20 MiB. A
  single oversized target gets its own isolate but can still exceed CPU or
  memory during finalization; the error lists what was stored and pre-link
  sizes. Off-cloud build time is not metered.
- A passing `kody dev check` does not exercise all publish steps. Kody prepares
  notices about compatibility and credential access, then records a stamp from
  manifest declarations and dependency pins, even for a package with no
  credentials. Both steps still run on Kody with `--build local`.
- A compute limit while staging files can happen before either step starts. If
  Kody cannot confirm the step, keep the full error when reporting it with
  `feedbackSubmit`. A compute limit does not indicate a missing credential or a
  denied grant.
- `kody dev --target mock` syncs over loopback Git, so the 5 MiB
  `POST /v1/packages` limit does not apply locally.

## Execution contexts

`--build context` needs an available context you operate whose daemon reports
`git` (`kody daemon update` if too old;
[routing](../../packages/worker/src/execution-contexts/routing.ts)).

### Build static files on a Mac

Enable `build-providers`, `publish-offload` and `execution-contexts` for the
publisher. The new flag starts off. Enabling it for a machine operator also
[sandboxes non-personal host commands](./execution-contexts.md#sandbox-a-named-command).
Check existing commands that use personal logins before enabling it.

For an app with a root `package.json`, add a `kody:build-assets` script and
point `kody.app.assets` at its output folder. For example, add these fields to
the existing manifest.

```json
{
	"scripts": { "kody:build-assets": "vite build" },
	"kody": { "app": { "entry": "./app.ts", "assets": "./dist" } }
}
```

Commit the app entry, build inputs and either `package-lock.json` or
`pnpm-lock.yaml`. Keep `dist/` in `.gitignore` and out of `.kodyignore`. The Mac
operator must set `KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID` in the daemon
environment to the package ID. Install npm or pnpm alongside Node. Push the
source and run `kody package publish @you/site --build context`.

The daemon installs locked dependencies and runs the script in a fresh macOS
sandbox. Only the npm registry is reachable through the proxy. The daemon keeps
the clone and upload keys outside the sandbox. The daemon streams the output
into a temporary directory outside the sandbox. After the build succeeds, it
uploads only missing files and seals the list of files with the same ticket as
the code bundle. Kody checks the builder's approval before publishing. Only the
source goes in Git.

The build has eight minutes. The same limits apply to local and remote builds,
95 MiB per file, 512 MiB total and 2,000 files per release. Links, hidden files
other than paths under `.well-known/`, and files outside the assets directory
cannot be published by the script. Keep server code in Git. Builds that need
localhost for prerendering or a separate Kody Files upload aren't supported by
this step.

### Use a package as a builder

An owner can approve up to eight external builders per app or org. Enable
`build-providers` for the owner and publisher, and `publish-offload` for the
publisher. External builders need their own checkout of the same Git commit.
They do not need a Kody daemon.

1. Publish a package that declares `kody.buildProvider.id` and
   `kody.buildProvider.version` (currently `1`) and exports `./canBuild` and
   `./buildProvider`. Give the publisher permission to run it. Review its code
   and credentials. The provider and its runners can supply executable server
   code as well as public files. Kody verifies the source and upload hashes but
   cannot prove the runner compiled that code from the source.
2. As an owner, open the org's **Settings** page and choose **Add provider**
   under **Build providers**. Pick the provider package, the app it applies to
   (or the org default) and a priority, then review the published commit and
   approve it. Agents can do the same with `buildProviderBind`
   ([capability](../../packages/worker/src/mcp/capabilities/packages/build-provider.ts)):
   pass `provider_package_id`, the exact published `provider_commit`, and
   `approve_executable_builds: true`. Set `target_package_id` to limit it to one
   app, or omit it for the org default. Publishing a provider alone grants
   nothing. Choose a `priority` from 0 (first, the default) to 7 (last). Binding
   at an occupied priority replaces that approval. A provider can appear once in
   each list. Review and bind again after changing provider code.
3. Push the app source and run `kody package publish @you/site`. An explicit
   context or a context in the app's publish settings takes precedence. An app
   list replaces the entire org list. Kody asks approved providers in order.
   When all decline, Kody follows the existing execution context chain and Cloud
   rules. An error or a failed build stops the publish.
4. The **Build providers** panel lists every binding and removes them. Agents
   use `buildProviderList` to inspect bindings and `buildProviderUnbind` with
   the target and priority to remove one entry. Omitting priority removes the
   entire list for that target. Removing the last app entry restores org
   defaults.

The default export of `./canBuild` gets `version`, `orgId`, `org` (the slug),
`packageId`, `packageName`, `commit` and `assetDirectory` (null for a regular
bundle). Kody sends no checkout or upload ticket with this call. It runs as
approved package code with the package's own permissions. Keep it free of side
effects and return within five seconds.

```js
export default function canBuild(task) {
	return task.version === 1 && task.assetDirectory === 'dist'
}
```

A provider can also return
`{ suitable: true, estimatedSeconds: 45, estimatedCost: 0, reason: 'Cached dependencies' }`.
Estimates are optional and do not override priority. Kody stops at the first yes
and checks approval again before issuing a ticket. A timeout or invalid answer
stops selection. Older providers without `./canBuild` only accept
`kody:build-assets` jobs. For a regular bundle, upload from a clean checkout of
the requested commit without generating files.

Source checks run without generated files. Protected merges and preview
promotion cannot publish a site that requires generated files. Publish the
commit through the build flow instead.

A sealed upload can only be used once the provider accepts the job and Kody
releases it under the original approval. Changing or removing that approval
invalidates the release on the next publish or bundle verification
([provider dispatch tests](../../packages/worker/src/publish-offload/provider-dispatch.node.test.ts)).
This does not take down an already published site.

Kody calls the default export of `./buildProvider` with `buildId`, `packageId`,
`packageName`, `commit`, `assetDirectory`, `builderVersion`, optional
`builderDigest`, `ticket`, `expiresAt` and `buildRequest`. Check
`buildRequest.version` before dispatch and pass `buildRequest` through to the
upload job unchanged. This version describes the request. `builderVersion`
identifies the bundle format. Start the job and return `{ accepted: true }`
within 30 seconds. Kody waits up to ten minutes for the upload. Keep the ticket
out of logs, workflow inputs and build scripts. It authorizes one upload for
this publish. Kody still verifies the commit and publishes under the original
caller's permissions.

Build the site in one job. In a separate job check out the same commit, restore
the generated folder and pipe the original request as JSON to
`kody package upload-build`. The CLI reads the committed source and only the
declared public output directory. The same file and size limits apply. See the
[GitHub Actions example](../contributing/examples/github-actions-builder/README.md).

### What the daemon receives

The pushed commit, a read-only repo token (about five minutes), an upload ticket
and empty credential picks. Success reports the builder once Kody confirms the
upload is sealed
([dispatch](../../packages/worker/src/publish-offload/context-dispatch.ts),
[ticket](../../packages/worker/src/publish-offload/store.ts)).

Runtime work that never fits a Worker:
[heavy work offload](./heavy-work-offload.md).
