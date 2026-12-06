import { expect, test, vi } from 'vitest'
import { kvValueMaxBytes } from '#worker/chunked-kv.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { storeLinkedArtifactGroups } from './linked-artifact-store.ts'

test('an oversized linked group reuses its persisted generation after the isolate cache expires', async () => {
	const { kv, store } = createMemoryKvNamespace()
	const get = vi.fn(async (key: string, type: string) => {
		expect(type).toBe('stream')
		const value = store.get(key)
		return value === undefined ? null : new Blob([value]).stream()
	})
	const put = vi.fn(kv.put)
	const input = {
		kv: { ...kv, get, put } as unknown as KVNamespace,
		sourceId: 'source-linked',
		publishedCommit: 'commit-1',
		modules: { '.__kody_shared__/fixture/dep.js': 'x'.repeat(kvValueMaxBytes) },
	}
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const first = await storeLinkedArtifactGroups(input)
		expect(first.linkedArtifacts).toHaveLength(1)
		expect(put).toHaveBeenCalledTimes(3)
		const keys = [...store.keys()]
		vi.setSystemTime(Date.now() + 6 * 60_000)
		expect(await storeLinkedArtifactGroups(input)).toEqual(first)
		expect(get).toHaveBeenCalledTimes(2)
		expect(put).toHaveBeenCalledTimes(3)
		expect([...store.keys()]).toEqual(keys)
	} finally {
		vi.useRealTimers()
	}
})
