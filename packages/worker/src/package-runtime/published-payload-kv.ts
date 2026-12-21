import { toHex } from '@kody-internal/shared/hex.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	kvValueMaxBytes,
	putKvChunks,
	kvChunkMaxBytes,
} from '#worker/chunked-kv.ts'
import { deleteKvKeysByPrefix } from '#worker/kv-delete.ts'

type ChunkManifest = {
	publishedPayloadChunks: 1
	hash: string
	byteLength: number
}

type ChunkMetadata = {
	publishedPayloadChunk: 1
	key: string
	hash: string
	writtenAt: number
}

type OrphanSeenMetadata = {
	publishedPayloadOrphanSeen: 1
	chunkPrefix: string
	firstSeenAt: number
}

export const publishedPayloadOrphanChunkGraceMs = 60 * 60 * 1000
export const publishedPayloadOrphanChunkCursorKey =
	'published-payload-orphan-chunk-sweep:cursor'
const publishedPayloadOrphanSeenPrefix = 'published-payload-orphan-seen:v1:'
const publishedPayloadOrphanCursorTtlSeconds = 7 * 24 * 60 * 60

export class PublishedPayloadLimitError extends Error {}
export class PublishedPayloadIncompleteError extends Error {}

function chunkManifest(value: unknown): ChunkManifest | null {
	if (!value || typeof value !== 'object') return null
	const manifest = value as Partial<ChunkManifest>
	return manifest.publishedPayloadChunks === 1 &&
		typeof manifest.hash === 'string' &&
		/^[a-f0-9]{64}$/.test(manifest.hash) &&
		typeof manifest.byteLength === 'number' &&
		Number.isSafeInteger(manifest.byteLength) &&
		manifest.byteLength > kvValueMaxBytes
		? (manifest as ChunkManifest)
		: null
}

function chunkMetadata(value: unknown): ChunkMetadata | null {
	if (!value || typeof value !== 'object') return null
	const meta = value as Partial<ChunkMetadata>
	return meta.publishedPayloadChunk === 1 &&
		typeof meta.key === 'string' &&
		meta.key.length > 0 &&
		typeof meta.hash === 'string' &&
		/^[a-f0-9]{64}$/.test(meta.hash) &&
		typeof meta.writtenAt === 'number' &&
		Number.isFinite(meta.writtenAt)
		? (meta as ChunkMetadata)
		: null
}

export async function publishedPayloadChunkPrefix(key: string) {
	const scope = key.split(':', 4).join(':')
	return `${scope}:chunk:${await sha256Hex(key)}:`
}

function chunkCount(manifest: ChunkManifest) {
	return Math.ceil(manifest.byteLength / kvChunkMaxBytes)
}

export async function listPublishedPayloadChunkKeys(
	kv: KVNamespace,
	key: string,
) {
	const manifest = chunkManifest(
		typeof kv.getWithMetadata === 'function'
			? await kv
					.getWithMetadata(key, 'stream')
					.then(async ({ metadata, value }) => {
						await value?.cancel()
						return metadata
					})
			: await kv.get(key, 'json'),
	)
	if (!manifest) return []
	const prefix = `${await publishedPayloadChunkPrefix(key)}${manifest.hash}:`
	return Array.from(
		{ length: chunkCount(manifest) },
		(_, index) => prefix + index,
	)
}

async function hasCompleteChunkGeneration(
	kv: KVNamespace,
	key: string,
	byteLength: number,
) {
	const manifest = chunkManifest(await kv.get(key, 'json'))
	if (manifest?.byteLength !== byteLength) return false
	const prefix = `${await publishedPayloadChunkPrefix(key)}${manifest.hash}:`
	for (let index = 0; index < chunkCount(manifest); index += 1) {
		const chunk = await kv.get(`${prefix}${index}`, 'stream')
		if (!chunk) return false
		await chunk.cancel()
	}
	return true
}

type PayloadChunks = () => Generator<Uint8Array>

