import { serialize } from 'node:v8'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { durableObjectIsolateMemoryResetMessage } from '#worker/sentry-options.ts'
import type * as LocalExecutePackageGraphModule from './local-execute-package-graph.ts'
import type * as PackageImportResolutionModule from './package-import-resolution.ts'
import {
	assertPackageGraphWithinServedLimit,
	measurePackageGraphModules,
	maxServedGraphBytes,
	runIsolatedLocalExecutePackageGraphServe,
	serveLocalExecutePackageGraph,
	type IsolatedLocalExecutePackageGraphServeOutcome,
	type IsolatedLocalExecutePackageGraphServeRequest,
	type LocalExecutePackageGraphResponse,
} from './isolated-local-execute-package-graph.ts'
import {
	LocalExecutePackageGraphError,
	type UnsignedLocalExecutePackageGraph,
} from './local-execute-package-graph.ts'
import { runtimeModulePath } from './module-graph-paths.ts'

const mocks = vi.hoisted(() => ({
	buildUnsigned: vi.fn(),
	resolveSavedPackageImport: vi.fn(),
	missingSavedPackageAdvice: vi.fn(),
	loadPackageSourceRowForUser: vi.fn(),
	listArtifacts: vi.fn(),
	resolvePackageAppRunLocations: vi.fn(async (_input: unknown) => ({})),
	deniedWasmSha256s: vi.fn(async () => new Set<string>()),
}))

vi.mock('./package-wasm-denylist.ts', () => ({
	loadPackageWasmDeniedSha256s: mocks.deniedWasmSha256s,
}))

vi.mock('#worker/package-app-public-url.ts', () => ({
	resolvePackageAppRunLocations: mocks.resolvePackageAppRunLocations,
}))
vi.mock('./local-execute-package-graph.ts', async () => {
	const actual = await vi.importActual<typeof LocalExecutePackageGraphModule>(
		'./local-execute-package-graph.ts',
	)
	return {
		...actual,
		buildUnsignedLocalExecutePackageGraph: (...args: Array<unknown>) =>
			mocks.buildUnsigned(...args),
	}
})

vi.mock('./package-import-resolution.ts', async () => {
	const actual = await vi.importActual<typeof PackageImportResolutionModule>(
		'./package-import-resolution.ts',
	)
	return {
		...actual,
		resolveSavedPackageImport: (...args: Array<unknown>) =>
			mocks.resolveSavedPackageImport(...args),
		missingSavedPackageAdvice: (...args: Array<unknown>) =>
			mocks.missingSavedPackageAdvice(...args),
	}
})

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageSourceRowForUser: (...args: Array<unknown>) =>
		mocks.loadPackageSourceRowForUser(...args),
}))

vi.mock('#worker/repo/published-bundle-artifacts-repo.ts', () => ({
	listPublishedBundleArtifactsBySourceId: (...args: Array<unknown>) =>
		mocks.listArtifacts(...args),
}))

const userId = ownerIdFromStored('user-1')
const baseUrl = 'https://heykody.dev'

type Pkg = {
	name: string
	id: string
	sourceId: string
	commit: string
	artifactUpdatedAt: string
}
let packages: Map<string, Pkg>

function addPackage(name: string, commit = 'commit-1') {
	const leaf = name.split('/')[1]!
	const pkg = {
		name,
		id: `pkg-${leaf}`,
		sourceId: `src-${leaf}`,
		commit,
		artifactUpdatedAt: '2026-11-01T00:00:00.000Z',
	}
	packages.set(name, pkg)
	return pkg
}

