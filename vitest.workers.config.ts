import { resolve } from 'node:path'
import { availableParallelism } from 'node:os'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineProject, mergeConfig } from 'vitest/config'
import { unstable_getMiniflareWorkerOptions } from 'wrangler'
import {
	rootDir,
	sharedProjectConfig,
	sharedTestExclude,
} from './vitest-shared.ts'
import { workersEntryModules } from './tools/workers-entry-modules.ts'
import { harfbuzzWorker } from './tools/vite-harfbuzz-worker.ts'
import { workerMainExportTrackerPlugin } from './tools/test-module-map-worker-main.ts'
import { registryTestFiles } from './tools/ci/validation-suite.ts'
import { workersRuntimeTestFiles } from './tools/workers-runtime-test-files.ts'

// The pool restarts a Wrangler config read per test file, and each read logs
// "Using secrets defined in packages/worker/.env" at the default log level.
process.env.WRANGLER_LOG ??= 'warn'

// Workers-unit gets one 40s test/hook budget everywhere (CI, validate, local)
// instead of the shared 20s: the pool's per-file DO cold load already takes
// ~10s, and under validate's parallel gate cold RPCs stretched past 20s
// (#2939). One budget means a passing validate run and CI's Workers job
// verify the same budget, so each shard's Nx `test-workers` hash can ignore
// `KODY_VALIDATE_LOAD`. Shards and full runs have distinct hashes. The flag (set on
// validate's test-workers leg only) now only lowers maxWorkers so the suite
// shares the box with Playwright and the Wrangler servers. Kept here — not in
// sharedProjectConfig — so node-unit / mcp-e2e keep the 20s budget. Does not
// change production startup CPU budgets.
const underValidateLoad =
	process.env.KODY_VALIDATE_LOAD === '1' ||
	process.env.KODY_VALIDATE_LOAD === 'true'
const workersTestTimeout = 40_000
// Cold per-file Miniflare/D1 setup hooks can cross 40s under parallel validate
// contention; keep one uniform hook budget everywhere so the Nx hash stays
// independent of `KODY_VALIDATE_LOAD`.
const workersHookTimeout = 60_000
const workersMaxWorkers =
	process.env.CI && !process.env.KODY_UNIT_TEST_SHARD_SLOTS
		? Math.min(underValidateLoad ? 2 : 3, availableParallelism())
		: undefined

const wranglerConfig = resolve(rootDir, 'packages/worker/wrangler.jsonc')
const workerMain = resolve(rootDir, 'packages/worker/src/index.ts')

type TestMiniflareOptions = NonNullable<
	Extract<
		Parameters<typeof cloudflareTest>[0],
		{ miniflare?: unknown }
	>['miniflare']
>
type PlainWorkerOptions = Pick<
	TestMiniflareOptions,
	| 'assets'
	| 'images'
	| 'compatibilityDate'
	| 'compatibilityFlags'
	| 'bindings'
	| 'd1Databases'
	| 'kvNamespaces'
	| 'modulesRules'
	| 'r2Buckets'
>

export async function workersUnitProject(runtimeOnly: boolean) {
	const entryModules = runtimeOnly ? undefined : workersEntryModules(rootDir)
	const plain = runtimeOnly
		? (unstable_getMiniflareWorkerOptions(wranglerConfig, 'test')
				.workerOptions as PlainWorkerOptions)
		: undefined
	return mergeConfig(
		sharedProjectConfig,
		defineProject({
			plugins: [
				...(!runtimeOnly && process.env.KODY_TEST_MODULE_MAP_OUT
					? [workerMainExportTrackerPlugin(rootDir)]
					: []),
				...(runtimeOnly
					? [
							{
								name: 'kody-runtime-only',
								enforce: 'pre' as const,
								load(id: string) {
									if (
										id.split('?')[0]?.replaceAll('\\', '/') ===
										workerMain.replaceAll('\\', '/')
									) {
										throw new Error(
											'Use workers-unit for tests that load the real Worker entrypoint.',
										)
									}
								},
							},
						]
					: []),
				harfbuzzWorker(),
				...(entryModules ? [entryModules.plugin] : []),
				cloudflareTest({
					remoteBindings: false,
					wrangler: runtimeOnly
						? undefined
						: {
								configPath: wranglerConfig,
								environment: 'test',
							},
					miniflare: {
						...(plain && {
							assets: plain.assets,
							images: plain.images,
							compatibilityDate: plain.compatibilityDate,
							compatibilityFlags: plain.compatibilityFlags,
							d1Databases: plain.d1Databases,
							kvNamespaces: plain.kvNamespaces,
							modulesRules: plain.modulesRules,
							r2Buckets: plain.r2Buckets,
						}),
						serviceBindings: entryModules?.serviceBindings,
						// Schema for tests that seed real rows (users, orgs, credentials):
						// `applyD1Migrations(env.APP_DB, env.TEST_MIGRATIONS)`.
						bindings: {
							...plain?.bindings,
							TEST_MIGRATIONS: await readD1Migrations(
								resolve(rootDir, 'packages/worker/migrations'),
							),
							TEST_AUDIT_MIGRATIONS: await readD1Migrations(
								resolve(rootDir, 'packages/worker/audit-migrations'),
							),
							// Beat packages/worker/.env: wrangler loads that file as
							// secrets and can override env.test's SENTRY_ENVIRONMENT
							// (and inject a real SENTRY_DSN). mergeWorkerOptions applies
							// these bindings last so deliberate test faults never ingest.
							SENTRY_DSN: '',
							SENTRY_ENVIRONMENT: 'test',
						},
						// The test env's JOBS and HIGHLIGHT service bindings target
						// sibling workers that local `wrangler dev` runs alongside
						// the main worker. The pool only loads the main config, so
						// auxiliary workers (bundled by the global setups below)
						// serve those contracts.
						workers: runtimeOnly
							? []
							: [
									{
										name: 'kody-jobs-test',
										modules: true,
										scriptPath: resolve(
											rootDir,
											'.tmp/jobs-test-service/index.mjs',
										),
										compatibilityDate: '2025-06-01',
										d1Databases: ['JOBS_DB'],
									},
									{
										name: 'kody-highlight-test',
										modules: true,
										scriptPath: resolve(
											rootDir,
											'.tmp/highlight-test-service/index.mjs',
										),
										compatibilityDate: '2025-06-01',
									},
								],
					},
				}),
			],
			test: {
				name: runtimeOnly ? 'workers-unit-runtime' : 'workers-unit',
				isolate: true,
				include: runtimeOnly
					? [...workersRuntimeTestFiles]
					: ['**/*.workers.test.ts'],
				exclude: [
					...sharedTestExclude,
					...(process.env.KODY_WORKERS_TEST_GROUP === 'isolated'
						? registryTestFiles
						: []),
					...(runtimeOnly ? [] : workersRuntimeTestFiles),
				],
				testTimeout: workersTestTimeout,
				hookTimeout: workersHookTimeout,
				maxWorkers: workersMaxWorkers,
				setupFiles: [
					...(entryModules ? [entryModules.setupFile] : []),
					resolve(
						rootDir,
						'packages/worker/src/test-support/transfer-publication-schema.ts',
					),
				],
				globalSetup: [
					resolve(
						rootDir,
						runtimeOnly
							? 'tools/vitest-global-setup-node.ts'
							: 'tools/vitest-global-setup-workers.ts',
					),
				],
			},
		}),
	)
}

export default await workersUnitProject(false)
