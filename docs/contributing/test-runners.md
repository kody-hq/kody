# Test runners and harness

This page covers which Vitest flavor to pick, how to run one file, and how the
shared harness behaves. The testing rules live in
[Test the workflow](../principles/test-the-workflow.md) and
[No invasive test-only code](../principles/no-invasive-test-only-code.md).
Whether and where to add a test: [Writing tests](./writing-tests.md).

## Test flavor decision matrix

Choose the lightest flavor that can falsify the behavior. Filename suffixes pick
the Vitest project (`vitest.config.ts`):

| Flavor / command                                                                      | Use when                                                                                                                                                                                                                                                                                                        | Avoid when                                                                                                                                 |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `*.node.test.ts` (`pnpm run test:node` / node-unit; also in `pnpm run test`)          | Pure server logic, pure functions, handlers/services that can run against an in-memory `node:sqlite` D1 facade (`createD1FromSqlite` in `packages/worker/src/test-support/`), or code that is correctly covered by spies/stubs (for example `vi.spyOn` on `recordUsage`). Fast feedback; no Workers runtime.    | The assertion needs real Cloudflare bindings (`env.APP_DB`, KV, DO, R2) or Workers-only APIs that the node stubs do not honestly exercise. |
| `*.workers.test.ts` (`pnpm run test:workers` / workers-unit; also in `pnpm run test`) | The behavior depends on real local bindings from `cloudflare:workers` / the Vitest Workers pool (D1 schema + queries, KV reads/writes, DO stubs as configured). Prefer shared explicit-import factories from `packages/worker/src/test-support/` and domain `test-schema.ts` helpers over copy-pasted seed SQL. | The file never reads `env` / bindings and only tests pure registry or string logic; use `*.node.test.ts` for those.                        |
| `*.mcp-e2e.test.ts` (`pnpm run test:mcp`)                                             | A tiny smoke suite for the real MCP HTTP transport, OAuth, and package-app session wiring.                                                                                                                                                                                                                      | Capability-by-capability coverage that does not need that transport; put those beside the implementation as node or workers tests.         |
| Playwright (`pnpm run test:e2e:run`)                                                  | A very small number of user-critical happy-path journeys through the worker + client. See [end-to-end testing](./end-to-end-testing.md).                                                                                                                                                                        | Edge cases, copy pinning, or anything a faster unit/integration test can cover.                                                            |

**Usage metering example** (lifted from
[usage metering](./architecture/usage-metering.md)): in `*.node.test.ts`, spy on
`recordUsage` and assert call shape for success and failure paths. In
`*.workers.test.ts` with a real local D1, call `ensureUsageRollupsTestSchema`
from `packages/worker/src/usage/test-schema.ts` and assert on `usage_rollups`
rows instead of spying.

Shared test helpers live under `packages/worker/src/test-support/`. Import
factories explicitly inside each test (or a per-test factory). Do not introduce
`beforeEach` hooks that hide setup. See
[Test the workflow](../principles/test-the-workflow.md).

## Running one file

Vitest project configs live at the repo root and are listed in
`vitest.config.ts`. Nx targets in `packages/worker/project.json` run
`vitest run` with the repo root as the working directory. `pnpm run test`,
`pnpm run test:node`, and `pnpm run test:workers` call those targets through
`tools/run-nx.ts`. A focused run uses that same directory, the project that
matches the filename suffix, and a repo-relative path:

```sh
pnpm exec vitest run --project 'node-unit*' packages/worker/universal/compute-overage.node.test.ts
pnpm exec vitest run --project 'workers-unit*' packages/worker/src/billing/credit-wallet.workers.test.ts
pnpm exec vitest run --project mcp-e2e packages/worker/src/mcp/mcp-server.mcp-e2e.test.ts
```

| Suffix              | `--project`       |
| ------------------- | ----------------- |
| `*.node.test.ts`    | `'node-unit*'`    |
| `*.workers.test.ts` | `'workers-unit*'` |
| `*.mcp-e2e.test.ts` | `mcp-e2e`         |

The shell's working directory is the repo root. Vitest resolves the root
config's `projects` entries against the current directory. A command started in
`packages/worker` with a package-relative path exits before any test runs:

```text
Projects definition references a non-existing file or a directory: <cwd>/vitest.node.config.ts
```

The path in that message is the current directory joined with
`vitest.node.config.ts`. The config files are at the repo root. Re-run from the
repo root with the repo-relative path above. The same `--project` names cover
other packages that share the root projects, for example
`pnpm exec vitest run --project 'node-unit*' packages/api-worker`.

## Suite mechanics

- Run the CLI integrations backed by real local Workers with
  `pnpm --filter @kodycodes/dev-runtime run build` followed by
  `pnpm run test:cli-runtime`. The Linux CLI job builds and tests the runtime
  before these integrations when the change affects it. Each test file starts
  its own Workers and bundler, so at most two files run together to limit memory
  use. A missing runtime fails the suite.

