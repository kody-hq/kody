import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
	chmodSync,
	existsSync,
	utimesSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
	clearPackageGraphCache,
	createPackageGraphCache,
} from '../src/execution-context/package-graph-cache.ts'
import { runLocalExecute } from '../src/local-execute.ts'
import {
	fetchLocalPackageGraph,
	LocalPackageGraphError,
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
	imports: ['kody:@acme/a'],
}

const tempDir = () =>
	join(mkdtempSync(join(tmpdir(), 'kody-graphs-')), 'graphs')
const createCache = (options: { maxEntries?: number } = {}) =>
	createPackageGraphCache({ dir: tempDir(), ...options })

test('a cached graph is served only to the same API, requester and imports', () => {
	const cache = createCache()
	cache.slot(scope).set(graph('a'))
	assert.deepEqual(cache.slot(scope).get(), graph('a'))
	assert.equal(cache.slot({ ...scope, requester: 'o_1:u_2' }).get(), undefined)
	assert.equal(
		cache.slot({ ...scope, apiUrl: 'https://other.example' }).get(),
		undefined,
	)
	for (const imports of [
		[],
		['kody:@acme/b'],
		['kody:@acme/a', 'kody:@acme/b'],
		['kody:@acme/a/sub'],
		['kody:@acme/a,kody:@acme/b'],
	]) {
		assert.equal(cache.slot({ ...scope, imports }).get(), undefined)
	}
	assert.equal(cache.size, 1)
})

test('import order and repeated imports name the same slot', () => {
	const cache = createCache()
	const imports = ['kody:@acme/b', 'kody:@acme/a', 'kody:@zeta/c']
	cache.slot({ ...scope, imports }).set(graph('a'))
	for (const same of [
		['kody:@acme/a', 'kody:@acme/b', 'kody:@zeta/c'],
		['kody:@zeta/c', 'kody:@acme/b', 'kody:@acme/a', 'kody:@acme/b'],
	]) {
		assert.deepEqual(cache.slot({ ...scope, imports: same }).get(), graph('a'))
	}
	assert.equal(cache.size, 1)
})

