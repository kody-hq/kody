import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	chatChunkBytes,
	type ChatUploadInput,
} from '#universal/chat-protocol.ts'
import type { ChatAttachment } from '#universal/kody-chat.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	chunkKey,
	exportPosition,
	parseChunk,
	readChunks,
} from './media-chunks.ts'
import { ChatMediaMeter } from './media-meter.ts'

const uploadLifetimeMs = 24 * 60 * 60 * 1000
const deleteBatchSize = 1000
// Bound the number of R2 objects independently of the file size.
const maxChunks = 8192

type Upload = ChatAttachment & {
	actor: string
	complete: number
	parts: number
	// A null expiry means published. Zero means cleanup has started.
	expires: number | null
}

type Chunk = { digest: string; final: number; stored: number }

function attachment({ id, name, mediaType, bytes }: Upload): ChatAttachment {
	return { id, name, mediaType, bytes }
}

/** The room serializes upload, purge and sweep. Message transactions and
 * downloads may run while any of these operations awaits another service. */
export class ChatMediaStore {
	private readonly bucket: R2Bucket
	private readonly sql: SqlStorage
	private readonly prefix: string
	private readonly roomId: string
	private readonly meter: ChatMediaMeter

	constructor(
		env: Env,
		storage: DurableObjectStorage,
		ownerId: OwnerId,
		roomId: string,
	) {
		this.bucket = env.FILE_BLOBS
		this.sql = storage.sql
		this.roomId = roomId
		this.prefix = `chat:v1/${ownerId}/${roomId}/`
		this.meter = new ChatMediaMeter(env, storage, ownerId, this.prefix)
		this.sql.exec(`CREATE TABLE IF NOT EXISTS chat_media (
			id TEXT PRIMARY KEY,
			actor TEXT NOT NULL,
			name TEXT NOT NULL,
			mediaType TEXT NOT NULL,
			bytes INTEGER NOT NULL DEFAULT 0,
			parts INTEGER NOT NULL DEFAULT 0,
			complete INTEGER NOT NULL DEFAULT 0,
			expires INTEGER
		)`)
		this.sql.exec(
			'CREATE INDEX IF NOT EXISTS chat_media_expiry ON chat_media(expires, id)',
		)
		this.sql.exec(`CREATE TABLE IF NOT EXISTS chat_media_chunks (
			id TEXT NOT NULL,
			start INTEGER NOT NULL,
			bytes INTEGER NOT NULL,
			digest TEXT NOT NULL,
			final INTEGER NOT NULL,
			stored INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (id, start)
		)`)
	}

	private find(id: string) {
		return this.sql
			.exec<Upload>('SELECT * FROM chat_media WHERE id = ?', id)
			.toArray()[0]
	}

