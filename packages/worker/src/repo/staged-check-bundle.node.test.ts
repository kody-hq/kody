import { expect, test, vi } from 'vitest'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { writeStagedCheckBundle } from './staged-check-bundle.ts'

test('equivalent bundles share one staged KV write per key', async () => {
	const { kv } = createMemoryKvNamespace()
	const put = vi.spyOn(kv, 'put')
	const input = {
		kv,
		stagingKey: 'fixture',
		stagingTtlSeconds: 3600,
		writes: new Map(),
		bundle: {
			mainModule: 'index.js',
			modules: { 'index.js': 'export default 1' },
			dependencies: [],
		},
	}
	const results = await Promise.all([
		writeStagedCheckBundle(input),
		writeStagedCheckBundle({ ...input, bundle: { ...input.bundle } }),
	])
	expect(results[0]).toEqual(results[1])
	const keys = put.mock.calls.map(([key]) => key)
	expect(keys.length).toBeGreaterThan(0)
	expect(new Set(keys).size).toBe(keys.length)
	expect(put).toHaveBeenCalledWith(results[0]!.key, expect.any(String), {
		expirationTtl: 3600,
	})
})
