import { expect, test } from 'vitest'
import { createDynamicWorkerCompatibilityOptions } from '#worker/dynamic-worker-compatibility.ts'
import { createPackageAppWorkerId } from './package-app.ts'

test('createPackageAppWorkerId changes when compatibility settings change', async () => {
	const cacheKey = JSON.stringify([
		'user-compat-id',
		'package-compat-id',
		'example-compat-id',
		'source-1',
		'commit-1',
		'https://example.com',
		'compat@example.com',
		'Compat User',
	])
	const baseWorkerOptions = {
		...createDynamicWorkerCompatibilityOptions(),
		mainModule: 'package-app-entry.js',
		modules: {
			'package-app-entry.js':
				'export default { fetch() { return new Response("ok") } }',
		},
	}
	const idFor = (overrides: Record<string, unknown> = {}) =>
		createPackageAppWorkerId({
			cacheKey,
			workerOptions: { ...baseWorkerOptions, ...overrides },
		})

	const baselineId = await idFor()
	const dateChangedId = await idFor({ compatibilityDate: '2025-06-01' })
	const flagsChangedId = await idFor({ compatibilityFlags: ['nodejs_compat'] })

	expect(baselineId).toMatch(/^package-app-/)
	expect(await idFor()).toBe(baselineId)
	expect(dateChangedId).not.toBe(baselineId)
	expect(flagsChangedId).not.toBe(baselineId)
	expect(dateChangedId).not.toBe(flagsChangedId)
})

test('createPackageAppWorkerId hashes typed byte modules instead of falling back to one-off loads', async () => {
	const bytes = (values: Array<number>) => new Uint8Array(values).buffer
	const idFor = (modules: Record<string, unknown>) =>
		createPackageAppWorkerId({
			cacheKey: 'typed-module-cache-key',
			workerOptions: {
				...createDynamicWorkerCompatibilityOptions(),
				mainModule: 'package-app-entry.js',
				modules: {
					'package-app-entry.js': { js: 'export default {}' },
					...modules,
				} as never,
			},
		})

	const wasmId = await idFor({
		'add.wasm': { wasm: bytes([0, 97, 115, 109, 1, 0, 0, 0]) },
	})
	expect(wasmId).toMatch(/^package-app-/)
	expect(
		await idFor({ 'add.wasm': { wasm: bytes([0, 97, 115, 109, 1, 0, 0, 0]) } }),
	).toBe(wasmId)
	expect(
		await idFor({ 'add.wasm': { wasm: bytes([0, 97, 115, 109, 1, 0, 0, 1]) } }),
	).not.toBe(wasmId)
	expect(
		await idFor({ 'add.wasm': { data: bytes([0, 97, 115, 109, 1, 0, 0, 0]) } }),
	).not.toBe(wasmId)
})
