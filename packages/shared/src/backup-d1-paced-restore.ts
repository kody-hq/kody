import { base64ToBytes } from './base64.ts'
import {
	hashPacedD1RowLine,
	pacedD1ArtifactKey,
	parsePacedD1DataLine,
	type PacedD1EncodedCell,
} from './backup-d1-paced-encode.ts'
import {
	pacedD1BackupMaxSqlStatementBytes,
	pacedD1BackupRestoreTextChunkChars,
	type PacedD1NightManifest,
	type PacedD1TableManifest,
} from './backup-d1-paced.ts'
import { quoteSqlIdentifier, quoteSqlString } from './sql-literals.ts'
import { sha256Hex } from './sha256.ts'

export type PacedD1RestoredRow = {
	h: string
	row: string
}

export type PacedD1RestoreTableState = Map<number | string, PacedD1RestoredRow>

export type PacedD1RestoreChainState = {
	tables: Map<string, PacedD1RestoreTableState>
	schema: Map<string, PacedD1TableManifest>
	lastManifest: PacedD1NightManifest | null
}

export type PacedD1NightArtifacts = {
	manifest: PacedD1NightManifest
	manifestRaw: string
	dataByTable: Record<string, string>
}

export type PacedD1RestoreSqlStats = {
	statements: number
	splitRows: number
	maxStmtBytes: number
}

export function pacedD1SqlLiteral(value: PacedD1EncodedCell): string {
	if (value === null) return 'NULL'
	if (typeof value === 'boolean') return value ? '1' : '0'
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new Error('paced restore refuses non-finite number')
		}
		return String(value)
	}
	if (typeof value === 'object' && value !== null && '$b' in value) {
		const bytes = base64ToBytes(value.$b)
		let hex = ''
		for (const byte of bytes) {
			hex += byte.toString(16).padStart(2, '0')
		}
		return `X'${hex}'`
	}
	return quoteSqlString(String(value))
}

function utf8Bytes(value: string): number {
	return new TextEncoder().encode(value).byteLength
}

function isBlobCell(
	value: PacedD1EncodedCell,
): value is { readonly $b: string } {
	return typeof value === 'object' && value !== null && '$b' in value
}

/** Slice without splitting a UTF-16 surrogate pair across chunks. */
export function sliceUtf16Safe(
	text: string,
	start: number,
	maxChars: number,
): { chunk: string; next: number } {
	if (maxChars <= 0) return { chunk: '', next: start }
	let end = Math.min(text.length, start + maxChars)
	if (end > start && end < text.length) {
		const code = text.charCodeAt(end - 1)
		if (code >= 0xd800 && code <= 0xdbff) {
			end = end === start + 1 ? end + 1 : end - 1
		}
	}
	return { chunk: text.slice(start, end), next: end }
}

function hexFromBytes(bytes: Uint8Array): string {
	let hex = ''
	for (const byte of bytes) {
		hex += byte.toString(16).padStart(2, '0')
	}
	return hex
}

export function createEmptyPacedD1RestoreState(): PacedD1RestoreChainState {
	return {
		tables: new Map(),
		schema: new Map(),
		lastManifest: null,
	}
}

/**
 * Apply a sealed night onto an in-memory row map. When `prevManifestRaw` is
 * passed, the chain link (`prevManifestSha256`) is checked against it.
 */
/**
 * Apply one table's TSV body onto restore state. When `retainRowBodies` is
 * false (drill path), only rowid→hash is kept so large tables do not retain
 * full payloads in memory after each line is parsed.
 */
export async function applyPacedD1TableDataTextToState(input: {
	state: PacedD1RestoreChainState
	table: string
	tableManifest: PacedD1TableManifest
	data: string
	verify?: boolean
	/** Default true. Drill sets false to bound memory to hashes only. */
	retainRowBodies?: boolean
}): Promise<void> {
	const verify = input.verify ?? true
	const retainRowBodies = input.retainRowBodies ?? true
	const { state, table, tableManifest, data } = input

	if (verify) {
		const dataSha = await sha256Hex(data)
		if (dataSha !== tableManifest.dataSha256) {
			throw new Error(
				`CORRUPT artifact ${table}: sha256 mismatch, refusing to restore`,
			)
		}
	}
	if (tableManifest.mode === 'full' || !state.tables.has(table)) {
		state.tables.set(table, new Map())
	}
	const rows = state.tables.get(table)!
	const primaryKey =
		tableManifest.keyKind === 'primary' ? tableManifest.pk : undefined
	const lines = data.length === 0 ? [] : data.replace(/\n$/, '').split('\n')
	for (const rawLine of lines) {
		if (rawLine.length === 0) continue
		const parsed = parsePacedD1DataLine(rawLine)
		const key = pacedD1ArtifactKey(parsed.k, primaryKey)
		if (parsed.kind === 'D') {
			rows.delete(key)
			continue
		}
		if (verify && parsed.h !== '-') {
			const expected = await hashPacedD1RowLine(parsed.row)
			if (expected !== parsed.h) {
				throw new Error(`CORRUPT row in ${table}`)
			}
		}
		rows.set(key, {
			h: parsed.h,
			row: retainRowBodies ? parsed.row : '',
		})
	}
	state.schema.set(table, tableManifest)
}

