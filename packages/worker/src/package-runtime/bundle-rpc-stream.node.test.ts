import { expect, test } from 'vitest'
import { packageWasmModuleMaxBytes } from '@kody-internal/shared/wasm-bundle-plugin.ts'
import {
	bundleJsonStream,
	readBundleJson,
	readWorkerBundle,
	streamWorkerBundle,
} from './bundle-rpc-stream.ts'

test('server build snapshots and Wasm outputs travel in streams at the package limit', async () => {
	const source = 'x'.repeat(packageWasmModuleMaxBytes)
	const snapshot = { files: { 'one.wasm': source, 'two.wasm': source + 'x' } }
	expect(
		snapshot.files['one.wasm'].length + snapshot.files['two.wasm'].length,
	).toBeGreaterThan(32 * 1024 * 1024)
	expect(await readBundleJson(bundleJsonStream(snapshot))).toEqual(snapshot)
	const modules = {
		'main.js': 'export default 1',
		'one.wasm': { wasm: new ArrayBuffer(packageWasmModuleMaxBytes) },
		'two.wasm': { wasm: new ArrayBuffer(packageWasmModuleMaxBytes) },
		data: { data: Uint8Array.of(1, 2, 3).buffer },
	}
	const bundle = {
		mainModule: 'main.js',
		modules,
		warnings: ['sample warning'],
	}
	const streamed = streamWorkerBundle(bundle)
	expect(streamed.binary).toHaveLength(3)
	expect(
		streamed.binary.every((value) => value instanceof ReadableStream),
	).toBe(true)
	const restored = await readWorkerBundle<typeof bundle>(streamed)
	expect(restored.mainModule).toBe(bundle.mainModule)
	expect(restored.warnings).toEqual(bundle.warnings)
	expect(restored.modules['one.wasm'].wasm.byteLength).toBe(
		packageWasmModuleMaxBytes,
	)
	expect(restored.modules['two.wasm'].wasm.byteLength).toBe(
		packageWasmModuleMaxBytes,
	)
	expect(new Uint8Array(restored.modules.data.data)).toEqual(
		Uint8Array.of(1, 2, 3),
	)
})
