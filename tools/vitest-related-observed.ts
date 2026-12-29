import { spawnSync } from 'node:child_process'
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import type { TestSpecification, Vitest } from 'vitest/node'
import { isExecutedDirectly } from './node-runtime.ts'
import { unitTestProjects } from './unit-test-projects.ts'
import {
	capPrePushTests,
	mergeTestModuleMapShards,
	pickTestModuleMap,
	prePushTestCaps,
	readFileOrNull,
	selectObservedTests,
	testModuleMapArtifactPrefix,
	type TestModuleMap,
	type TestModuleMapShard,
} from './test-module-map.ts'

/**
 * Pre-push unit tests for one project: the tests that loaded a pushed path in
 * a recent CI run (see `test-module-map.ts`), or `vitest related` without a
 * map, capped per project to the tests closest to the pushed paths.
 *
 *   node tools/vitest-related-observed.ts --project node-unit <paths...>
 */

const mapRepo = 'kody-hq/kody'
const selectionEnvName = 'KODY_PRE_PUSH_TEST_SELECTION'
// Newest Validate runs to look through for a tree in local history.
const scannedRuns = 10
const localHistoryDepth = 2000
// Setup files load in every test but are not import edges of any test file,
// so `vitest related` misses them.
const setupPathPrefix = 'packages/worker/src/test-support/'

