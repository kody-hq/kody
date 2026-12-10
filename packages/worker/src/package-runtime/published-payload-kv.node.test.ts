import { expect, test } from 'vitest'
import { kvValueMaxBytes } from '#worker/chunked-kv.ts'
import {
	pruneOrphanedPublishedPayloadChunks,
	publishedPayloadOrphanChunkGraceMs,
	putPublishedPayload,
	readPublishedPayloadText,
} from './published-payload-kv.ts'

type Entry = {
	bytes: Uint8Array
	metadata?: unknown
}

function createMemoryKv(options?: { failPut?: (key: string) => boolean }) {
	const store = new Map<string, Entry>()
	const readEntry = (
		key: string,
		type?: 'text' | 'json' | 'arrayBuffer' | 'stream',
	) => {
		const entry = store.get(key)
		if (!entry) return null
		if (type === 'json')
			return JSON.parse(new TextDecoder().decode(entry.bytes))
		if (type === 'arrayBuffer')
			return entry.bytes.buffer.slice(
				entry.bytes.byteOffset,
				entry.bytes.byteOffset + entry.bytes.byteLength,
			)
		if (type === 'stream')
			return new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(entry.bytes)
					controller.close()
				},
			})
		return new TextDecoder().decode(entry.bytes)
	}
	const kv = {
		async put(
			key: string,
			value: string | ArrayBuffer | ReadableStream<Uint8Array>,
			putOptions?: KVNamespacePutOptions,
		) {
			if (options?.failPut?.(key)) {
				throw new Error(`Simulated KV put failure for ${key}`)
			}
			let bytes: Uint8Array
			if (typeof value === 'string') {
				bytes = new TextEncoder().encode(value)
			} else if (value instanceof ArrayBuffer) {
				bytes = new Uint8Array(value.slice(0))
			} else {
				bytes = new Uint8Array(await new Response(value).arrayBuffer())
			}
			store.set(key, { bytes, metadata: putOptions?.metadata })
		},
		async get(key: string, type?: 'text' | 'json' | 'arrayBuffer' | 'stream') {
			return readEntry(key, type)
		},
		async getWithMetadata(
			key: string,
			type?: 'text' | 'json' | 'arrayBuffer' | 'stream',
		) {
			const entry = store.get(key)
			return {
				value: readEntry(key, type),
				metadata: entry?.metadata ?? null,
				cacheStatus: null,
			}
		},
		async delete(key: string) {
			store.delete(key)
		},
		async list(listOptions?: KVNamespaceListOptions) {
			const prefix = listOptions?.prefix ?? ''
			const allKeys = [...store.keys()]
				.filter((name) => name.startsWith(prefix))
				.sort()
			const startIndex = listOptions?.cursor ? Number(listOptions.cursor) : 0
			const limit = listOptions?.limit ?? 1000
			const slice = allKeys.slice(startIndex, startIndex + limit)
			const nextIndex = startIndex + slice.length
			const complete = nextIndex >= allKeys.length
			return {
				keys: slice.map((name) => ({
					name,
					metadata: store.get(name)?.metadata,
				})),
				list_complete: complete,
				cursor: complete ? undefined : String(nextIndex),
				cacheStatus: null,
			}
		},
	} as unknown as KVNamespace
	return { kv, store }
}

function oversizedPayload(fillChar: string) {
	return fillChar.repeat(kvValueMaxBytes + 1024)
}

test('pruneOrphanedPublishedPayloadChunks reclaims unpointed chunks after a failed manifest write once past the grace window', async () => {
	const logicalKey = 'published-bundle:v1:src-1:commit-1:app'
	const { kv, store } = createMemoryKv({
		failPut: (key) => key === logicalKey,
	})

	await expect(
		putPublishedPayload(kv, logicalKey, oversizedPayload('a')),
	).rejects.toThrow(/Simulated KV put failure/)

	const chunkKeysBefore = [...store.keys()].filter((k) => k.includes(':chunk:'))
	expect(chunkKeysBefore.length).toBeGreaterThan(0)

	// Within the grace window, nothing is reclaimed.
	const withinGrace = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(Date.now() + publishedPayloadOrphanChunkGraceMs - 60_000),
	})
	expect(withinGrace.deletedChunkKeys).toBe(0)
	expect(store.size).toBe(chunkKeysBefore.length)

	// Past the grace window, all unpointed chunks are reclaimed.
	const pastGrace = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(Date.now() + publishedPayloadOrphanChunkGraceMs + 60_000),
	})
	expect(pastGrace.deletedChunkKeys).toBe(chunkKeysBefore.length)
	expect(pastGrace.kvDeleteErrors).toBe(0)
	expect(store.size).toBe(0)
})

test('pruneOrphanedPublishedPayloadChunks reclaims superseded chunk generations on overwrite while preserving the live generation', async () => {
	const logicalKey = 'published-bundle:v1:src-2:commit-2:app'
	const { kv, store } = createMemoryKv()

	await putPublishedPayload(kv, logicalKey, oversizedPayload('a'))
	const firstGenChunks = [...store.keys()].filter((k) => k.includes(':chunk:'))
	expect(firstGenChunks.length).toBeGreaterThan(0)

	const secondPayload = oversizedPayload('b')
	await putPublishedPayload(kv, logicalKey, secondPayload)
	const allChunksAfterOverwrite = [...store.keys()].filter((k) =>
		k.includes(':chunk:'),
	)
	expect(allChunksAfterOverwrite.length).toBe(firstGenChunks.length * 2)

	const pruned = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(Date.now() + publishedPayloadOrphanChunkGraceMs + 60_000),
	})
	expect(pruned.deletedChunkKeys).toBe(firstGenChunks.length)
	for (const staleKey of firstGenChunks) {
		expect(store.has(staleKey)).toBe(false)
	}
	expect(await readPublishedPayloadText(kv, logicalKey)).toBe(secondPayload)
})

test('pruneOrphanedPublishedPayloadChunks reclaims old chunk generation when overwritten by an inline payload', async () => {
	const logicalKey = 'published-bundle:v1:src-3:commit-3:app'
	const { kv, store } = createMemoryKv()

	await putPublishedPayload(kv, logicalKey, oversizedPayload('a'))
	const chunkCount = [...store.keys()].filter((k) =>
		k.includes(':chunk:'),
	).length
	expect(chunkCount).toBeGreaterThan(0)

	await putPublishedPayload(kv, logicalKey, 'small-inline-value')

	const pruned = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(Date.now() + publishedPayloadOrphanChunkGraceMs + 60_000),
	})
	expect(pruned.deletedChunkKeys).toBe(chunkCount)
	expect(await readPublishedPayloadText(kv, logicalKey)).toBe(
		'small-inline-value',
	)
})
