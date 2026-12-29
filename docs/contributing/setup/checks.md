# Checks

Husky hooks, `pnpm run validate`, and the test commands that gate commits and
pushes. See the [setup index](./index.md) for the other setup pages.

## Local checks

Run the smallest set that exercises the change, including regression tests and
any required UI or manual checks. Keep hooks enabled. Let CI run the full suite.
Run the root `pnpm run validate` locally only on explicit request or when
diagnosing a failure that needs the full suite. Report what remains unverified
if CI is unavailable.

Use separate worktrees for concurrent runs. Choose an unused `PLAYWRIGHT_PORT`
per browser server. Playwright uses it to select D1 state. Leave
`PLAYWRIGHT_BASE_URL` unset unless deliberately testing your own server. The E2E
server keeps its Cloudflare registry alongside that port's state. If you set
`CLOUDFLARE_DEV_REGISTRY_PATH` yourself or start Cloudflare processes outside
that server, use an absolute directory unique to the run. Share it only between
processes that need to discover each other.

Keep reports and logs in the worktree. Clean up only your own processes and
temporary files after they stop. Never clear shared state to fix a collision.

## Git hooks and full validation

- `git commit` runs lint-staged: `oxlint --fix` on staged JavaScript/TypeScript,
  then `oxfmt` on staged code, JSON, Markdown, CSS and YAML (including
  workflows). For non-docs changes, `node tools/git-hook-checks.ts pre-commit`
  then runs `pnpm run install:check` and `pnpm run migrations:check`. It does
  not typecheck. An unreadable staged diff runs both checks. Docs-only means
  every path is under `docs/`, ends in `.md`, `.mdx` or `.mdc`, or is a LICENSE
  / LICENCE / COPYING / NOTICE text file. Source renames to markdown still count
  as code.
- `git push` runs `node tools/git-hook-checks.ts pre-push`. Non-docs pushes run
  CI's `pnpm run lint` and `pnpm run format:check` (a few seconds each, and they
  parse every file without the Nx cache), `pnpm run typecheck`, `pnpm run knip`,
  then related unit tests separately for `node-unit` and `workers-unit`, with
  `CI=1`. Related inputs are the pushed, non-deleted JavaScript/TypeScript
  source and test paths changed since the remote tip (all updated refs, not just
  the last commit); a new branch diffs from its merge base with `origin/HEAD`,
  `origin/main`, or `main`. The hook prints that base and the paths. Related
  tests are the tests that loaded one of those paths in a recent Validate test
  module map (`tools/vitest-related-observed.ts`) whose tree is in this branch's
  history. If the ten most recent runs on GitHub have no match, the hook also
  checks previously downloaded maps. It requires a complete set of shards for
  that project from a single tree in the same history. Without a compatible map
  (or with `KODY_PRE_PUSH_TEST_SELECTION=related`) the hook uses
  `vitest related`. A shared module such as a run log or a search tool
  definition relates to most of a project, so each project is capped (40
  `workers-unit` and 150 `node-unit` test files): the hook runs the tests
  closest to the pushed paths (pushed tests, then tests named after a pushed
  module, then by directory distance), prints which test files ran and which
  were skipped, and leaves the skipped ones to CI's full suites. Pushes touching
  `packages/worker/src` or `packages/jobs-worker/src` scripts also run CI
  Static's `node tools/soft-delete-read-filter.ts` (under a second). Projects
  with no related tests pass. CI and `pnpm run validate` remain the full gates;
  local `test:node` runs once and validate uses CI shards when a shared cache is
  set or `KODY_CI_SHARDS=1`.
- Global pushed paths fall back to full `pnpm run test:push`: any package.json,
  pnpm-lock.yaml, pnpm-workspace.yaml, vitest*.ts, vite.config.ts, tsconfig*,
  nx.json, project.json, wrangler*.jsonc, migrations directory, `patches/**`, or
  `tools/vitest-global-setup*`. Without a map, a pushed
  `packages/worker/src/test-support/**` path relates to the whole project (still
  capped). Deleted globals also force full tests. The hook logs why it chose the
  full suite (which global paths, or which fallback below). Unreadable pushed
  paths, or changes without usable related sources (such as assets), fall back
  to full tests. Deleted-only source changes have no related inputs but still
  typecheck. Pushed paths whose content matches `origin/main` (else `main`) came
  from merging main, so they are left to main's CI: they neither force full
  tests nor feed related selection, and a merge-only push skips unit tests.
  Runtime filesystem reads, generated/virtual modules and computed dynamic
  imports can escape dependency selection: related tests are fast feedback, not
  proof equivalent to the complete CI gate.
