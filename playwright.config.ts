import { existsSync } from 'node:fs'
import {
	defineConfig,
	devices,
	type ReporterDescription,
} from '@playwright/test'
import { e2ePersistPathForPort } from './tools/check-stale-local-migrations.ts'
import { parseCiShard } from './tools/ci-shard.ts'

const hasExplicitBaseUrl = Boolean(process.env.PLAYWRIGHT_BASE_URL)
const defaultPlaywrightPort = process.env.PLAYWRIGHT_PORT ?? '3847'
const baseURL =
	process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${defaultPlaywrightPort}`
const webServerCommand = `pnpm run e2e:web-server -- --port ${defaultPlaywrightPort}`
const shard = parseCiShard(process.env.E2E_SHARD)
const reporters: Array<ReporterDescription> = process.env.CI
	? [['blob', { outputDir: 'blob-report' }], ['github']]
	: [['list']]
if (shard) {
	reporters.push(['./tools/e2e-shard-reporter.ts'])
}

export default defineConfig({
	testDir: './e2e',
	// Vitest node-unit helpers live beside Playwright specs as
	// `*.node.test.ts(x)`; do not treat them as Playwright tests.
	// `pnpm run ui:verify` owns e2e/ui-verify (playwright.ui-verify.config.ts).
	testIgnore: ['**/*.node.test.{ts,tsx}', '**/ui-verify/**'],
	fullyParallel: true,
	shard,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	// Local validate runs Playwright alongside other suites with CI=1.
	// Under contention page.goto alone can take more than 30 seconds.
	timeout: process.env.CI ? 60_000 : 30_000,
	// Every worker hits the same local D1 file (`.wrangler/state/e2e`, or
	// `.wrangler/state/e2e-<PLAYWRIGHT_PORT>` on another port) through
	// Wrangler and the fixture helpers. Parallel workers cause SQLITE_BUSY
	// and transient 500s during auth/admin flows.
	workers: 1,
	// CI shards upload blob reports; on failure the Validate merge job runs
	// `playwright merge-reports` into one HTML artifact. Keep `github` for
	// per-shard annotations on the Actions UI.
	reporter: reporters,
	use: {
		baseURL,
		trace: 'on-first-retry',
	},
	// When PLAYWRIGHT_BASE_URL is set, reuse that origin (targeted specs against
	// `dev:ensure`). Otherwise start an isolated e2e webServer on 3847 that
	// does not require killing a healthy local origin (#3731).
	webServer: {
		command: webServerCommand,
		url: `${baseURL}/health`,
		// The web server starts Vite (`CLOUDFLARE_ENV=test`) after D1
		// migrations and the Cloudflare mock. Startup still competes with
		// parallel unit workers during `validate`, and the default 60s budget
		// times out on 4-core CI runners. Both budgets also cover one 60s
		// mock-start retry (`startCloudflareMockWithRetry`).
		// A fresh local persist dir first applies every APP_DB migration (which
		// can exceed 300s under parallel `validate` load), so it gets the CI
		// budget too.
		timeout:
			process.env.CI ||
			!existsSync(e2ePersistPathForPort(defaultPlaywrightPort))
				? 420_000
				: 150_000,
		reuseExistingServer: hasExplicitBaseUrl,
		// Playwright ignores webServer stdout by default, which hid why a start
		// failed (`Exit code: 1` and nothing else, #4916). Vite, wrangler and
		// the setup steps report their errors on stdout.
		stdout: 'pipe',
		env: {
			CLOUDFLARE_ENV: 'test',
			FILES_INCLUDED_BYTES: '1048576',
			FILES_COLLABORATION_ENABLED: 'true',
			// Fatal wrangler exits land here; CI uploads this directory on E2E
			// failure (see validate.yml + e2e/web-server-liveness.ts).
			WRANGLER_LOG_PATH: './logs.local',
			// Keep wrangler's default incoming-body drain. Setting
			// WRANGLER_DISABLE_REQUEST_BODY_DRAINING=true recreates the
			// workers-sdk#5106 ProxyWorker "Network connection lost" race on
			// POST /auth and other JSON posts. Wrangler 4.131+ keeps
			// `Error inside ProxyWorker` request-scoped (workers-sdk#15252).
			// Wrangler 4.118+ enables local observability capture by default in
			// `wrangler dev`. The extra collector/tail services have crashed the
			// Playwright webServer mid-suite here; opt out for e2e stability.
			X_LOCAL_OBSERVABILITY: 'false',
			// Wrangler 4.127+ local explorer writes under `.wrangler/tmp` on
			// Cloud Agent / CI hosts, retriggers esbuild, and leaves
			// ProxyWorker in a pause/reload loop after Ready.
			X_LOCAL_EXPLORER: 'false',
			// Reduce ProxyWorker "Network connection lost" flakes under e2e load.
			WRANGLER_CI_DISABLE_CONFIG_WATCHING: 'true',
			// Overlay FS retriggers esbuild's native source-graph watcher after
			// the first compile (Friction #1789). wrangler-env honors this.
			WRANGLER_DISABLE_BUNDLE_WATCH: 'true',
		},
	},
	projects: [
		{
			name: 'chromium',
			use: { ...devices['Desktop Chrome'] },
		},
	],
})
