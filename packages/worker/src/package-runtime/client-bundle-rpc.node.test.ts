import { expect, test } from 'vitest'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	bundledWasmModulePath,
	packageWasmModuleMaxBytes,
	packageWasmPackageMaxBytes,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'
import {
	readClientBundleFromRpc,
	stageClientBundleForRpc,
} from './client-bundle-rpc.ts'
import { buildPackageWasmR2Key } from './package-wasm-modules.ts'

test('client bundle at its Wasm size limit sends references, not Wasm bytes, over RPC', async () => {
	const objects = new Map<string, ArrayBuffer>()
	const env = {
		BUNDLE_ARTIFACTS_KV: {
			list: async () => ({ keys: [], list_complete: true }),
		},
		PACKAGE_WASM: {
			head: async (key: string) => objects.get(key) ?? null,
			put: async (key: string, bytes: ArrayBuffer) => objects.set(key, bytes),
			get: async (key: string) => {
				const bytes = objects.get(key)
				return bytes ? { arrayBuffer: async () => bytes } : null
			},
		},
	} as unknown as Env
	const modules: Record<string, string | { wasm: ArrayBuffer }> = {
		'client.js': 'export default 1',
	}
	const hashes = []
	for (
		let n = 0;
		n < packageWasmPackageMaxBytes / packageWasmModuleMaxBytes;
		n++
	) {
		const bytes = new Uint8Array(packageWasmModuleMaxBytes)
		// Wasm header, then a custom section (LEB length and an empty name).
		bytes.set([0, 97, 115, 109, 1, 0, 0, 0, 0, 243, 255, 255, 7, 0])
		bytes[bytes.length - 1] = n
		const hash = await sha256Hex(bytes)
		hashes.push(hash)
		modules[bundledWasmModulePath(hash)] = { wasm: bytes.buffer }
	}
	const reply = await stageClientBundleForRpc(env, {
		mainModule: 'client.js',
		modules,
		dependencies: [],
	})
	expect(reply).toEqual({
		mainModule: 'client.js',
		source: modules['client.js'],
		wasmSha256s: hashes,
	})
	expect(JSON.stringify(reply).length).toBeLessThan(256)
	expect(
		[...objects.values()].reduce((n, bytes) => n + bytes.byteLength, 0),
	).toBe(packageWasmPackageMaxBytes)
	const rebuilt = await readClientBundleFromRpc(env, reply)
	expect(Object.keys(rebuilt.modules)).toEqual(Object.keys(modules))
	objects.set(buildPackageWasmR2Key(hashes[0]!), new ArrayBuffer(0))
	await expect(readClientBundleFromRpc(env, reply)).rejects.toThrow(
		'failed its integrity check',
	)
})

test('large JavaScript is streamed rather than embedded in the RPC reply', async () => {
	const source = ' '.repeat(1024 * 1024) + 'export default 1'
	const reply = await stageClientBundleForRpc({} as Env, {
		mainModule: 'client.js',
		modules: { 'client.js': source },
		dependencies: [],
	})
	expect(reply.source).toBeInstanceOf(ReadableStream)
	expect(
		(await readClientBundleFromRpc(undefined, reply)).modules['client.js'],
	).toBe(source)
})
