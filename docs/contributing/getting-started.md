# kody Setup

<!--
If you're an agent reading this, do as much as you can yourself and then
tell the user what else they need to do themselves.
-->

Run `kody` locally, verify a change, and know what deploys. Purpose of the repo:
[project intent](./project-intent.md).

## Quick start (local only)

Node 26 and pnpm 12.30.1 are required (`.nvmrc` and `packageManager`; root
`devEngines` fails older Node or pnpm). Run from the repo root. Local dev needs
no remote D1 or KV.

```bash
pnpm install
cp packages/worker/.env.example packages/worker/.env   # COOKIE_SECRET, SECRET_STORE_KEY placeholders work locally
pnpm run migrate:local       # APP_DB, AUDIT_DB, JOBS_DB under .wrangler/state; copies .env if missing
pnpm run dev:ensure          # reuses a healthy origin or starts `pnpm run dev`; prints the URL (default port 3742)
curl http://localhost:<port>/health
node tools/seed-test-data.ts --local   # deterministic test login (see setup/seeding.md)
```

Use `pnpm run dev` instead of `dev:ensure` for an interactive session. More:
[local development](./setup/local-development.md),
[seeding](./setup/seeding.md).

## Verify a change

Run [focused local checks](./setup/checks.md) for the changed behavior and keep
hooks enabled. CI runs full validation. To reproduce the full gate locally, use
`pnpm run validate`. It covers format, lint, typecheck, unit, Playwright and MCP
E2E, dry-run builds of every worker, structure checks (`docs:check`,
`deps:check`, `knip`, ratchets), `audit:prod`, then `worker-startup-time:check`.
Machines with at most 8 cores or under 48 GiB RAM run legs one at a time. CI
runs the same checks as separate jobs. Focused commands:
[checks](./setup/checks.md), [test runners](./test-runners.md).

### Trace a package check across the CLI and Worker

For a published package, `kody dev check --debug` calls the `packageCheck` API
through [package-run.ts](../../packages/cli/src/package-run.ts). On
`kody-runtime`,
[`DynamicCallableWorkflowBase.runPackageCheck`](../../packages/worker/src/package-runtime/package-workflows.ts)
orchestrates the
[check workflow](../../packages/worker/src/package-runtime/package-check-run.ts),
including `artifact_reuse_scan`. The
[bundle check](../../packages/worker/src/repo/package-check-artifact-build.ts)
skips unchanged targets by index. Its
[runner](../../packages/worker/src/repo/isolated-artifact-rebuild.ts) compares
artifacts in fresh `RepoSession` objects on `kody-platform`. The
[runtime bindings](../../packages/runtime-worker/wrangler.jsonc) show both
`DYNAMIC_CALLABLE_WORKFLOWS` and the cross-script `REPO_SESSION`. Distinguish
this phase from a failure during build, upload or publish finalization.

From a clean checkout with Node 26, reproduce locally without a login or deploy.

```sh
pnpm install --frozen-lockfile
pnpm exec vitest run --project 'node-unit*' isolated-artifact-rebuild.node.test.ts package-check-run.node.test.ts package-artifact-rebuild.node.test.ts
```

The 65-export fixture makes five comparison calls, seven when one group hits a
resource limit. A singleton failure names its entry point. Check that the
serving-commit tests still pass. Record the SHA, elapsed time and any setup
fixes in the PR.

After Validate and review, find the merged SHA or a descendant in the
[production release ledger](./production-deploy-operations.md#production-freeze-and-release-ledger).
In that Deploy run, verify the
[health checks](../../tools/ci/worker-release-health.ts) for origin, runtime and
platform against each Worker's expected commit. An unchanged Worker can retain
its earlier version. A package-app wildcard response alone cannot verify the
workflow or its comparison calls. If comparison regresses, follow the
[rollback compatibility checks](./rollback.md#1-decide-fast) or revert the
runner change through a forward PR. This scan writes no serving state.

## Deploy

- Production ships only through `.github/workflows/deploy.yml`, which uploads
  `kody-platform`, `kody-runtime`, `kody-jobs` and origin in the
  [fleet order](architecture/index.md#production-worker-fleet).
- `node tools/ci/production-resources.ts ensure` creates or resolves D1 and KV
  and writes `packages/worker/wrangler-production.generated.json`. The
  checked-in `packages/worker/wrangler.jsonc` never commits remote ids.
- `pnpm run deploy` from a laptop uploads the origin script only; it is not a
  production ship.
- Required secrets and variables: [setup manifest](./setup-manifest.md)
  (`CLOUDFLARE_API_TOKEN`, `COOKIE_SECRET`, and the optional list). Optional
  Cloudflare products: [Cloudflare offerings](./cloudflare-offerings.md). Check
  account access with `pnpm exec wrangler whoami`.

To scaffold a new project from the epicflare template instead, run
`npx create-epicflare`.
