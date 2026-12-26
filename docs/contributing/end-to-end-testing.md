# End-to-end testing principles

These notes summarize how we approach Playwright tests in this codebase, based
on the Epic Web E2E workshop and our existing setup.

## Goals

- Validate user-visible journeys end-to-end through the worker and client.
- Prefer a few high-signal tests over many brittle ones.
- Keep tests readable and close to how a user describes behavior.
- Keep the bar for adding an E2E test very high.

## What to test

- Only the most important happy-path user flows.
- Primary routes and flows that would make the product feel broken if they
  stopped working.
- Integration across the worker, client router, and API endpoints when that
  journey is central to the product.

Avoid testing implementation details, styling, or pure utility functions. Avoid
adding E2E coverage for edge cases, low-probability regressions, or bug fixes
that are unlikely to recur.

## Bar for adding a test

- Default to not adding a new E2E test.
- Add one only when the flow is both user-critical and hard to cover with faster
  tests.
- Prefer a single broad happy-path journey over multiple narrow regression
  cases.
- If a bug is unlikely to show up again, do not add an E2E test just to lock in
  the fix.
- For MCP specifically, treat `*.mcp-e2e.test.ts` as a tiny transport smoke
  suite. Do not add capability-by-capability coverage there unless the failure
  mode depends on the real MCP HTTP transport, OAuth flow, or package-app
  session wiring.

## Structure and style

- Keep tests flat: top-level `test(...)` with no `describe` nesting.
- Inline setup per test; avoid shared `beforeEach` unless required.
- Prefer fewer, longer tests when one user journey covers the behavior.
- Treat each E2E test like a manual tester's script: one setup, then the actions
  and assertions needed to validate the whole flow.
- Do not split a single journey into multiple tiny tests just to isolate each
  assertion.
- Use Playwright’s `expect` and locator APIs (role/label/placeholder).

## Locators

Prefer stable, user-facing selectors:

- `getByRole` for buttons, links, headings, and inputs.
- `getByLabel` for form fields.
- `getByText` only for brief, stable copy.

Avoid `page.locator('css')` unless no accessible alternative exists.

## Server and routing

- `playwright.config.ts` starts the E2E server with
  `pnpm run e2e:web-server --port 3847` (D1 migrations + the local Cloudflare
  API mock + a Vite build with `CLOUDFLARE_ENV=test`, served by `vite preview`)
  and waits on `/health`. The test env keeps jobs and highlight as Vite
  auxiliary workers; platform/runtime auxiliary workers are skipped.
- Specs run against a bundle in `dist/e2e-<port>` because the unbundled dev
  server sends every client module as its own request on each navigation. The
  build uses `NODE_ENV=development`, so hydration errors keep their full text
  and `import.meta.env.DEV` code such as the perf probe still runs. Server
  function IDs keep the dev server's readable format, which some specs decode. A
  source edit needs a server restart: to iterate with live reload, or to debug
  unbundled source, set `KODY_E2E_DEV_SERVER=1`. Nx does not key its cache on
  that variable, so run `pnpm exec playwright test` directly or pass
  `--skip-nx-cache`.
- To hold a lazy chunk in a spec, match its name without the source extension
  (`**/file-permissions-panel*`), so the pattern also matches the bundled chunk.
- The E2E server checks the migration names in all three local D1 databases
  against their SQL directories. A complete match avoids starting Wrangler again
  on a restored database. Missing, renamed or unreadable records go through the
  normal migration and reset checks, as do manual no-cache runs.
- `tools/e2e-web-server.ts` starts `packages/mock-servers/cloudflare` and points
  the origin worker's `CLOUDFLARE_API_BASE_URL` / `CLOUDFLARE_API_TOKEN` /
  `CLOUDFLARE_ACCOUNT_ID` at it so signup and other transactional mail go
  through the same Email Sending mock `pnpm run dev` uses. The mock Durable
  Object retains outbound messages. Specs read them from authenticated
  `GET /__mocks/messages` (Bearer token or `?token=`) using the origin and token
  written to `.wrangler/state/e2e/cloudflare-mock.json`. Do not pull
  verification tokens out of D1 as the primary path; that skips the email leg.