- Run full server/unit suites with `pnpm test`. The runner splits the available
  CPU worker slots between Node and Workers Vitest processes and merges their
  blob reports. `tools/unit-test-shard-weights.json` records measured test-body
  seconds (all Workers files and Node files taking at least 1.5s in the sample);
  collection estimates and a deterministic fallback cover unlisted files. Use
  `pnpm test --skip-nx-cache --json-report=.tmp/unit-test-results.json` for an
  uncached run with a merged test inventory. For one Vitest file, use the
  repo-root command in [Running one file](#running-one-file), which selects the
  Node, Workers, or MCP E2E projects from the filename suffix. Playwright specs
  stay on `pnpm run test:e2e:run`.
- Node unit files run in isolated threads unless their source uses process
  control or subprocess APIs, which select isolated forks.
- Workers unit files load the real Worker by default. Only reviewed files in
  `tools/workers-runtime-test-files.ts` run without it. These may use real
  workerd, D1, KV and R2; keep tests for SELF, Worker exports, real entrypoint
  imports, Durable Objects, workflows and service bindings in the full project.
- Workers-unit harness rules (see
  [decision 0011](./decisions/0011-workers-unit-pool-harness.md)):
  - **Prefer `*.node.test.ts`** unless the assertion needs real Cloudflare
    bindings or Workers-only APIs (`@cloudflare/worker-bundler`, DO RPC, etc.).
  - **Do not** warm Durable Objects from `globalSetup` (Node-only) or from
    workers-unit `setupFiles` (breaks webhook / scheduled / `packageSave`
    suites).
  - **Do not** use `--no-isolate` / shared storage to chase suite wall clock.
    Per-file isolation stays; disabling it breaks suites that assume a clean
    store.
  - **Do not** stub away DOs in workers tests when binding fidelity is the
    point, and do not “fix” pool slowness with `--no-verify` or a shorter local
    `testTimeout`. Shared `testTimeout` is 20s so the pool’s ~10s first DO RPC
    in a file does not fail the default budget; workers-unit alone uses 40s
    everywhere (CI, validate, local) so one budget covers load-induced stretch
    and cached results use the same budget CI enforces. Full and sharded Workers
    runs have separate Nx cache keys. Full `pnpm run validate` sets
    `KODY_VALIDATE_LOAD=1` on `test:workers`, which only lowers `maxWorkers` to
    2; node-unit keeps the shared 20s budget. That flag does not loosen
    production startup CPU budgets. On a machine with at most 8 cores, or under
    48 GiB of RAM, the gate also runs one suite leg at a time (#3147).
  - The first file in a run transforms the whole Worker entry. Later files
    receive those modules in one response (`tools/workers-entry-modules.ts`) and
    only evaluate them, so a file's first Durable Object RPC is still slower
    than production. Watch mode requests modules one at a time.
- Vitest is configured with `clearMocks` and `mockReset` globally
  (`vitest-shared.ts`). Each test starts with a clean mock slate; inline the
  setup a test needs rather than relying on leftover state from a prior case.
  Keep explicit mid-test resets only when one workflow test runs multiple
  scenarios in a single `test(...)`.
- Console output is guarded globally
  (`packages/worker/src/test-support/console-spies.ts`, wired via `setupFiles`):
  unexpected `console.error`/`console.warn` calls fail the test, and
  `console.info`/`console.debug` are silenced. Never silence blindly — a blanket
  `.mockImplementation(() => {})` can hide a real regression. Instead:
  - When the log is part of the tested contract, import the exported
    `consoleError`/`consoleWarn` spies, call `.mockImplementation(() => {})`,
    and assert on the calls (prefer the stable first-argument tag plus
    `expect.any(Error)`; do not pin long prose). Assert the call count too when
    it is deterministic.
  - When the log is incidental to the behavior under test, use
    `silenceExpectedConsoleWarns([...])` / `silenceExpectedConsoleErrors([...])`
    (same module) with the exact expected message tags, or
    `silenceIncidentalRuntimeWarnings()`
    (`packages/worker/src/test-support/incidental-runtime-warnings.ts`) for the
    bundler/registry-runtime noise set. Anything outside the allowlist still
    fails the test.
  - Workerd logs Durable Object / WorkerEntrypoint RPC rejections as
    `uncaught exception` even when the caller catches them. Do not filter those
    dumps — a real isolate crash must stay visible. Prevent the RPC throw
    instead: fail closed in the sandbox or host tool before the gateway/DO call
    (outbound fetch, package-storage access), and when a test must exercise an
    in-object abort, call the method inside `runInDurableObject` rather than
    across the test RPC stub.

  Keep test output free of stray logging.

- The audit-log sink is mocked globally for `node-unit` tests
  (`packages/worker/src/test-support/audit-log-spy.ts`, wired via the project's
  `setupFiles`): import `logAuditEventSpy` and assert the audit events a handler
  is expected to emit (and `not.toHaveBeenCalled()` where none are). Tests that
  exercise the real audit pipeline opt out with
  `vi.unmock('#worker/audit-log.ts')`; tests that need to override other exports
  (e.g. `getRequestIp`) declare their own `vi.mock('#worker/audit-log.ts', ...)`
  and route `logAuditEvent` back through the shared spy.

For temp files, servers, and other per-test resources, return an object with
`[Symbol.asyncDispose]` (or `[Symbol.dispose]`) and bind it with `await using`
(or `using`) so cleanup runs when the test scope exits.
