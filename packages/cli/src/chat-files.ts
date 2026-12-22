import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, open, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import timers from 'node:timers/promises'
import { chatRetrySeconds } from './chat-retry.js'
import { inferFileContentType } from './content-type.js'
import {
	callOpenApiOperation,
	type OpenApiClientInput,
} from './open-api-client.js'

const chunkBytes = 192 * 1024
const maxFileBytes = 1024 ** 3

// Retrying an offset reuses the original upload UUID, content and final flag.
// The room can acknowledge a prior commit if only its response was lost.
async function transferChunk(
	input: OpenApiClientInput & {
		operationId: 'chatUpload' | 'chatDownload'
		params: Record<string, unknown>
	},
) {
	for (let failures = 0; ; failures++) {
		input.signal?.throwIfAborted()
		try {
			return await callOpenApiOperation(input)
		} catch (error) {
			const seconds = chatRetrySeconds(error, failures)
			if (failures >= 2 || seconds === null || seconds > 15) throw error
			await timers.setTimeout(seconds * 1000, undefined, {
				signal: input.signal,
			})
		}
	}
}

type Uploaded = { id: string; nextOffset: number; complete: boolean }

export async function uploadChatFile(
	client: OpenApiClientInput,
	input: { roomId: string; path: string; mediaType?: string },
) {
	const file = await open(input.path, constants.O_RDONLY | constants.O_NONBLOCK)
	try {
		const stat = await file.stat()
		if (!stat.isFile()) throw new Error('Choose a regular file to upload.')
		const { size } = stat
		if (size > maxFileBytes)
			throw new Error('An attachment can be at most 1 GiB.')
		const name = basename(input.path)
		const mediaType =
			input.mediaType ?? inferFileContentType(name).split(';')[0]!
		const uploadId = randomUUID()
		const buffer = Buffer.allocUnsafe(chunkBytes)
		let offset = 0
		let id: string | undefined
		for (;;) {
			client.signal?.throwIfAborted()
			const length = Math.min(chunkBytes, size - offset)
			let filled = 0
			while (filled < length) {
				const { bytesRead } = await file.read(
					buffer,
					filled,
					length - filled,
					null,
				)
				if (!bytesRead)
					throw new Error('The file changed during upload. Try again.')
				filled += bytesRead
			}
			const final = offset + filled === size
			const result = (await transferChunk({
				...client,
				operationId: 'chatUpload',
				params: {
					room_id: input.roomId,
					upload_id: uploadId,
					name,
					media_type: mediaType,
					offset,
					content: buffer.subarray(0, filled).toString('base64'),
					final,
				},
			})) as Uploaded
			if (
				typeof result?.id !== 'string' ||
				!result.id ||
				(id && id !== result.id) ||
				result.nextOffset !== offset + filled ||
				result.complete !== final
			) {
				throw new Error('Kody did not acknowledge the expected upload chunk.')
			}
			if (final)
				return {
					id: result.id,
					nextOffset: size,
					complete: true,
					name,
					mediaType,
					bytes: size,
				}
			id = result.id
			offset = result.nextOffset
		}
	} finally {
		await file.close()
	}
}

type DownloadChunk = {
	name: string
	mediaType: string
	bytes: number
	content: string
	nextOffset: number | null
}

function decodeChunk(chunk: DownloadChunk, offset: number) {
	if (
		typeof chunk?.name !== 'string' ||
		typeof chunk.mediaType !== 'string' ||
		!Number.isSafeInteger(chunk.bytes) ||
		chunk.bytes < 0 ||
		chunk.bytes > maxFileBytes ||
		typeof chunk.content !== 'string' ||
		chunk.content.length > (chunkBytes / 3) * 4
	)
		throw new Error('Kody returned invalid attachment metadata or content.')
	const bytes = Buffer.from(chunk.content, 'base64')
	const end = offset + bytes.length
	if (
		bytes.toString('base64') !== chunk.content ||
		(!bytes.length && chunk.bytes !== 0) ||
		end > chunk.bytes ||
		chunk.nextOffset !== (end === chunk.bytes ? null : end)
	)
		throw new Error('Kody returned a corrupt or incomplete attachment chunk.')
	return bytes
}

export async function downloadChatFile(
	client: OpenApiClientInput,
	input: { roomId: string; attachmentId: string; out: string },
) {
	const { out } = input
	if (
		await lstat(out).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== 'ENOENT') throw error
			return null
		})
	)
		throw new Error('The --out path already exists. Choose a new file.')
	// Only the caller chooses the destination. Link a complete private file
	// into place, atomically refusing even a symlink created during transfer.
	const temporary = join(dirname(out), `.kody-chat-${randomUUID()}.tmp`)
	const file = await open(temporary, 'wx', 0o600)
	try {
		let offset = 0
		let metadata:
			| Pick<DownloadChunk, 'name' | 'mediaType' | 'bytes'>
			| undefined
		try {
			for (;;) {
				client.signal?.throwIfAborted()
				const chunk = (await transferChunk({
					...client,
					operationId: 'chatDownload',
					params: {
						room_id: input.roomId,
						attachment_id: input.attachmentId,
						offset,
						length: chunkBytes,
					},
				})) as DownloadChunk
				const data = decodeChunk(chunk, offset)
				const { name, mediaType, bytes } = chunk
				metadata ??= { name, mediaType, bytes }
				if (
					name !== metadata.name ||
					mediaType !== metadata.mediaType ||
					bytes !== metadata.bytes
				) {
					throw new Error('Attachment metadata changed during download.')
				}
				await file.writeFile(data)
				if (chunk.nextOffset === null) break
				offset = chunk.nextOffset
			}
		} finally {
			await file.close()
		}
		client.signal?.throwIfAborted()
		await link(temporary, out)
		return { ...metadata, out }
	} finally {
		await unlink(temporary)
	}
}
