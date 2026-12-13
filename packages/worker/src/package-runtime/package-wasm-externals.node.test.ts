import { afterEach, expect, test, vi } from 'vitest'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import {
	fetchPackageWasmExternal,
	findPackageWasmExternalProblems,
	readPackageWasmExternals,
	storePackageWasmExternals,
} from './package-wasm-externals.ts'
import { packageWasmModuleMaxBytes } from '@kody-internal/shared/wasm-bundle-plugin.ts'
import { prepareKodyGraphFiles } from './module-graph-import-rewriting.ts'

const wasmBytes = Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])
const url = 'https://cdn.example.com/engine-1.2.3.wasm'

afterEach(() => {
	vi.unstubAllGlobals()
})

async function external(bytes: Uint8Array = wasmBytes) {
	return {
		path: 'vendor/engine.wasm',
		url,
		sha256: await sha256Hex(bytes),
		target: 'server' as const,
	}
}

function stubFetch(...responses: Array<Response>) {
	const fetchMock = vi.fn(async (_input: URL, _init?: RequestInit) =>
		responses.shift()!,
	)
	vi.stubGlobal('fetch', fetchMock)
	return fetchMock
}

test('kody.wasm entries parse with a default server target', () => {
	const manifest = parseAuthoredPackageJson({
		content: JSON.stringify({
			name: '@demo/wasm',
			kody: {
				description: 'demo',
				wasm: { './vendor/engine.wasm': { url, sha256: 'a'.repeat(64) } },
			},
		}),
		mode: 'published',
	})
	expect(readPackageWasmExternals(manifest)).toEqual([
		{
			path: 'vendor/engine.wasm',
			url,
			sha256: 'a'.repeat(64),
			target: 'server',
		},
	])
})

test('kody.wasm refuses http urls and unpinned hashes', () => {
	const parse = (entry: object) =>
		parseAuthoredPackageJson({
			content: JSON.stringify({
				name: '@demo/wasm',
				kody: { description: 'demo', wasm: { './a.wasm': entry } },
			}),
			mode: 'published',
		})
	expect(() =>
		parse({ url: 'http://cdn.example.com/a.wasm', sha256: 'a'.repeat(64) }),
	).toThrow(/https/)
	expect(() => parse({ url, sha256: 'ABC' })).toThrow(/64 lowercase hex/)
})

test('a kody.wasm path that is also a repo file is refused; browser targets are fine', async () => {
	const entry = await external()
	expect(
		findPackageWasmExternalProblems({
			externals: [entry, { ...entry, path: 'other.wasm', target: 'client' }],
			sourceFiles: { 'vendor/engine.wasm': '' },
		}),
	).toEqual([expect.stringContaining('is also a file in the package')])
})

test('fetch follows a public redirect and returns pinned bytes', async () => {
	const fetchMock = stubFetch(
		new Response(null, {
			status: 302,
			headers: { location: 'https://mirror.example.net/engine.wasm' },
		}),
		new Response(wasmBytes),
	)
	expect(await fetchPackageWasmExternal(await external())).toEqual(wasmBytes)
	expect(fetchMock).toHaveBeenCalledTimes(2)
	expect(fetchMock.mock.calls[1]![0]).toMatchObject({
		href: 'https://mirror.example.net/engine.wasm',
	})
})

test('fetch refuses a redirect to a private address', async () => {
	stubFetch(
		new Response(null, {
			status: 302,
			headers: { location: 'https://127.0.0.1/engine.wasm' },
		}),
	)
	await expect(fetchPackageWasmExternal(await external())).rejects.toThrow(
		/private, loopback/,
	)
})

test('fetch refuses bytes that do not match the pin', async () => {
	stubFetch(new Response(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 1])))
	await expect(fetchPackageWasmExternal(await external())).rejects.toThrow(
		/not the pinned/,
	)
})

test('fetch stops reading past the per-module cap', async () => {
	const chunk = new Uint8Array(1024 * 1024)
	let sent = 0
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			sent += chunk.byteLength
			controller.enqueue(chunk)
		},
	})
	stubFetch(new Response(body))
	await expect(fetchPackageWasmExternal(await external())).rejects.toThrow(
		/byte limit per WebAssembly module/,
	)
	expect(sent).toBeLessThanOrEqual(
		packageWasmModuleMaxBytes + 2 * chunk.byteLength,
	)
})

