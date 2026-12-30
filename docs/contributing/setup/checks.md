# Checks

Husky hooks, `pnpm run validate`, and the test commands that gate commits and
pushes. See the [setup index](./index.md) for the other setup pages.

- `git commit` runs lint-staged: `oxlint --fix` on staged JavaScript/TypeScript,
  then `oxfmt` on staged code, JSON, Markdown, CSS and YAML (including
  workflows). For non-docs changes, `node tools/git-hook-checks.ts pre-commit`
  then runs `pnpm run install:check` and `pnpm run migrations:check`. It does
  not typecheck. An unreadable staged diff runs both checks. Docs-only means
  every path is under `docs/`, ends in `.md`, `.mdx` or `.mdc`, or is a LICENSE
  / LICENCE / COPYING / NOTICE text file. Source renames to markdown still count
  as code.
- `git push` checks the complete range since the remote tip. For a new branch it
  uses the merge base with `origin/HEAD`, `origin/main` or `main`. It leaves
  changes identical to main out of test selection. If Git can't read the range,
  fetch the remote branch and main, then retry. Deleting a branch runs nothing.
- Non-docs pushes run lint, formatting, typechecks, Knip and **targeted tests**.
  Skill edits still check `skills-lock.json`. Decision numbers and soft-delete
  reads get their own checks when relevant. Shared files like `package.json`,
  lockfiles, migrations and workflows select explicit tests in
  [the selector](../../../tools/targeted-tests.ts). An asset without a related
  test never triggers every suite.
- The selector follows local imports, re-exports and literal dynamic imports,
  including references to deleted files. It can use a previously downloaded
  module map from this branch's history. For diagnostics,
  `KODY_PRE_PUSH_TEST_SELECTION=observed` also looks up maps on GitHub and
  `KODY_PRE_PUSH_TEST_SELECTION=related` uses Vitest's dependency traversal. The
  hook ranks tests by import distance, then directory. It selects up to 32 Node
  and 12 Workers files, always including edited tests even over the limit. CLI
  and desktop changes select matching native test files, with a smoke test when
  none match.