export function pacedD1RestoreTableChecksum(
	rows: PacedD1RestoreTableState,
): string {
	let sum = 0n
	for (const { h } of rows.values()) {
		sum = (sum + BigInt(`0x${h.slice(0, 16)}`)) & 0xffffffffffffffffn
	}
	return sum.toString(16).padStart(16, '0')
}

export async function applyPacedD1NightToState(input: {
	state: PacedD1RestoreChainState
	night: PacedD1NightArtifacts
	prevManifestRaw?: string | null
	verify?: boolean
	retainRowBodies?: boolean
}): Promise<void> {
	const verify = input.verify ?? true
	const { state, night } = input

	if (verify) {
		const expectedPrev =
			input.prevManifestRaw === undefined
				? night.manifest.prevManifestSha256
				: input.prevManifestRaw === null
					? null
					: await sha256Hex(input.prevManifestRaw)
		if (
			input.prevManifestRaw !== undefined &&
			night.manifest.prevManifestSha256 !== expectedPrev
		) {
			throw new Error('CHAIN BROKEN: prevManifestSha256 mismatch')
		}
	}

	for (const [table, tableManifest] of Object.entries(night.manifest.tables)) {
		const data = night.dataByTable[table]
		if (data === undefined) {
			throw new Error(`paced restore missing data artifact for ${table}`)
		}
		await applyPacedD1TableDataTextToState({
			state,
			table,
			tableManifest,
			data,
			verify,
			retainRowBodies: input.retainRowBodies,
		})
	}

	for (const table of state.tables.keys()) {
		if (!(table in night.manifest.tables)) {
			state.tables.delete(table)
			state.schema.delete(table)
		}
	}

	if (verify) {
		for (const [table, tableManifest] of Object.entries(
			night.manifest.tables,
		)) {
			const rows = state.tables.get(table) ?? new Map()
			const checksum = pacedD1RestoreTableChecksum(rows)
			if (
				rows.size !== tableManifest.count ||
				checksum !== tableManifest.checksum
			) {
				throw new Error(
					`VERIFY FAILED on ${table}: count ${rows.size} vs ${tableManifest.count}, checksum ${checksum} vs ${tableManifest.checksum}`,
				)
			}
		}
	}

	state.lastManifest = night.manifest
}

function insertSqlFromLiterals(
	table: string,
	cols: Array<string>,
	lits: Array<string>,
	primary?: boolean,
): string {
	const names = cols.map((col, index) =>
		!primary && index === 0 && col === '__rowid'
			? 'rowid'
			: quoteSqlIdentifier(col),
	)
	return `INSERT OR REPLACE INTO ${quoteSqlIdentifier(table)} (${names.join(', ')}) VALUES (${lits.join(', ')});`
}

function buildInsertSql(
	table: string,
	cols: Array<string>,
	vals: Array<PacedD1EncodedCell>,
	primary?: boolean,
): string {
	return insertSqlFromLiterals(
		table,
		cols,
		vals.map((value) => pacedD1SqlLiteral(value)),
		primary,
	)
}

/** Unconstrained table where oversized values are assembled before insert. */
export const pacedD1RestoreScratchTable = '_kody_restore_scratch'

