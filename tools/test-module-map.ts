import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Which repo modules each test file evaluated in a CI run. Pre-push selects
 * tests from this instead of `vitest related`, whose import graph follows the
 * lazy `import()` edges in `builtin-domains.ts` and so relates a one-line
 * capability change to ~1,000 tests that never load it (#4995, #5062).
 */

export const testModuleMapOutEnv = 'KODY_TEST_MODULE_MAP_OUT'
export const testModuleMapArtifactPrefix = 'test-module-map-'

type Shard = { index: number; count: number }

/**
 * One CI shard's observations. Readers check `version` before decoding, so a
 * format change bumps it. `modules` dedupes paths and `projects` index into
 * it. `tree` is the tested git tree: a PR run tests a merge commit nobody has locally, but
 * its tree is the tree of the squash commit that lands on `main`.
 */
export type TestModuleMapShard = {
	version: 2
	commit: string
	tree: string | null
	shard: Shard | null
	modules: Array<string>
	projects: Record<string, Record<string, Array<number>>>
}

export type TestModuleMap = {
	commits: ReadonlyArray<string>
	tree: string
	projects: Map<string, Map<string, ReadonlySet<string>>>
}

export function readFileOrNull(path: string) {
	try {
		return readFileSync(path)
	} catch {
		return null
	}
}

export function encodeTestModuleMapShard(input: {
	commit: string
	tree: string | null
	shard: Shard | null
	projects: ReadonlyMap<string, ReadonlyMap<string, Iterable<string>>>
}): TestModuleMapShard {
	const modules: Array<string> = []
	const indexes = new Map<string, number>()
	const indexOf = (path: string) => {
		let index = indexes.get(path)
		if (index === undefined) {
			index = modules.push(path) - 1
			indexes.set(path, index)
		}
		return index
	}
	const projects: TestModuleMapShard['projects'] = {}
	for (const [project, tests] of input.projects) {
		const encoded: Record<string, Array<number>> = {}
		for (const [test, loaded] of tests) {
			encoded[test] = [...new Set(loaded)].map(indexOf)
		}
		projects[project] = encoded
	}
	return {
		version: 2,
		commit: input.commit,
		tree: input.tree,
		shard: input.shard,
		modules,
		projects,
	}
}

const gitObject = /^[a-f0-9]{40}$/

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function repoPath(path: unknown): path is string {
	return (
		typeof path === 'string' &&
		path.length > 0 &&
		!path.startsWith('/') &&
		!path.includes('\\') &&
		!path.split('/').includes('..') &&
		posix.normalize(path) === path
	)
}

// Never use a partial or malformed map to rule a test out of pre-push.
export function isTestModuleMapShard(
	value: unknown,
): value is TestModuleMapShard {
	if (
		!record(value) ||
		value.version !== 2 ||
		typeof value.commit !== 'string' ||
		!gitObject.test(value.commit) ||
		typeof value.tree !== 'string' ||
		!gitObject.test(value.tree)
	)
		return false
	const { shard, projects, modules } = value
	if (
		shard !== null &&
		!(
			record(shard) &&
			typeof shard.index === 'number' &&
			typeof shard.count === 'number' &&
			Number.isSafeInteger(shard.index) &&
			Number.isSafeInteger(shard.count) &&
			shard.index >= 1 &&
			shard.index <= shard.count
		)
	)
		return false
	if (!Array.isArray(modules) || !modules.every(repoPath) || !record(projects))
		return false
	return Object.entries(projects).every(
		([name, tests]) =>
			(name === 'node-unit' || name === 'workers-unit') &&
			record(tests) &&
			Object.entries(tests).every(
				([file, loaded]) =>
					repoPath(file) &&
					Array.isArray(loaded) &&
					loaded.every(
						(index) =>
							Number.isSafeInteger(index) &&
							index >= 0 &&
							index < modules.length,
					) &&
					loaded.some((index) => modules[index] === file),
			),
	)
}

/**
 * Merges one run's shards. A project is kept only when every one of its shards
 * is present, so a test is never mistaken for one that loads nothing.
 */
export function mergeTestModuleMapShards(
	shards: ReadonlyArray<TestModuleMapShard>,
): TestModuleMap | null {
	// The producer can be a local merge, a PR merge or its squash on main.
	// Only identical source trees may contribute to one import graph.
	const tree = shards[0]?.tree
	if (!tree || !gitObject.test(tree)) return null
	const commits = new Set<string>()
	const seen = new Map<string, { count: number; indexes: Set<number> }>()
	const projects = new Map<string, Map<string, ReadonlySet<string>>>()
	for (const shard of shards) {
		if (!isTestModuleMapShard(shard) || shard.tree !== tree) return null
		commits.add(shard.commit)
		for (const [project, tests] of Object.entries(shard.projects)) {
			const count = shard.shard?.count ?? 1
			const entry = seen.get(project) ?? { count, indexes: new Set() }
			if (entry.count !== count || entry.indexes.has(shard.shard?.index ?? 1))
				return null
			entry.indexes.add(shard.shard?.index ?? 1)
			seen.set(project, entry)
			const merged = projects.get(project) ?? new Map()
			for (const [test, loaded] of Object.entries(tests)) {
				if (merged.has(test)) return null
				merged.set(test, new Set(loaded.map((index) => shard.modules[index]!)))
			}
			projects.set(project, merged)
		}
	}
	for (const [project, { count, indexes }] of seen) {
		if (indexes.size !== count) projects.delete(project)
	}
	return { commits: [...commits], tree, projects }
}

/**
 * Use the newest map in this branch's history. Another branch may have
 * removed imports that are still important here. Fall back to Vitest then.
 */
export function pickTestModuleMap(
	maps: Iterable<TestModuleMap | null>,
	project: string,
	localTrees: ReadonlySet<string>,
): TestModuleMap | null {
	for (const map of maps) {
		if (map?.projects.has(project) && localTrees.has(map.tree)) return map
	}
	return null
}

/**
 * Tests that loaded a pushed module in the mapped run, plus tests the map has
 * not seen (new files). Import edges added since the mapped run are not
 * followed: nightly validation runs the full suites.
 */
export function selectObservedTests(input: {
	observed: ReadonlyMap<string, ReadonlySet<string>>
	testFiles: ReadonlyArray<string>
	changed: ReadonlySet<string>
}) {
	const selected: Array<string> = []
	const unmapped: Array<string> = []
	for (const file of input.testFiles) {
		const loaded = input.observed.get(file)
		if (!loaded) {
			selected.push(file)
			unmapped.push(file)
			continue
		}
		if (input.changed.has(file)) {
			selected.push(file)
			continue
		}
		for (const path of input.changed) {
			if (loaded.has(path)) {
				selected.push(file)
				break
			}
		}
	}
	return { selected, unmapped }
}

/**
 * Pre-push test files per project. A shared module (a run log, a search tool
 * definition) relates to most of a project, so above the cap the hook keeps
 * the closest tests and leaves the rest to nightly validation.
 */
export const prePushTestCaps: Readonly<Record<string, number>> = {
	'node-unit': 32,
	'workers-unit': 12,
}

const testFileSuffixPattern = /\.test\.[cm]?[jt]sx?$/
const sourceExtensionPattern = /\.[cm]?[jt]sx?$/

function directorySegments(path: string) {
	const dir = posix.dirname(path)
	return dir === '.' ? [] : dir.split('/')
}

/**
 * 0 for a pushed test, 1 for a test named after a pushed module
 * (`run-log-do.ts` and `run-log-do.workers.test.ts`), then 2 plus the number
 * of directory steps to the nearest pushed path.
 */
function prePushTestDistance(testFile: string, pushed: ReadonlyArray<string>) {
	if (pushed.includes(testFile)) return 0
	const testStem = posix.basename(testFile).replace(testFileSuffixPattern, '')
	const testDir = directorySegments(testFile)
	let best = Number.POSITIVE_INFINITY
	for (const path of pushed) {
		const stem = posix.basename(path).replace(sourceExtensionPattern, '')
		const pushedDir = directorySegments(path)
		let shared = 0
		while (
			shared < testDir.length &&
			shared < pushedDir.length &&
			testDir[shared] === pushedDir[shared]
		) {
			shared++
		}
		const steps = testDir.length + pushedDir.length - 2 * shared
		if (steps === 0 && (testStem === stem || testStem.startsWith(`${stem}.`))) {
			return 1
		}
		best = Math.min(best, 2 + steps)
	}
	return best
}

/** The `cap` selected tests closest to the pushed paths, and the rest. */
export function capPrePushTests(input: {
	selected: ReadonlyArray<string>
	pushed: ReadonlyArray<string>
	cap: number
	importDistance?: ReadonlyMap<string, number>
}) {
	const ranked = input.selected
		.map((file) => ({
			file,
			hops: input.pushed.includes(file)
				? 0
				: (input.importDistance?.get(file) ?? Number.MAX_SAFE_INTEGER),
			distance: prePushTestDistance(file, input.pushed),
		}))
		.sort(
			(a, b) =>
				a.hops - b.hops ||
				a.distance - b.distance ||
				a.file.localeCompare(b.file),
		)
		.map((entry) => entry.file)
	// Every edited test is required, even in a change larger than the cap.
	const limit = Math.max(
		input.cap,
		ranked.filter((file) => input.pushed.includes(file)).length,
	)
	return {
		run: ranked.slice(0, limit),
		skipped: ranked.slice(limit),
	}
}

/**
 * Extra Vitest args that record the map when `KODY_TEST_MODULE_MAP_OUT` is set.
 * The config adds `vitest-module-map-setup.ts` to setupFiles in that case.
 */
export function testModuleMapVitestArgs(env: NodeJS.ProcessEnv = process.env) {
	if (!env[testModuleMapOutEnv]) return []
	return [
		'--reporter=default',
		...(env.GITHUB_ACTIONS === 'true' ? ['--reporter=github-actions'] : []),
		`--reporter=${fileURLToPath(new URL('./vitest-module-map-reporter.ts', import.meta.url))}`,
	]
}
