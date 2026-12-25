# Cursor Cloud Agent notes

Kody runs on Cloudflare Workers: the origin app/MCP worker plus platform,
runtime, jobs, and status workers (TanStack Start UI + OAuth-protected MCP). See
[`local development`](./setup/local-development.md) for the local dev guide;
this document covers Cloud Agent VM gotchas only.

## Node 26

The repo requires Node **>=26**. Root `package.json` declares it in
`devEngines.runtime` with `onFail: "error"` (and the same range in
`engines.node`), so installs and scripts stop on any older Node, including
Node 24. `.nvmrc` pins `26`.

Installs and scripts use pnpm. Root `package.json` pins it in `packageManager`
(`pnpm@12.30.1`), and `devEngines.packageManager` fails older pnpm versions. Any
recent pnpm on `PATH` switches itself to the pinned version.

Cloud Agent VMs may ship Node 22 at `/exec-daemon/node`, which takes precedence
over nvm unless nvm's Node 26 bin directory is prepended to `PATH`. Put Node 26
first, install pnpm, then install the repo:

```bash
source "$NVM_DIR/nvm.sh"
nvm install 26
export PATH="$NVM_DIR/versions/node/$(nvm version 26)/bin:$PATH"
node --version   # expect v26.x
npm install --global pnpm@12.30.1
pnpm --version   # expect 12.30.1
pnpm install --frozen-lockfile
```

The Cursor dashboard install command for this repo must do the same `PATH` and
pnpm steps before `pnpm install --frozen-lockfile`, or the snapshot install
fails. Do not fall back to a plain `pnpm install` and do not commit the lockfile
it rewrites.

## Playwright browsers

Chromium is pre-installed in `~/.cache/ms-playwright`. `playwright install`
**hangs** on this VM kernel (its zip extractor stalls on an `io_uring` write;
`UV_USE_IO_URING=0` does not help). When browsers are missing, run
`pnpm run test:e2e:ensure`, which downloads the `browsers.json` revision and
extracts with native `unzip` (`tools/install-playwright-browsers-unzip.ts`).
Snapshot installs should run it after `pnpm install`. `control-kody doctor`
checks both `chromium-<rev>` and `chromium_headless_shell-<rev>`
`INSTALLATION_COMPLETE` markers and prints manual unzip steps on failure.

## Nx remote cache

Validate and `test:push` write Nx task artifacts. Those stay local unless the
self-hosted cache is configured. To populate GitHub Actions hits, set both on
the Cloud **environment** (not a one-off `export`). Use the write token
(`NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN`). Same-repo Actions validate uses
that token too; only fork `pull_request` jobs use the read token:

```bash
export NX_SELF_HOSTED_REMOTE_CACHE_SERVER=https://nx-cache.kody.codes
export NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN="$NX_CACHE_WRITE_TOKEN"
```

Use `CI=1` on cached test commands (the repo scripts already do; typecheck and
build hashes ignore `CI`). Leave the variables unset to run without remote
cache. Those scripts run through `tools/run-nx.ts` so a rejected remote-cache
token or a mid-run `/v1/cache` transport flake cannot fail `test:push` or
validate after the tasks already succeeded. A token the probe cannot read is
unset before Nx starts. Each cached script ends with an `Nx remote cache ...`
line that says whether the token reads and writes next to the hit count;
`READ-ONLY` means the environment holds the read token and nothing is uploaded
for CI. See [`packages/nx-cache/readme.md`](../../packages/nx-cache/readme.md).

## Git hooks