function unsignedGraphFor(
	specifiers: Array<string>,
	extraResolvedPackageIds: Array<string> = [],
): UnsignedLocalExecutePackageGraph {
	const ids = specifiers.map((specifier) => {
		const name = specifier
			.replace(/^kody:/, '')
			.split('/')
			.slice(0, 2)
			.join('/')
		return packages.get(name)!.id
	})
	return {
		modules: ids.map((id) => ({
			name: `.__kody_packages__/${id}/.__published_bundle__/index.js`,
			esModule: `export default ${JSON.stringify(`${id}@${[...packages.values()].find((pkg) => pkg.id === id)?.commit}`)}`,
		})),
		primaryRuntimePath: runtimeModulePath,
		includesPrimaryRuntime: true,
		imports: specifiers,
		packageIdsByImport: Object.fromEntries(
			specifiers.map((specifier, index) => [specifier, ids[index]!]),
		),
		graphPackageIds: [...ids, ...extraResolvedPackageIds],
		entryPackageIds: ids,
		resolvedPackageIds: [...ids, ...extraResolvedPackageIds].sort(),
	}
}

function importsIn(code: string) {
	return [...code.matchAll(/from '(kody:@[^']+)'/g)].map((match) => match[1]!)
}

const rpcValueLimitBytes = 32 * 1024 * 1024

/** Durable Object RPC structured-clones each value and refuses one over 32 MiB. */
function crossRpc<T>(value: T): T {
	const size = serialize(value).byteLength
	if (size > rpcValueLimitBytes) {
		throw new Error(
			`Serialized RPC arguments or return values are limited to 32MiB, but the size of this value was: ${size} bytes.`,
		)
	}
	return structuredClone(value)
}

/**
 * `REPO_SESSION` stand-in: every `get` is a separate isolate whose input and
 * result cross a structured-clone boundary like Durable Object RPC.
 */
function createEnv(
	isolate?: (
		input: IsolatedLocalExecutePackageGraphServeRequest,
	) => Promise<IsolatedLocalExecutePackageGraphServeOutcome>,
) {
	const { kv, store } = createMemoryKvNamespace()
	const isolateNames: Array<string> = []
	const env = {
		APP_DB: {},
		SECRET_STORE_KEY: 'test-secret-store-key',
		BUNDLE_ARTIFACTS_KV: kv,
		CF_VERSION_METADATA: { id: 'worker-version-1' },
		REPO_SESSION: {
			idFromName(name: string) {
				isolateNames.push(name)
				return name
			},
			get() {
				return {
					async serveIsolatedLocalExecutePackageGraph(
						input: IsolatedLocalExecutePackageGraphServeRequest,
					) {
						const cloned = crossRpc(input)
						const result = isolate
							? await isolate(cloned)
							: await runIsolatedLocalExecutePackageGraphServe(env, cloned)
						if (!result.ok) return crossRpc(result)
						const { response, ...attribution } = result.served
						return {
							ok: true,
							served: {
								...crossRpc(attribution),
								response: new Response(response.body, response),
							},
						}
					},
				}
			},
		},
	} as unknown as Env
	return { env, store, isolateNames }
}

const summaryKey = (graphKey: string) => `${graphKey}:summary`
const graphKeys = (store: ReadonlyMap<string, unknown>) =>
	[...store.keys()].filter((key) => !key.endsWith(':summary'))

async function serve(
	env: Env,
	code: string,
	actorUserId: string | null = 'actor-1',
	knownRevision?: string,
) {
	const { response, entryPackageIds, firstBundleMissingDependencyIds } =
		await serveLocalExecutePackageGraph({
			env,
			baseUrl,
			userId,
			actorUserId,
			code,
			request: null,
			...(knownRevision ? { knownRevision } : {}),
		})
	return {
		...((await response.json()) as LocalExecutePackageGraphResponse),
		entryPackageIds,
		...(firstBundleMissingDependencyIds
			? { firstBundleMissingDependencyIds }
			: {}),
	}
}