async function writeChunkGeneration(
	kv: KVNamespace,
	key: string,
	byteLength: number,
	write: (
		chunkKey: (index: number) => string,
		count: number,
		chunkOptions: KVNamespacePutOptions,
	) => Promise<void>,
) {
	const prefix = await publishedPayloadChunkPrefix(key)
	const hash = toHex(crypto.getRandomValues(new Uint8Array(32)))
	const manifest: ChunkManifest = {
		publishedPayloadChunks: 1,
		hash,
		byteLength,
	}
	const chunkOptions: KVNamespacePutOptions = {
		metadata: {
			publishedPayloadChunk: 1,
			key,
			hash,
			writtenAt: Date.now(),
		} satisfies ChunkMetadata,
	}
	const chunkKey = (index: number) => `${prefix}${hash}:${index}`
	const attempted: Array<string> = []
	try {
		await write(
			(index) => {
				const name = chunkKey(index)
				attempted.push(name)
				return name
			},
			chunkCount(manifest),
			chunkOptions,
		)
	} catch (error) {
		const results = await Promise.allSettled(
			attempted.map((name) => kv.delete(name)),
		)
		const failed = attempted.filter(
			(_, index) => results[index]?.status === 'rejected',
		)
		if (failed.length) {
			await new Promise((resolve) => setTimeout(resolve, 1_000))
			await Promise.allSettled(failed.map((name) => kv.delete(name)))
		}
		throw error
	}
	// A failed pointer response does not prove that KV did not commit it;
	// unpointed or superseded generations are reclaimed by retention after the
	// orphan grace window.
	await kv.put(key, JSON.stringify(manifest), { metadata: manifest })
}

async function putStreamedPayload(
	kv: KVNamespace,
	key: string,
	chunks: PayloadChunks,
) {
	let byteLength = 0
	for (const chunk of chunks()) byteLength += chunk.byteLength

	const iterator = chunks()
	let pending = iterator.next()
	function stream(length: number) {
		return new ReadableStream<Uint8Array>({
			pull(controller) {
				if (length === 0) {
					controller.close()
					return
				}
				if (pending.done)
					throw new Error('Published payload stream ended early.')
				const bytes = pending.value
				const size = Math.min(length, bytes.byteLength)
				controller.enqueue(bytes.subarray(0, size))
				length -= size
				pending =
					size === bytes.byteLength
						? iterator.next()
						: { done: false, value: bytes.subarray(size) }
				if (length === 0) controller.close()
			},
		})
	}
	if (byteLength <= kvValueMaxBytes) {
		await kv.put(key, stream(byteLength))
		return
	}

	await writeChunkGeneration(
		kv,
		key,
		byteLength,
		async (chunkKey, count, chunkOptions) => {
			for (let index = 0; index < count; index += 1) {
				const size = Math.min(
					kvChunkMaxBytes,
					byteLength - index * kvChunkMaxBytes,
				)
				await kv.put(chunkKey(index), stream(size), chunkOptions)
			}
		},
	)
}

export async function putPublishedPayload(
	kv: KVNamespace,
	key: string,
	value: string | PayloadChunks,
	options?: { omitIfOversized: true } | { reuseImmutable: true },
) {
	if (typeof value !== 'string') {
		await putStreamedPayload(kv, key, value)
		return
	}
	if (value.length <= kvValueMaxBytes / 3) {
		await kv.put(key, value)
		return
	}
	const bytes = new TextEncoder().encode(value)
	if (bytes.byteLength <= kvValueMaxBytes) {
		await kv.put(key, value)
		return
	}
	if (options && 'omitIfOversized' in options) {
		await kv.delete(key)
		return
	}
	if (
		options &&
		'reuseImmutable' in options &&
		(await hasCompleteChunkGeneration(kv, key, bytes.byteLength))
	)
		return
	await writeChunkGeneration(
		kv,
		key,
		bytes.byteLength,
		(chunkKey, _count, chunkOptions) =>
			putKvChunks({ kv, bytes, chunkKey, options: chunkOptions }),
	)
}

