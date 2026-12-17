import { createHash } from 'node:crypto'
import { vi } from 'vitest'
import {
	DrBackupPreconditionFailedError,
	type DrBackupS3Client,
	type DrBackupS3StreamingClient,
	type DrBackupS3PutOptions,
} from '#worker/dr/backup-s3.ts'

export const encode = (text: string) => new TextEncoder().encode(text)

/**
 * Fakes `Date.now` and burns 50s of tick budget after any put matching
 * `exhaustAfter`, so a run defers remaining work to the next tick.
 */
export function useBudgetClock(
	client: DrBackupS3Client,
	exhaustAfter: (key: string, body: string | Uint8Array) => boolean,
	putDurationMs = 50_000,
) {
	const clock = { nowMs: 1_000_000 }
	const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => clock.nowMs)
	const originalPut = client.put.bind(client)
	client.put = async (key, body, options) => {
		const result = await originalPut(key, body, options)
		if (exhaustAfter(key, body)) clock.nowMs += putDurationMs
		return result
	}
	return {
		clock,
		originalPut,
		[Symbol.dispose]: () => dateNow.mockRestore(),
	}
}

export function observeStreamWrites(client: DrBackupS3StreamingClient) {
	const writes = { largestChunk: 0 }
	const putStream = client.putStream.bind(client)
	client.putStream = (key, body, length, sha256, options) =>
		putStream(
			key,
			() =>
				body().pipeThrough(
					new TransformStream({
						transform(chunk, out) {
							writes.largestChunk = Math.max(
								writes.largestChunk,
								chunk.byteLength,
							)
							out.enqueue(chunk)
						},
					}),
				),
			length,
			sha256,
			options,
		)
	return writes
}

// Node has no crypto.DigestStream.
export class NodeDigestStream extends WritableStream<Uint8Array> {
	readonly digest: Promise<ArrayBuffer>

	constructor() {
		const hash = createHash('sha256')
		const done = Promise.withResolvers<ArrayBuffer>()
		super({
			write: (chunk) => void hash.update(chunk),
			close: () => done.resolve(new Uint8Array(hash.digest()).buffer),
		})
		this.digest = done.promise
	}
}

function etagFor(bytes: Uint8Array) {
	let hash = 0
	for (const value of bytes) hash = (hash * 31 + value) >>> 0
	return `"${hash.toString(16)}"`
}

export function createMemoryS3() {
	const objects = new Map<string, { bytes: Uint8Array; etag: string }>()
	const client: DrBackupS3StreamingClient = {
		async head(key) {
			const entry = objects.get(key)
			return entry
				? { exists: true, status: 200, etag: entry.etag }
				: { exists: false, status: 404, etag: null }
		},
		async getText(key) {
			const entry = objects.get(key)
			if (!entry) return null
			return {
				text: new TextDecoder().decode(entry.bytes),
				etag: entry.etag,
			}
		},
		async getBytes(key) {
			return objects.get(key)?.bytes ?? null
		},
		async getStream(key) {
			const bytes = objects.get(key)?.bytes
			return bytes ? new Blob([new Uint8Array(bytes)]).stream() : null
		},
		async putStream(key, body, length, sha256, options) {
			const bytes = new Uint8Array(await new Response(body()).arrayBuffer())
			if (bytes.byteLength !== length) {
				throw new Error(`Streamed length mismatch for ${key}`)
			}
			if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
				throw new Error(`Streamed SHA-256 mismatch for ${key}`)
			}
			await client.put(key, bytes, options)
		},
		async put(key, body, options: DrBackupS3PutOptions = {}) {
			const existing = objects.get(key)
			if (options.ifNoneMatch === '*' && existing) {
				throw new DrBackupPreconditionFailedError(key)
			}
			if (options.ifMatch) {
				if (!existing || existing.etag !== options.ifMatch) {
					throw new DrBackupPreconditionFailedError(key)
				}
			}
			const bytes = typeof body === 'string' ? encode(body) : body
			const etag = etagFor(bytes)
			objects.set(key, { bytes, etag })
			return { etag }
		},
	}
	const readText = async (key: string) => (await client.getText(key))!.text
	const readNdjson = async <Row = Record<string, unknown>>(key: string) =>
		(await readText(key))
			.trim()
			.split('\n')
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Row)
	return { client, objects, readText, readNdjson }
}