beforeEach(() => {
	vi.clearAllMocks()
	vi.spyOn(console, 'info').mockImplementation(() => {})
	packages = new Map()
	mocks.resolveSavedPackageImport.mockImplementation(
		async (input: { specifier: string }) => {
			const name = input.specifier
				.replace(/^kody:/, '')
				.split('/')
				.slice(0, 2)
				.join('/')
			const pkg = packages.get(name)
			return pkg
				? { row: { id: pkg.id, sourceId: pkg.sourceId, userId, name } }
				: null
		},
	)
	mocks.loadPackageSourceRowForUser.mockImplementation(
		async (input: { sourceId: string }) => {
			const pkg = [...packages.values()].find(
				(entry) => entry.sourceId === input.sourceId,
			)!
			return { published_commit: pkg.commit, serving_commit: pkg.commit }
		},
	)
	mocks.listArtifacts.mockImplementation(
		async (_db: unknown, _userId: string, sourceId: string) => {
			const pkg = [...packages.values()].find(
				(entry) => entry.sourceId === sourceId,
			)!
			return [
				{
					id: `artifact-${pkg.id}`,
					kvKey: `kv-${pkg.id}-${pkg.commit}`,
					updatedAt: pkg.artifactUpdatedAt,
				},
			]
		},
	)
	mocks.buildUnsigned.mockImplementation(async (input: { code: string }) =>
		unsignedGraphFor(importsIn(input.code)),
	)
})

const hubCode = `import hub from 'kody:@acme/hub/run'
export default async () => hub()`

test('a cache hit serves the stored graph without rebuilding it', async () => {
	addPackage('@acme/hub')
	const { env, store, isolateNames } = createEnv()

	const first = await serve(env, hubCode, 'actor-1')
	const second = await serve(env, hubCode, 'actor-2')

	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(1)
	expect(new Set(isolateNames).size).toBe(2)
	expect(graphKeys(store)).toHaveLength(1)
	expect(second.modules).toEqual(
		first.modules.map((module) =>
			module.name === runtimeModulePath
				? { name: runtimeModulePath, esModule: expect.any(String) }
				: module,
		),
	)
	expect(second.packageIdsByImport).toEqual({
		'kody:@acme/hub/run': 'pkg-hub',
	})
	// Bindings are signed per caller, never cached.
	expect(first.packageBindings['pkg-hub']).toMatch(/^kpb1\./)
	expect(second.packageBindings['pkg-hub']).toMatch(/^kpb1\./)
	expect(second.packageBindings['pkg-hub']).not.toBe(
		first.packageBindings['pkg-hub'],
	)
	const stored = store.get(graphKeys(store)[0]!)
	if (!(stored instanceof Uint8Array)) throw new Error('expected binary graph')
	const headerLength = new DataView(stored.buffer).getUint32(0)
	const storedText = await new Response(
		new Blob([stored.subarray(4 + headerLength)])
			.stream()
			.pipeThrough(new DecompressionStream('gzip')),
	).text()
	expect(JSON.parse(storedText).imports).toEqual(['kody:@acme/hub/run'])
	expect(storedText).not.toContain('kpb1.')
})

test('a client holding the current revision gets only the freshly signed runtime shim', async () => {
	addPackage('@acme/hub')
	const { env } = createEnv()

	const first = await serve(env, hubCode, 'actor-1')
	expect(first.revision).toMatch(/^[0-9a-f]{64}$/)
	expect(first.unchanged).toBeUndefined()
	const again = await serve(env, hubCode, 'actor-2', first.revision)

	expect(again.unchanged).toBe(true)
	expect(again.revision).toBe(first.revision)
	expect(again.modules.map((module) => module.name)).toEqual([
		runtimeModulePath,
	])
	expect(again.packageIdsByImport).toEqual(first.packageIdsByImport)
	expect(again.packageBindings['pkg-hub']).toMatch(/^kpb1\./)
	expect(again.packageBindings['pkg-hub']).not.toBe(
		first.packageBindings['pkg-hub'],
	)
})