test('store reuses an object already stored under the pinned hash', async () => {
	const fetchMock = stubFetch()
	const bucket = {
		get: vi.fn(async () => ({
			arrayBuffer: async () => wasmBytes.slice().buffer,
		})),
		put: vi.fn(),
	}
	const entry = await external()
	const binaries = await storePackageWasmExternals({
		env: { PACKAGE_WASM: bucket } as unknown as Env,
		externals: [entry, { ...entry, path: 'again.wasm' }],
	})
	expect(binaries.get(entry.sha256)?.byteSize).toBe(wasmBytes.byteLength)
	expect(bucket.get).toHaveBeenCalledTimes(1)
	expect(fetchMock).not.toHaveBeenCalled()
	expect(bucket.put).not.toHaveBeenCalled()
})

test('store writes fetched bytes under the content address with the source url', async () => {
	stubFetch(new Response(wasmBytes))
	const bucket = { get: vi.fn(async () => null), put: vi.fn() }
	const entry = await external()
	const binaries = await storePackageWasmExternals({
		env: { PACKAGE_WASM: bucket } as unknown as Env,
		externals: [entry],
	})
	expect(binaries.get(entry.sha256)?.byteSize).toBe(wasmBytes.byteLength)
	expect(bucket.put).toHaveBeenCalledWith(
		`sha256/${entry.sha256.slice(0, 2)}/${entry.sha256}.wasm`,
		wasmBytes,
		{ sha256: entry.sha256, customMetadata: { sourceUrl: url } },
	)
})

test('store stops before writing past the per-package cap', async () => {
	const big = new Uint8Array(packageWasmModuleMaxBytes)
	big.set(wasmBytes)
	const other = big.slice()
	other[8] = 1
	const third = big.slice()
	third[8] = 2
	stubFetch(new Response(big), new Response(other), new Response(third))
	const bucket = { get: vi.fn(async () => null), put: vi.fn() }
	const entries = [
		{ ...(await external(big)), path: 'a.wasm' },
		{ ...(await external(other)), path: 'b.wasm' },
		{ ...(await external(third)), path: 'c.wasm' },
	]
	await expect(
		storePackageWasmExternals({
			env: { PACKAGE_WASM: bucket } as unknown as Env,
			externals: entries,
		}),
	).rejects.toThrow(/kody\.wasm "c\.wasm": .* byte limit per package/)
	expect(bucket.put).toHaveBeenCalledTimes(2)
})

test('graph prep reads only reachable externals, once per request scope', async () => {
	const used = await external()
	const unusedSha256 = 'b'.repeat(64)
	const sourceFiles = {
		'package.json': JSON.stringify({
			name: '@demo/wasm',
			kody: {
				description: 'demo',
				exports: { '.': './src/a.ts', './b': './src/b.ts' },
				wasm: {
					'./vendor/engine.wasm': { url, sha256: used.sha256 },
					'./vendor/unused.wasm': { url, sha256: unusedSha256 },
				},
			},
		}),
		'src/a.ts': "import m from '../vendor/engine.wasm'\nexport default m\n",
		'src/b.ts': "import m from '../vendor/engine.wasm'\nexport default m\n",
	}
	const get = vi.fn(async () => ({
		arrayBuffer: async () => wasmBytes.slice().buffer,
	}))
	const env = { PACKAGE_WASM: { get } } as unknown as Env
	const wasmExternalScope = {}
	const prepare = (entryPoint: string) =>
		prepareKodyGraphFiles({
			env,
			baseUrl: 'https://kody.test',
			userId: 'user-1',
			sourceFiles,
			entryPoint,
			wasmExternalScope,
		})
	const [a, b] = await Promise.all([prepare('src/a.ts'), prepare('src/b.ts')])
	expect(get).toHaveBeenCalledTimes(1)
	expect(get).toHaveBeenCalledWith(
		`sha256/${used.sha256.slice(0, 2)}/${used.sha256}.wasm`,
	)
	for (const prepared of [a, b]) {
		const paths = Object.keys(prepared.files)
		expect(paths.some((path) => path.endsWith('vendor/engine.wasm'))).toBe(true)
		expect(paths.some((path) => path.endsWith('vendor/unused.wasm'))).toBe(
			false,
		)
	}
})
