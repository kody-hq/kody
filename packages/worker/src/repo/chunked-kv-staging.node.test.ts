import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	deleteStagedValue,
	getStagedJson,
	putStagedJson,
	stagingChunkMaxBytes,
	touchStagedValue,
} from './chunked-kv-staging.ts'
import { createIsolatedArtifactRebuildRunner } from './isolated-artifact-rebuild.ts'
import { createIsolatedCheckPhaseRunner } from './isolated-check-phases.ts'

const kvValueLimitBytes = 25 * 1024 * 1024

/** Rejects values over the KV per-value limit like the real binding. */
function limitedKv() {
	const { kv, store } = createMemoryKvNamespace()
	const put = vi.fn(
		async (key: string, value: string | ArrayBuffer, options?: unknown) => {
			const length =
				typeof value === 'string'
					? new TextEncoder().encode(value).byteLength
					: value.byteLength
			if (length > kvValueLimitBytes) {
				throw new Error(
					`KV PUT failed: 413 Value length of ${length} exceeds limit of ${kvValueLimitBytes}.`,
				)
			}
			await kv.put(key, value, options as KVNamespacePutOptions)
		},
	)
	return {
		store,
		put,
		kv: {
			get: kv.get.bind(kv),
			put,
			delete: kv.delete.bind(kv),
		} as unknown as KVNamespace,
	}
}

/** A tree whose staged JSON is past one KV value but within the 32 MiB cap. */
function treePastOneKvValue() {
	return {
		'package.json': '{"name":"@example/demo"}',
		'src/a.ts': `export const a = '${'é'.repeat(8 * 1024 * 1024)}'\n`,
		'src/b.ts': `export const b = '${'x'.repeat(10 * 1024 * 1024)}'\n`,
	}
}

test('a value past the KV value limit stages in chunks, round-trips, refreshes, and deletes', async () => {
	const { kv, store, put } = limitedKv()
	const value = { sourceFiles: treePastOneKvValue() }
	expect(new TextEncoder().encode(JSON.stringify(value)).byteLength).toBe(
		JSON.stringify(value).length + 8 * 1024 * 1024,
	)
	await putStagedJson({ kv, key: 'stage:1', value, expirationTtl: 60 })
	expect(put.mock.calls.length).toBeGreaterThan(2)
	for (const [key, body] of put.mock.calls) {
		if (key === 'stage:1') continue
		expect((body as ArrayBuffer).byteLength).toBeLessThanOrEqual(
			stagingChunkMaxBytes,
		)
	}
	await expect(getStagedJson({ kv, key: 'stage:1' })).resolves.toEqual(value)

	put.mockClear()
	await touchStagedValue({ kv, key: 'stage:1', expirationTtl: 900 })
	expect(put.mock.calls.map(([, , options]) => options)).toEqual(
		put.mock.calls.map(() => ({ expirationTtl: 900 })),
	)
	await expect(getStagedJson({ kv, key: 'stage:1' })).resolves.toEqual(value)

	await deleteStagedValue({ kv, key: 'stage:1' })
	expect(store.size).toBe(0)
	await expect(getStagedJson({ kv, key: 'stage:1' })).resolves.toBeNull()
})

test('a missing chunk or a value in another format reads as expired', async () => {
	const { kv, store } = limitedKv()
	await putStagedJson({
		kv,
		key: 'stage:1',
		value: { sourceFiles: treePastOneKvValue() },
		expirationTtl: 60,
	})
	store.delete('stage:1:chunk:1')
	await expect(getStagedJson({ kv, key: 'stage:1' })).resolves.toBeNull()

	await kv.put('stage:2', JSON.stringify({ sourceFiles: { a: 'b' } }))
	await expect(getStagedJson({ kv, key: 'stage:2' })).resolves.toBeNull()
	await touchStagedValue({ kv, key: 'missing', expirationTtl: 60 })
	expect(store.has('missing')).toBe(false)
})

test('overwriting a staged value with fewer chunks removes the trailing chunks', async () => {
	const { kv, store } = limitedKv()
	const key = 'stage:1'
	const value = { sourceFiles: { 'package.json': '{}' } }
	await putStagedJson({
		kv,
		key,
		value: { sourceFiles: treePastOneKvValue() },
		expirationTtl: 60,
	})
	expect(store.has(`${key}:chunk:1`)).toBe(true)

	await putStagedJson({ kv, key, value, expirationTtl: 60 })
	expect([...store.keys()].sort()).toEqual([key, `${key}:chunk:0`])
	await expect(getStagedJson({ kv, key })).resolves.toEqual(value)

	await deleteStagedValue({ kv, key })
	expect(store.size).toBe(0)
})

test('check and artifact rebuild runners stage a tree past one KV value without a KV 413', async () => {
	const { kv } = limitedKv()
	const env = {
		REPO_SESSION: { newUniqueId: vi.fn(), get: vi.fn() },
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env
	const sourceFiles = treePastOneKvValue()
	for (const runner of [
		createIsolatedCheckPhaseRunner(env),
		createIsolatedArtifactRebuildRunner(env),
	]) {
		const stagingKey = await runner!.stage({
			userId: ownerIdFromStored('user-1'),
			sourceFiles,
		})
		await expect(getStagedJson({ kv, key: stagingKey })).resolves.toEqual({
			sourceFiles,
		})
		await runner!.discard(stagingKey)
		await expect(getStagedJson({ kv, key: stagingKey })).resolves.toBeNull()
	}
})
