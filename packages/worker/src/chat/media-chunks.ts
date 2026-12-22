import { base64ToBytes, bytesToBase64 } from '@kody-internal/shared/base64.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	chatChunkBytes,
	chatUploadInput,
	type ChatUploadInput,
} from '#universal/chat-protocol.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { ChatMediaMeter } from './media-meter.ts'

export function parseChunk(
	roomId: string,
	input: Omit<ChatUploadInput, 'room_id'>,
) {
	const result = chatUploadInput.safeParse({ room_id: roomId, ...input })
	if (!result.success || result.data.room_id !== roomId) {
		throw new McpCallerError(
			'Invalid attachment ID, name, media type, offset or chunk size.',
		)
	}
	const { name, content, final, offset } = result.data
	if (name === '.' || name === '..' || /[/\\\p{Cc}]/u.test(name)) {
		throw new McpCallerError(
			'Use a file name without paths or control characters.',
		)
	}
	let bytes: Uint8Array<ArrayBuffer>
	try {
		bytes = base64ToBytes(content)
	} catch (cause) {
		throw new McpCallerError('Invalid base64 attachment content.', { cause })
	}
	if (bytes.length > chatChunkBytes || bytesToBase64(bytes) !== content) {
		throw new McpCallerError(
			'Use standard base64 encoding for at most 192 KiB per chunk.',
		)
	}
	if (!bytes.length && !final)
		throw new McpCallerError('Only the final chunk can be empty.')
	if (offset + bytes.length > 1024 ** 3)
		throw new McpCallerError('An attachment can be at most 1 GiB.')
	return { ...result.data, bytes }
}

type Part = { start: number; bytes: number }

// Padding keeps export key order identical to the (id, start) SQLite index.
export function chunkKey(prefix: string, id: string, start: number) {
	return prefix + id + '/' + String(start).padStart(10, '0')
}

export function exportPosition(prefix: string, after: string | null) {
	if (after === null) return { id: '', start: 0 }
	const [id, start] = after.slice(prefix.length).split('/')
	if (
		!id ||
		!chatUploadInput.shape.upload_id.safeParse(id).success ||
		!start ||
		!/^\d{10}$/.test(start) ||
		after !== chunkKey(prefix, id, Number(start))
	) {
		throw new McpCallerError(
			'Use the most recent export cursor from this room.',
		)
	}
	return { id, start: Number(start) }
}

export async function readChunks(input: {
	sql: SqlStorage
	bucket: R2Bucket
	prefix: string
	id: string
	offset: number
	end: number
	meter: ChatMediaMeter
}) {
	const { id, offset, end } = input
	// Seek to the part containing offset. Bound fan-out even if a client
	// uploaded thousands of tiny parts. nextOffset resumes any short read.
	const parts = input.sql
		.exec<Part>(
			`SELECT start, bytes FROM chat_media_chunks WHERE id = ?
		AND start >= (SELECT MAX(start) FROM chat_media_chunks WHERE id = ? AND start <= ?)
		AND start < ? ORDER BY start LIMIT 6`,
			id,
			id,
			offset,
			end,
		)
		.toArray()
	const output = new Uint8Array(end - offset)
	let read = 0
	let gets = 0
	const results = await Promise.allSettled(
		parts.map(async (part) => {
			const start = Math.max(offset, part.start)
			const length = Math.min(end, part.start + part.bytes) - start
			const key = chunkKey(input.prefix, id, part.start)
			const body = await withDeadline(
				{ label: 'chat.attachment_get', timeoutMs: outboundTimeoutMs.r2 },
				async () => {
					const object = await input.bucket.get(key, {
						range: { offset: start - part.start, length },
					})
					if (!object)
						throw new Error('A published chat attachment chunk is missing.')
					gets++
					return new Uint8Array(await object.arrayBuffer())
				},
			)
			if (body.length !== length)
				throw new Error('Incomplete chat attachment chunk.')
			output.set(body, start - offset)
			read += length
		}),
	)
	await input.meter.recordReads(gets)
	for (const result of results) {
		if (result.status === 'rejected') throw result.reason
	}
	const last = parts.at(-1)
	if (!last || read !== Math.min(end, last.start + last.bytes) - offset) {
		throw new Error('Incomplete chat attachment index.')
	}
	return output.subarray(0, read)
}