async function openChunks(
	kv: KVNamespace,
	key: string,
	manifest: ChunkManifest,
	cacheTtl?: number,
) {
	const prefix = await publishedPayloadChunkPrefix(key)
	const count = chunkCount(manifest)
	let index = 0
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
	let remaining = 0
	let cancelled = false
	return new ReadableStream<Uint8Array>(
		{
			async pull(controller) {
				while (!cancelled && index < count) {
					if (!reader) {
						const chunkKey = `${prefix}${manifest.hash}:${index}`
						const chunk = await (cacheTtl === undefined
							? kv.get(chunkKey, 'stream')
							: kv.get(chunkKey, { type: 'stream', cacheTtl }))
						if (cancelled) {
							await chunk?.cancel()
							return
						}
						if (!chunk) break
						reader = chunk.getReader()
						remaining = Math.min(
							kvChunkMaxBytes,
							manifest.byteLength - index * kvChunkMaxBytes,
						)
					}
					const part = await reader.read()
					if (cancelled) return
					if (part.done) {
						reader.releaseLock()
						reader = undefined
						if (remaining !== 0) break
						index += 1
						continue
					}
					remaining -= part.value.byteLength
					if (remaining < 0) {
						await reader.cancel()
						break
					}
					controller.enqueue(part.value)
					return
				}
				if (index === count) controller.close()
				else
					controller.error(
						new PublishedPayloadIncompleteError(
							'Published payload chunk is missing or incomplete.',
						),
					)
			},
			async cancel(reason) {
				cancelled = true
				await reader?.cancel(reason)
			},
		},
		{ highWaterMark: 0 },
	)
}

export type PublishedPayloadReadBudget = {
	maxBytes: number
	onReadBytes: (bytes: number) => void
}

/** Read inline or chunked JSON, with an optional byte limit before parsing the payload. */
export async function readPublishedPayloadJson<T = unknown>(
	kv: KVNamespace,
	key: string,
	{
		maxBytes,
		onReadBytes,
		cacheTtl,
		onChunked,
	}: {
		maxBytes?: number
		onReadBytes?: (bytes: number) => void
		cacheTtl?: number
		/** For the unbounded JSON read, report manifest sizes before opening any chunks. */
		onChunked?: (bytes: number, parts: number) => void
	} = {},
): Promise<T | null> {
	if (maxBytes !== undefined) {
		if (typeof kv.getWithMetadata !== 'function') {
			const inline = await (cacheTtl === undefined
				? kv.get(key, 'arrayBuffer')
				: kv.get(key, { type: 'arrayBuffer', cacheTtl }))
			if (!inline) return null
			if (inline.byteLength > maxBytes) {
				onReadBytes?.(maxBytes)
				throw new PublishedPayloadLimitError(
					'Published payload exceeds the read budget.',
				)
			}
			const stored = JSON.parse(new TextDecoder().decode(inline))
			const manifest = chunkManifest(stored)
			if (!manifest) {
				onReadBytes?.(inline.byteLength)
				return stored as T
			}
			if (manifest.byteLength > maxBytes)
				throw new PublishedPayloadLimitError(
					'Published payload exceeds the read budget.',
				)
			onReadBytes?.(manifest.byteLength)
			return (await new Response(
				await openChunks(kv, key, manifest, cacheTtl),
			).json()) as T
		}
		const stream = await readPublishedPayloadStream(kv, key, cacheTtl, maxBytes)
		if (!stream) return null
		const reader = stream.getReader()
		const decoder = new TextDecoder()
		const parts: Array<string> = []
		let bytes = 0
		try {
			for (;;) {
				const part = await reader.read()
				if (part.done) break
				bytes += part.value.byteLength
				if (bytes > maxBytes) {
					onReadBytes?.(maxBytes)
					await reader.cancel()
					throw new PublishedPayloadLimitError(
						'Published payload exceeds the read budget.',
					)
				}
				parts.push(decoder.decode(part.value, { stream: true }))
			}
			parts.push(decoder.decode())
			onReadBytes?.(bytes)
			return JSON.parse(parts.join('')) as T
		} finally {
			reader.releaseLock()
		}
	}
	const stored = await (cacheTtl === undefined
		? kv.get(key, 'json')
		: kv.get(key, { type: 'json', cacheTtl }))
	const manifest = chunkManifest(stored)
	if (manifest && onChunked) {
		try {
			onChunked(manifest.byteLength, chunkCount(manifest))
		} catch {
			// Snapshot delivery is independent of diagnostics.
		}
	}
	return manifest
		? ((await new Response(
				await openChunks(kv, key, manifest, cacheTtl),
			).json()) as T)
		: (stored as T | null)
}

