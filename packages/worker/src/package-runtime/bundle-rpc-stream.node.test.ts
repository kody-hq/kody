import { expect, test } from 'vitest'
import {
	packageWasmModuleMaxBytes,
	packageWasmPackageMaxBytes,
} from '@kody-internal/shared/wasm-bundle-plugin.ts'
import {
	readBundleJson,
	readBundleSnapshot,
	readWorkerBundle,
	streamBundleSnapshot,
	streamWorkerBundle,
} from './bundle-rpc-stream.ts'

test('zero-filled Wasm snapshots use raw binary streams at the package limit', async () => {
	const zeroes = '\0'.repeat(packageWasmModuleMaxBytes - 1)
	const sourceFiles = {
		'one.wasm': zeroes + '\x80',
		'two.wasm': zeroes + '\xff',
	}
	expect(sourceFiles['one.wasm'].length + sourceFiles['two.wasm'].length).toBe(
		packageWasmPackageMaxBytes,
	)
	const snapshot = {
		files: { ...sourceFiles, 'main.js': 'export default 1' },
		sourceFiles,
	}
	const payload = streamBundleSnapshot(snapshot)
	expect(payload.binary).toHaveLength(2)
	const [inspect, metadata] = payload.metadata.tee()
	expect(await readBundleJson(inspect)).toEqual({
		files: { 'one.wasm': 0, 'two.wasm': 1, 'main.js': 'export default 1' },
		sourceFiles: { 'one.wasm': 0, 'two.wasm': 1 },
	})
	expect(await readBundleSnapshot({ ...payload, metadata })).toEqual(snapshot)
})

test('server Wasm outputs travel in streams at the package limit', async () => {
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