	async upload(actorId: string, input: Omit<ChatUploadInput, 'room_id'>) {
		const {
			upload_id: id,
			name,
			media_type: mediaType,
			offset,
			bytes,
			final,
		} = parseChunk(this.roomId, input)
		const file = this.find(id)
		if (
			!actorId ||
			(file &&
				(file.actor !== actorId ||
					file.name !== name ||
					file.mediaType !== mediaType))
		) {
			throw new McpCallerError(
				'This upload ID is in use. Start another upload with a new ID.',
			)
		}
		if (file && file.expires !== null && file.expires <= Date.now()) {
			throw new McpCallerError(
				'This upload expired. Start another upload with a new ID.',
			)
		}
		const part = this.sql
			.exec<Chunk>(
				'SELECT digest, final, stored FROM chat_media_chunks WHERE id = ? AND start = ?',
				id,
				offset,
			)
			.toArray()[0]
		const digest = await sha256Hex(bytes)
		const result = { id, nextOffset: offset + bytes.length, complete: final }
		if (part) {
			if (digest !== part.digest || part.final !== Number(final)) {
				throw new McpCallerError(
					'Retry with the original content and final flag for this offset.',
				)
			}
			if (file && (offset < file.bytes || file.complete)) return result
		}
		if (file?.complete || offset !== (file?.bytes ?? 0)) {
			throw new McpCallerError(
				'Use the next offset of an unfinished attachment upload.',
			)
		}
		if (bytes.length && (file?.parts ?? 0) >= maxChunks)
			throw new McpCallerError(
				'Too many attachment chunks. Restart with larger chunks.',
			)

		// Commit the intent and reservation before R2. An interrupted PUT
		// can only be retried with the same bytes and remains discoverable by sweep.
		if (!part?.stored) {
			await this.meter.reserve(part ? 0 : bytes.length, () => {
				if (!file) {
					this.sql.exec(
						'INSERT INTO chat_media (id, actor, name, mediaType, expires) VALUES (?, ?, ?, ?, ?)',
						id,
						actorId,
						name,
						mediaType,
						Date.now() + uploadLifetimeMs,
					)
				}
				if (!part) {
					this.sql.exec(
						'INSERT INTO chat_media_chunks (id, start, bytes, digest, final) VALUES (?, ?, ?, ?, ?)',
						id,
						offset,
						bytes.length,
						digest,
						Number(final),
					)
				}
			})
			if (bytes.length) {
				await withDeadline(
					{ label: 'chat.attachment_put', timeoutMs: outboundTimeoutMs.r2 },
					() =>
						this.bucket.put(chunkKey(this.prefix, id, offset), bytes, {
							sha256: digest,
							// If the prior reply was lost, the immutable part is already present.
							...(part ? { onlyIf: { etagDoesNotMatch: '*' } } : {}),
						}),
				)
			}
			await this.meter.recordChange(
				{ stored: bytes.length, reserved: 0 },
				() => {
					this.sql.exec(
						'UPDATE chat_media_chunks SET stored = 1 WHERE id = ? AND start = ?',
						id,
						offset,
					)
				},
			)
		} else {
			await this.meter.sync()
		}
		// No await between making the final chunk claimable and returning.
		this.sql.exec(
			'UPDATE chat_media SET bytes = ?, parts = parts + ?, complete = ?, expires = ? WHERE id = ?',
			result.nextOffset,
			Number(bytes.length > 0),
			Number(final),
			Date.now() + uploadLifetimeMs,
			id,
		)
		return result
	}

	/** Called inside the message's transactionSync so publication rolls back with it. */
	claim(actorId: string, ids: Array<string>): Array<ChatAttachment> {
		if (new Set(ids).size !== ids.length)
			throw new McpCallerError('Each attachment can be included only once.')
		const now = Date.now()
		const files = ids.map((id) => {
			const file = this.find(id)
			if (
				file?.actor !== actorId ||
				!file.complete ||
				file.expires === null ||
				file.expires <= now
			) {
				throw new McpCallerError(
					'Choose a completed, unpublished attachment you uploaded to this room.',
				)
			}
			return attachment(file)
		})
		for (const id of ids)
			this.sql.exec('UPDATE chat_media SET expires = NULL WHERE id = ?', id)
		return files
	}

	info(id: string): ChatAttachment | null {
		const file = this.find(id)
		return file?.expires === null ? attachment(file) : null
	}

	async download(id: string, offset: number, length: number) {
		const file = this.info(id)
		if (!file) throw new McpCallerError('Attachment not found in this room.')
		if (
			!Number.isSafeInteger(offset) ||
			offset < 0 ||
			offset > file.bytes ||
			!Number.isSafeInteger(length) ||
			length <= 0 ||
			length > chatChunkBytes
		) {
			throw new McpCallerError(
				'Choose a valid byte offset and a length of 1 to 196608 bytes.',
			)
		}
		const bytes =
			offset === file.bytes
				? new Uint8Array()
				: await readChunks({
						sql: this.sql,
						bucket: this.bucket,
						prefix: this.prefix,
						id,
						offset,
						end: Math.min(offset + length, file.bytes),
						meter: this.meter,
					})
		const next = offset + bytes.length
		return {
			name: file.name,
			mediaType: file.mediaType,
			bytes: file.bytes,
			content: bytesToBase64(bytes),
			nextOffset: next < file.bytes ? next : null,
		}
	}

