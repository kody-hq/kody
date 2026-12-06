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

async function chunkPrefix(key: string) {
	const scope = key.split(':', 4).join(':')
	return `${scope}:chunk:${await sha256Hex(key)}:`
}

function chunkCount(manifest: ChunkManifest) {
	return Math.ceil(manifest.byteLength / kvChunkMaxBytes)
}

export async function putPublishedPayload(
	kv: KVNamespace,
	key: string,
	value: string,
	options?: { omitIfOversized: true },
) {
	if (value.length <= kvValueMaxBytes / 3) {
		await kv.put(key, value)
		return
	}
	const bytes = new TextEncoder().encode(value)
	if (bytes.byteLength <= kvValueMaxBytes) {
		await kv.put(key, value)
		return
	}
	if (options?.omitIfOversized) {
		await kv.delete(key)
		return
	}
	const hash = await sha256Hex(bytes)
	const prefix = await chunkPrefix(key)
	// Each pointer names an immutable generation. Readers with a cached pointer
	// can still read its chunks until the logical payload is deleted.
	const manifest: ChunkManifest = {
		publishedPayloadChunks: 1,
		hash,
		byteLength: bytes.byteLength,
	}
	await putKvChunks({
		kv,
		bytes,
		chunkKey: (index) => `${prefix}${hash}:${index}`,
	})
	await kv.put(key, JSON.stringify(manifest), { metadata: manifest })
}

async function openChunks(
	kv: KVNamespace,
	key: string,
	manifest: ChunkManifest,
) {
	const prefix = await chunkPrefix(key)
	const count = chunkCount(manifest)
	let index = 0
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			const chunk = await kv.get(
				`${prefix}${manifest.hash}:${index}`,
				'arrayBuffer',
			)
			const expected = Math.min(
				kvChunkMaxBytes,
				manifest.byteLength - index * kvChunkMaxBytes,
			)
			if (!chunk || chunk.byteLength !== expected) {
				controller.error(
					new Error('Published payload chunk is missing or incomplete.'),
				)
				return
			}
			controller.enqueue(new Uint8Array(chunk))
			index += 1
			if (index === count) controller.close()
		},
	})
}

export async function readPublishedPayloadJson<T = unknown>(
	kv: KVNamespace,
	key: string,
): Promise<T | null> {
	const stored = await kv.get(key, 'json')
	const manifest = chunkManifest(stored)
	return manifest
		? ((await new Response(await openChunks(kv, key, manifest)).json()) as T)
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

export async function readPublishedPayloadStream(kv: KVNamespace, key: string) {
	if (typeof kv.getWithMetadata !== 'function')
		return await kv.get(key, 'stream')
	const { value, metadata } = await kv.getWithMetadata(key, 'stream')
	const manifest = chunkManifest(metadata)
	return manifest ? await openChunks(kv, key, manifest) : value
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
		await deleteKvKeysByPrefix({ kv, prefix: await chunkPrefix(key) })
	}
}
