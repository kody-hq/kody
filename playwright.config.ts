import { existsSync } from 'node:fs'
import {
	defineConfig,
	devices,
	type ReporterDescription,
} from '@playwright/test'
import { parseCiShard } from './tools/ci-shard.ts'
import { e2ePersistPath } from './tools/e2e-persist-path.ts'
import { balancedE2eShardCount } from './tools/e2e-shard-reporter.ts'

const hasExplicitBaseUrl = Boolean(process.env.PLAYWRIGHT_BASE_URL)
const defaultPlaywrightPort = process.env.PLAYWRIGHT_PORT ?? '3847'
const baseURL =
	process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${defaultPlaywrightPort}`
const webServerCommand = `npm run e2e:web-server -- --port ${defaultPlaywrightPort}`
const shard = parseCiShard(process.env.E2E_SHARD)
const slot = process.env.KODY_E2E_SLOT_DIR ? shard?.current : undefined
const reporters: Array<ReporterDescription> = process.env.CI
	? [
			[
				'blob',
				{ outputDir: slot ? `blob-report/shard-${slot}` : 'blob-report' },
			],
			['github'],
		]
	: [['list']]
if (shard?.total === balancedE2eShardCount) {
	reporters.push(['./tools/e2e-shard-reporter.ts'])
}

export default defineConfig({
	testDir: './e2e',
	// Vitest node-unit helpers live beside Playwright specs as
	// `*.node.test.ts(x)`; do not treat them as Playwright tests.
	// `npm run ui:verify` owns e2e/ui-verify (playwright.ui-verify.config.ts).
	testIgnore: ['**/*.node.test.{ts,tsx}', '**/ui-verify/**'],
	fullyParallel: true,
	shard,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	// CI runs `validate`, which executes unit, MCP, and Playwright suites
	// concurrently on one runner. The default 30s per-test budget flakes under
	// that resource contention (page.goto alone has been observed taking >30s).
	timeout: process.env.CI ? 60_000 : 30_000,
	// Workers within one Playwright process hit the same local D1 file through
	// Wrangler and the `d1 execute` helpers. Parallel workers cause SQLITE_BUSY
	// and transient 500s during auth/admin flows.
	workers: 1,
	...(slot ? { outputDir: `test-results/shard-${slot}` } : {}),
	// CI shards upload blob reports; the Validate merge job runs
	// `playwright merge-reports` into one HTML artifact. Keep `github` for
	// per-shard annotations on the Actions UI.
	reporter: reporters,
	use: {
		baseURL,
		// Tests run with the Black Friday 2026 banner dismissed: it counts down
		// and disappears on Dec 4, so it must not be part of what they assert.
		// Remove when: packages/worker/start/campaigns/black-friday-2026 is deleted.
		storageState: {
			cookies: [],
			origins: [
				{
					origin: baseURL,
					localStorage: [
						{ name: 'kody.campaign.blackfriday-2026.dismissed', value: '1' },
					],
				},
			],
		},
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
		// A fresh local persist dir first applies every APP_DB migration (about
		// two minutes on an 8-core VM), so it gets the CI budget too.
		timeout:
			process.env.CI || !existsSync(e2ePersistPath()) ? 300_000 : 150_000,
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
			WRANGLER_LOG_PATH: slot ? `logs.local/shard-${slot}` : './logs.local',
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