- [Ship](../fast-deploys.md#check-a-change-before-commit) records the unit files
  that passed in this worktree. A push of the same clean tree on the same base
  and Node runtime runs the remaining selection. The record stays in the
  worktree's Git directory. A retry clears it before testing. A successful
  related run can cover the same tree and inputs on a push retry. Knip and full
  local unit results have separate entries in `.tmp/git-hook-provenance.json`. A
  targeted pass cannot populate the full-suite cache.
- A focused check can miss a dependency loaded by a computed path or filesystem
  read. Cover that behavior directly before commit. When
  [Nightly Validate is enabled](../fast-deploys.md#temporary-build-only-mode),
  it runs the complete matrix on main at 09:23 UTC each day. You can also start
  it manually while enabled.
- `test:push` retains serial full Node/Workers suites and ADR 0011 Workers
  isolation. CI uses two Node and two Workers shards, keyed separately in Nx by
  `NODE_TEST_SHARD` and `WORKERS_TEST_SHARD`; local suites remain unsharded when
  these variables are unset. Each Workers shard caps concurrency at three on its
  runner. Workers keeps a 40s test/hook timeout and Node keeps 20s. Nightly
  reports slow Node shards at 700s and 840s. The GitHub job times out after 15
  minutes. Workers reports slow shards at 620s and gets one retry on a fresh
  runner after a 780s attempt timeout. `KODY_VALIDATE_LOAD=1` only lowers
  Workers concurrency during local validate; it is not hashed by Nx because it
  changes neither assertions nor budgets. Keep `pnpm run hooks:ensure` wired
  through the Cloud Agent dispatcher (see
  [cloud-agents.md](../cloud-agents.md#git-hooks)).
- Run affected Playwright specs before committing browser changes. The push hook
  leaves browser coverage to the developer and GitHub's targeted checks.
- `pnpm run validate` is available for a deliberate full local diagnostic.
  `prevalidate` runs `install:check`, then builds the worker-bundler and
  guide-catalog modules, so a snapshot whose `node_modules` lags
  `pnpm-lock.yaml` fails with `run pnpm install --frozen-lockfile` instead of
  type/bundle errors, and validate sees current generated catalog sources. The
  check list lives in `tools/validate-gate.ts` and `tools/run-validate.ts` runs
  it. Sibling checks are not aborted on the first failure. Suite legs
  (typecheck, node unit, workers unit, Playwright, MCP) are sized like a
  dedicated CI job. On a machine with at most 8 cores, or with less than 48 GiB
  of RAM, the gate runs one suite leg and one build leg (worker dry-runs, knip)
  at a time. Starting all of them together exhausts a 4-core 16GB VM (#3147).
  Larger machines run independent checks together. The MCP and production
  startup builds share Vite's project lock, so they run one at a time on every
  machine. They share the suite slot on smaller machines.
  `worker-startup-time:check` reuses the checked production bundle after the
  other checks finish, keeping CPU measurements free of build contention (#2475,
  #2759). The unit-test and Playwright legs set `CI=1` so timeouts, worker
  limits, and Nx cache hashes match GitHub Actions.
- GitHub requires one `✅ Validate` verdict. During
  [build-only mode](../fast-deploys.md#temporary-build-only-mode), same-repo PRs
  and main pushes skip routine GitHub tests. Keep running focused local checks.
  Under the normal policy, for a PR, merge queue entry or main push without
  reusable evidence, GitHub runs static checks, targeted tests and the release
  build. The tested tree must match the built tree. Platform changes get Windows
  and macOS checks where applicable. Deployment changes in a same-repo PR still
  require an isolated rehearsal. A missing result or failed job blocks the gate.
- A trusted [signed Ship result](../fast-deploys.md) can replace the targeted
  test job on an eligible PR. Main can reuse a passing release only when the
  tree, base and CI inputs match. A miss triggers targeted checks.
- Nightly Validate includes four
  [balanced browser shards](../end-to-end-testing.md),
  [UI verify](../ui-verify.md), full CLI, desktop, runtime and unit coverage,
  Windows Arm and Apple Silicon. The nightly Mac job also runs the sandbox and
  local build files because the full Linux CLI suite skips their macOS cases.
  Linux jobs default to `ubuntu-24.04`. The lookup, report and verdict stay on
  GitHub.
- Agents can [prepare checks](../fast-deploys.md) with
  `pnpm run ci:prepare:kody`. Kody brokers short-lived cache access. Leave local
  reads off and keep the shared key out of the agent environment.
- Direct clients such as same-repo Validate set
  `NX_SELF_HOSTED_REMOTE_CACHE_SERVER` and the write token so Nx uploads task
  artifacts to `https://nx-cache.kody.codes`. Fork `pull_request` validate uses
  the read token and can only GET (see
  [decision 0019](../decisions/0019-self-hosted-nx-remote-cache.md),
  [decision 0038](../decisions/0038-no-nx-cloud-read-write-cache-tokens.md),
  [decision 0040](../decisions/0040-same-repo-writers-may-put-nx-cache.md), and
  [`packages/nx-cache/readme.md`](../../../packages/nx-cache/readme.md)). Those
  cached scripts run through `tools/run-nx.ts` so a rejected remote-cache token
  or a mid-run transport flake cannot fail validate after the tasks already
  succeeded. A token the probe cannot read is unset before Nx starts.
- `pnpm run install:check` (`tools/check-installed-lockfile.ts`, also
  `control-kody doctor`'s `deps` check) fails when the lockfile pnpm last
  installed (`node_modules/.pnpm/lock.yaml`) differs from `pnpm-lock.yaml` in
  its importers, packages, overrides, catalogs, or patched dependencies. pnpm
  applies `patches/*.patch` itself through `patchedDependencies`, so a changed
  patch shows up there too. Run `pnpm install` after changing branches.
- `pnpm run docs:check` (`tools/run-check-group.ts docs`) runs temporal
  language, decision-record numbers, markdown file refs, no hosted-execute
  fallback, and mermaid syntax. It continues after a failure and lists each
  failed member by name. File refs fail when markdown cites a repo file that is
  not in the tree. Inline code paths under `packages/`, `docs/`, `tools/`,
  `e2e/`, `.agents/`, or `.github/` are checked when their parent directory
  exists, and relative links are checked always. Generated Wrangler configs
  (`wrangler-*.generated.json` and anything under `.wrangler/`) and local `.env`
  files are ignored. A path the same line names as absent is ignored. Example
  trees whose parent directory is not in the repo are ignored.
- `pnpm run deps:check` (`tools/run-check-group.ts deps`) runs dependency
  overrides, skills-lock, the package-manager floor, and dependency patches.
  Overrides fail when a `pnpm-workspace.yaml` override is not documented in
  [dependency overrides](../dependency-overrides.md), when that doc keeps a
  section for a removed override, or when `pnpm-workspace.yaml` repeats a key.
  Skills-lock (`tools/check-skills-lock.ts`) fails when `skills-lock.json`
  drifts from the committed skill folders it records. The package-manager floor
  (`tools/check-package-manager-floor.ts`) fails when root `package.json` lacks
  `devEngines.runtime` (node, `onFail: "error"`) or `devEngines.packageManager`
  (pnpm, `onFail: "error"`), when `engines.node` differs from the runtime range,
  when the running Node, `.nvmrc`, or any `actions/setup-node` `node-version`
  under `.github` falls outside the runtime range, when the `packageManager` pin
  falls outside the pnpm range, or when `pnpm-lock.yaml` pins a different pnpm.
  Dependency patches (`tools/check-dependency-patches.ts`) fail when a
  `patches/*.patch` file is missing from `patchedDependencies` in
  `pnpm-workspace.yaml`, or still uses patch-package `a/node_modules/...` paths;
  pnpm skips both without a warning. `ship-pr` must stay a repo-owned local
  skill (so `skills update` does not reinstall it from kentcdodds/kcd-skills)
  and its `computedHash` must match the folder hash. Edit the skill and refresh
  `computedHash`, or the check fails. `install:check` stays on the git hooks /
  `prevalidate` path and is not part of this group.
- `pnpm run soft-delete-read-filter:check`, `pnpm run raw-role-comparison:check`
  (no org role comparisons outside `src/authorization/` and `src/orgs/`; ADR
  0062), and `pnpm run error-agent-prompt:check` run in local `validate` and the
  CI static job (they are not part of the docs or deps groups).
- `pnpm run deploy-guardrails:check` protects reviewed Durable Object migration
  history and bindings in both Wrangler configs, requires exact allowlisting for
  class deletion, and rejects destructive Cloudflare CLI operations in
  automatically triggered GitHub Actions jobs.
- `pnpm run workflows:check` (`tools/check-workflow-refs.ts`) parses workflow
  YAML, resolves shared steps and conditions in each job, and rejects
  `steps.<id>.outputs` and `needs.<id>` references in `.github/workflows/*.yml`
  that do not name an existing step or job id. GitHub resolves those
  misspellings to empty strings instead of failing the run, so a typo in
  `deploy.yml` would otherwise first appear on a production deploy. It also
  requires `EXPECTED_DEPLOY_WORKFLOW_CONTRACT` in `deploy.yml` to match
  `DEPLOY_WORKFLOW_CONTRACT_VERSION` in `tools/ci/deploy-workflow-contract.ts`
  (bump both when tip-of-main deploy.yml gains a checkout-coupled requirement).
  It also requires a `server.json` version bump when registry metadata changes:
  the MCP Registry cannot republish a version. It also rejects a `description`
  longer than 100 characters (`ServerDetail.description.maxLength` in the MCP
  server.json schema) so a copy edit fails `validate` instead of the publish
  job. CI passes the PR base SHA or the pre-push `github.event.before` as
  `MCP_REGISTRY_VALIDATION_BASE` so a multi-commit main push that already bumped
  the version is one change.
- `pnpm run validate:fix` runs `lint:fix` then `format` (formatting last, as in
  the pre-commit hook) and is the explicit opt-in for mutating auto-fixes. It is
  never required to pass `validate`.
- `pnpm run format` applies formatting updates on its own.
- `pnpm run test:push` runs the full `test:node` and `test:workers` suites. It
  is an explicit command. Husky never invokes it.
- `pnpm run test:e2e:run` ensures Playwright Chromium is installed before the
  suite starts, so `pnpm run validate` self-heals on a fresh machine.
- Use `pnpm run test:e2e:ensure` when you want to prefetch Playwright browsers
  ahead of time instead of waiting for the first E2E run. On Cloud Agent Linux
  it uses native `unzip` because `playwright install` hangs on that kernel.
  Other machines still run `playwright install` (`--with-deps` is local-only).
  CI caches `~/.cache/ms-playwright` and runs `test:e2e:ensure`, so a
  lockfile-matching cache hit skips the download and never runs `apt-get`
  (`apt-get update` can exhaust the job timeout).
- `pnpm run test:e2e:run` runs the Playwright suite through Nx and depends on an
  uncached `worker:prepare-e2e-env` target for `.env` bootstrap plus an uncached
  `worker:prepare-playwright` target that checks the local Chromium install.
- `pnpm run test:mcp` runs MCP server E2E tests and also depends on the uncached
  `worker:prepare-e2e-env` target, which writes `packages/worker/.env` from
  `.env.example` when needed and backfills `COOKIE_SECRET` before the test run.
