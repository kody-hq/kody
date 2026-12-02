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

Kody publishes run in Cloudflare Worker isolates (about 128 MB of memory). A
package with a large npm graph can run out of memory or CPU while Kody bundles
it, and the publish fails with a resource-limit error that links here.

Kody also checks size before a cloud build starts. When the runtime code
reachable from a package's entry points is over 8 MiB, the publish stops before
bundling and the error names the largest files. That check covers the package's
own source only; npm dependencies are not known until the build runs. A local or
execution context build is not held to it.

You can move the heavy part, bundling, off Kody cloud:

```sh
# Build on this machine (commit first; the CLI pushes HEAD for you)
kody package publish @you/big-package --build local

# Build on an execution context you operate
git push
kody package publish @you/big-package --build context
```

In a terminal, `kody package publish` asks whether to build locally when Kody
cloud runs out of room. Agents and CI get these commands instead of a prompt.

> Building outside Kody cloud is part of the Execution contexts experiment. Turn
> it on at [Experiments](https://kody.codes/account/experiments); the same
> switch covers `--build local`, `--context`, and package bindings. See
> [try publishing from a context](./execution-contexts.md#try-publishing-from-a-context).

To try the build before you publish, run `kody dev check --build local`. It runs
the same build on your machine over the working tree, uploads nothing, and works
without the experiment.

## Where a publish builds

For a standard publish, Kody checks the named context, then the package binding,
then your execution chain. To require an off-cloud build, use `--build local` or
[`--build context`](#execution-contexts).

With the experiment on, standard publish routing works in this order:

1. **The context you name.** `kody package publish @you/pkg --context build-box`
   (or `context` on `packagePublishExternalPush`) selects that context for this
   publish. If it cannot take the build, the publish fails. `--context cloud`
   builds on Kody cloud.
2. **The package's bound context.** A package can set one in `package.json`:

   ```json
   {
   	"kody": {
   		"publish": { "execution": { "context": "build-box" } }
   	}
   }
   ```

   If the bound context is offline, busy, or its build fails, that publish
   fails. Use `--context <name>` or `--context cloud` to choose a different
   builder for one publish. To change future publishes, edit or remove the
   binding and push the change. Set `"context": "cloud"` to bind to Kody cloud.

3. **Your execution context chain.** Kody tries eligible contexts in chain order
   and can select Kody cloud if the chain permits it. A context that takes the
   build returns its result, including any build error.

[Publish routing tests](../../packages/worker/src/publish-offload/publish-routing.node.test.ts).

Auto-publish on push works the same way. A package that subscribes to the repo
pushed event and calls publish from its handler gets these same rules.

With the experiment off, every publish builds on Kody cloud, a bound package
included, and naming a context other than `cloud` is refused.

## What runs where

| Step                                                               | Where                                           |
| ------------------------------------------------------------------ | ----------------------------------------------- |
| Typecheck, and bundling every export, job, handler, and app target | Your machine or context (same code as Kody)     |
| File manifest check, cheap publish checks, credential stamp        | Kody                                            |
| Verify the upload and link the published exports it imports        | Kody                                            |
| Writing the registry and switching the serving version             | Kody, only after every check and write succeeds |

Kody never publishes a commit it cannot see. `--build local` refuses uncommitted
changes, pushes HEAD to its upstream branch on the package's Kody remote if it
is not there yet (it never makes a commit), and builds only after Kody confirms
that exact commit is the head of the package repo. If Kody reports a different
commit, nothing is built or uploaded. `--build context` builds the commit Kody
sees, so push first.

What Kody checks before it serves an uploaded build:

- The build's per-file SHA-256 manifest must match the pushed commit's tree
  exactly.
- Every target must be one the commit's `package.json` declares, with the right
  hashes and sizes and no platform-reserved module names.
- Kody does not build your package again. Building elsewhere avoids Kody's
  bundling limits, but finalization still runs on Kody under its own CPU and
  memory limits. Kody checks that the build describes the pushed commit and
  declares the right targets; it does not prove the uploaded bundles were
  compiled from that source. Package info and the publish result show where each
  version was built.
- A build never contains another Kody package. Each `kody:@` import stays a
  linked placeholder, and Kody fills it in when it commits the upload: the
  dependency's own published artifact, resolved for you the same way a cloud
  build resolves it, behind the same metered proxy. The dependency's package id,
  storage, secrets, and capabilities come from Kody, so you can import packages
  you can use but not write.
- Kody loads and links each distinct imported export once per publish. Targets
  that import the same export reuse that work and share identical stored module
  groups. Different exports from the same package are separate artifacts. If
  each bundles the same library, Kody still processes each copy; it does not
  extract shared code from finished bundles. Artifact size includes the
  transitive modules it carries.
- Kody checks the manifest once, then stores the targets in batches of up to 8
  distinct builds, each batch in its own isolate, so finalization cost per
  isolate does not grow with the number of exports. The commit serves only after
  every batch is stored. A retry of the same publish skips targets already
  stored for that commit. If one batch still hits a limit, the error names that
  batch's targets and their uploaded sizes. Making those exports smaller, or
  importing fewer large `kody:@` exports from them, reduces that work; moving
  the build again cannot.
- Uploaded modules may bind only your own package. A build that inlines another
  package's code, binds another package's id, or ships its own module at a
  linked placeholder path is refused.
- A build rewrites every `kody:runtime` and `kody:@` import to a module Kody
  supplies when it loads the bundle. An uploaded bundle that still has a raw
  `kody:` import could not load, so Kody refuses it and names the module and the
  import. That means the builder is out of date: run `kody update` on the
  machine that built it (then `kody daemon restart` on an execution context) and
  build again, or publish with `--context cloud`.

## When a build is refused

The publish result says exactly why. The version that was serving keeps serving.
Usually the fix is a clean, pushed checkout:

```sh
git status        # must be clean
git push          # if the CLI could not push for you
kody package publish @you/big-package --build local
```

The CLI pushes to the branch's upstream. A detached HEAD or a branch without an
upstream is refused; set one with `git push -u <kody remote> HEAD`. The push
uses a write remote Kody mints for that publish with your CLI login, not the
checkout's remote URL or a stored git credential, so a clone whose remote token
has expired still publishes.

Retries within the same build reuse chunks already uploaded for that build.
Running the off-cloud build command again creates a new build.

## Limits

Building off the worker avoids Kody's bundling limits, not the finalization or
storage limits: source stays capped at 32 MiB and each built target at about 20
MiB. Local and context build time is not metered by Kody.

## Execution contexts

`--build context` uses the named context or your execution chain and requires a
context to take the build. A context build needs a context you operate that is
available and whose daemon reports `git`. Run `kody daemon update` if the daemon
is too old to report it.
[Routing and operator checks](../../packages/worker/src/execution-contexts/routing.ts).

### What the daemon receives

Kody sends the daemon the pushed commit, a read-only token for that package's
repo that expires in about five minutes, and an upload ticket for the build. The
dispatch supplies an empty set of credential picks. A successful context build
reports the builder's name after Kody confirms the upload is sealed.
[Dispatch and seal check](../../packages/worker/src/publish-offload/context-dispatch.ts),
[credential picks](../../packages/worker/src/execution-contexts/routing.ts), and
[upload ticket check](../../packages/worker/src/publish-offload/store.ts).

Related: [heavy work offload](./heavy-work-offload.md) for runtime work that
never fits a Worker.
