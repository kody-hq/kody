import { expect, test, vi } from 'vitest'
import { kvValueMaxBytes, kvChunkMaxBytes } from '#worker/chunked-kv.ts'
import {
	pruneOrphanedPublishedPayloadChunks,
	publishedPayloadOrphanChunkCursorKey,
	publishedPayloadOrphanChunkGraceMs,
	putPublishedPayload,
	readPublishedPayloadText,
	readPublishedPayloadJson,
	PublishedPayloadIncompleteError,
	PublishedPayloadLimitError,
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

test('pruneOrphanedPublishedPayloadChunks reclaims unpointed chunks after a failed manifest write once past the retirement grace window', async () => {
	const logicalKey = 'published-bundle:v1:src-1:commit-1:app'
	const { kv, store } = createMemoryKv({
		failPut: (key) => key === logicalKey,
	})

	await expect(
		putPublishedPayload(kv, logicalKey, oversizedPayload('a')),
	).rejects.toThrow(/Simulated KV put failure/)

	const chunkKeysBefore = [...store.keys()].filter((k) => k.includes(':chunk:'))
	expect(chunkKeysBefore.length).toBeGreaterThan(0)

	// Within the write grace window, nothing is marked or reclaimed.
	const withinGrace = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(Date.now() + publishedPayloadOrphanChunkGraceMs - 60_000),
	})
	expect(withinGrace.deletedChunkKeys).toBe(0)
	expect(store.size).toBe(chunkKeysBefore.length)

	// First sweep past write grace marks retirement time without deleting yet.
	const markTime = Date.now() + publishedPayloadOrphanChunkGraceMs + 60_000
	const marked = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(markTime),
	})
	expect(marked.deletedChunkKeys).toBe(0)
	for (const chunkKey of chunkKeysBefore) {
		expect(store.has(chunkKey)).toBe(true)
	}

	// Second sweep past retirement grace reclaims all unpointed chunks.
	const pastGrace = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(markTime + publishedPayloadOrphanChunkGraceMs + 60_000),
	})
	expect(pastGrace.deletedChunkKeys).toBe(chunkKeysBefore.length)
	expect(pastGrace.kvDeleteErrors).toBe(0)
	for (const chunkKey of chunkKeysBefore) {
		expect(store.has(chunkKey)).toBe(false)
	}

	// Subsequent sweep cleans up the now-empty retirement marker itself.
	await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(markTime + publishedPayloadOrphanChunkGraceMs + 120_000),
	})
	expect(store.size).toBe(0)
})

test('pruneOrphanedPublishedPayloadChunks preserves recently superseded old chunks for one retirement grace window before reclaiming them', async () => {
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

	// Even when snapshot A's writtenAt is already > 1h old, the first sweep
	// after overwrite only records its retirement timestamp so in-flight lazy
	// readers still holding A's manifest are not broken.
	const firstSweepAt =
		Date.now() + publishedPayloadOrphanChunkGraceMs * 2 + 60_000
	const marked = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(firstSweepAt),
	})
	expect(marked.deletedChunkKeys).toBe(0)
	for (const staleKey of firstGenChunks) {
		expect(store.has(staleKey)).toBe(true)
	}

	// Still within retirement grace window: nothing deleted yet.
	const midGrace = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(firstSweepAt + publishedPayloadOrphanChunkGraceMs - 60_000),
	})
	expect(midGrace.deletedChunkKeys).toBe(0)

	// Past retirement grace window: superseded generation is deleted while live
	// generation remains readable.
	const pruned = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(firstSweepAt + publishedPayloadOrphanChunkGraceMs + 60_000),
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

	const markTime = Date.now() + publishedPayloadOrphanChunkGraceMs + 60_000
	const marked = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(markTime),
	})
	expect(marked.deletedChunkKeys).toBe(0)

	const pruned = await pruneOrphanedPublishedPayloadChunks({
		kv,
		now: new Date(markTime + publishedPayloadOrphanChunkGraceMs + 60_000),
	})
	expect(pruned.deletedChunkKeys).toBe(chunkCount)
	expect(await readPublishedPayloadText(kv, logicalKey)).toBe(
		'small-inline-value',
	)
})

