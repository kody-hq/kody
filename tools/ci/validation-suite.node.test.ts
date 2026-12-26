import {
	existsSync,
	mkdtempDisposableSync,
	readdirSync,
	readFileSync,
	utimesSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { workersUnitTestArgs } from '../run-workers-tests.ts'
import {
	encodeTestModuleMapShard,
	mergeTestModuleMapShards,
	pickTestModuleMap,
} from '../test-module-map.ts'
import { readTestModuleMap } from '../vitest-related-observed.ts'
import { matchesUnitReport } from './unit-report.ts'
import { completeSelection } from './test-evidence.ts'
import {
	registryTestFiles,
	shardCounts,
	suiteEnvironment,
} from './validation-suite.ts'

const tree = 'a'.repeat(40)

test('shard evidence must cover the exact planned test IDs once each', () => {
	expect(completeSelection(['first', 'second'], ['second', 'first'])).toBe(true)
	for (const partial of [
		[],
		['first'],
		['first', 'first'],
		['first', 'other'],
		['first', 'second', 'extra'],
	]) {
		expect(completeSelection(['first', 'second'], partial)).toBe(false)
		expect(completeSelection(partial, ['first', 'second'])).toBe(false)
	}
	expect(completeSelection([], [])).toBe(false)
})

function makeShard(index: number, commit = String(index).repeat(40)) {
	const file = `${index}.workers.test.ts`
	return encodeTestModuleMapShard({
		tree,
		commit,
		shard: { index, count: 3 },
		projects: new Map([
			['workers-unit', new Map([[file, [file, 'shared.ts']]])],
		]),
	})
}

test('CI and agents run the same shards and the required live suite runs without Nx', () => {
	const manifest = parse(readFileSync('.github/workflows/validate.yml', 'utf8'))
	for (const [suite, count] of Object.entries(shardCounts)) {
		expect(manifest.jobs[suite].strategy.matrix.shard).toEqual(
			Array.from({ length: count }, (_, i) => i + 1),
		)
	}
	const registry = manifest.jobs.checks.steps.find(
		(s: { id?: string }) => s.id === 'registry',
	)
	expect(registry.run).toContain('pnpm run test:workers:registry')
	expect(registry['continue-on-error']).toBeUndefined()
	expect(registry.if).toContain('!cancelled()')
	expect(manifest.jobs.validate.needs).toContain('checks')
	expect(
		JSON.parse(readFileSync('package.json', 'utf8')).scripts[
			'test:workers:registry'
		],
	).toBe('node tools/run-workers-tests.ts --registry')
	expect(workersUnitTestArgs(undefined, 'registry').slice(-2)).toEqual(
		registryTestFiles,
	)
	expect(registryTestFiles.every((file) => existsSync(file))).toBe(true)
	expect(() => workersUnitTestArgs('1/2', 'registry')).toThrow(
		'one complete group',
	)
	expect(() => workersUnitTestArgs('1/2', 'unknown')).toThrow(
		'Unknown Workers test group',
	)
})

test('each job gets canonical inputs independent of a prior suite, checkout or local shard plan', () => {
	const dirty = {
		CI: 'true',
		KODY_UNIT_TEST_SHARD_SLOTS: '1,4',
		E2E_SHARD: '4/4',
		WORKERS_TEST_SHARD: '2/2',
		NODE_TEST_SHARD: '2/2',
		KODY_TEST_MODULE_MAP_OUT: '/other/path',
		KODY_WORKERS_TEST_GROUP: 'registry',
	}
	expect(suiteEnvironment('node', '1/2', dirty)).toEqual({
		CI: '1',
		NODE_TEST_SHARD: '1/2',
		KODY_TEST_MODULE_MAP_OUT: '.tmp/test-module-map/node-unit.json',
	})
	expect(suiteEnvironment('workers', '2/2', dirty)).toEqual({
		CI: '1',
		WORKERS_TEST_SHARD: '2/2',
		KODY_TEST_MODULE_MAP_OUT: '.tmp/test-module-map/workers-unit.json',
		KODY_WORKERS_TEST_GROUP: 'isolated',
	})
	expect(
		suiteEnvironment('e2e', '4/4', {
			...dirty,
			PLAYWRIGHT_BASE_URL: 'https://example.test',
		}),
	).toEqual({ CI: '1', E2E_SHARD: '4/4', VITE_KODY_PERF_PROBE: '1' })
	for (const shard of ['', '0/2', '1/1', '2/4', '3/2'])
		expect(() => suiteEnvironment('node', shard, {})).toThrow(/shard/i)
})

test('the two isolated reports and live report can be restored from distinct commits on the same tree', () => {
	const shards = [makeShard(1), makeShard(2), makeShard(3)]
	const map = mergeTestModuleMapShards(shards)
	expect(map?.commits).toEqual(shards.map((shard) => shard.commit))
	expect(map?.projects.get('workers-unit')?.size).toBe(3)
	expect(mergeTestModuleMapShards(shards.slice(0, 2))?.projects.size).toBe(0)
	expect(matchesUnitReport(shards[2], tree, 'workers', 3)).toBe(true)
	expect(matchesUnitReport(shards[2], tree, 'workers', 1)).toBe(false)
	expect(matchesUnitReport(shards[2], tree, 'node', 3)).toBe(false)
	expect(matchesUnitReport(shards[2], 'b'.repeat(40), 'workers', 3)).toBe(false)
})

test('mismatched trees, duplicate shards and broken observations cannot suppress a test', () => {
	const first = makeShard(1)
	const second = makeShard(2)
	for (const broken of [
		first,
		{ ...second, tree: null },
		{ ...second, tree: 'b'.repeat(40) },
		{ ...second, shard: { index: 4, count: 3 } },
		{ ...second, shard: { index: 2, count: 4 } },
		{ ...second, modules: ['../a.ts'] },
		{ ...second, modules: first.modules, projects: first.projects },
		{
			...second,
			projects: { 'workers-unit': { '2.workers.test.ts': [0, 345] } },
		},
		{ ...second, projects: { 'workers-unit': { '2.workers.test.ts': [1] } } },
	]) {
		expect(mergeTestModuleMapShards([first, broken, makeShard(3)])).toBeNull()
	}
})

test('pre-push ignores results from an unrelated branch even when no other run is available', () => {
	const current = mergeTestModuleMapShards([
		makeShard(1),
		makeShard(2),
		makeShard(3),
	])!
	const unrelated = { ...current, tree: 'b'.repeat(40) }
	const trees = new Set([tree])
	expect(pickTestModuleMap([unrelated, current], 'workers-unit', trees)).toBe(
		current,
	)
	expect(pickTestModuleMap([unrelated, null], 'workers-unit', trees)).toBeNull()
	expect(pickTestModuleMap([current], 'node-unit', trees)).toBeNull()
})

test('pre-push keeps a complete branch map when other branches fill the recent runs', () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'test-maps-'))
	const complete = [makeShard(1), makeShard(2), makeShard(3)]
	const prior = join(dir.path, 'run-1.json')
	writeFileSync(prior, JSON.stringify(complete))
	utimesSync(prior, 1, 1)
	const other = 'b'.repeat(40)
	const recent = Array.from({ length: 10 }, (_, index) => String(index + 2))
	for (const id of recent) {
		writeFileSync(
			join(dir.path, `run-${id}.json`),
			JSON.stringify(complete.map((shard) => ({ ...shard, tree: other }))),
		)
	}
	const read = (trees: Array<string>, ids: Array<string>) =>
		readTestModuleMap(dir.path, 'workers-unit', new Set(trees), ids)
	expect(read([tree], recent)?.tree).toBe(tree)
	expect(readdirSync(dir.path)).toHaveLength(10)
	expect(existsSync(prior)).toBe(true)
	const retained = recent.filter((id) =>
		existsSync(join(dir.path, `run-${id}.json`)),
	)
	expect(read([tree, other], retained)?.tree).toBe(other)
	expect(read([tree], [])?.tree).toBe(tree)
	expect(read(['c'.repeat(40)], [])).toBeNull()
	expect(
		readTestModuleMap(dir.path, 'node-unit', new Set([tree]), []),
	).toBeNull()
	writeFileSync(prior, JSON.stringify(complete.slice(0, 2)))
	expect(read([tree], [])).toBeNull()
	writeFileSync(prior, '{')
	expect(read([tree], [])).toBeNull()
})
