import { expect, test, vi } from 'vitest'
import { kvValueMaxBytes } from '#worker/chunked-kv.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import {
	restoreLinkedArtifactGroups,
	storeLinkedArtifactGroups,
} from './linked-artifact-store.ts'

function chunkedGroupFixture(sourceId: string) {
	const { kv, store } = createMemoryKvNamespace()
	const get = vi.fn(async (key: string, type: string) => {
		if (type === 'json') return await kv.get(key, 'json')
		expect(type).toBe('stream')
		const value = store.get(key)
		return value === undefined ? null : new Blob([value]).stream()
	})
	const put = vi.fn(kv.put)
	const input = {
		kv: { ...kv, get, put } as unknown as KVNamespace,
		sourceId,
		publishedCommit: 'commit-1',
		modules: { '.__kody_shared__/fixture/dep.js': 'x'.repeat(kvValueMaxBytes) },
	}
	return { input, get, put, store }
}

test('an oversized linked group reuses its persisted generation after the isolate cache expires', async () => {
	const { input, store, get, put } = chunkedGroupFixture('source-linked')
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const first = await storeLinkedArtifactGroups(input)
		expect(first.linkedArtifacts).toHaveLength(1)
		expect(put).toHaveBeenCalledTimes(3)
		const keys = [...store.keys()]
		vi.setSystemTime(Date.now() + 6 * 60_000)
		expect(await storeLinkedArtifactGroups(input)).toEqual(first)
		expect(get).toHaveBeenCalledTimes(4)
		expect(put).toHaveBeenCalledTimes(3)
		expect([...store.keys()]).toEqual(keys)
	} finally {
		vi.useRealTimers()
	}
})

test('rebuilding repairs a linked group whose manifest outlived a chunk', async () => {
	const { input, store } = chunkedGroupFixture('source-rebuild')
	const artifact = await storeLinkedArtifactGroups(input)
	const manifestKey = [...store.keys()].find((key) => !key.includes(':chunk:'))!
	const missingKey = [...store.keys()].find((key) => key.endsWith(':1'))!
	const previousManifest = store.get(manifestKey)
	expect(store.delete(missingKey)).toBe(true)
	const restore = (stored: typeof artifact) =>
		restoreLinkedArtifactGroups({
			kv: input.kv,
			stored: {
				sourceId: input.sourceId,
				publishedCommit: input.publishedCommit,
				...stored,
			},
		})
	await expect(restore(artifact)).rejects.toThrow(
		'Published payload chunk is missing or incomplete.',
	)
	expect(store.get(manifestKey)).toBe(previousManifest)
	const rebuilt = await storeLinkedArtifactGroups(input)
	expect(store.get(manifestKey)).not.toBe(previousManifest)
	expect(rebuilt).toEqual(artifact)
	expect(await restore(rebuilt)).toMatchObject({ modules: input.modules })
})