test('an unchanged graph is answered without an isolate or a graph read, and matches the isolate', async () => {
	addPackage('@acme/hub')
	const bundle = { id: 'pkg-hub', name: '@acme/hub' }
	mocks.buildUnsigned.mockImplementation(async (input: { code: string }) => ({
		...unsignedGraphFor(importsIn(input.code)),
		firstBundleMissingDependencyIds: bundle,
	}))
	mocks.resolvePackageAppRunLocations.mockResolvedValue({
		'pkg-hub': { hostedUrl: 'https://hub.example.com', appBasePath: '' },
	})
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const { env, store, isolateNames } = createEnv()
		const first = await serve(env, hubCode, 'actor-1')
		const [graphKey] = graphKeys(store)
		const get = vi.spyOn(env.BUNDLE_ARTIFACTS_KV, 'get')

		const fast = await serve(env, hubCode, 'actor-2', first.revision)

		expect(isolateNames).toHaveLength(1)
		expect(get.mock.calls.map(([key]) => key)).toEqual([summaryKey(graphKey!)])
		expect(fast.unchanged).toBe(true)
		expect(fast.firstBundleMissingDependencyIds).toEqual(bundle)
		expect(fast.modules[0]?.esModule).toContain('https://hub.example.com')

		store.delete(summaryKey(graphKey!))
		const isolated = await serve(env, hubCode, 'actor-2', first.revision)

		expect(isolateNames).toHaveLength(2)
		expect(fast).toEqual(isolated)
	} finally {
		vi.useRealTimers()
		mocks.resolvePackageAppRunLocations.mockResolvedValue({})
	}
})

test.each([
	['unreadable', '{"graph":'],
	['of another shape', '{"graph":{"imports":[]},"wasmSha256s":[]}'],
])('a summary that is %s sends the request to the isolate', async (_, text) => {
	addPackage('@acme/hub')
	const { env, store, isolateNames } = createEnv()
	const first = await serve(env, hubCode)
	store.set(summaryKey(graphKeys(store)[0]!), text)

	const again = await serve(env, hubCode, 'actor-1', first.revision)

	expect(again.unchanged).toBe(true)
	expect(isolateNames).toHaveLength(2)
	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(1)
})

test('a graph whose summary would be large is cached without one', async () => {
	addPackage('@acme/hub')
	const dependencyIds = Array.from({ length: 2000 }, (_, i) =>
		`pkg-dependency-${i}`.padEnd(40, '0'),
	)
	mocks.buildUnsigned.mockImplementation(async (input: { code: string }) => {
		const graph = unsignedGraphFor(importsIn(input.code))
		return {
			...graph,
			graphPackageIds: [...graph.graphPackageIds, ...dependencyIds],
		}
	})
	const { env, store } = createEnv()

	await serve(env, hubCode)

	expect([...store.keys()]).toEqual(graphKeys(store))
	expect(store.size).toBe(1)
})

test('an unchanged graph still checks import access and the Wasm denylist', async () => {
	addPackage('@acme/hub')
	const sha256 = 'a'.repeat(64)
	mocks.buildUnsigned.mockImplementation(async (input: { code: string }) => {
		const graph = unsignedGraphFor(importsIn(input.code))
		graph.modules.push({
			name: '.__kody_packages__/pkg-hub/.__published_bundle__/lib.wasm',
			wasm: { sha256, byteSize: 8 },
		})
		return graph
	})
	const { env, isolateNames } = createEnv()
	const first = await serve(env, hubCode)

	mocks.deniedWasmSha256s.mockResolvedValueOnce(new Set([sha256]))
	await expect(
		serve(env, hubCode, 'actor-1', first.revision),
	).rejects.toMatchObject({
		code: 'package_wasm_blocked',
		message: `WebAssembly module ${sha256} in this package graph is blocked.`,
	})

	const denied = new Error('denied')
	mocks.resolveSavedPackageImport.mockRejectedValueOnce(denied)
	await expect(serve(env, hubCode, 'actor-1', first.revision)).rejects.toBe(
		denied,
	)
	expect(isolateNames).toHaveLength(1)
})