export async function readPublishedPayloadText(kv: KVNamespace, key: string) {
	if (typeof kv.getWithMetadata !== 'function') return await kv.get(key, 'text')
	const { value, metadata } = await kv.getWithMetadata(key, 'text')
	const manifest = chunkManifest(metadata)
	return manifest
		? await new Response(await openChunks(kv, key, manifest)).text()
		: value
}

export async function readPublishedPayloadStream(
	kv: KVNamespace,
	key: string,
	cacheTtl?: number,
	maxBytes?: number,
) {
	if (typeof kv.getWithMetadata !== 'function')
		return await (cacheTtl === undefined
			? kv.get(key, 'stream')
			: kv.get(key, { type: 'stream', cacheTtl }))
	const { value, metadata } = await (cacheTtl === undefined
		? kv.getWithMetadata(key, 'stream')
		: kv.getWithMetadata(key, { type: 'stream', cacheTtl }))
	const manifest = chunkManifest(metadata)
	if (!manifest) return value
	await value?.cancel()
	if (maxBytes !== undefined && manifest.byteLength > maxBytes)
		throw new PublishedPayloadLimitError(
			'Published payload exceeds the read budget.',
		)
	return await openChunks(kv, key, manifest, cacheTtl)
}

export async function readPublishedPayloadBytes(kv: KVNamespace, key: string) {
	if (typeof kv.getWithMetadata !== 'function')
		return await kv.get(key, 'arrayBuffer')
	const { value, metadata } = await kv.getWithMetadata(key, 'arrayBuffer')
	const manifest = chunkManifest(metadata)
	return manifest
		? await new Response(await openChunks(kv, key, manifest)).arrayBuffer()
		: value
}

export async function deletePublishedPayload(kv: KVNamespace, key: string) {
	await kv.delete(key)
	if (typeof kv.list === 'function') {
		await deleteKvKeysByPrefix({
			kv,
			prefix: await publishedPayloadChunkPrefix(key),
		})
	}
}

async function readLiveChunkGenerationHash(
	kv: KVNamespace,
	key: string,
): Promise<string | null> {
	if (typeof kv.getWithMetadata === 'function') {
		const { value, metadata } = await kv.getWithMetadata(key, 'stream')
		await value?.cancel()
		return chunkManifest(metadata)?.hash ?? null
	}
	const stored = await kv.get(key, 'json')
	return chunkManifest(stored)?.hash ?? null
}

function orphanSeenMetadata(value: unknown): OrphanSeenMetadata | null {
	if (typeof value !== 'object' || value === null) return null
	const record = value as Record<string, unknown>
	if (
		record.publishedPayloadOrphanSeen !== 1 ||
		typeof record.chunkPrefix !== 'string' ||
		record.chunkPrefix.length === 0 ||
		typeof record.firstSeenAt !== 'number' ||
		!Number.isFinite(record.firstSeenAt)
	) {
		return null
	}
	return record as OrphanSeenMetadata
}

function orphanSeenRecord(value: unknown): { firstSeenAt: number } | null {
	if (typeof value !== 'object' || value === null) return null
	const record = value as Record<string, unknown>
	if (
		typeof record.firstSeenAt !== 'number' ||
		!Number.isFinite(record.firstSeenAt)
	) {
		return null
	}
	return { firstSeenAt: record.firstSeenAt }
}

