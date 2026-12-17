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

## Private app assets outside Git

For a private app, build the browser files on your machine. Declare the output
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

The dry run reports raw and encoded check bytes and the five largest source
files without uploading. The 20 MiB Git download limit applies before
`.kodyignore`. The source snapshot limit is 32 MiB. The check upload limit is 24
MiB including JSON and base64. Changing the bundler cannot lift these limits.

Run `kody package publish` again after changing a texture or interrupting a
transfer. Only missing objects upload. Save the printed digest to restore media
with `kody package publish --params '{"assets_manifest_digest":"<digest>"}'`.
Republishing a retained commit without local output reuses its most recently
served manifest. Older immutable chunks remain available for five previous
releases. Each file can be up to 95 MiB, with 512 MiB and 2,000 files per
release. Compress or split larger files.

For a local Worker build use `kody package publish --build local`. For an
execution context push HEAD, then run `kody package publish --build context`
from the machine with the generated files. Both use that machine's output.
Contexts do not run Vite. MCP-only publishes can reuse hosted media.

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
- Try first with `kody dev check --build local`: same build on the working tree,
  no upload, no experiment needed.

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
  after all are stored, and retries skip stored targets.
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

### What the daemon receives

The pushed commit, a read-only repo token (about five minutes), an upload ticket
and empty credential picks. Success reports the builder once Kody confirms the
upload is sealed
([dispatch](../../packages/worker/src/publish-offload/context-dispatch.ts),
[ticket](../../packages/worker/src/publish-offload/store.ts)).

Runtime work that never fits a Worker:
[heavy work offload](./heavy-work-offload.md).