test('graph signing resolves apps against the origin deployment configuration', async () => {
	addPackage('@acme/hub')
	const { env } = createEnv()
	Object.assign(env, { PACKAGE_APP_BASE_URL: 'https://apps.example.com' })

	const { revision } = await serve(env, hubCode)
	await serve(env, hubCode)
	await serve(env, hubCode, 'actor-1', revision)

	expect(mocks.resolvePackageAppRunLocations).toHaveBeenCalledTimes(3)
	for (const [input] of mocks.resolvePackageAppRunLocations.mock.calls) {
		expect(input).toMatchObject({
			env: {
				APP_DB: env.APP_DB,
				PACKAGE_APP_BASE_URL: 'https://apps.example.com',
			},
			packageIds: ['pkg-hub'],
		})
	}
})

test('an oversized cache hit fails before decoding, including on a revision match', async () => {
	addPackage('@acme/hub')
	const { env, store } = createEnv()
	const first = await serve(env, hubCode)
	const key = graphKeys(store)[0]!
	store.delete(summaryKey(key))
	const byteSize = maxServedGraphBytes + 1
	const largestModules = [{ name: 'package/index.js', byteSize }]
	const metadata = new TextEncoder().encode(
		JSON.stringify({ byteSize, largestModules }),
	)
	// The body is intentionally not gzip. A decode before the size check
	// would take the corrupt-entry path and rebuild rather than reject.
	const cached = new Uint8Array(4 + metadata.byteLength + 1)
	new DataView(cached.buffer).setUint32(0, metadata.byteLength)
	cached.set(metadata, 4)
	store.set(key, cached)

	await expect(
		serve(env, hubCode, 'actor-1', first.revision),
	).rejects.toMatchObject({
		code: 'package_graph_too_large',
		message: expect.stringContaining(
			'Largest modules: package/index.js (32.0 MiB).',
		),
		details: {
			byteSize,
			limitBytes: maxServedGraphBytes,
			gzippedByteSize: 1,
			gzippedLimitBytes: 30 * 1024 * 1024,
			largestModules,
		},
	})
	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(1)
})

test('a cache entry with no size header is rebuilt instead of decompressed', async () => {
	addPackage('@acme/hub')
	const { env, store } = createEnv()
	const first = await serve(env, hubCode)
	const key = graphKeys(store)[0]!
	const stored = store.get(key)
	store.delete(summaryKey(key))
	if (!(stored instanceof Uint8Array)) throw new Error('expected binary graph')
	const headerLength = new DataView(stored.buffer).getUint32(0)
	store.set(key, stored.subarray(4 + headerLength))

	const after = await serve(env, hubCode, 'actor-1', first.revision)

	expect(after.unchanged).toBeUndefined()
	expect(after.revision).toBe(first.revision)
	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(2)
})

test('a catchable Worker memory error reading a cached graph is typed and not retried', async () => {
	addPackage('@acme/hub')
	const { env, isolateNames } = createEnv()
	await serve(env, hubCode)
	const get = vi
		.spyOn(env.BUNDLE_ARTIFACTS_KV, 'get')
		.mockRejectedValueOnce(new Error('Worker exceeded memory limit.'))

	await expect(serve(env, hubCode)).rejects.toMatchObject({
		code: 'package_graph_resource_limit',
		message: expect.stringContaining('@acme/hub'),
	})
	expect(get).toHaveBeenCalledTimes(1)
	expect(isolateNames).toHaveLength(2)
	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(1)
})

test('graph revalidation starts the artifact read before the source read finishes', async () => {
	const hub = addPackage('@acme/hub')
	const { env } = createEnv()
	const first = await serve(env, hubCode)
	mocks.listArtifacts.mockClear()
	mocks.loadPackageSourceRowForUser.mockImplementationOnce(async () => {
		await Promise.resolve()
		expect(mocks.listArtifacts).toHaveBeenCalledWith(
			env.APP_DB,
			userId,
			hub.sourceId,
		)
		return { published_commit: hub.commit, serving_commit: hub.commit }
	})

	const again = await serve(env, hubCode, 'actor-1', first.revision)

	expect(again.unchanged).toBe(true)
	expect(again.revision).toBe(first.revision)
})