test('the cache is bounded and evicts the least recently used graph', async () => {
	const cache = createCache({ maxEntries: 2 })
	const code = (n: number) => ({ ...scope, imports: [`kody:@acme/p${n}`] })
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
	const noRevision = { ...scope, imports: ['kody:@acme/b'] }
	other.slot(noRevision).set({ ...graph('b'), revision: undefined })
	assert.equal(other.slot(noRevision).get(), undefined)
	assert.equal(other.size, 1)
	const [stored] = readdirSync(dir)
	writeFileSync(join(dir, stored!), '{')
	assert.equal(other.slot(scope).get(), undefined)
	assert.equal(other.size, 0, 'an unreadable entry is dropped')
	// A file that parses but is not a stored graph (an older or foreign format).
	for (const foreign of [
		'null',
		'[]',
		JSON.stringify({ modules: [], imports: [] }),
		JSON.stringify({ revision: 'r', imports: [], modules: [{ name: 'a' }] }),
		JSON.stringify({ revision: 'r', modules: 'kody:@acme/a', imports: [] }),
	]) {
		other.slot(scope).set(graph('a'))
		writeFileSync(join(dir, readdirSync(dir)[0]!), foreign)
		assert.equal(other.slot(scope).get(), undefined, foreign)
		assert.equal(other.size, 0, foreign)
	}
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

const shimName = '.__kody_virtual__/runtime.js'
const moduleBytes = 100_000

/**
 * Stands in for origin the way the server answers: the revision is a digest
 * of the org, the sorted imports and each package's published version, access
 * is checked on every request, and a matching `knownRevision` gets only the
 * runtime shim.
 */
function createOrigin() {
	const versions = new Map<string, number>()
	const refused = new Set<string>()
	const requests: Array<{
		org: string
		origin: string
		imports: Array<string>
		knownRevision: string | undefined
		unchanged: boolean
		status: number
		responseBytes: number
	}> = []
	const fetchFn = (async (input: URL | string, init?: RequestInit) => {
		const url = new URL(String(input))
		assert.equal(url.pathname, '/v1/local-execute/package-graph')
		const org = url.searchParams.get('org') ?? ''
		const body = JSON.parse(String(init?.body)) as {
			code: string
			imports: Array<string>
			knownRevision?: string
		}
		// Origin reads the imports from the posted entry, in any order.
		const imports = [...body.code.matchAll(/^import "(.+)"$/gm)]
			.map((match) => match[1]!)
			.sort()
		const answer = (status: number, payload: unknown, unchanged = false) => {
			const text = JSON.stringify(payload)
			requests.push({
				org,
				origin: url.origin,
				imports,
				knownRevision: body.knownRevision,
				unchanged,
				status,
				responseBytes: Buffer.byteLength(text),
			})
			return new Response(text, {
				status,
				headers: { 'content-type': 'application/json' },
			})
		}
		const denied = imports.find((name) => refused.has(`${org} ${name}`))
		if (denied) {
			return answer(403, {
				error: {
					code: 'forbidden',
					message: `You no longer have access to ${denied}.`,
				},
			})
		}
		const revision = createHash('sha256')
			.update(
				JSON.stringify([
					url.origin,
					org,
					imports.map((name) => [name, versions.get(name) ?? 1]),
				]),
			)
			.digest('hex')
		const shim = {
			name: shimName,
			esModule: `export const signedFor = ${JSON.stringify(org)}\n`,
		}
		const common = {
			imports,
			warnings: [],
			packageBindings: {},
			packageIdsByImport: {},
		}
		if (imports.length === 0) return answer(200, { ...common, modules: [shim] })
		if (body.knownRevision === revision) {
			return answer(
				200,
				{ ...common, modules: [shim], revision, unchanged: true },
				true,
			)
		}
		return answer(200, {
			...common,
			modules: [
				...imports.map((name) => ({
					name,
					esModule: `/*${'x'.repeat(moduleBytes)}*/\nexport default ${JSON.stringify(`${name} v${versions.get(name) ?? 1}`)}\n`,
				})),
				shim,
			],
			revision,
		})
	}) as typeof fetch
	return {
		fetchFn,
		requests,
		publish: (name: string) =>
			versions.set(name, (versions.get(name) ?? 1) + 1),
		revoke: (org: string, name: string) => refused.add(`${org} ${name}`),
	}
}

/**
 * A stand-in for workerd that only records that it was started, so a test
 * can tell whether a run got as far as starting the module.
 */
function createRunMarker() {
	const dir = mkdtempSync(join(tmpdir(), 'kody-graph-key-'))
	const marker = join(dir, 'started')
	const workerdPath = join(dir, 'workerd')
	writeFileSync(workerdPath, `#!/bin/sh\necho started >> '${marker}'\nexit 1\n`)
	chmodSync(workerdPath, 0o755)
	return {
		workerdPath,
		starts: () =>
			existsSync(marker)
				? readFileSync(marker, 'utf8').trim().split('\n').length
				: 0,
	}
}

function createHarness() {
	const dir = join(mkdtempSync(join(tmpdir(), 'kody-graph-key-')), 'graphs')
	const cache = createPackageGraphCache({ dir })
	const origin = createOrigin()
	const marker = createRunMarker()
	/** One local execute, wired to the cache the way the CLI wires it. */
	const run = async (
		code: string,
		options: { org?: string; apiUrl?: string; cached?: boolean } = {},
	) => {
		const org = options.org ?? 'acme'
		const apiUrl = options.apiUrl ?? 'https://api.kody.test'
		const before = origin.requests.length
		let error: unknown
		try {
			await runLocalExecute({
				code,
				token: 'kody_tok_good',
				apiUrl,
				org,
				fetchFn: origin.fetchFn,
				workerdPath: marker.workerdPath,
				...(options.cached === false
					? {}
					: {
							packageGraphCache: (imports: ReadonlyArray<string>) =>
								cache.slot({ apiUrl, requester: org, imports }),
						}),
			})
		} catch (caught) {
			error = caught
		}
		const made = origin.requests.slice(before)
		assert.equal(made.length, 1, 'origin is asked exactly once per run')
		return { request: made[0]!, error }
	}
	return { dir, cache, origin, marker, run }
}

const greet = 'kody:@acme/hub/greet'
const other = 'kody:@acme/hub/other'
const source = (body: string, imports: Array<string> = [greet]) =>
	`${imports.map((name, index) => `import m${index} from '${name}'`).join('\n')}\nexport default async () => ${body}\n`

const skipWithoutShell = { skip: process.platform === 'win32' }

test(
	'new source with the same imports revalidates the cached graph instead of downloading it again',
	skipWithoutShell,
	async () => {
		const { cache, marker, run } = createHarness()
		const first = await run(source('"first"'))
		assert.equal(first.request.knownRevision, undefined)
		assert.equal(first.request.unchanged, false)
		assert.ok(first.request.responseBytes > moduleBytes)
		const second = await run(
			`// A new attempt: only the body differs.\n${source('"second"')}`,
		)
		assert.equal(second.request.unchanged, true)
		assert.ok(second.request.responseBytes < 1_000)
		// Order, repeats and quoting of the import statements do not matter.
		await run(source('"a"', [other, greet]))
		const reordered = await run(
			`import a from "${greet}"\nimport b from '${other}'\nimport c from '${greet}'\nexport default async () => [a, b, c]\n`,
		)
		assert.equal(reordered.request.unchanged, true)
		assert.equal(cache.size, 2)
		assert.equal(marker.starts(), 4, 'every run went on to start the module')
	},
)

test(
	'a graph is never offered for a different import set, org or API',
	skipWithoutShell,
	async () => {
		const { cache, origin, run } = createHarness()
		await run(source('1'))
		const runs = [
			await run(source('1', [other])),
			await run(source('1', [greet, other])),
			await run(source('1'), { org: 'rival' }),
			await run(source('1'), { apiUrl: 'https://staging.kody.test' }),
			await run('export default async () => 1\n'),
		]
		for (const { request } of runs) {
			assert.equal(request.knownRevision, undefined)
			assert.equal(request.unchanged, false)
		}
		// One slot per import set, org and API. A module without imports has no
		// revision, so nothing is stored for it.
		assert.equal(cache.size, 5)
		assert.equal(new Set(origin.requests.map((r) => r.org)).size, 2)
	},
)

test(
	'a newly published version replaces the cached graph',
	skipWithoutShell,
	async () => {
		const { cache, origin, run } = createHarness()
		const first = await run(source('1'))
		const slot = cache.slot({
			apiUrl: 'https://api.kody.test',
			requester: 'acme',
			imports: [greet],
		})
		const stored = slot.get()
		assert.match(JSON.stringify(stored?.modules), /hub\/greet v1/)
		origin.publish(greet)
		const second = await run(source('2'))
		assert.equal(second.request.knownRevision, stored?.revision)
		assert.equal(second.request.unchanged, false)
		assert.ok(second.request.responseBytes >= first.request.responseBytes)
		const replaced = slot.get()
		assert.notEqual(replaced?.revision, stored?.revision)
		assert.match(JSON.stringify(replaced?.modules), /hub\/greet v2/)
		assert.doesNotMatch(JSON.stringify(replaced?.modules), /hub\/greet v1/)
		assert.equal(cache.size, 1)
		assert.equal((await run(source('3'))).request.unchanged, true)
	},
)

test(
	'losing access fails the run the same way with or without a cached graph, and the module never starts',
	skipWithoutShell,
	async () => {
		const { marker, origin, run } = createHarness()
		await run(source('1'))
		assert.equal(marker.starts(), 1)
		origin.revoke('acme', greet)
		const cached = await run(source('2'))
		const uncached = await run(source('2'), { cached: false })
		assert.equal(cached.request.status, 403)
		assert.ok(cached.error instanceof LocalPackageGraphError)
		assert.ok(uncached.error instanceof LocalPackageGraphError)
		assert.equal(cached.error.message, uncached.error.message)
		assert.equal(cached.error.code, uncached.error.code)
		assert.equal(cached.error.status, 403)
		assert.match(cached.error.message, /no longer have access/)
		assert.equal(marker.starts(), 1, 'no module started after access was lost')
	},
)

test(
	'a corrupt cache file is ignored and replaced by the graph origin sends',
	skipWithoutShell,
	async () => {
		const { cache, dir, run } = createHarness()
		await run(source('1'))
		const [file] = readdirSync(dir)
		for (const damaged of ['{"revision":"abc","modules":[{"na', '{}']) {
			writeFileSync(join(dir, file!), damaged)
			const { request, error } = await run(source('2'))
			assert.equal(request.knownRevision, undefined)
			assert.equal(request.unchanged, false)
			assert.equal(error instanceof LocalPackageGraphError, false)
			assert.equal(cache.size, 1)
			assert.equal((await run(source('3'))).request.unchanged, true)
		}
	},
)

test('processes writing one slot at the same time never leave a torn file', async () => {
	const dir = join(mkdtempSync(join(tmpdir(), 'kody-graph-key-')), 'graphs')
	const sharedScope = {
		apiUrl: 'https://api.kody.test',
		requester: 'acme',
		imports: [greet],
	}
	const writers = 4
	const writes = 25
	const size = 400_000
	const script = `
import { createPackageGraphCache } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../src/execution-context/package-graph-cache.ts')).href)}
const [tag] = process.argv.slice(-1)
const slot = createPackageGraphCache({ dir: ${JSON.stringify(dir)} }).slot(${JSON.stringify(sharedScope)})
for (let i = 0; i < ${writes}; i += 1) {
	slot.set({
		modules: [{ name: ${JSON.stringify(greet)}, esModule: tag.repeat(${size}) }],
		imports: [${JSON.stringify(greet)}],
		revision: tag.repeat(64),
	})
	slot.get()
}
`
	let running = writers
	const exits = Array.from({ length: writers }, (_, index) => {
		const child = spawn(
			process.execPath,
			[
				'--import',
				'tsx',
				'--input-type=module',
				'-e',
				script,
				String.fromCharCode(97 + index),
			],
			{ stdio: ['ignore', 'ignore', 'pipe'] },
		)
		let stderr = ''
		child.stderr.on('data', (chunk) => (stderr += String(chunk)))
		return new Promise<void>((resolve, reject) => {
			child.on('close', (code) => {
				running -= 1
				if (code === 0) resolve()
				else reject(new Error(`writer exited ${code}: ${stderr}`))
			})
		})
	})
	let reads = 0
	const check = () => {
		const [file] = existsSync(dir)
			? readdirSync(dir).filter((name) => name.endsWith('.json'))
			: []
		if (!file) return
		let text: string
		try {
			text = readFileSync(join(dir, file), 'utf8')
		} catch {
			return
		}
		// Whatever a reader sees is one writer's whole graph.
		const stored = JSON.parse(text) as {
			revision: string
			modules: Array<{ esModule: string }>
		}
		const tag = stored.revision[0]!
		assert.equal(stored.revision, tag.repeat(64))
		assert.equal(stored.modules[0]!.esModule, tag.repeat(size))
		reads += 1
	}
	while (running > 0) {
		check()
		await new Promise((resolve) => setImmediate(resolve))
	}
	await Promise.all(exits)
	check()
	assert.ok(reads > 0)
	assert.deepEqual(
		readdirSync(dir).filter((name) => !name.endsWith('.json')),
		[],
		'no temp file is left behind',
	)
	assert.equal(createPackageGraphCache({ dir }).size, 1)
	assert.ok(createPackageGraphCache({ dir }).slot(sharedScope).get())
})
