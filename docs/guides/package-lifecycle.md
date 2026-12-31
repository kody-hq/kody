---
id: package_lifecycle
title: Package lifecycle: reuse, execute, fork, or create
summary:
  Choose between invoking existing behavior, temporary execute exploration,
  forking a close public package, deferred workflows, and creating a durable
  repo-backed package; session/tool-only lane validates with `repoRunChecks`,
  git lane with local checks plus `packagePublishExternalPush`; when the host
  can run the CLI use `kody dev` / mocks / local `kody execute` before publish.
category: platform
---

# Package lifecycle: reuse, execute, fork, or create

Pick the smallest durable surface, then validate before publish.

1. Reuse: search first and call what exists.
2. Explore: `execute` for disposable code.
3. Fork: adapt a close public package.
4. Create: a repo-backed package for behavior that must last.
5. Validate and smoke-test every surface before publish
   ([Validate and test before publish](#validate-and-test-before-publish)).

Package shape (README, AGENTS.md, JSDoc, input checks):
[Package authoring](./package-authoring.md). Videos:
[software pipeline](https://www.youtube.com/watch?v=WjogtbCssZc),
[share and fork](https://www.youtube.com/watch?v=vZecfnLjEXA),
[triage to production](https://www.youtube.com/watch?v=aySqbxQo9lM).

## Choose the smallest durable surface

### Invoke an existing package or capability

If a built-in capability or saved package already does the work, invoke it.

- Built-in capabilities: call through `kody` in `execute`.
- Saved package export with a known name: static `kody:@scope/package/export`
  import. Ad hoc `execute` bundles per call, so it always sees the current
  published commit. See [Kody package versioning](./package-versioning.md) for
  what runs and when dependencies update.
- Name is data: `import(specifier)` from `execute` only (see
  [Saved package composition](#saved-package-composition)).
- Exactly-once work: workflows.

### Use `execute` for temporary one-off exploration

Use `execute` for disposable code: inspect a response, test an assumption, run a
confirmed one-time operation. Prefer local CLI execute when Node >=22.19 and the
CLI are available ([Local CLI execute](./local-execute.md)). Return structured
evidence; do not treat the module as durable source.

Ad hoc `execute` runs with the signed-in user's ambient authority. A saved
package is the declared-authority unit: secret mounts, host approval,
integration allowlists and `kody.dependencies` describe what it may use. For
resource locks,
[a use-only caller's widening request returns an approval URL without changing the allowlist](../../packages/worker/src/mcp/capabilities/secrets/resource-lock.node.test.ts).
Outbound emissions (email, paid APIs, third-party writes) cannot be undone: use
a package `dryRun` and fresh user confirmation before a live mutation.

### Fork a close public package before creating

> [!WATCH] https://www.youtube.com/watch?v=YTxilTb_wuw Watch: Kody community
> packages: fork, connect your credentials, and keep up

**Fork** copies a public package so the other person owns the copy. **Granting
access** keeps one live package in the owner's org
([Share a package](/docs/package-sharing)).

General `search` excludes Community packages. When nothing in the account fits:

1. `communitySearch` for a close public package, then `communityGet`.
2. `communityFork` (or one-click install on the package page).
3. Adapt the source, `README.md` `## Intent` and `AGENTS.md`, then publish.

Create a new package only when no public package is close.

### Create a repo-backed package

Create or extend a saved package when behavior is reusable, will evolve, or
needs a package-owned schedule. The repo rooted at `package.json` is the source
of truth. Exports are the callable surface; jobs, subscriptions and apps are
package-owned behavior.

- Recurring schedules: `package.json#kody.jobs` ([Triggers](./triggers.md)).
- Deferred one-shot work: `workflows.create({ runAt })`
  ([Workflows](../use/workflows.md)).
- Libraries that do not fit a Worker isolate: keep the package as orchestrator
  and offload ([heavy work offload](./heavy-work-offload.md)).
- OAuth token coarser than the export (Gmail can send whenever it can draft):
  publish a thin package, then lock it (`guide:locked_gmail_drafts`).
- Apps: `guide:package_apps`. Cost model: `guide:platform_efficiency`.

## Before publishing: certify credential needs

List every credential the package uses in `package.json#kody.credentials`, each
with a description. The publishing agent certifies that the list is complete.
Publish stores the declaration stamp even when there are no needs; undeclared
credential use fails at runtime. For arbitrary request bodies such as files or
documentation, set `x-kody-secret-resolution: headers-only` so text such as
`{{secret:name}}` is not interpreted as a live placeholder.

## Saved package composition

Saved package code reuses another package through a static
`kody:@scope/package/export` import declared in
`package.json#kody.dependencies`.

### Static dependency cycles are refused

```text
package.json#kody.dependencies forms a cycle: @scope/a -> @scope/b -> @scope/a.
```

Remove one edge. Imports and `kody.dependencies` must match, so remove both the
import and the entry.

### Two packages that need each other

No synchronous call works in both directions. Use one of:

- **Shared third package.** Both import `@scope/shared`, which imports neither.
  Static imports snapshot at publish, so republish dependents after changing it.
- **Static one way, queued the other.** `@scope/b` calls
  `workflows.create({ packageId: '@scope/a', exportName: 'export-name', params })`
  (same owner). Read the result from `metadata.result` (4 KiB cap) with
  `kody.runList({ workflow_id })`.
- **Event.** One package calls `events.dispatch` on a topic in `kody.emits`; the
  other subscribes ([Emitting](./package-subscriptions.md#emitting)).

## Signals to escalate from `execute` to a package

Move behavior into a package when:

- it will run again or other code should reuse it
- it needs a schedule, subscription, app, workflow entrypoint or storage
- it needs tests, files, dependencies, review or history
- a one-off script was already copied, repaired or rerun
- you call a third-party product API with raw auth helpers
  (`createAuthenticatedFetch`) beyond a smoke test. Integrations are auth;
  packages are how agents call the product. Search for a wrapper package, then
  `communitySearch`, then fork or create a thin one.

Do not wrap one clear call to an existing export. Reminders belong in workflows.

## Choose an authoring lane

### Git lane for coding agents

Use when a filesystem and git client are available.

1. `packageGetGitRemote`. New package: `create: true`, `name` (`@owner/leaf` or
   the leaf) and `description` (max 200 characters). Existing: `name` or
   `package_id`. `scope` defaults to write when you have write access.
2. Run the returned `setup_commands` and clone into a temp directory. They set
   git identity from `git_author`; do not invent one.
3. Edit and test
   ([Validate and test before publish](#validate-and-test-before-publish)).
4. Commit and push. When Kody wrote the published commit (codemods),
   `packageGet` returns `kody_commit`: `git fetch kody` then
   `git merge --allow-unrelated-histories <kody_commit.commit>` before pushing.
   Otherwise publish returns `not_fast_forward` with that instruction.
5. `packagePublishExternalPush` runs server-side publish checks and returns
   `dispatched` with a `workflow_id`. Poll `packageRunResult` until terminal
   (`kody package publish` does this). In **Repositories → Builds**, search for
   the workflow ID to follow the live log or inspect a failed stage. Select
   **Executor** to follow console output with `job:read`. For a build that
   starts before publish, search by repository or commit. A run that does not
   publish ends `errored` and frees a retry. Statuses:
   [Packages](../use/packages.md). Protected packages: push a branch and
   `kody package mr open <package> --branch <branch> --title "<title>"` with the
   scoped package name or saved package ID. Too big for the isolate:
   `--build local` or `--build context`
   ([Publish large packages](./publish-large-packages.md)).

Do not call `repoRunChecks` on a pushed tree: `repoOpenSession` refuses
unpublished HEAD.

### Tool-only lane

Use when only MCP is available (for example mobile chat apps).

1. Create with `packageSave` (complete UTF-8 text files) or inspect with
   `packageGet`. Read files with `repoOpenSession` + `repoReadFile` (`path`
   accepts `#L165`, `#L165-L180` or a heading slug) or
   `search({ entity: "package:{id}#{path}" })`.
2. Edit with `repoEditFiles` and `repoCommit`.
3. `repoRunChecks` (manifest, docs, dependencies, bundle, typecheck, lint,
   credentials) must return `ok`, then `repoPublishSession`. Publishing closes
   the session.

For binaries, broad refactors or a local build loop, recommend a coding agent
and confirm before continuing.

## Validate and test before publish

This is the canonical local testing section. App-specific `kody dev` detail
lives in [Package apps](./package-apps.md#local-testing-with-kody-dev).

| Lane                            | Gate before publish                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| Tool-only (MCP session)         | `repoRunChecks` returns `ok`, then `repoPublishSession`. No local mock runtime.       |
| Git lane                        | Local tests, push, `packagePublishExternalPush` (server checks). Not `repoRunChecks`. |
| CLI extras (Node >=22.19 + CLI) | `kody dev`, `.kody/mocks.ts`, `execute --target mock` on top of the lane gate.        |

MCP-only agents stop at `repoRunChecks`, publish, then smoke-test
([Verify your publish](./package-authoring.md#verify-your-publish)).

### Local CLI testing (when the host can run code)

Run from the package directory. `--target prod|mock` decides where server-side
calls go: default `mock` for `kody dev`, `prod` for `execute` and `search`.

| Surface       | Command                                                                                  |
| ------------- | ---------------------------------------------------------------------------------------- |
| Exports       | `kody execute --target mock --invoke ./export --params '…'`, then `--target prod`        |
| Apps          | `kody dev`, `kody dev fetch /path` (`--json` for agents)                                 |
| Schedules     | `kody dev job <name>`: runs the entry once without params; never schedules locally       |
| Webhooks      | `kody dev webhook <name> --body fixture.json`: delivers the webhook envelope             |
| Subscriptions | `kody dev emit <event> --body event.json`: `synthetic: true`; any declared event on mock |
| Check         | `kody dev check`: local bundles, then the publish checks (`packageCheck`)                |

```bash
cd ./my-package
npx @kodycodes/cli@latest dev check
npx @kodycodes/cli@latest execute --target mock --invoke ./scheduled-report
npx @kodycodes/cli@latest dev job heartbeat
npx @kodycodes/cli@latest dev webhook ping --body ./fixtures/ping.json
npx @kodycodes/cli@latest dev emit user.deleted --body ./fixtures/user-deleted.json
```

Use `kody dev check --offline` to skip server publish checks. With
`--build local`, the publish builder may still need the npm registry to install
dependencies, even if you already have `node_modules`.

Mock first (scratch `packageStorage`, fake credentials), then `--target prod`
for real capability calls. `--target prod` does not attach hosted
`packageStorage` or `packageSecrets` to the working tree
([Won't do](https://kody.codes/docs/package-apps#won-t-do-storage-secrets-email-events-and-packages-on-target-prod));
publish for those. `execute` without `--target` talks to the hosted account.
Share previews of unpublished packages are not supported.

### Mock outbound `fetch` with `.kody/mocks.ts`

CLI hosts, `--target mock` only. Export MSW handlers from `.kody/mocks.ts`; the
CLI gateway matches outbound fetches against them (package code still runs in
workerd).

```ts
// .kody/mocks.ts
import { http, HttpResponse } from 'msw'

export const handlers = [
	http.get('https://api.example.com/v1/me', () =>
		HttpResponse.json({ id: 'user_mock', name: 'Mock User' }),
	),
]
```

- Without the file, mock is not offline: ambient fetch passes through to the
  public network (private hosts need `--allow-private-network`); authenticated
  fetch fails closed.
- Unmatched requests fail with `unmocked_request` and a paste-ready stub in
  `fix` / `details.handlerStub`.
- `--passthrough <host,…>` sends those hosts to the real network with mock
  credentials. The
  [gateway forwards headers and bodies](../../packages/cli/src/mock/mock-fetch-gateway.ts)
  minus `x-kody-credential-client`, so keep real secrets out of fixtures.
- The file is ignored on `--target prod` and is not a publish entrypoint, but
  git-tracked `.kody/` files ship in the source snapshot. Gitignore local-only
  mocks.

## Test the scheduled wrapper before enabling its schedule

A schedule should not be its first real execution. A job entry's default export
receives the job's `params` (set with `jobUpdate`) as its first argument, so
structure the package as:

- a shared implementation that takes explicit input
- an optional export that passes representative input
- a scheduled wrapper in `package.json.exports` that reads settings, such as a
  time budget, from `params` so the owner can change them with `jobUpdate`
  without a publish; point the job at it with `"enabled": false`

Then:

1. Unpublished with CLI: `kody dev job <name>` (it passes no params, so give
   settings defaults). Otherwise publish (lane gate above).
2. Call the wrapper from `execute` with a static import and the job's `params`
   (see example below), so the test matches a scheduled run.
3. Optionally call the underlying export with realistic input. Never put
   plaintext credentials in params.
4. Check results and effects; exercise an expected failure when risky.
5. `jobUpdate` with `enabled: true` (and the `params` you tested), then confirm
   the job detail.

```ts
import scheduledReport from 'kody:@scope/daily-report/scheduled-report'

export default async function main() {
	return await scheduledReport({ budgetMinutes: 3 })
}
```

Manifest `enabled` is create-time only. Republishing never flips an existing
job's `enabled` flag or reactivates cron enablements, so fleet publishes
(codemods) cannot stop or restart a job an operator toggled. Use `jobUpdate` /
`enablementEnable` to change it.

Exports that send, write remote records or charge accounts should accept a
`dryRun` input that validates and returns a preview, including intent-critical
mode fields (reply vs new post, send vs draft). Validate live and dry-run input
with the same strict contract
([Runtime input checking](./package-authoring.md#runtime-input-checking)).
`dryRun` is a package contract, not a runtime flag.

Right before any live external mutation, get explicit user confirmation naming
target and scope. A dry run or earlier request is not confirmation. Ask again if
target or scope changes. Keep the schedule disabled while testing is
inconclusive, credentials or approvals are missing, or the user has not
confirmed.

## Rename a package

The git origin `https://kody.codes/@owner/{name}.git` follows
`package.json#name`.

1. Set `name` to `@owner/new-leaf` (and `kody.id` if set). Commit.
2. Push to the current (old-name) origin.
3. `kody package publish <package_id>`. Name lookups return the old name until
   this finishes.
4. `git remote set-url origin https://kody.codes/@owner/new-leaf.git` (only for
   a `kody.codes` origin; `packageGetGitRemote` remotes do not use the name).
5. Update `kody:@owner/old-leaf` imports in dependents and publish each.

`hosted_app_url` uses the new name; the old app URL redirects.

## Delete a package

`packageDelete` is permanent. Call it only when the owner explicitly asked to
delete that package (not because it is unused, failing or over quota).

1. Load it with `packageGet` or `packageList`.
2. Tell the owner delete removes jobs, storage, secrets, tokens, the catalog
   entry and Artifacts repos. Existing forks keep their copies. It cannot be
   undone.
3. Wait for the owner to type the package name.
4. Call `packageDelete` with the name (or `package_id`) and matching
   `confirm_name`; it refuses and names the expected value otherwise.

People delete from `/@username/{package-name}/settings` > **Delete package**.
Hiding (`changes.hidden`) and going private are not deletion.

## Evolve the durable behavior

Inspect the current repo, keep its intent, update tests and docs with the code,
and repeat the disabled-schedule test when the scheduled path changes. Publish
only checked commits; change source, not generated runtime state.