test('a client holding an old revision gets the full graph after a new commit', async () => {
	const hub = addPackage('@acme/hub', 'commit-1')
	const { env } = createEnv()

	const before = await serve(env, hubCode)
	await serve(env, hubCode, 'actor-1', before.revision)
	hub.commit = 'commit-2'
	const after = await serve(env, hubCode, 'actor-1', before.revision)

	expect(after.unchanged).toBeUndefined()
	expect(after.revision).not.toBe(before.revision)
	expect(JSON.stringify(after.modules)).toContain('pkg-hub@commit-2')
})

test('a new commit on an imported package misses the cache and rebuilds', async () => {
	const hub = addPackage('@acme/hub', 'commit-1')
	const { env, store } = createEnv()

	const before = await serve(env, hubCode)
	hub.commit = 'commit-2'
	const after = await serve(env, hubCode)
	const again = await serve(env, hubCode)

	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(2)
	expect(graphKeys(store)).toHaveLength(2)
	expect(JSON.stringify(before.modules)).toContain('pkg-hub@commit-1')
	expect(JSON.stringify(after.modules)).toContain('pkg-hub@commit-2')
	expect(again.modules).toEqual(
		after.modules.map((module) =>
			module.name === runtimeModulePath
				? { name: runtimeModulePath, esModule: expect.any(String) }
				: module,
		),
	)
})

test('an artifact repaired at the same commit misses the cache and rebuilds', async () => {
	const hub = addPackage('@acme/hub')
	const { env, store } = createEnv()

	await serve(env, hubCode)
	hub.artifactUpdatedAt = '2026-11-02T00:00:00.000Z'
	await serve(env, hubCode)

	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(2)
	expect(graphKeys(store)).toHaveLength(2)
})

test('entry code that imports an internal runtime module is rejected even when the graph is cached', async () => {
	addPackage('@acme/hub')
	const { env } = createEnv()
	await serve(env, hubCode)

	const error = await serve(
		env,
		`import hub from 'kody:@acme/hub/run'
import { stamp } from './.__kody_packages__/pkg-hub/.__kody_virtual__/runtime.js'
export default async () => [hub(), stamp]`,
	).catch((caught: unknown) => caught)

	expect(error).toBeInstanceOf(LocalExecutePackageGraphError)
	expect((error as Error).message).toContain('.__kody_virtual__/')
	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(1)
})

test('a build over the isolate limits fails only its own request and names the package', async () => {
	addPackage('@acme/huge')
	addPackage('@acme/small')
	const hugeCode = `import huge from 'kody:@acme/huge/run'
export default async () => huge()`
	const smallCode = `import small from 'kody:@acme/small/run'
export default async () => small()`
	let releaseHuge!: () => void
	const hugeStarted = new Promise<void>((resolve) => {
		releaseHuge = resolve
	})
	const { env, store, isolateNames } = createEnv(async (input) => {
		if (input.code.includes('@acme/huge')) {
			await hugeStarted
			throw new Error(durableObjectIsolateMemoryResetMessage)
		}
		return await runIsolatedLocalExecutePackageGraphServe(env, input)
	})

	const huge = serve(env, hugeCode)
	const small = serve(env, smallCode)
	const smallGraph = await small
	releaseHuge()

	await expect(huge).rejects.toBeInstanceOf(LocalExecutePackageGraphError)
	const error = (await huge.catch(
		(caught: unknown) => caught,
	)) as LocalExecutePackageGraphError
	expect(error.code).toBe('package_graph_resource_limit')
	expect(error.message).toContain('@acme/huge')
	expect(error.message).not.toContain('@acme/small')
	expect(error.message).toContain('.kodyignore')
	expect(error.message).not.toContain('\u2014')
	expect(smallGraph.packageIdsByImport).toEqual({
		'kody:@acme/small/run': 'pkg-small',
	})
	// Each build gets its own throwaway isolate; the failed one cached nothing.
	expect(new Set(isolateNames).size).toBe(2)
	expect(
		isolateNames.every((name) => name.startsWith('isolated-package-graph-')),
	).toBe(true)
	expect(graphKeys(store)).toHaveLength(1)
})

