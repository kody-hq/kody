/**
 * Short-lived KV staging for values larger than one KV value. Publish trees
 * are capped at the 32 MiB retained snapshot ceiling, and their JSON encoding
 * can be larger still, past the 25 MiB KV value limit. Every staged value is
 * written as byte chunks under a small manifest at `key`, so a value of any
 * size round-trips and readers never need a second format.
 */

import { kvChunkMaxBytes, putKvChunks } from '#worker/chunked-kv.ts'

export const stagingChunkMaxBytes = kvChunkMaxBytes

type StagedValueManifest = {
	version: 2
	chunkCount: number
	byteLength: number
}

function stagingChunkKey(key: string, index: number) {
	return `${key}:chunk:${index}`
}

function isStagedValueManifest(value: unknown): value is StagedValueManifest {
	if (typeof value !== 'object' || value === null) return false
	const manifest = value as Partial<StagedValueManifest>
	return (
		manifest.version === 2 &&
		typeof manifest.chunkCount === 'number' &&
		typeof manifest.byteLength === 'number'
	)
}

async function putChunks(input: {
	kv: KVNamespace
	key: string
	bytes: Uint8Array
	expirationTtl: number
}) {
	const chunkCount = Math.max(
		1,
		Math.ceil(input.bytes.byteLength / stagingChunkMaxBytes),
	)
	const previousManifest = await input.kv.get<unknown>(input.key, 'json')
	await putKvChunks({
		kv: input.kv,
		bytes: input.bytes,
		chunkKey: (index) => stagingChunkKey(input.key, index),
		options: { expirationTtl: input.expirationTtl },
	})
	if (isStagedValueManifest(previousManifest)) {
		for (
			let index = chunkCount;
			index < previousManifest.chunkCount;
			index += 1
		) {
			await input.kv.delete(stagingChunkKey(input.key, index))
		}
	}
	const manifest: StagedValueManifest = {
		version: 2,
		chunkCount,
		byteLength: input.bytes.byteLength,
	}
	await input.kv.put(input.key, JSON.stringify(manifest), {
		expirationTtl: input.expirationTtl,
	})
}

async function getChunks(input: { kv: KVNamespace; key: string }) {
	const manifest = await input.kv.get<unknown>(input.key, 'json')
	if (!isStagedValueManifest(manifest)) return null
	const bytes = new Uint8Array(manifest.byteLength)
	let offset = 0
	for (let index = 0; index < manifest.chunkCount; index += 1) {
		const chunk = await input.kv.get(
			stagingChunkKey(input.key, index),
			'arrayBuffer',
		)
		if (!chunk || offset + chunk.byteLength > bytes.byteLength) return null
		bytes.set(new Uint8Array(chunk), offset)
		offset += chunk.byteLength
	}
	return offset === manifest.byteLength ? bytes : null
}

/** Stage `value` as JSON at `key`, chunked under the KV value limit. */
export async function putStagedJson(input: {
	kv: KVNamespace
	key: string
	value: unknown
	expirationTtl: number
}) {
	await putChunks({
		kv: input.kv,
		key: input.key,
		bytes: new TextEncoder().encode(JSON.stringify(input.value)),
		expirationTtl: input.expirationTtl,
	})
}

/** The value staged at `key`, or null when it expired or is incomplete. */
export async function getStagedJson<T>(input: {
	kv: KVNamespace
	key: string
}): Promise<T | null> {
	const bytes = await getChunks(input)
	return bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as T) : null
}

/** Rewrite the value staged at `key` with a fresh TTL; no-op when gone. */
export async function touchStagedValue(input: {
	kv: KVNamespace
	key: string
	expirationTtl: number
}) {
	const bytes = await getChunks(input)
	if (!bytes) return
	await putChunks({ ...input, bytes })
}

/** Delete the manifest and every chunk staged at `key`. */
export async function deleteStagedValue(input: {
	kv: KVNamespace
	key: string
}) {
	const manifest = await input.kv.get<unknown>(input.key, 'json')
	await input.kv.delete(input.key)
	const chunkCount = isStagedValueManifest(manifest) ? manifest.chunkCount : 0
	for (let index = 0; index < chunkCount; index += 1) {
		await input.kv.delete(stagingChunkKey(input.key, index))
	}
}