export function emitUpsertStatements(input: {
	table: string
	cols: Array<string>
	vals: Array<PacedD1EncodedCell>
	primary?: boolean
	push: (statement: string) => void
	stats: PacedD1RestoreSqlStats
}): void {
	const sql = buildInsertSql(input.table, input.cols, input.vals, input.primary)
	if (utf8Bytes(sql) <= pacedD1BackupMaxSqlStatementBytes) {
		input.push(sql)
		return
	}

	input.stats.splitRows++
	const pending: Array<number> = []
	const reduced = [...input.vals]
	const ranked = [...input.vals.keys()]
		.slice(input.primary ? 0 : 1)
		.sort(
			(a, b) =>
				utf8Bytes(pacedD1SqlLiteral(input.vals[b]!)) -
				utf8Bytes(pacedD1SqlLiteral(input.vals[a]!)),
		)
	for (const index of ranked) {
		if (
			utf8Bytes(
				buildInsertSql(input.table, input.cols, reduced, input.primary),
			) <=
			pacedD1BackupMaxSqlStatementBytes - 2000
		) {
			break
		}
		const value = input.vals[index]
		if (value === undefined) continue
		if (typeof value === 'string') {
			pending.push(index)
			reduced[index] = ''
			continue
		}
		if (isBlobCell(value)) {
			pending.push(index)
			reduced[index] = { $b: '' }
		}
	}
	// Oversized values are assembled in a scratch row first, so the real
	// row is inserted once with its complete values: CHECK constraints never
	// see a partial value, and BLOB cells keep BLOB storage class.
	const scratch = quoteSqlIdentifier(pacedD1RestoreScratchTable)
	input.push(
		`CREATE TABLE IF NOT EXISTS ${scratch} (slot INTEGER PRIMARY KEY, v);`,
	)
	const lits = input.vals.map((value) => pacedD1SqlLiteral(value))
	for (const index of pending) {
		const value = input.vals[index]!
		input.push(
			`INSERT OR REPLACE INTO ${scratch} (slot, v) VALUES (${index}, '');`,
		)
		const slot = `(SELECT v FROM ${scratch} WHERE slot = ${index})`
		if (typeof value === 'string') {
			let pos = 0
			while (pos < value.length) {
				const { chunk, next } = sliceUtf16Safe(
					value,
					pos,
					pacedD1BackupRestoreTextChunkChars,
				)
				if (chunk.length === 0) break
				pos = next
				input.push(
					`UPDATE ${scratch} SET v = v || ${quoteSqlString(chunk)} WHERE slot = ${index};`,
				)
			}
			lits[index] = slot
			continue
		}
		if (isBlobCell(value)) {
			const bytes = base64ToBytes(value.$b)
			// Hex doubles size; keep each X'...' update under the statement budget.
			const maxHexChars = Math.min(
				pacedD1BackupRestoreTextChunkChars,
				Math.floor((pacedD1BackupMaxSqlStatementBytes - 200) / 2) * 2,
			)
			let offset = 0
			while (offset < bytes.byteLength) {
				const slice = bytes.subarray(
					offset,
					offset + Math.floor(maxHexChars / 2),
				)
				offset += slice.byteLength
				input.push(
					`UPDATE ${scratch} SET v = v || X'${hexFromBytes(slice)}' WHERE slot = ${index};`,
				)
			}
			lits[index] = `CAST(${slot} AS BLOB)`
		}
	}
	input.push(
		insertSqlFromLiterals(input.table, input.cols, lits, input.primary),
	)
	input.push(`DELETE FROM ${scratch};`)
}

/**
 * Emit one consolidated, D1-import-sized SQL stream from a merged restore state.
 */
export function buildPacedD1RestoreSql(state: PacedD1RestoreChainState): {
	sql: string
	stats: PacedD1RestoreSqlStats
} {
	const statements: Array<string> = ['PRAGMA foreign_keys=OFF;']
	const stats: PacedD1RestoreSqlStats = {
		statements: 0,
		splitRows: 0,
		maxStmtBytes: 0,
	}
	const push = (statement: string) => {
		const bytes = utf8Bytes(statement)
		if (bytes > pacedD1BackupMaxSqlStatementBytes) {
			throw new Error(`statement too long: ${bytes}`)
		}
		stats.statements++
		stats.maxStmtBytes = Math.max(stats.maxStmtBytes, bytes)
		statements.push(statement)
	}

	const schema = state.lastManifest
	if (!schema) {
		return { sql: `${statements.join('\n')}\n`, stats }
	}

	for (const [table, tableManifest] of Object.entries(schema.tables)) {
		push(`${tableManifest.sql};`)
		const rows = state.tables.get(table) ?? new Map()
		const keys = [...rows.keys()]
		if (tableManifest.keyKind !== 'primary')
			keys.sort((a, b) => Number(a) - Number(b))
		for (const key of keys) {
			const entry = rows.get(key)!
			const vals = JSON.parse(entry.row) as Array<PacedD1EncodedCell>
			emitUpsertStatements({
				table,
				cols: tableManifest.cols,
				vals,
				primary: tableManifest.keyKind === 'primary',
				push,
				stats,
			})
		}
	}

	if (schema.sqliteSequence.length > 0) {
		push('DELETE FROM sqlite_sequence;')
		for (const row of schema.sqliteSequence) {
			push(
				`INSERT INTO sqlite_sequence(name, seq) VALUES (${quoteSqlString(row.name)}, ${row.seq});`,
			)
		}
	}
	for (const extra of [...schema.extras].sort((a, b) => {
		if (a.type === 'index' && b.type !== 'index') return -1
		if (a.type !== 'index' && b.type === 'index') return 1
		return a.name.localeCompare(b.name)
	})) {
		push(`${extra.sql};`)
	}

	return { sql: `${statements.join('\n')}\n`, stats }
}