Cursor sets `core.hooksPath` to `~/.cursor/agent-hooks/`.
`pnpm run hooks:ensure` (run by `prepare`, and in environment `start`) composes
that dispatcher with Husky via `.cursor-original-hooks-path`. Hook processes,
`tools/run-nx.ts` and `tools/run-tsc.ts` raise the heap to 8 GB unless
`NODE_OPTIONS` sets one (#4114, #4531).

- Pre-commit: lint-staged, `install:check`, `migrations:check` (no typecheck).
- Pre-push: typecheck, Knip and related node and workers tests for changed paths
  (falls back to full `pnpm run test:push` for global inputs); docs-only pushes
  skip them. Skills changes still run `tools/check-skills-lock.ts`. Details:
  [checks](./setup/checks.md).
- Playwright is not in the push hook; run `pnpm run test:e2e:run` or
  `pnpm run validate`. `wrangler-env.ts` defaults `X_LOCAL_EXPLORER=false` on
  `dev` because the local explorer causes a reload loop on these VMs.

## Dependency install

A snapshot built before a lockfile bump keeps old `node_modules`;
`pnpm run install:check` and `control-kody doctor` fail with
`run pnpm install --frozen-lockfile`. Do not treat a cached typecheck as proof
the install matches. `pnpm run deps:check` rejects lockfile peer drift. A boot
may already show `pnpm-lock.yaml` modified (often a `workers-types` bump): leave
it unstaged or `git restore pnpm-lock.yaml` unless you changed dependencies.

## Git worktrees

A worktree lets one VM work on several branches without a second `pnpm install`.
Do not symlink the whole `node_modules` directory into the worktree.
`node_modules/@kody/*` and `node_modules/@kody-internal/shared` are relative
links to `../../packages/*`. Through a whole-directory symlink they resolve to
the main checkout's `packages/`, so typecheck and tests read the main checkout's
branch instead of the worktree's (#3404). The same whole-directory symlink also
makes TypeScript see `csstype` through two paths, so a pre-push typecheck in the
**main** checkout can fail with thousands of TS2883 errors on untouched style
helpers (#4446).

From the main checkout, link every entry except those workspace scopes, which
are copied as links so they point at the worktree's own `packages/`. The repo
root is often not writable, so put worktrees under `~`:

```sh
main="$(git rev-parse --show-toplevel)"
git worktree add ~/wt/my-branch -b cursor/my-branch origin/main
cd ~/wt/my-branch
mkdir node_modules
for entry in "$main"/node_modules/* "$main"/node_modules/.bin \
  "$main"/node_modules/.pnpm-lock.yaml; do
  if [ -d "$entry" ] &&
    find "$entry" -maxdepth 1 -type l -lname '../../packages/*' | grep -q .; then
    cp -PR "$entry" node_modules/
  else
    ln -s "$entry" "node_modules/$(basename "$entry")"
  fi
done
ln -s "$main/packages/worker/node_modules" packages/worker/node_modules
```

`realpath node_modules/@kody-internal/shared` should print the worktree path.
Tool caches (`node_modules/.vite`, `.mf`, `.tmp`) stay per worktree. The
worktree's `node_modules` holds only links, copied scope links, and those
caches. After `pnpm install --frozen-lockfile` in the main checkout adds or
removes a package, run `rm -rf node_modules` in the worktree and redo the loop.
A worktree whose `pnpm-lock.yaml` differs from the main checkout's needs its own
`pnpm install --frozen-lockfile`.

Git hooks are shared. The Cursor dispatcher's `.cursor-original-hooks-path`
names one Husky directory for every checkout, so `git push` from the worktree
runs the main checkout's `.husky` scripts with the worktree as the working
directory (`test:push` tests the worktree). `pnpm run hooks:ensure`,
`pnpm install --frozen-lockfile`, and `pnpm install` (through `prepare`) rewrite
that file to the checkout they run in. After running one of them in a worktree,
run `pnpm run hooks:ensure` in the main checkout before
`git worktree remove ~/wt/my-branch`, or the main checkout's commits and pushes
lose their Husky hooks.

## GitHub CLI

Cloud Agent `gh` can read issues, PRs, and checks (`gh issue view`,
`gh pr view`, `gh pr checks`). It cannot write GitHub issues or PR review-thread
replies (`403` / GraphQL `Resource not accessible by integration`). That
includes `gh issue comment`, `gh issue close`, `gh issue edit --add-label`, and
review-thread replies.

Write those with `kody:@kentcdodds/github/request` (kody-bot) or Cursor
`ManagePullRequest` `post_comment` / `in_reply_to`. See
[ship-pr](../../.agents/skills/ship-pr/SKILL.md).

`ManagePullRequest` `create_pr` always opens the PR from the run's designated
`cursor/…` branch, even when another ref points at the same commit, and GitHub
cannot change a PR's head later. When a task names a different head branch (for
example a `cleanup/docs-freshness-YYYY-MM-DD` footer), push that branch and
create the PR once with `kody:@kentcdodds/github/request`
`POST /repos/kody-hq/kody/pulls` and that `head`. Do not use `create_pr` for it.

## GitHub token expiry mid-run

The `x-access-token` baked into `~/.gitconfig` and `~/.config/gh/hosts.yml` at
VM boot can stop working after tens of minutes (`git push` / `gh` report `401` /
`Invalid username or token`). The metadata socket has no token endpoint. The
environment rewrites those files on its own; there is no supported way to mint a
replacement from this repo.

When `git push` or `gh` fails with bad credentials:

1. Confirm it: `gh auth status` and `git ls-remote origin HEAD`.
2. Check whether the environment has rewritten the files (`stat ~/.gitconfig`
   `~/.config/gh/hosts.yml`). If mtimes are still boot-time, wait and retry
   those two commands. Observed rewrite delay has been on the order of 30–40
   minutes; do not treat that as a contract.
3. Once `gh auth status` is valid again, retry `git push`. Cursor
   `ManagePullRequest` does not replace `git push`.
4. Do **not** invent a Contents API / Git Data API / throwaway-repo transfer as
   kody-bot. That path ships the wrong author and skips the standard AI
   reviewer. If the token is still dead at the end of the run, park the PR and
   say so.

Kody `@kentcdodds/github/request` (kody-bot) can still comment, close, label,
and read when the Cloud Agent git token is stale. Use it for GitHub API writes
that ship-pr already routes through kody-bot — not for pushing the branch.

## Validate on a 4-core VM

Running every validate leg at once on 4 cores and 16 GB crashes legs that pass
alone (#3147, #4987). `tools/run-validate.ts` runs one suite and one build leg
at a time on machines with at most 8 cores or under 48 GiB RAM. No checks are
dropped.

## Focused Vitest runs

Run one file from the repo root. Pass `--project 'node-unit*'` for
`*.node.test.ts` or `--project 'workers-unit*'` for `*.workers.test.ts`, plus a
repo-relative path:

```sh
pnpm exec vitest run --project 'node-unit*' packages/worker/universal/compute-overage.node.test.ts
pnpm exec vitest run --project 'workers-unit*' packages/worker/src/billing/credit-wallet.workers.test.ts
```

A command started in `packages/worker` exits with
`Projects definition references a non-existing file or a directory` and a path
ending in `vitest.node.config.ts` under that package. The configs live at the
repo root, and the Nx targets run from there. Filename suffixes, `mcp-e2e`, and
the full error are in [Running one file](./test-runners.md#running-one-file).

## Quick commands

| Task               | Command                                                                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install deps       | `pnpm install --frozen-lockfile` after pulling a lockfile bump; `pnpm run install:check` / `control-kody doctor` say so when `node_modules` lags                             |
| Start or reuse dev | `pnpm run dev:ensure` (prints the resolved URL)                                                                                                                              |
| Migrate local D1   | `pnpm run migrate:local`                                                                                                                                                     |
| Seed test login    | `node tools/seed-test-data.ts --local` (see seeding note below)                                                                                                              |
| Full validate gate | `pnpm run validate` (CI runs the same checks as parallel jobs)                                                                                                               |
| One Vitest file    | Repo root: `pnpm exec vitest run --project 'node-unit*'` or `--project 'workers-unit*'` plus a repo-relative path ([Focused Vitest runs](#focused-vitest-runs))              |
| Manual PR preview  | `pnpm run preview:manual-test` (see preview-manual-testing.md)                                                                                                               |
| App verification   | `pnpm run control-kody -- doctor` then `login` / `request` (`--dump` / `--contains` for HTML) / `map --check` / `preview` / `health` (see [control-kody](./control-kody.md)) |

## Dev server

- `pnpm run dev:ensure` is the agent entry point: it reuses a healthy origin on
  3742 to 3751 or starts `pnpm run dev`, waits for `/health`, prints
  `App running at http://localhost:<port>` and the `.tmp/dev-server.log` path,
  copies `.env` if missing, and exits fast with a hint on
  `Invalid environment variables` or missing binding errors (bindings come from
  `wrangler.jsonc`, not `.env`).
- `pnpm run dev` runs the Cloudflare API mock, then Vite with platform and
  runtime as auxiliary workers plus jobs and highlight. Use tmux for long
  interactive runs.
- `curl http://localhost:<port>/health` returns `{"ok":true,"commitSha":...}`.
  `/__platform/health` and `/__runtime/health` 404 on the origin port. After
  `pnpm install --frozen-lockfile` under a running server, `/health` can hang;
  stop that PID before `pnpm run test:e2e:run`.
- UI evidence uses the real origin (`control-kody browse --screenshot`), never a
  `renderToString` dump or a `file://` fixture; use a PR preview only when
  [local cannot](#local-limitations).

## Environment file

Copy `packages/worker/.env.example` to `packages/worker/.env` if missing.
`dev:ensure` and `migrate:local` do this copy themselves. `COOKIE_SECRET` and
`SECRET_STORE_KEY` are required for local dev. The file does not create D1, KV,
or Durable Object bindings. Turnstile keys are not required for local boot:
generated local wrangler keeps `SENTRY_ENVIRONMENT=production` from the
production env block but sets `WRANGLER_IS_LOCAL_DEV=true`, and `validateEnv`
skips the production Turnstile boot gate for that flag (#3939). Real production
still refuses to boot without both keys. To exercise the widget locally, the
commented Cloudflare always-pass test values in `.env.example` are enough.

## Local Kody execute (CLI)

Prefer `npx @kodycodes/cli execute` over hosted MCP `execute` for one-off
modules and smoke tests, including static `kody:@...` imports. The workspace CLI
builds `dist/bin.js` during `pnpm install`; use `npx @kodycodes/cli@latest` for
the published build against production. Credentials: `cliCredentialBootstrap` or
`kody login`; Cloud Agents without login may put a scoped `KODY_API_TOKEN` in
environment secrets (never the prompt). Mint with `tokenCreate` only as a last
resort. See [local CLI execute](../guides/local-execute.md),
[prefer-local-cli-execute](../../.agents/skills/prefer-local-cli-execute/SKILL.md),
[Open API](../guides/open-api.md).

### CLI against local dev

Local dev has no separate API worker, so on `http://localhost:<port>` the origin
itself answers `/v1/*` and `/openapi.json` (only when
`WRANGLER_IS_LOCAL_DEV=true` and the host is loopback). It also registers the
CLI OAuth client in `OAUTH_KV`, since plain-HTTP origins cannot fetch the CLI's
Client ID Metadata Document. So `kody login` (or `--device`), `kody context`,
and `kody daemon` work against local dev:

```bash
kody login --device --mcp-url http://localhost:3742/mcp --api-url http://localhost:3742
KODY_ECP_TRUST_TEST_ROOT=1 kody daemon --mcp-url http://localhost:3742/mcp
```

Approve the device code at `/device` (pick the org when the account has more
than one). The daemon needs `KODY_ECP_TRUST_TEST_ROOT=1` because local and
preview server keys are signed by the committed test root.

### CLI against a PR preview

A preview deploys the Open API edge as its own worker,
`https://kody-pr-<n>-api.kody-a99.workers.dev`, next to the app origin
`https://kody-pr-<n>.kody-a99.workers.dev`. The CLI (`auth bootstrap`,
`execute`, `api`) needs that `-api` host. The app origin answers `/v1/*` with an
HTML 404, so `auth bootstrap` against it fails with
`Bootstrap redeem failed (HTTP 404)`. That 404 comes before redemption, so the
code is still unused; retry it against the API host instead of minting a new
one. `pnpm run control-kody -- preview --pr <n>` prints the host as `API:` plus
an `export KODY_API_URL=…` line (`snapshot.apiUrl` with `--json`). Mint the
bootstrap code on the same preview with `control-kody api` (seed login, no
browser device approval), then pass the host with `--api-url` or the exported
`KODY_API_URL`:

```bash
pnpm run control-kody -- api --origin https://kody-pr-<n>.kody-a99.workers.dev \
  --operation cliCredentialBootstrap --json
export KODY_API_URL=https://kody-pr-<n>-api.kody-a99.workers.dev
npx @kodycodes/cli auth bootstrap --code 'kody_bc_…' --lifetime short
```

`control-kody execute --origin <preview>` is different: it calls the preview's
`/mcp` (OAuth through the seed login) and never touches the API host.

### Changing the CLI

`@kodycodes/cli` lives in `packages/cli`. `pnpm run cli:validate` typechecks,
tests, and builds it. `kody api` resolves routes from the API's live
`/openapi.json` (cached on disk by ETag), so API route changes do not need a CLI
release.

Merges publish the CLI or dev-runtime only for a `feat(cli)` /
`feat(dev-runtime)` commit or a `Client-Release` trailer; fixes ride along with
the next release ([CLI releases](#cli-releases)).

Keep the merge commit (do not squash away the subtree history). Origin-side
contracts:
[CLI local credential runtime](./contracts/cli-local-credential-runtime.md) and
[CLI streaming gateway-fetch](./contracts/cli-streaming-gateway-fetch.md).

### CLI releases

The [CLI publish workflow](../../.github/workflows/publish-cli.yml)
([`tools/publish-cli.ts`](../../tools/publish-cli.ts) /
[`tools/cli-release-plan.ts`](../../tools/cli-release-plan.ts)) checks the
unreleased commits on `main`:

- **Feature commits:** `feat(cli): ...` or `feat(dev-runtime): ...` in a commit
  subject or squash body, paired with a change to that client's shipped code,
  release that client. Scope lists such as `feat(cli,dev-runtime): ...` work
  too.
- **Urgent fixes:** add a `Client-Release: cli` or `Client-Release: dev-runtime`
  commit trailer (comma lists work here too). A trailer does not require a
  change in the client's package, but unchanged package contents still skip
  release.
- **No release on their own:** backend, generated-route, CI, docs, and test
  changes.

[`clientReleaseIntents`](../../tools/client-release-intent.ts) checks paths in
the client package, not its transitive bundle inputs.

[`planNpmRelease`](../../tools/cli-release-plan.ts) takes the largest bump:
major for a breaking scoped feature, minor for an ordinary scoped feature, or
patch for a release trailer. The [publisher](../../tools/publish-cli.ts) uses
each package's npm `latest` version and `gitHead` as its base when available.
The workflow creates `cli-vX.Y.Z` Git tags, which are the fallback if npm has no
CLI release. The package version in git stays `0.0.0-semantically-released`.

The two packages version independently. A planned CLI release also plans at
least a patch for dev-runtime, even without its own release intent, so
`kody dev` gets compatible local runtime changes through the `cli-v1` tag. A
package with unchanged packed contents is skipped. The workflow publishes
planned versions to `next` in parallel, waits for their tarballs to resolve,
then promotes the runtime before the CLI. npm updates those tags separately. If
a job fails, rerun it at the same commit: versions already published from that
commit and tags already moved are skipped. A newer commit that plans a version
already published by an ancestor bumps from that package's highest published
version instead of reusing old artifacts. If npm assigns `latest` on the
first-ever publish of a new package, the workflow cannot prevent that registry
behavior; the two release packages already exist.

Both packages need npm trusted publishing with **Allow npm dist-tag** enabled
for this workflow. The workflow does not read an npm token. To print the planned
commands for a publishable commit without writing to npm, run
`node tools/publish-cli.ts --dry-run`.

## Seeding a test account

After `pnpm run migrate:local`, seed the local fixture logins per
[`seeding`](./setup/seeding.md): `kody@example.com` / `ilikecode` (seeded with
the `admin` role) and `jane@example.com` / `ilikecode` (regular account). These
credentials are local test fixtures only. The seed script resolves the worker
Wrangler config automatically (same default as `wrangler-env.ts`), so
`node tools/seed-test-data.ts --local` works without extra flags. Migrate and
seed write D1 under `.wrangler/state`, the directory Vite persists.

## Local limitations

- Vectorize bindings are not emulated locally; capability search uses the
  offline ranker when `WRANGLER_IS_LOCAL_DEV` is set (normal for
  `pnpm run dev`).
- `/mcp` returns **401** without OAuth; use browser login or MCP E2E tests for
  authenticated MCP checks.
- Package repo storage uses Cloudflare Artifacts. The native `ARTIFACTS` binding
  is always-remote, so local `vite serve` strips it from the generated origin
  config (and from the platform sibling) the same way the origin test env never
  binds it. With no binding, `packageSave`, publish, and `packageGetGitRemote`
  fall through to the mock Artifacts REST client that `cli.ts` starts for local
  dev (same path MCP E2E uses). Local Artifacts REST refuses
  `https://api.cloudflare.com` so `dev:vite` / `SKIP_CLOUDFLARE_MOCK=1` with
  live tokens cannot write the production namespace — run `pnpm run dev` (or set
  `CLOUDFLARE_API_BASE_URL` to a mock). Prefer local verification:
  `pnpm run migrate:local && node tools/seed-test-data.ts --local`, then
  `control-kody dev` / `execute` (admin seed `kody@example.com` for admin-owned
  automation). Mock repo remotes are real git: `cli.ts` serves them from bare
  repos under `.wrangler/state/mock-artifacts-git`
  (`tools/mock-artifacts-git-server.ts`), so plain repos (`repoCreate`, push
  through `repoGetGitRemote`, then `repoOpenSession`) and saved packages
  (`packageSave`, publish, then `repoOpenSession` with a package target)
  exercise RepoSession locally. Only MCP E2E, which starts no git server, keeps
  the mock source-snapshot lane. Production and preview keep the real binding;
  use a PR preview only when you need that remote Artifacts namespace.