- `preview:e2e` is the manual path: it prepares `packages/worker/.env`, applies
  local D1 migrations, and starts Vite against `.wrangler/state/e2e`.
- `pnpm run test:e2e:run` ensures Playwright Chromium is installed before the
  suite starts (`tools/ensure-playwright-browser.ts`). On Cloud Agent Linux that
  uses native `unzip` for the `browsers.json` revision; elsewhere it uses
  `playwright install`. The Validate E2E job restores `~/.cache/ms-playwright`
  from Actions cache and calls the same ensure script, so a matching Playwright
  revision does not download or run `apt-get`. `warm-browser-caches.yml` saves
  that cache and the migrated e2e D1 from main, because pull requests can share
  only what main saved.
- `pnpm run test:e2e:ui` and plain `pnpm exec playwright test` assume Playwright
  browsers are already installed.
- Playwright sets `CLOUDFLARE_ENV=test`; Wrangler loads `packages/worker/.env`
  values for local secrets. That test env is a **single script**: Durable Object
  classes run on `kody-test` with no `script_name`. Production and
  `pnpm run dev` attach origin, platform, runtime, jobs, and highlight as
  siblings. The test env still starts jobs and highlight as auxiliary workers.
- Specs import `test` from `e2e/playwright-utils.ts`, which probes `/health`
  before each test and fails fast with `E2eWebServerDeadError` if Wrangler has
  exited mid-suite (avoids burning retries on `ECONNREFUSED`). That error names
  the unread `request.clone()` tee fix (`discardUnreadRequestBody` in
  `#worker/request-body.ts`) when logs show `Network connection lost` /
  `Error inside ProxyWorker`. Wrangler 4.131+ logs that ProxyWorker failure
  without exiting `wrangler dev` (workers-sdk#15252). Playwright also keeps
  wrangler's default incoming-body drain enabled so unused proxy tees do not
  kill the isolate. `wrangler-env.ts` and the Playwright webServer set
  `X_LOCAL_EXPLORER=false` because wrangler 4.127+ starts Miniflare's local
  explorer by default; on Cloud Agent / CI hosts, explorer writes under
  `.wrangler/tmp` retrigger esbuild and leave ProxyWorker in a pause/reload loop
  after Ready. Opt in with `X_LOCAL_EXPLORER=true`. `wrangler-env.ts` also sets
  `WRANGLER_DISABLE_BUNDLE_WATCH=true` in the test env so esbuild's source-graph
  watcher does not rebuild after the first compile on Cloud Agent overlay FS
  (Friction #1789). `tools/e2e-web-server.ts` refuses to start when a leftover
  `dev:ensure` origin on 3742–3751 is listening but `/health` fails (a
  crash-looping Vite after `pnpm install --frozen-lockfile` collides on the
  inspector port and fails `fetchWorkerExportTypes`). A **healthy** origin can
  stay up. Playwright uses port 3847 and `.wrangler/state/e2e` by default. Each
  other `PLAYWRIGHT_PORT` gets its own `.wrangler/state/e2e-<port>` so local
  runs do not share D1. When reusing a server with `PLAYWRIGHT_BASE_URL`, set
  the same `PLAYWRIGHT_PORT` so spec helpers open its D1.
  `KODY_E2E_WEB_SERVER=1` disables the Cloudflare inspector and gives a
  `KODY_E2E_DEV_SERVER=1` run a separate Vite cache and lock in
  `node_modules/.vite-e2e` (or `node_modules/.vite-e2e-<port>` on another
  `PLAYWRIGHT_PORT`) plus per-port generated Wrangler configs
  (`wrangler-local-e2e[-<port>].generated.json`) so `dev:ensure` and parallel
  Playwright servers on different ports can keep running during validation
  (#3731). The wrapper restarts Vite once if the first process fails before the
  wrapper's own `/health` check succeeds, and retries `migrate:e2e` once after
  resetting the disposable persist for the active port (`.wrangler/state/e2e` on
  3847, `.wrangler/state/e2e-<port>` otherwise) when local D1 returns
  `SQLITE_BUSY`.
- Validate runs Playwright on four runners, each with one browser worker and its
  own D1 file. `tools/e2e-shard-reporter.ts` uses measured durations to
  distribute specs across the matrix. The large Office spec uses independent
  users per test, so it can split across runners. Other specs stay together.
  `tools/ci/e2e-shards.node.test.ts` checks the actual CI matrix against
  Playwright's unsharded test list.
- Playwright retries a failing test once on CI. Only a recognized Vite or
  workerd crash (`tools/ci/retry-classifiers.ts`) retries the whole shard. Nx
  keys each result by `E2E_SHARD` and `VITE_KODY_PERF_PROBE`. Shards upload
  Playwright blob reports even on cache hits. On failure, the `🎭 E2E Report`
  job merges available reports into one HTML artifact. Failed shards also upload
  `logs.local/` as `e2e-wrangler-logs-<shard>`.
- Ensure the `env.test` section in `packages/worker/wrangler.jsonc` includes
  assets, KV, and durable objects since these are not inherited from top-level
  Wrangler config.
- Ensure `packages/worker/.env` includes a `COOKIE_SECRET` var for local
  sessions.
- Client routes live in `packages/worker/start/routes/` and use
  `packages/worker/start/router.tsx`.
- Native protocol routes live alongside page routes. Their shared handlers are
  in `packages/worker/start/server/protocol-handlers.ts`. Website reads and
  writes use Start server functions.

When adding endpoints that accept bodies, ensure POST/PUT requests are not
handled by the static asset fetcher in `packages/worker/src/index.ts`.

## Test data

- Use real input values and a happy-path payload.
- Keep credentials and emails obviously fake and local-only.
- Avoid hidden fixtures or global state in the Playwright tests.
- `executeE2eD1Command` writes a fixture in one transaction to the existing
  APP_DB SQLite file in the disposable E2E directory. Migrations and application
  requests still go through D1. Set `PLAYWRIGHT_PORT` when reusing a server on
  another port so both processes use the same directory.

## Assertions

- Assert user-facing results (success message, redirect, visible element).
- For async actions, wait on the UI result, not arbitrary timeouts.
- Assert important intermediate states as part of the same journey that causes
  them instead of creating isolated loading-state or transition-state tests.
- After `page.goto`, wait for client hydration before clicking JS-only controls
  (`waitForClientHydration` in `e2e/playwright-utils.ts`). Start sets
  `html[data-hydrated=true]` after the client hydrates, so SSR headings are
  visible while click handlers are still unbound.
- For client-router regressions, you may set a `window` marker before clicking a
  link and assert it survives navigation to prove there was no full document
  reload.
- Use the same marker pattern for form submissions (for example logout) when
  verifying router-handled form navigation.

## Running tests

Common commands:

- `pnpm run test:e2e:run`
- `pnpm run test:e2e:ensure`
- `pnpm run test:e2e:run --grep "smoke test"`
- `pnpm exec playwright test`
- `pnpm exec playwright test e2e/login.spec.ts`

For MCP capability work, prefer `*.node.test.ts` or `*.workers.test.ts` beside
the implementation (see the
[test flavor decision matrix](./test-runners.md#test-flavor-decision-matrix))
and keep `pnpm run test:mcp` limited to a couple of high-signal smoke journeys.

If `packages/worker/.env` is missing, the E2E server startup path copies
`packages/worker/.env.example` to `packages/worker/.env` before Wrangler starts.

These tests are executed by the `validate` gate, alongside `format:check`,
`lint`, `typecheck`, unit tests, and the MCP E2E suite. `validate` is read-only;
use `pnpm run validate:fix` for `lint:fix` then `format`.
