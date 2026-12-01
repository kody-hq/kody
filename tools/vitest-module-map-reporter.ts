import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { Reporter, TestModule, Vitest } from 'vitest/node'
import type {} from './vitest-module-map-setup.ts'
import {
	encodeTestModuleMapShard,
	gitBlobHash,
	readFileOrNull,
	testModuleMapOutEnv,
} from './test-module-map.ts'
import {
	createImportGraphCache,
	parseWorkerMainExports,
	pruneUnusedWorkerMainModules,
} from './test-module-map-worker-main.ts'

/** Repo-relative path for a Vitest module ID, or null for deps and virtual modules. */
export function repoModulePath(root: string, moduleId: string) {
	const id = moduleId.replace(/[?#].*$/, '').replaceAll('\\', '/')
	const base = root.replaceAll('\\', '/').replace(/\/$/, '')
	if (!id.startsWith(`${base}/`) || id.includes('/node_modules/')) return null
	return relative(base, id).replaceAll('\\', '/')
}

export default class TestModuleMapReporter implements Reporter {
	#vitest: Vitest | undefined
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
		const tests = this.#projects.get(project) ?? new Map()
		tests.set(test, loaded)
		this.#projects.set(project, tests)
	}

	onTestRunEnd() {
		const out = process.env[testModuleMapOutEnv]
		if (!out) return
		const root = this.#vitest?.config.root ?? process.cwd()
		const shard = this.#vitest?.config.shard
		const git = (rev: string) =>
			execFileSync('git', ['rev-parse', rev], { encoding: 'utf8' }).trim()
		const commit = process.env.GITHUB_SHA ?? git('HEAD')
		mkdirSync(dirname(out), { recursive: true })
		writeFileSync(
			out,
			JSON.stringify(
				encodeTestModuleMapShard({
					commit,
					tree: git(`${commit}^{tree}`),
					shard: shard ? { index: shard.index, count: shard.count } : null,
					projects: this.#projects,
					hashOf: (path) => gitBlobHash(readFileOrNull(join(root, path))),
				}),
			),
		)
	}
}