function gh(args: ReadonlyArray<string>, timeout: number) {
	const result = spawnSync('gh', args, {
		encoding: 'utf8',
		timeout,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	return result.status === 0 ? result.stdout : null
}

function readShards(dir: string): Array<TestModuleMapShard> {
	const shards: Array<TestModuleMapShard> = []
	for (const entry of readdirSync(dir, {
		recursive: true,
		withFileTypes: true,
	})) {
		if (entry.isFile() && entry.name.endsWith('.json')) {
			shards.push(
				JSON.parse(readFileSync(join(entry.parentPath, entry.name), 'utf8')),
			)
		}
	}
	return shards
}

function cachedRunFiles(cacheDir: string) {
	try {
		return readdirSync(cacheDir)
			.filter((name) => /^run-\d+\.json$/.test(name))
			.map((name) => join(cacheDir, name))
			.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
	} catch {
		return []
	}
}

function downloadRunShards(runId: string, cached: string) {
	const existing = readFileOrNull(cached)
	if (existing)
		return JSON.parse(existing.toString('utf8')) as Array<TestModuleMapShard>
	const dir = mkdtempSync(join(dirname(cached), 'download-'))
	try {
		const ok = gh(
			[
				'run',
				'download',
				runId,
				'-R',
				mapRepo,
				'-p',
				`${testModuleMapArtifactPrefix}*`,
				'-D',
				dir,
			],
			120_000,
		)
		if (ok === null) return null
		const shards = readShards(dir)
		writeFileSync(cached, JSON.stringify(shards))
		return shards
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
}

function localTrees() {
	const result = spawnSync(
		'git',
		['log', `-${localHistoryDepth}`, '--format=%T', 'HEAD'],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
	)
	return new Set(result.status === 0 ? result.stdout.split('\n') : [])
}

/** Prefer the latest matching Validate run, then look at past downloads. */
function loadTestModuleMap(project: string) {
	const cacheDir = resolve('node_modules/.cache/kody/test-module-map')
	mkdirSync(cacheDir, { recursive: true })
	const runIds = gh(
		[
			'api',
			'-X',
			'GET',
			`repos/${mapRepo}/actions/artifacts`,
			'-f',
			`name=${testModuleMapArtifactPrefix}${project}-1`,
			'-f',
			`per_page=${scannedRuns}`,
			'--jq',
			// Same-repo runs only: a fork could upload a map that skips tests.
			'.artifacts[] | select((.expired | not) and .workflow_run.head_repository_id == .workflow_run.repository_id) | .workflow_run.id',
		],
		20_000,
	)
		?.split('\n')
		.filter(Boolean)
	return readTestModuleMap(cacheDir, project, localTrees(), runIds ?? [])
}

export function readTestModuleMap(
	cacheDir: string,
	project: string,
	trees: ReadonlySet<string>,
	runIds: ReadonlyArray<string>,
) {
	const checked = new Set<string>()
	let candidate: string | undefined
	function* maps() {
		for (const runId of runIds) {
			candidate = join(cacheDir, `run-${runId}.json`)
			checked.add(candidate)
			const shards = downloadRunShards(runId, candidate)
			yield shards && mergeTestModuleMapShards(shards)
		}
		// Other branches can fill GitHub's entire first page. Apply the same
		// project, shard and tree checks to the runs still on disk.
		for (const file of cachedRunFiles(cacheDir)) {
			if (checked.has(file)) continue
			candidate = file
			yield mergeTestModuleMapShards(JSON.parse(readFileSync(file, 'utf8')))
		}
	}
	let map: TestModuleMap | null = null
	try {
		map = pickTestModuleMap(maps(), project, trees)
	} catch {
		// A damaged download or local cache falls back to Vitest.
	}
	// Wait until selection finishes so new downloads can't evict this
	// branch's only usable run. Count that run toward the cache limit.
	const others = cachedRunFiles(cacheDir).filter(
		(file) => !map || file !== candidate,
	)
	for (const stale of others.slice(map ? scannedRuns - 1 : scannedRuns)) {
		try {
			rmSync(stale, { force: true })
		} catch {
			// Cache cleanup should never block a push.
		}
	}
	return map
}

function listTestFiles(files: ReadonlyArray<string>) {
	return files.map((file) => `  ${file}`).join('\n')
}

async function runCappedSpecs(input: {
	vitest: Vitest
	specs: ReadonlyArray<TestSpecification>
	root: string
	project: string
	pushed: ReadonlyArray<string>
}) {
	const { vitest, project } = input
	const byPath = new Map(
		input.specs.map((spec) => [
			relative(input.root, spec.moduleId).replaceAll('\\', '/'),
			spec,
		]),
	)
	const cap = prePushTestCaps[project] ?? Number.POSITIVE_INFINITY
	const { run, skipped } = capPrePushTests({
		selected: [...byPath.keys()],
		pushed: input.pushed,
		cap,
	})
	if (run.length === 0) {
		console.log(`pre-push: no ${project} tests to run`)
		return 0
	}
	console.log(
		`pre-push: running ${run.length} ${project} test file${run.length === 1 ? '' : 's'}:\n${listTestFiles(run)}`,
	)
	if (skipped.length > 0) {
		console.log(
			`pre-push: skipped ${skipped.length} more related ${project} test file${skipped.length === 1 ? '' : 's'} (cap ${cap}, closest to the pushed paths first); CI runs the full suite:\n${listTestFiles(skipped)}`,
		)
	}
	await vitest.standalone()
	await vitest.runTestSpecifications(run.map((path) => byPath.get(path)!))
	return vitest.state.getCountOfFailedTests() > 0 ||
		vitest.state.getUnhandledErrors().length > 0 ||
		(process.exitCode !== undefined && process.exitCode !== 0)
		? 1
		: 0
}

async function main() {
	const args = process.argv.slice(2)
	const projectIndex = args.indexOf('--project')
	const project = projectIndex === -1 ? undefined : args[projectIndex + 1]
	if (!project) {
		console.error('vitest-related-observed: expected --project <name>')
		return 1
	}
	const root = process.cwd()
	const pushed = args
		.filter((_, index) => index !== projectIndex && index !== projectIndex + 1)
		.map((path) => relative(root, resolve(path)).replaceAll('\\', '/'))
	const forceRelated = process.env[selectionEnvName] === 'related'
	const map = forceRelated ? null : loadTestModuleMap(project)
	const observed = map?.projects.get(project)
	const { createVitest } = await import('vitest/node')
	const options = {
		project: unitTestProjects(project),
		run: true,
		watch: false,
		passWithNoTests: true,
	}

	if (map && observed) {
		const vitest = await createVitest('test', options)
		try {
			const specs = await vitest.globTestSpecifications()
			const byPath = new Map(
				specs.map((spec) => [
					relative(root, spec.moduleId).replaceAll('\\', '/'),
					spec,
				]),
			)
			const { selected, unmapped } = selectObservedTests({
				observed,
				testFiles: [...byPath.keys()],
				changed: new Set(pushed),
			})
			console.log(
				`pre-push: ${selected.length} of ${byPath.size} ${project} test files loaded one of ${pushed.length} pushed path${pushed.length === 1 ? '' : 's'} in tree ${map.tree.slice(0, 12)}` +
					(unmapped.length > 0 ? ` (${unmapped.length} new or unmapped)` : '') +
					`. ${selectionEnvName}=related uses vitest related instead.`,
			)
			return await runCappedSpecs({
				vitest,
				specs: selected.map((path) => byPath.get(path)!),
				root,
				project,
				pushed,
			})
		} finally {
			await vitest.close()
		}
	}

	const touchesSetup = pushed.some((path) => path.startsWith(setupPathPrefix))
	console.log(
		touchesSetup
			? `pre-push: no CI test module map for ${project}; every ${project} test is related because ${setupPathPrefix} changed`
			: forceRelated
				? `pre-push: ${selectionEnvName}=related; using vitest related`
				: `pre-push: no matching CI test module map for ${project}; using vitest related`,
	)
	const vitest = await createVitest('test', {
		...options,
		...(touchesSetup
			? {}
			: { related: pushed.map((path) => resolve(root, path)) }),
	})
	try {
		const specs = touchesSetup
			? await vitest.globTestSpecifications()
			: await vitest.getRelevantTestSpecifications()
		return await runCappedSpecs({ vitest, specs, root, project, pushed })
	} finally {
		await vitest.close()
	}
}

if (isExecutedDirectly(import.meta.url)) {
	process.exitCode = await main()
}