/**
 * Reclaim chunk keys whose generation is no longer referenced by their logical
 * manifest key (failed pointer writes, concurrent write races, overwrites, or
 * incomplete deletes) once past the orphan grace window.
 *
 * Defer deletion until `graceMs` after the first unreferenced observation,
 * giving lazy readers time to finish reading a superseded generation.
 * When `persistCursor` is enabled, stores the KV list cursor so multi-page
 * sweeps resume across scheduled retention runs.
 */
export async function pruneOrphanedPublishedPayloadChunks(input: {
	kv: KVNamespace
	now?: Date
	cursor?: string
	persistCursor?: boolean
	limit?: number
	graceMs?: number
}): Promise<{
	deletedChunkKeys: number
	kvDeleteErrors: number
	cursor: string | undefined
	hasMore: boolean
}> {
	if (typeof input.kv.list !== 'function') {
		return {
			deletedChunkKeys: 0,
			kvDeleteErrors: 0,
			cursor: undefined,
			hasMore: false,
		}
	}
	const nowMs = (input.now ?? new Date()).getTime()
	const graceMs = input.graceMs ?? publishedPayloadOrphanChunkGraceMs
	const limit = input.limit ?? 200
	let kvDeleteErrors = 0

	let activeCursor = input.cursor
	let loadedPersistedCursor = false
	if (input.persistCursor && activeCursor === undefined) {
		try {
			const storedCursor = await input.kv.get(
				publishedPayloadOrphanChunkCursorKey,
			)
			if (typeof storedCursor === 'string' && storedCursor.length > 0) {
				activeCursor = storedCursor
				loadedPersistedCursor = true
			}
		} catch (error) {
			kvDeleteErrors += 1
			console.warn('published-payload-orphan-chunk-cursor-read-failed', {
				cursorKey: publishedPayloadOrphanChunkCursorKey,
				impact:
					'Starting orphan chunk scan from the beginning of KV for this batch; later keys will be reached on subsequent sweeps.',
				error,
			})
		}
	}

	let listed: KVNamespaceListResult<unknown, string>
	try {
		listed = await input.kv.list({
			cursor: activeCursor,
			limit,
		})
	} catch (error) {
		if (!loadedPersistedCursor) throw error
		kvDeleteErrors += 1
		console.warn('published-payload-orphan-chunk-cursor-reset', {
			cursorKey: publishedPayloadOrphanChunkCursorKey,
			impact:
				'Persisted KV list cursor was rejected; clearing it and restarting the orphan chunk sweep from the beginning.',
			error,
		})
		try {
			await input.kv.delete(publishedPayloadOrphanChunkCursorKey)
		} catch (deleteError) {
			kvDeleteErrors += 1
			console.warn('published-payload-orphan-chunk-cursor-delete-failed', {
				cursorKey: publishedPayloadOrphanChunkCursorKey,
				impact:
					'Stale orphan sweep cursor key remains stored until TTL expiry or a later sweep clears it.',
				error: deleteError,
			})
		}
		listed = await input.kv.list({ limit })
	}

	const liveHashByKey = new Map<string, string | null>()
	const keyHashByKey = new Map<string, string>()
	const orphanEligibleByGen = new Map<string, boolean>()
	let deletedChunkKeys = 0

	for (const entry of listed.keys) {
		const seenMeta = orphanSeenMetadata(entry.metadata)
		if (seenMeta) {
			if (nowMs - seenMeta.firstSeenAt < graceMs) continue
			try {
				const remaining = await input.kv.list({
					prefix: seenMeta.chunkPrefix,
					limit: 1,
				})
				if (remaining.list_complete && remaining.keys.length === 0) {
					await input.kv.delete(entry.name)
				}
			} catch (error) {
				kvDeleteErrors += 1
				console.warn('published-payload-orphan-seen-cleanup-failed', {
					seenKey: entry.name,
					chunkPrefix: seenMeta.chunkPrefix,
					impact:
						'Orphan retirement marker remains stored until a later retention sweep cleans it up.',
					error,
				})
			}
			continue
		}

		const meta = chunkMetadata(entry.metadata)
		if (!meta) continue
		if (nowMs - meta.writtenAt < graceMs) continue
		let liveHash = liveHashByKey.get(meta.key)
		if (liveHash === undefined) {
			try {
				liveHash = await readLiveChunkGenerationHash(input.kv, meta.key)
			} catch (error) {
				kvDeleteErrors += 1
				console.warn('published-payload-orphan-chunk-manifest-read-failed', {
					key: meta.key,
					chunkKey: entry.name,
					impact:
						'Skipped orphan check for this chunk generation; orphan chunks remain stored until a later retention sweep succeeds.',
					error,
				})
				continue
			}
			liveHashByKey.set(meta.key, liveHash)
		}
		if (liveHash === meta.hash) continue

		const genCacheKey = `${meta.key}\0${meta.hash}`
		let eligible = orphanEligibleByGen.get(genCacheKey)
		if (eligible === undefined) {
			let keyHash = keyHashByKey.get(meta.key)
			if (!keyHash) {
				keyHash = await sha256Hex(meta.key)
				keyHashByKey.set(meta.key, keyHash)
			}
			const seenKey = `${publishedPayloadOrphanSeenPrefix}${keyHash}:${meta.hash}`
			try {
				const existing = orphanSeenRecord(await input.kv.get(seenKey, 'json'))
				if (!existing) {
					const chunkPrefix = `${await publishedPayloadChunkPrefix(meta.key)}${meta.hash}:`
					await input.kv.put(seenKey, JSON.stringify({ firstSeenAt: nowMs }), {
						metadata: {
							publishedPayloadOrphanSeen: 1,
							chunkPrefix,
							firstSeenAt: nowMs,
						} satisfies OrphanSeenMetadata,
					})
					eligible = false
				} else {
					eligible = nowMs - existing.firstSeenAt >= graceMs
				}
			} catch (error) {
				kvDeleteErrors += 1
				console.warn('published-payload-orphan-chunk-retirement-mark-failed', {
					key: meta.key,
					chunkKey: entry.name,
					impact:
						'Could not read or record orphan retirement time; skipping deletion for this generation until a later retention sweep succeeds.',
					error,
				})
				eligible = false
			}
			orphanEligibleByGen.set(genCacheKey, eligible)
		}
		if (!eligible) continue

		try {
			await input.kv.delete(entry.name)
			deletedChunkKeys += 1
		} catch (error) {
			kvDeleteErrors += 1
			console.warn('published-payload-orphan-chunk-delete-failed', {
				key: meta.key,
				chunkKey: entry.name,
				impact:
					'Orphan chunk key remains stored until a later retention sweep succeeds.',
				error,
			})
		}
	}

	const nextCursor = listed.list_complete ? undefined : listed.cursor
	const hasMore = !listed.list_complete && Boolean(nextCursor)

	if (input.persistCursor) {
		if (hasMore && nextCursor) {
			try {
				await input.kv.put(publishedPayloadOrphanChunkCursorKey, nextCursor, {
					expirationTtl: publishedPayloadOrphanCursorTtlSeconds,
				})
			} catch (error) {
				kvDeleteErrors += 1
				console.warn('published-payload-orphan-chunk-cursor-write-failed', {
					cursorKey: publishedPayloadOrphanChunkCursorKey,
					impact:
						'Could not save orphan sweep cursor; the next retention run may rescan earlier KV pages.',
					error,
				})
			}
		} else if (loadedPersistedCursor || activeCursor !== undefined) {
			try {
				await input.kv.delete(publishedPayloadOrphanChunkCursorKey)
			} catch (error) {
				kvDeleteErrors += 1
				console.warn('published-payload-orphan-chunk-cursor-delete-failed', {
					cursorKey: publishedPayloadOrphanChunkCursorKey,
					impact:
						'Completed orphan sweep cursor key remains stored until TTL expiry or a later sweep clears it.',
					error,
				})
			}
		}
	}

	return {
		deletedChunkKeys,
		kvDeleteErrors,
		cursor: nextCursor,
		hasMore,
	}
}
