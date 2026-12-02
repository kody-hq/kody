import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
	chmodSync,
	existsSync,
	utimesSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	clearPackageGraphCache,
	createPackageGraphCache,
} from '../src/execution-context/package-graph-cache.ts'
import {
	fetchLocalPackageGraph,
	type LocalPackageGraph,
} from '../src/local-package-graph.ts'

const graph = (tag: string): LocalPackageGraph => ({
	modules: [
		{
			name: `kody:@acme/${tag}`,
			esModule: `export default ${JSON.stringify(tag)}`,
		},
		{ name: `wasm/${tag}.wasm`, wasm: new Uint8Array([0, 97, 115, 109]) },
	],
	imports: [`kody:@acme/${tag}`],
	packageBindings: {},
	packageIdsByImport: {},
	revision: tag.padEnd(64, '0'),
})

const scope = {
	apiUrl: 'https://kody.codes',
	requester: 'o_1:u_1',
	code: 'export default () => 1',
}

const tempDir = () =>
	join(mkdtempSync(join(tmpdir(), 'kody-graphs-')), 'graphs')
const createCache = (options: { maxEntries?: number } = {}) =>
	createPackageGraphCache({ dir: tempDir(), ...options })

test('a cached graph is served only to the same requester and code', () => {
	const cache = createCache()
	cache.slot(scope).set(graph('a'))
	assert.deepEqual(cache.slot(scope).get(), graph('a'))
	assert.equal(cache.slot({ ...scope, requester: 'o_1:u_2' }).get(), undefined)
	assert.equal(
		cache.slot({ ...scope, code: 'export default () => 2' }).get(),
		undefined,
	)
	assert.equal(
		cache.slot({ ...scope, apiUrl: 'https://other.example' }).get(),
		undefined,
	)
})

test('the cache is bounded and evicts the least recently used graph', async () => {
	const cache = createCache({ maxEntries: 2 })
	const code = (n: number) => ({ ...scope, code: `export default () => ${n}` })
	// File times are the recency order; keep them apart on coarse clocks.
	const tick = () => new Promise((resolve) => setTimeout(resolve, 25))
	cache.slot(code(1)).set(graph('1'))
	await tick()
	cache.slot(code(2)).set(graph('2'))
	await tick()
	assert.ok(cache.slot(code(1)).get())
	await tick()
	cache.slot(code(3)).set(graph('3'))
	assert.equal(cache.size, 2)
	assert.equal(cache.slot(code(2)).get(), undefined)
	assert.ok(cache.slot(code(1)).get())
	assert.ok(cache.slot(code(3)).get())
})

test('graphs persist across cache instances, skip graphs without a revision, and drop unreadable files', () => {
	const dir = tempDir()
	createPackageGraphCache({ dir }).slot(scope).set(graph('a'))
	const other = createPackageGraphCache({ dir })
	assert.deepEqual(other.slot(scope).get(), graph('a'))
	const noRevision = { ...scope, code: 'export default () => 2' }
	other.slot(noRevision).set({ ...graph('b'), revision: undefined })
	assert.equal(other.slot(noRevision).get(), undefined)
	assert.equal(other.size, 1)
	const [stored] = readdirSync(dir)
	writeFileSync(join(dir, stored!), '{')
	assert.equal(other.slot(scope).get(), undefined)
	assert.equal(other.size, 0, 'an unreadable entry is dropped')
	clearPackageGraphCache(dir)
	assert.equal(existsSync(dir), false)
	assert.equal(other.slot(scope).get(), undefined)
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

test('a cache directory that cannot be written leaves the graph unstored without throwing', () => {
	if (process.platform === 'win32' || process.getuid?.() === 0) return
	const dir = tempDir()
	mkdirSync(dir, { recursive: true })
	for (const mode of [0o500, 0o600]) {
		// 0o500 refuses writes; 0o600 also refuses traversal, so cleanup fails too.
		chmodSync(dir, mode)
		try {
			const cache = createPackageGraphCache({ dir })
			assert.doesNotThrow(() => cache.slot(scope).set(graph('a')))
			assert.equal(cache.slot(scope).get(), undefined)
		} finally {
			chmodSync(dir, 0o700)
		}
	}
})

test('kody logout deletes the package graph cache', async () => {
	const { runCli } = await import('../src/cli.js')
	const home = mkdtempSync(join(tmpdir(), 'kody-logout-home-'))
	const saved = {
		HOME: process.env.HOME,
		XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
		APPDATA: process.env.APPDATA,
		KODY_CACHE_DIR: process.env.KODY_CACHE_DIR,
		KODY_MCP_URL: process.env.KODY_MCP_URL,
	}
	process.env.HOME = home
	process.env.XDG_CONFIG_HOME = home
	process.env.APPDATA = home
	process.env.KODY_CACHE_DIR = join(home, 'cache')
	process.env.KODY_MCP_URL = 'http://127.0.0.1:9/mcp'
	try {
		const cache = createPackageGraphCache()
		cache.slot(scope).set(graph('a'))
		assert.equal(cache.size, 1)
		const code = await runCli(['logout', '--api-url', 'http://127.0.0.1:9'], {
			stdout: () => {},
			stderr: () => {},
		})
		assert.equal(code, 0)
		assert.equal(existsSync(join(home, 'cache', 'package-graphs')), false)
	} finally {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
	}
})

test('an origin that refuses knownRevision gets a plain request and serves the full graph', async () => {
	const bodies: Array<Record<string, unknown>> = []
	const fetchFn = (async (_url: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body)) as Record<string, unknown>
		bodies.push(body)
		if ('knownRevision' in body) {
			return Response.json(
				{ error: { code: 'invalid_parameters', message: 'knownRevision' } },
				{ status: 400 },
			)
		}
		return Response.json({
			modules: [{ name: hubImport, esModule: 'export default () => "hub"' }],
			imports: [hubImport],
			packageBindings: {},
			packageIdsByImport: {},
		})
	}) as typeof fetch
	const graph = await fetchLocalPackageGraph(graphRequest(fetchFn))
	assert.equal(bodies.length, 2)
	assert.equal('knownRevision' in bodies[1]!, false)
	assert.equal(graph.reused, undefined)
	assert.deepEqual(graph.modules, [
		{ name: hubImport, esModule: 'export default () => "hub"' },
	])
})

test('a 400 that is not about knownRevision is reported without a second request', async () => {
	let requests = 0
	const fetchFn = (async () => {
		requests += 1
		return Response.json(
			{ error: { code: 'invalid_parameters', message: 'graph too large' } },
			{ status: 400 },
		)
	}) as typeof fetch
	await assert.rejects(fetchLocalPackageGraph(graphRequest(fetchFn)))
	assert.equal(requests, 1)
})

test('a write reclaims temp files left by a write that died before its rename', () => {
	const dir = tempDir()
	mkdirSync(dir, { recursive: true })
	const stale = join(dir, 'dead.tmp')
	const fresh = join(dir, 'live.tmp')
	writeFileSync(stale, '{')
	writeFileSync(fresh, '{')
	const old = new Date(Date.now() - 10 * 60_000)
	utimesSync(stale, old, old)
	createPackageGraphCache({ dir }).slot(scope).set(graph('a'))
	assert.equal(existsSync(stale), false)
	assert.equal(
		existsSync(fresh),
		true,
		'an in-flight write keeps its temp file',
	)
})
