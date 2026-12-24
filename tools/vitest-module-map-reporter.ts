import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, relative } from 'node:path'
import { completeSelection, recordTests } from './ci/test-evidence.ts'
import type {
	Reporter,
	TestCase,
	TestModule,
	TestRunEndReason,
	TestSpecification,
	Vitest,
} from 'vitest/node'
import type {} from './vitest-module-map-setup.ts'
import {
	encodeTestModuleMapShard,
	testModuleMapOutEnv,
} from './test-module-map.ts'
import {
	createImportGraphCache,
	parseWorkerMainExports,
	pruneUnusedWorkerMainModules,
} from './test-module-map-worker-main.ts'
import { shardCounts } from './ci/validation-suite.ts'
import { unitTestSuite } from './unit-test-projects.ts'

/** Repo-relative path for a Vitest module ID, or null for deps and virtual modules. */
export function repoModulePath(root: string, moduleId: string) {
	const id = moduleId.replace(/[?#].*$/, '').replaceAll('\\', '/')
	const base = root.replaceAll('\\', '/').replace(/\/$/, '')
	if (!id.startsWith(`${base}/`) || id.includes('/node_modules/')) return null
	return relative(base, id).replaceAll('\\', '/')
}

export default class TestModuleMapReporter implements Reporter {
	#tests = new Map<string, { state: string; retries: number }>()
	#planned: Array<string> = []
	#vitest: Vitest | undefined

	async onTestRunStart(specs: ReadonlyArray<TestSpecification>) {
		const vitest = this.#vitest!
		// Vitest reports all specifications before its pool applies sharding.
		// Use the configured sequencer so we also cover weighted local runs.
		const selected = vitest.config.shard
			? await new vitest.config.sequence.sequencer(vitest).shard([...specs])
			: specs
		this.#planned = selected.map((s) => s.project.name + ':' + s.moduleId)
	}

	onTestCaseResult(test: TestCase) {
		this.#tests.set(test.id, {
			state: test.result().state,
			retries: test.diagnostic()?.retryCount ?? 0,
		})
	}
	#projects = new Map<string, Map<string, Array<string>>>()
	#workerMainExports: Map<string, string> | undefined
	#importGraphCache = createImportGraphCache()

	onInit(vitest: Vitest) {
		this.#vitest = vitest
	}

	#mainExports(root: string) {
		if (!this.#workerMainExports) {
			this.#workerMainExports = parseWorkerMainExports(root)
		}
		return this.#workerMainExports
	}

	onTestModuleEnd(testModule: TestModule) {
		const root = this.#vitest?.config.root ?? process.cwd()
		const test = repoModulePath(root, testModule.moduleId)
		if (!test) return
		const meta = testModule.meta()
		const rawLoaded = (meta.kodyEvaluatedModules ?? [])
			.map((id) => repoModulePath(root, id))
			.filter(
				(path): path is string =>
					path !== null && path !== 'tools/vitest-module-map-setup.ts',
			)
		// No record of the test itself means the graph was lost; leave it
		// unmapped so pre-push always runs it.
		if (!rawLoaded.includes(test)) return
		const project = testModule.project.name
		const loaded =
			project === 'workers-unit'
				? pruneUnusedWorkerMainModules({
						root,
						testFile: test,
						loaded: rawLoaded,
						usedMainExports: meta.kodyUsedMainExports,
						mainExports: this.#mainExports(root),
						cache: this.#importGraphCache,
					})
				: rawLoaded
		const suite = unitTestSuite(project)
		const tests = this.#projects.get(suite) ?? new Map()
		tests.set(test, loaded)
		this.#projects.set(suite, tests)
	}

	onTestRunEnd(
		modules: ReadonlyArray<TestModule>,
		_errors: ReadonlyArray<unknown>,
		reason: TestRunEndReason,
	) {
		const out = process.env[testModuleMapOutEnv]
		if (!out) return
		if (
			reason === 'passed' &&
			(process.env.NODE_TEST_SHARD || process.env.WORKERS_TEST_SHARD)
		) {
			const completed = modules.map((m) => m.project.name + ':' + m.moduleId)
			const ids = modules.flatMap((m) =>
				Array.from(m.children.allTests(), (test) => test.id),
			)
			if (
				!completeSelection(this.#planned, completed) ||
				!completeSelection(ids, this.#tests.keys())
			)
				throw new Error(
					'The unit shard did not report its complete test selection.',
				)
		}
		if (process.env.NODE_TEST_SHARD) recordTests('test-node', this.#tests)
		if (process.env.WORKERS_TEST_SHARD) recordTests('test-workers', this.#tests)
		const shard = this.#vitest?.config.shard
		const git = (rev: string) =>
			execFileSync('git', ['rev-parse', rev], { encoding: 'utf8' }).trim()
		const commit = git('HEAD')
		// The uncached registry run is the last shard for report consumers.
		// Vitest itself still divides the isolated files into two halves.
		const group = process.env.KODY_WORKERS_TEST_GROUP
		const workersCount = shardCounts.workers + 1
		mkdirSync(dirname(out), { recursive: true })
		writeFileSync(
			out,
			JSON.stringify(
				encodeTestModuleMapShard({
					commit,
					tree: git(`${commit}^{tree}`),
					shard:
						group === 'registry'
							? { index: workersCount, count: workersCount }
							: shard
								? {
										index: shard.index,
										count: group === 'isolated' ? workersCount : shard.count,
									}
								: null,
					projects: this.#projects,
				}),
			),
		)
	}
}
