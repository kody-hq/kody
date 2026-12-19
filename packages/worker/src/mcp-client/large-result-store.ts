import {
	mcpResultMaxStoredBytes,
	mcpResultRetentionMs,
	mcpResultSliceMaxChars,
	type McpResultReadInput,
	type McpResultScope,
	type McpResultSlice,
	type McpResultStore,
} from './large-result.ts'

const chunkChars = 16_384
const retainedBytesLimit = 128 * 1024 * 1024

/** Private, ephemeral data in the same owner-scoped hub as the connection. */
export class McpLargeResultStore implements McpResultStore {
	private readonly storage: DurableObjectStorage

	constructor(storage: DurableObjectStorage) {
		this.storage = storage
		storage.sql.exec(`CREATE TABLE IF NOT EXISTS kody_mcp_results (
			handle TEXT PRIMARY KEY, server_id TEXT NOT NULL, package_id TEXT,
			bytes INTEGER NOT NULL, chars INTEGER NOT NULL, expires_at INTEGER NOT NULL
		)`)
		storage.sql.exec(`CREATE TABLE IF NOT EXISTS kody_mcp_result_chunks (
			handle TEXT NOT NULL, chunk INTEGER NOT NULL, text TEXT NOT NULL,
			PRIMARY KEY (handle, chunk)
		)`)
	}

	private cleanup() {
		this.storage.sql.exec(
			'DELETE FROM kody_mcp_results WHERE expires_at <= ?',
			Date.now(),
		)
		this.storage.sql.exec(
			'DELETE FROM kody_mcp_result_chunks WHERE handle NOT IN (SELECT handle FROM kody_mcp_results)',
		)
	}

	save(
		input: McpResultScope & {
			pieces: () => Iterable<string>
			bytes: number
			chars: number
		},
	) {
		if (input.bytes > mcpResultMaxStoredBytes)
			throw new Error('MCP result exceeds retention limit.')
		const handle = crypto.randomUUID()
		const expiresAt = Date.now() + mcpResultRetentionMs
		this.storage.transactionSync(() => {
			this.cleanup()
			const retained = this.storage.sql
				.exec<{ handle: string; bytes: number }>(
					'SELECT handle, bytes FROM kody_mcp_results ORDER BY expires_at DESC, rowid DESC',
				)
				.toArray()
			let bytes = input.bytes
			let count = 1
			for (const row of retained) {
				bytes += row.bytes
				count++
				if (bytes > retainedBytesLimit || count > 4) {
					this.storage.sql.exec(
						'DELETE FROM kody_mcp_result_chunks WHERE handle = ?',
						row.handle,
					)
					this.storage.sql.exec(
						'DELETE FROM kody_mcp_results WHERE handle = ?',
						row.handle,
					)
				}
			}
			this.storage.sql.exec(
				'INSERT INTO kody_mcp_results (handle, server_id, package_id, bytes, chars, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
				handle,
				input.serverId,
				input.packageId,
				input.bytes,
				input.chars,
				expiresAt,
			)
			// Stream fixed-size chunks; never join the whole result. JSON-encode
			// each chunk so a surrogate pair split at a boundary survives TEXT.
			let chunk = 0
			let written = 0
			let buffer = ''
			const flush = () => {
				this.storage.sql.exec(
					'INSERT INTO kody_mcp_result_chunks (handle, chunk, text) VALUES (?, ?, ?)',
					handle,
					chunk++,
					JSON.stringify(buffer),
				)
				written += buffer.length
				buffer = ''
			}
			for (const piece of input.pieces()) {
				let position = 0
				while (position < piece.length) {
					const take = chunkChars - buffer.length
					buffer += piece.slice(position, position + take)
					position += take
					if (buffer.length === chunkChars) flush()
				}
			}
			if (buffer.length > 0) flush()
			// Rolls back the transaction if the value changed while streaming.
			if (written !== input.chars) {
				throw new Error('MCP result changed while it was being saved.')
			}
		})
		return { handle, expiresAt }
	}

	read(input: McpResultReadInput): McpResultSlice {
		if (
			!Number.isSafeInteger(input.offset) ||
			input.offset < 0 ||
			!Number.isSafeInteger(input.length) ||
			input.length < 1 ||
			input.length > mcpResultSliceMaxChars
		) {
			throw new Error(
				`Use a nonnegative integer offset and length from 1 to ${mcpResultSliceMaxChars} (UTF-16 code units).`,
			)
		}
		this.cleanup()
		const row = this.storage.sql
			.exec<{ bytes: number; chars: number; expires_at: number }>(
				'SELECT bytes, chars, expires_at FROM kody_mcp_results WHERE handle = ? AND server_id = ? AND package_id IS ?',
				input.handle,
				input.serverId,
				input.packageId,
			)
			.toArray()[0]
		if (!row)
			throw new Error(
				'MCP result handle is unavailable, expired, or belongs to another server/package. Fetch narrower records instead; do not replay a mutating tool.',
			)
		if (input.offset > row.chars)
			throw new Error(`Offset exceeds the saved result length (${row.chars}).`)
		const end = Math.min(row.chars, input.offset + input.length)
		const chunks = this.storage.sql
			.exec<{ text: string }>(
				'SELECT text FROM kody_mcp_result_chunks WHERE handle = ? AND chunk >= ? AND chunk <= ? ORDER BY chunk',
				input.handle,
				Math.floor(input.offset / chunkChars),
				Math.floor(Math.max(input.offset, end - 1) / chunkChars),
			)
			.toArray()
		return {
			text: chunks
				.map((chunk) => JSON.parse(chunk.text) as string)
				.join('')
				.slice(
					input.offset % chunkChars,
					(input.offset % chunkChars) + end - input.offset,
				),
			offset: input.offset,
			nextOffset: end < row.chars ? end : null,
			totalChars: row.chars,
			bytes: row.bytes,
			expiresAt: row.expires_at,
		}
	}

	removeServer(serverId: string) {
		this.storage.transactionSync(() => {
			this.storage.sql.exec(
				'DELETE FROM kody_mcp_result_chunks WHERE handle IN (SELECT handle FROM kody_mcp_results WHERE server_id = ?)',
				serverId,
			)
			this.storage.sql.exec(
				'DELETE FROM kody_mcp_results WHERE server_id = ?',
				serverId,
			)
		})
	}
}