test('a graph larger than the KV value limit is cached compressed and served on the next call', async () => {
	addPackage('@acme/hub')
	// Seven targets that each embed the same ~4.2 MB dependency, like a large
	// private package imported from many entrypoints.
	const dependency = 'export const row = "dependency module text";\n'.repeat(
		Math.ceil((4.2 * 1024 * 1024) / 45),
	)
	mocks.buildUnsigned.mockImplementation(async (input: { code: string }) => {
		const graph = unsignedGraphFor(importsIn(input.code))
		for (let target = 1; target <= 7; target++) {
			graph.modules.push({
				name: `.__kody_packages__/pkg-hub/.__published_bundle__/t${target}/dep.js`,
				esModule: dependency,
			})
		}
		return graph
	})
	const { env, store } = createEnv()

	await serve(env, hubCode)
	const second = await serve(env, hubCode)

	expect(JSON.stringify(second.modules).length).toBeGreaterThan(
		25 * 1024 * 1024,
	)
	expect(graphKeys(store)).toHaveLength(1)
	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(1)
})

test('a graph whose module text clones past the 32 MiB RPC cap is served and cached', async () => {
	addPackage('@acme/hub')
	// One non-Latin-1 character makes a string two bytes per character when
	// cloned, so this ~20 MiB of module text clones to ~40 MiB.
	const dependency = `export const label = "\u2713";\n${'export const row = "dependency module text";\n'.repeat(
		Math.ceil((20 * 1024 * 1024) / 45),
	)}`
	mocks.buildUnsigned.mockImplementation(async (input: { code: string }) => {
		const graph = unsignedGraphFor(importsIn(input.code))
		graph.modules.push({
			name: '.__kody_packages__/pkg-hub/.__published_bundle__/run/dep.js',
			esModule: dependency,
		})
		return graph
	})
	// Returned as a plain object, this graph would fail like production did.
	expect(() => crossRpc({ esModule: dependency })).toThrow(/limited to 32MiB/)
	const { env, store } = createEnv()

	const first = await serve(env, hubCode)
	const second = await serve(env, hubCode)

	for (const graph of [first, second]) {
		expect(
			graph.modules.find((module) => module.name.endsWith('/run/dep.js'))
				?.esModule,
		).toBe(dependency)
	}
	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(1)
	expect(graphKeys(store)).toHaveLength(1)
})

test('a graph over the served limit fails with a typed error that names its size and largest modules', async () => {
	addPackage('@acme/hub')
	// Four exports of one package, each carrying a ~9.5 MB bundle: ~38 MB.
	const exportsImported = ['alpha', 'beta', 'gamma', 'delta']
	const bundleFor = (name: string) =>
		`export const name = ${JSON.stringify(name)};\n${'export const row = "bundled dependency text";\n'.repeat(
			Math.ceil((9.5 * 1000 * 1000) / 47),
		)}`
	mocks.buildUnsigned.mockImplementation(async (input: { code: string }) => {
		const graph = unsignedGraphFor(importsIn(input.code))
		graph.modules = exportsImported.map((name) => ({
			name: `.__kody_packages__/pkg-hub/.__published_bundle__/${name}/index.js`,
			esModule: bundleFor(name),
		}))
		return graph
	})
	const { env, store } = createEnv()
	const code = `${exportsImported
		.map((name) => `import ${name} from 'kody:@acme/hub/${name}'`)
		.join('\n')}
export default async () => [${exportsImported.join(', ')}]`

	const error = (await serve(env, code).catch(
		(caught: unknown) => caught,
	)) as LocalExecutePackageGraphError

	expect(error).toBeInstanceOf(LocalExecutePackageGraphError)
	expect(error.code).toBe('package_graph_too_large')
	expect(error.message).toContain('@acme/hub')
	expect(error.message).toContain('35.5 MiB of module text')
	expect(error.message).toContain('(32.0 MiB of module text, 30.0 MiB gzipped)')
	expect(error.message).toContain(
		'.__kody_packages__/pkg-hub/.__published_bundle__/alpha/index.js (8.9 MiB)',
	)
	expect(error.message).not.toContain('\u2014')
	expect(error.details).toEqual({
		byteSize: expect.any(Number),
		limitBytes: maxServedGraphBytes,
		gzippedLimitBytes: 30 * 1024 * 1024,
		largestModules: expect.arrayContaining(
			exportsImported.map((name) => ({
				name: `.__kody_packages__/pkg-hub/.__published_bundle__/${name}/index.js`,
				byteSize: expect.any(Number),
			})),
		),
	})
	expect(error.details?.byteSize).toBeGreaterThan(maxServedGraphBytes)
	expect(store.size).toBe(0)
})

