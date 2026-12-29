import { readFileSync } from 'node:fs'
import { posix as path } from 'node:path'
import { defineConfig } from 'knip/config'
import { defaultProductionEntryPath } from './tools/check-origin-production-exports.ts'
import { parseJsonc } from './tools/ci/resource-utils.ts'
import { toolCliEntryFiles } from './tools/knip-tool-entries.ts'
import {
	workerBundlerSourceEntries,
	wranglerAdditionalModuleConfigPaths,
} from './tools/worker-additional-module-allowlist.ts'

const workerWorkspace = 'packages/worker'
const siblingWranglerWorkerEntries = wranglerAdditionalModuleConfigPaths
	.filter((configPath) => path.dirname(configPath) !== workerWorkspace)
	.map((configPath) => {
		const { main } = parseJsonc<{ main: string }>(
			readFileSync(new URL(configPath, import.meta.url), 'utf8'),
		)
		return path.relative(
			workerWorkspace,
			path.join(path.dirname(configPath), main),
		)
	})

export default defineConfig({
	include: ['files', 'exports', 'types'],
	workspaces: {
		'.': {
			entry: [
				...toolCliEntryFiles(process.cwd()),
				// Husky hooks and Nx targets run these directly.
				'tools/git-hook-checks.ts',
				'tools/run-unit-test-shards.ts',
				'tools/files-spike/browser.ts',
				'tools/files-spike/worker.ts',
				'tools/files-spike/vitest.config.ts',
				// Preview workflow github-script steps require this CommonJS helper.
				'tools/ci/github-api-retry.cjs',
				'tools/execution-context-e2e/daemon-host.cjs',
				// esbuild loads this harness against each performance snapshot.
				'tools/markdown-perf/sample-entry.mjs',
				'e2e/**/*.ts',
				'vitest*.ts',
				'playwright*.config.ts',
				// Playwright loads this reporter by path only on sharded runs.
				'tools/e2e-shard-reporter.ts',
			],
			project: ['tools/**/*.{ts,js,mjs,cjs}', '*.ts', 'e2e/**/*.ts'],
		},
		'packages/cli': {
			entry: [
				'src/bin.ts',
				'src/cli.ts',
				'src/skill-refresh.ts',
				'test/**/*.ts',
			],
			project: ['src/**/*.ts', 'scripts/**/*.mjs', 'test/**/*.ts'],
		},
		'packages/desktop': {
			entry: [
				'cli-host.cjs',
				'preload.cjs',
				'package-app-preload.cjs',
				'electron-builder*.cjs',
				'test/**/*.cjs',
			],
			project: ['**/*.cjs'],
		},
		'packages/worker': {
			paths: {
				'#start/server/*': ['./start/server/*.ts'],
			},
			entry: [
				'start/client.tsx',
				'start/start.ts',
				'start/server.ts',
				'start/router.tsx',
				'start/routeTree.gen.ts',
				'start/routes/**/*.{ts,tsx}',
				// Vite builds these independent sandbox scripts by filename.
				'start/pages/file-viewers/hosts/{docx,xlsx,pptx}.ts',
				'src/mcp/instructions/**/*.ts',
				...siblingWranglerWorkerEntries,
				// Standalone package-app builds use their own entrypoints.
				'src/app-state-worker.ts',
				'src/app-compute-worker.ts',
				'src/package-app-front.ts',
				'src/app-state-limiter-worker.ts',
				// The Vite environment and preview workflow load these by path.
				defaultProductionEntryPath,
				'src/og/harfbuzz-worker.ts',
				'src/files/workbook-engine-worker.ts',
				'src/files/presentation-engine-worker.ts',
				// Dynamic imports point to the built .mjs output, not the TS entries.
				...Object.values(workerBundlerSourceEntries),
				// Wrangler aliases the universal loader to this on headless workers.
				'src/workbook-engine-load.ts',
				// The CLI publish builder bundles this by path.
				'src/publish-offload/builder-workerd-entry.ts',
				// Vitest configs alias Cloudflare modules to these by path.
				'src/test-support/*-stub.ts',
				// Vitest substitutes these Node implementations via resolve.alias.
				'src/og/og-{binary-assets,image-assets,resvg-wasm}.node.ts',
			],
			project: [
				'src/**/*.{ts,tsx}',
				'start/**/*.{ts,tsx}',
				'client/**/*.{ts,tsx}',
				'universal/**/*.{ts,tsx}',
			],
		},
		'packages/jobs-worker': {
			project: ['src/**/*.ts'],
		},
		'packages/highlight-worker': {
			project: ['src/**/*.ts'],
		},
		'packages/push-queue-worker': {
			project: ['src/**/*.ts'],
		},
		'packages/api-worker': {
			project: ['src/**/*.ts'],
		},
		'packages/api-docs-worker': {
			project: ['src/**/*.ts'],
		},
		'packages/device-extensions': {
			entry: ['test/**/*.node.test.ts'],
			project: ['src/**/*.ts', 'test/**/*.ts'],
		},
		'packages/backup-control-plane': {
			project: ['*.ts'],
		},
		'packages/status': {
			project: ['*.ts'],
		},
		'packages/nx-cache': {
			entry: ['smoke-probe.ts'],
			project: ['*.ts'],
		},
		// Every file here is an entry through the package's wildcard export,
		// which the other workspaces need to import by subpath.
		'packages/shared': {
			project: ['src/**/*.ts'],
		},
		'packages/mock-servers/cloudflare': {
			project: ['src/**/*.ts'],
		},
		'packages/mock-servers/oauth': {
			project: ['src/**/*.ts'],
		},
	},
})
