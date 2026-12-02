import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPackageGraphCache } from '../src/execution-context/package-graph-cache.ts'
import {
	fetchLocalPackageGraph,
	type LocalPackageGraph,
} from '../src/local-package-graph.ts'

const graph = (tag: string) =>
	({
		modules: [{ path: tag }],
		imports: [],
		packageBindings: {},
		packageIdsByImport: {},
	}) as unknown as LocalPackageGraph

const scope = {
	apiUrl: 'https://kody.codes',
	userId: 'u_1',
	orgId: 'o_1',
	code: 'export default () => 1',
}

test('a cached graph is served only to the same requester, org and code', () => {
	const cache = createPackageGraphCache()
	cache.slot(scope).set(graph('a'))
	assert.deepEqual(cache.slot(scope).get(), graph('a'))
	assert.equal(cache.slot({ ...scope, userId: 'u_2' }).get(), undefined)
	assert.equal(cache.slot({ ...scope, orgId: 'o_2' }).get(), undefined)
	assert.equal(
		cache.slot({ ...scope, code: 'export default () => 2' }).get(),
		undefined,
	)
	assert.equal(
		cache.slot({ ...scope, apiUrl: 'https://other.example' }).get(),
		undefined,
	)
})

test('the cache is bounded and evicts the least recently used graph', () => {
	const cache = createPackageGraphCache({ maxEntries: 2 })
	const code = (n: number) => ({ ...scope, code: `export default () => ${n}` })
	cache.slot(code(1)).set(graph('1'))
	cache.slot(code(2)).set(graph('2'))
	assert.ok(cache.slot(code(1)).get())
	cache.slot(code(3)).set(graph('3'))
	assert.equal(cache.size, 2)
	assert.equal(cache.slot(code(2)).get(), undefined)
	assert.ok(cache.slot(code(1)).get())
	assert.ok(cache.slot(code(3)).get())
})

const revision = 'a'.repeat(64)
const hubImport = 'kody:@acme/hub/run'
const cachedGraph: LocalPackageGraph = {
	modules: [
		{ name: hubImport, esModule: 'export default () => "hub"' },
		{ name: 'runtime.js', esModule: 'export const bindings = "old"' },
	],
	imports: [hubImport],
	packageBindings: { 'pkg-hub': 'kpb1.old' },
	packageIdsByImport: { [hubImport]: 'pkg-hub' },
	revision,
}

function graphOrigin(answer: Record<string, unknown>) {
	const bodies: Array<Record<string, unknown>> = []
	const fetchFn = (async (_url: unknown, init?: RequestInit) => {
		bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
		return Response.json({
			imports: [hubImport],
			packageIdsByImport: { [hubImport]: 'pkg-hub' },
			packageBindings: { 'pkg-hub': 'kpb1.new' },
			warnings: [],
			...answer,
		})
	}) as typeof fetch
	return { bodies, fetchFn }
}

const graphRequest = (fetchFn: typeof fetch) => ({
	apiUrl: 'https://kody.codes',
	token: 'kody_test_token',
	fetchFn,
	code: `import run from '${hubImport}'\nexport default () => run()`,
	cached: cachedGraph,
})

test('an unchanged revision keeps cached module text and takes the fresh runtime shim and bindings', async () => {
	const { bodies, fetchFn } = graphOrigin({
		modules: [
			{ name: 'runtime.js', esModule: 'export const bindings = "new"' },
		],
		revision,
		unchanged: true,
	})
	const graph = await fetchLocalPackageGraph(graphRequest(fetchFn))
	assert.equal(bodies[0]?.knownRevision, revision)
	assert.equal(graph.reused, true)
	assert.equal(graph.revision, revision)
	assert.deepEqual(graph.packageBindings, { 'pkg-hub': 'kpb1.new' })
	assert.deepEqual(graph.modules, [
		{ name: hubImport, esModule: 'export default () => "hub"' },
		{ name: 'runtime.js', esModule: 'export const bindings = "new"' },
	])
})

test('a new revision replaces the cached graph', async () => {
	const next = 'b'.repeat(64)
	const { fetchFn } = graphOrigin({
		modules: [{ name: hubImport, esModule: 'export default () => "hub v2"' }],
		revision: next,
	})
	const graph = await fetchLocalPackageGraph(graphRequest(fetchFn))
	assert.equal(graph.reused, undefined)
	assert.equal(graph.revision, next)
	assert.deepEqual(graph.modules, [
		{ name: hubImport, esModule: 'export default () => "hub v2"' },
	])
})

test('an unchanged answer for a different revision is not merged into the cached graph', async () => {
	const { fetchFn } = graphOrigin({
		modules: [
			{ name: 'runtime.js', esModule: 'export const bindings = "new"' },
		],
		revision: 'c'.repeat(64),
		unchanged: true,
	})
	await assert.rejects(
		fetchLocalPackageGraph(graphRequest(fetchFn)),
		/omitted modules for kody:@acme\/hub\/run/,
	)
})