test('pruneOrphanedPublishedPayloadChunks persists and clears the KV list cursor across invocations when persistCursor is enabled', async () => {
	const { kv, store } = createMemoryKv()

	// Seed non-chunk keys that sort before our orphan chunks so page 1 cannot
	// reach the orphan chunks.
	await kv.put('000-retained-1', 'v1')
	await kv.put('000-retained-2', 'v2')
	await kv.put('000-retained-3', 'v3')

	const logicalKey = 'published-bundle:v1:src-4:commit-4:app'
	await putPublishedPayload(kv, logicalKey, oversizedPayload('c'))
	const chunkKeys = [...store.keys()].filter((k) => k.includes(':chunk:'))
	expect(chunkKeys.length).toBeGreaterThan(0)
	await kv.put(logicalKey, 'inline-replacement')

	const markTime = Date.now() + publishedPayloadOrphanChunkGraceMs + 60_000

	// Sweep with limit=2 and persistCursor=true across separate invocations:
	// the cursor must persist until list_complete is reached, then be cleared.
	let steps = 0
	while (steps < 20) {
		steps += 1
		const batch = await pruneOrphanedPublishedPayloadChunks({
			kv,
			now: new Date(markTime),
			limit: 2,
			persistCursor: true,
		})
		if (batch.hasMore) {
			expect(store.has(publishedPayloadOrphanChunkCursorKey)).toBe(true)
		} else {
			expect(store.has(publishedPayloadOrphanChunkCursorKey)).toBe(false)
			break
		}
	}
	expect(steps).toBeGreaterThan(1)

	// Run a second persisted sweep past the retirement grace window and confirm
	// the orphan chunks past the first page are actually deleted.
	let deleted = 0
	let deleteSteps = 0
	while (deleteSteps < 20) {
		deleteSteps += 1
		const batch = await pruneOrphanedPublishedPayloadChunks({
			kv,
			now: new Date(markTime + publishedPayloadOrphanChunkGraceMs + 60_000),
			limit: 2,
			persistCursor: true,
		})
		deleted += batch.deletedChunkKeys
		if (!batch.hasMore) break
	}
	expect(deleted).toBe(chunkKeys.length)
	expect(store.has(publishedPayloadOrphanChunkCursorKey)).toBe(false)
	for (const chunkKey of chunkKeys) {
		expect(store.has(chunkKey)).toBe(false)
	}
})

test('snapshot diagnostics report manifest sizes before missing chunks and leave inline reads alone', async () => {
	const { kv } = createMemoryKv()
	const key = 'published-source:test'
	const bytes = kvValueMaxBytes + 1
	const observed: Array<[number, number]> = []
	const onChunked = (length: number, parts: number) => {
		observed.push([length, parts])
		throw new Error('diagnostic unavailable')
	}
	await kv.put(key, JSON.stringify({ version: 1 }))
	expect(await readPublishedPayloadJson(kv, key, { onChunked })).toEqual({
		version: 1,
	})
	expect(observed).toEqual([])
	await kv.put(
		key,
		JSON.stringify({
			publishedPayloadChunks: 1,
			hash: 'b'.repeat(64),
			byteLength: bytes,
		}),
	)
	await expect(
		readPublishedPayloadJson(kv, key, { onChunked }),
	).rejects.toThrow(PublishedPayloadIncompleteError)
	expect(observed).toEqual([[bytes, Math.ceil(bytes / kvChunkMaxBytes)]])
})

test('bounded payload reads report UTF-8 bytes and refuse oversized JSON before parsing it', async () => {
	const { kv } = createMemoryKv()
	const key = 'published-bundle:test'
	const charges: Array<number> = []
	const budget = {
		maxBytes: 8,
		onReadBytes: (bytes: number) => charges.push(bytes),
	}
	await kv.put(key, '"é"')
	expect(await readPublishedPayloadJson(kv, key, budget)).toBe('é')
	await kv.put(key, 'not JSON and over budget')
	await expect(readPublishedPayloadJson(kv, key, budget)).rejects.toThrow(
		PublishedPayloadLimitError,
	)
	expect(charges).toEqual([4, 8])
})

test('an oversized chunk manifest leaves the byte budget for the next payload', async () => {
	const { kv } = createMemoryKv()
	const key = 'published-bundle:chunked'
	const manifest = {
		publishedPayloadChunks: 1,
		hash: 'a'.repeat(64),
		byteLength: kvValueMaxBytes + 1,
	}
	await kv.put(key, JSON.stringify(manifest), { metadata: manifest })
	await kv.put('published-bundle:small', '{"ok":true}')
	const chunkLookup = vi.spyOn(kv, 'get')
	let remaining = 16
	const budget = () => ({
		maxBytes: remaining,
		onReadBytes: (bytes: number) => {
			remaining -= bytes
		},
	})
	await expect(readPublishedPayloadJson(kv, key, budget())).rejects.toThrow(
		PublishedPayloadLimitError,
	)
	expect(chunkLookup).not.toHaveBeenCalled()
	expect(remaining).toBe(16)
	expect(
		await readPublishedPayloadJson(kv, 'published-bundle:small', budget()),
	).toEqual({ ok: true })
	expect(remaining).toBe(5)
})

test('a failed payload stream charges only the bytes it delivered', async () => {
	const { kv } = createMemoryKv()
	const failure = new Error('KV read failed')
	const readBytes = vi.fn()
	let first = true
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (first) {
				first = false
				controller.enqueue(new TextEncoder().encode('{"é"'))
			} else controller.error(failure)
		},
	})
	const brokenKv = {
		...kv,
		async getWithMetadata() {
			return { value: stream, metadata: null, cacheStatus: null }
		},
	} as unknown as KVNamespace
	await expect(
		readPublishedPayloadJson(brokenKv, 'published-bundle:broken', {
			maxBytes: 16,
			onReadBytes: readBytes,
		}),
	).rejects.toBe(failure)
	expect(readBytes).toHaveBeenCalledTimes(1)
	expect(readBytes).toHaveBeenCalledWith(5)
	expect(stream.locked).toBe(false)
})
