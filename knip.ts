import { defineConfig } from 'knip/config'
import { toolCliEntryFiles } from './tools/knip-tool-entries.ts'

export default defineConfig({
	include: ['files', 'exports', 'types'],
	// Worker src has a backlog of unused exports and types. Unused files there
	// are reported.
	// Remove when: the worker src export backlog in #5038 is cleared.
	ignoreIssues: {
		'packages/worker/src/**': ['exports', 'types'],
	},
	workspaces: {
		'.': {
			entry: [
				...toolCliEntryFiles(process.cwd()),
				// Husky hooks and Nx targets run these directly.
				'tools/git-hook-checks.ts',
				'tools/run-node-tests.ts',
				'tools/run-tsc.ts',
				'tools/run-unit-test-shards.ts',
				'tools/run-workers-tests.ts',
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
				// Wrangler mains of packages/platform-worker and packages/runtime-worker.
				'src/platform-worker.ts',
				'src/runtime-worker.ts',
				// The Vite environment and preview workflow load these by path.
				'src/production-worker.ts',
				'src/og/harfbuzz-worker.ts',
				// tools/build-worker-bundler-modules.ts and the CLI publish builder
				// bundle these by path.
				'src/email/postal-mime-module.ts',
				'src/identity/disposable-email-domains-module.ts',
				'src/mcp/codemode-normalize-module.ts',
				'src/module-source-parser-module.ts',
				'src/repo/isomorphic-git-module.ts',
				'src/publish-offload/builder-workerd-entry.ts',
				// Vitest configs alias Cloudflare modules to these by path.
				'src/test-support/*-stub.ts',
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