	exportMediaPage(
		after: string | null,
		limit: number,
	): { keys: Array<string>; next: string | null } {
		if (!Number.isSafeInteger(limit) || limit < 1) {
			throw new McpCallerError('Invalid chat attachment export page.')
		}
		const { id, start } = exportPosition(this.prefix, after)
		const pageSize = Math.min(limit, 1000)
		const rows = this.sql
			.exec<{ id: string; start: number }>(
				`SELECT c.id, c.start FROM chat_media_chunks c JOIN chat_media m ON m.id = c.id
			WHERE (c.id, c.start) > (?, ?) AND m.expires IS NULL AND c.bytes > 0
			ORDER BY c.id, c.start LIMIT ?`,
				id,
				start,
				pageSize + 1,
			)
			.toArray()
		const keys = rows
			.slice(0, pageSize)
			.map((row) => chunkKey(this.prefix, row.id, row.start))
		return { keys, next: rows.length > pageSize ? keys.at(-1)! : null }
	}

	countExportMedia(): number {
		return this.sql
			.exec<{ n: number }>(
				'SELECT COALESCE(SUM(parts), 0) AS n FROM chat_media WHERE expires IS NULL',
			)
			.one().n
	}

	/** Mark rows ineligible for claim before the first await. R2 deletion
	 * precedes quota release, and a failed batch is safe to delete again. */
	private async removeBatch() {
		const parts = this.sql
			.exec<{
				rowid: number
				id: string
				start: number
				bytes: number
				stored: number
			}>(
				`SELECT c.rowid, c.id, c.start, c.bytes, c.stored
			FROM chat_media m JOIN chat_media_chunks c ON m.id = c.id
			WHERE m.expires = 0 LIMIT ?`,
				deleteBatchSize,
			)
			.toArray()
		if (!parts.length) return false
		const keys = parts
			.filter((p) => p.bytes)
			.map((p) => chunkKey(this.prefix, p.id, p.start))
		if (keys.length) {
			await withDeadline(
				{ label: 'chat.attachment_delete', timeoutMs: outboundTimeoutMs.r2 },
				() => this.bucket.delete(keys),
			)
		}
		await this.meter.recordChange(
			{
				reserved: -parts.reduce((sum, p) => sum + p.bytes, 0),
				stored: -parts.reduce((sum, p) => sum + p.bytes * p.stored, 0),
			},
			() => {
				this.sql.exec(
					'DELETE FROM chat_media_chunks WHERE rowid IN (SELECT value FROM json_each(?))',
					JSON.stringify(parts.map((p) => p.rowid)),
				)
				this.sql.exec(
					`DELETE FROM chat_media WHERE id IN (SELECT value FROM json_each(?))
				AND NOT EXISTS (SELECT 1 FROM chat_media_chunks c WHERE c.id = chat_media.id)`,
					JSON.stringify([...new Set(parts.map((p) => p.id))]),
				)
			},
		)
		return parts.length === deleteBatchSize
	}

	async purge(): Promise<void> {
		this.sql.exec('UPDATE chat_media SET expires = 0')
		await this.meter.sync()
		// Every successful batch removes up to 1,000 rows from the room.
		while (await this.removeBatch()) {
			// Continue until the last partial batch.
		}
	}

	async sweep(): Promise<number | null> {
		this.sql.exec(
			'UPDATE chat_media SET expires = 0 WHERE expires > 0 AND expires <= ?',
			Date.now(),
		)
		await this.meter.sync()
		await this.removeBatch()
		const next = this.sql
			.exec<{ expires: number }>(
				'SELECT expires FROM chat_media WHERE expires IS NOT NULL ORDER BY expires LIMIT 1',
			)
			.toArray()[0]
		return next ? Math.max(Date.now() + 1000, next.expires) : null
	}
}