- Knip and full `test:push` retain independent tree-SHA provenance skips from
  `pnpm run validate` or successful full pre-push checks, stored in
  `.tmp/git-hook-provenance.json`. Related tests **never** record full
  `test:push` provenance. Typecheck still runs on non-docs pushes, even when
  provenance skips Knip/tests. The tested worktree must remain unchanged and
  match a pushed tree before provenance is recorded.
- Docs-only pushes skip typecheck, Knip and tests. Skills markdown and
  `skills-lock.json` additionally run `node tools/check-skills-lock.ts`;
  executable skill files keep the non-docs checks. Unreadable path lists run the
  skills check too. Branch deletions run no checks. Existing branches diff
  remote and local tips; new branches diff a merge base from `origin/HEAD`,
  `origin/main`, or `main`. Progress logs tick every 30 seconds.
- `test:push` retains serial full Node/Workers suites and ADR 0011 Workers
  isolation. CI uses two Node and two Workers shards, keyed separately in Nx by
  `NODE_TEST_SHARD` and `WORKERS_TEST_SHARD`; local suites remain unsharded when
  these variables are unset. Each Workers shard caps concurrency at three on its
  runner. Workers keeps a 40s test/hook timeout; Node keeps 20s. Each CI Node
  shard retains its conservative watch 700s / hard 840s job budget until new
  sharded timing data supports tightening it. Each Workers shard retains the
  watch 620s / hard 780s attempt budget and one timeout retry.
  `KODY_VALIDATE_LOAD=1` only lowers Workers concurrency during local validate;
  it is not hashed by Nx because it changes neither assertions nor budgets. Keep
  `pnpm run hooks:ensure` wired through the Cloud Agent dispatcher (see
  [cloud-agents.md](../cloud-agents.md#git-hooks)).
- Push-time hooks intentionally stop short of `pnpm run validate`; Playwright
  E2E, MCP E2E, and repo-wide format checks remain explicit checks because they
  are heavier than the push gate.
- `pnpm run validate` runs the full gate locally. It is read-only. `prevalidate`
  runs `install:check`, then builds the worker-bundler and guide-catalog
  modules, so a snapshot whose `node_modules` lags `pnpm-lock.yaml` fails with
  `run pnpm install --frozen-lockfile` instead of type/bundle errors, and
  validate sees current generated catalog sources. The check list lives in
  `tools/validate-gate.ts` and `tools/run-validate.ts` runs it. Sibling checks
  are not aborted on the first failure. Suite legs (typecheck, node unit,
  workers unit, Playwright, MCP) are sized like a dedicated CI job. On a machine
  with at most 8 cores, or with less than 48 GiB of RAM, the gate runs one suite
  leg and one build leg (worker dry-runs, knip) at a time. Starting all of them
  together exhausts a 4-core 16GB VM (#3147). Larger machines run independent
  checks together. The MCP and production startup builds share Vite's project
  lock, so they run one at a time on every machine. They share the suite slot on
  smaller machines. `worker-startup-time:check` reuses the checked production
  bundle after the other checks finish, keeping CPU measurements free of build
  contention (#2475, #2759). The unit-test and Playwright legs set `CI=1` so
  timeouts, worker limits, and Nx cache hashes match GitHub Actions.
- GitHub Actions requires one `✅ Validate` verdict. To limit demand on free
  runners, lint, typecheck and MCP share a job, and the Linux CLI job covers
  desktop, host commands and any required dev-runtime tests. Windows CLI and
  macOS host tests run on PRs touching native or shared inputs. A failed path
  lookup runs both platforms. Nightly Validate also exercises Windows Arm and
  Apple Silicon. Deploy rehearsal runs after Static for same-repo PRs that touch
  deployment paths.
- The browser suite runs on four [balanced shards](../end-to-end-testing.md) and
  [UI verify](../ui-verify.md) runs in one job. Validate uses GitHub's
  `ubuntu-24.04` runners for Linux. The `CI_RUNNER` repository variable can
  override the heavy jobs. The lookup, report and verdict stay on GitHub. A main
  push can reuse the tested Worker bundle only when the tree, base and CI inputs
  (including the runner label) match a trusted, passing run. Otherwise it runs
  the full main suite.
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
- `pnpm run test:push` runs the full `test:node` and `test:workers` suites.
  Husky uses it for global/unreadable-path fallbacks; CI always runs full
  coverage (Node split across two shards).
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