test('a graph whose gzipped bytes would not fit one RPC value fails with the size error', () => {
	addPackage('@acme/hub')
	const graph = unsignedGraphFor(['kody:@acme/hub/run'])
	const sizes = measurePackageGraphModules(graph)

	expect(() =>
		assertPackageGraphWithinServedLimit(graph, sizes, 30 * 1024 * 1024),
	).not.toThrow()
	expect(() =>
		assertPackageGraphWithinServedLimit(graph, sizes, 31 * 1024 * 1024),
	).toThrow(
		expect.objectContaining({
			code: 'package_graph_too_large',
			details: expect.objectContaining({ gzippedByteSize: 31 * 1024 * 1024 }),
		}),
	)
})

test('a graph that resolved packages beyond its keyed imports is not cached', async () => {
	addPackage('@acme/hub')
	const nested = addPackage('@acme/nested')
	mocks.listArtifacts.mockImplementation(
		async (_db: unknown, _userId: string, sourceId: string) => {
			const pkg = [...packages.values()].find(
				(entry) => entry.sourceId === sourceId,
			)!
			return [
				{
					id: `artifact-${pkg.id}`,
					kvKey: `kv-${pkg.id}-${pkg.commit}`,
					updatedAt: pkg.artifactUpdatedAt,
				},
			]
		},
	)
	mocks.buildUnsigned.mockImplementation(async (input: { code: string }) =>
		unsignedGraphFor(importsIn(input.code), [nested.id]),
	)
	const { env, store } = createEnv()

	await serve(env, hubCode)
	await serve(env, hubCode)

	expect(store.size).toBe(0)
	expect(mocks.buildUnsigned).toHaveBeenCalledTimes(2)
})

test('graph errors from the isolate keep their code and message', async () => {
	addPackage('@acme/hub')
	mocks.buildUnsigned.mockRejectedValue(
		new LocalExecutePackageGraphError(
			'package_import_unpublished',
			'Saved package import kody:@acme/hub/run has no published importable-module artifact for local execute.',
		),
	)
	const { env, store } = createEnv()

	await expect(serve(env, hubCode)).rejects.toMatchObject({
		name: 'LocalExecutePackageGraphError',
		code: 'package_import_unpublished',
		message: expect.stringContaining('kody:@acme/hub/run'),
	})
	expect(store.size).toBe(0)
})

test('unresolved imports and import-free code never start an isolate', async () => {
	const { env, isolateNames } = createEnv()
	mocks.missingSavedPackageAdvice.mockResolvedValueOnce('Run with --org owner.')

	await expect(
		serve(env, `import x from 'kody:@acme/missing/run'\nexport default x`),
	).rejects.toMatchObject({
		code: 'package_import_unresolved',
		message: expect.stringContaining('Run with --org owner.'),
	})
	expect(mocks.missingSavedPackageAdvice).toHaveBeenCalledWith({
		env,
		orgId: userId,
		packageName: '@acme/missing',
	})
	const empty = await serve(env, 'export default async () => 1')

	expect(empty.modules.map((module) => module.name)).toEqual([
		runtimeModulePath,
	])
	expect(isolateNames).toHaveLength(0)
	expect(mocks.buildUnsigned).not.toHaveBeenCalled()
})
