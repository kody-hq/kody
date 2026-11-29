import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	addPacedD1Checksum,
	comparePacedD1Key,
	encodePacedD1Cell,
	formatPacedD1DeleteLine,
	formatPacedD1IndexLine,
	formatPacedD1UpsertLine,
	hashPacedD1RowLine,
	parsePacedD1IndexLine,
	pacedD1RowLine,
	sha256HexOfText,
	type PacedD1EncodedCell,
	type PacedD1IndexEntry,
} from './backup-d1-paced-encode.ts'
import {
	adaptPacedPageSize,
	pacedBackupGapMs,
	pacedD1BackupDefaultDutyCycle,
	pacedD1BackupDefaultMaxPage,
	pacedD1BackupDefaultMaxPageBytes,
	pacedD1BackupDefaultMinGapMs,
	pacedD1BackupDefaultMinPage,
	pacedD1BackupDefaultTargetPageMs,
	pacedD1BackupSchemaVersion,
	pacedD1BackupSkipTables,
	pacedD1ForcesFullBase,
	pacedD1RetentionTierForDay,
	type PacedD1NightManifest,
	type PacedD1NightStats,
	type PacedD1SchemaExtra,
	type PacedD1TableManifest,
	type PacedD1TableMode,
} from './backup-d1-paced.ts'
import { legacy } from './effect/legacy.ts'
import { quoteSqlIdentifier } from './sql-literals.ts'

export type PacedD1QueryMeta = {
	duration?: number
	rows_read?: number
}

export type PacedD1QueryResult = {
	results: Array<Record<string, unknown>>
	meta?: PacedD1QueryMeta
}

export type PacedD1Prepared = {
	bind: (...params: Array<unknown>) => {
		all: () => Promise<PacedD1QueryResult>
		first: <T = Record<string, unknown>>() => Promise<T | null>
	}
}

/** Minimal D1 surface the paced walker needs (binding or test double). */
export type PacedD1Database = {
	prepare: (sql: string) => PacedD1Prepared
}

export type PacedD1DiscoveredTable = {
	name: string
	sql: string
	cols: Array<string>
	declaredPk: Array<string>
	/** Always `['rowid']` — sidesteps nullable / composite declared PKs. */
	pk: Array<'rowid'>
	schemaHash: string
}

export type PacedD1SchemaSnapshot = {
	tables: Array<PacedD1DiscoveredTable>
	extras: Array<PacedD1SchemaExtra>
	schemaHash: string
	sqliteSequence: Array<{ name: string; seq: number }>
}

export type PacedD1IndexReader = {
	peek: () => Effect.Effect<PacedD1IndexEntry | null, unknown>
	take: () => PacedD1IndexEntry
}

export type PacedD1TableArtifactWriter = {
	appendData: (line: string) => void | Effect.Effect<void, unknown>
	appendIndex: (line: string) => void | Effect.Effect<void, unknown>
	finalize: () => Effect.Effect<
		{ dataSha256: string; indexSha256: string },
		unknown
	>
}

export type PacedD1WalkPageCursor = {
	table: string
	ms: number
	rows: number
	page: number
	lastRowid: number | null
	pageSize: number
	count: number
	checksum: string
	upserts: number
	deletes: number
	/** `before-finalize` runs after trailing deletes so the host can flush. */
	phase: 'page' | 'before-finalize'
}
export type PacedD1WalkerOptions = {
	minPage?: number
	maxPage?: number
	targetMs?: number
	maxBytes?: number
	dutyCycle?: number
	minGapMs?: number
	/** Soft wall budget for one tick; returns when exceeded between pages. */
	budgetMs?: number
	/**
	 * Soft emitted-byte budget for one tick (upsert/delete line UTF-8 bytes).
	 * Returns between pages once exceeded so peak heap stays bounded with
	 * part flushes.
	 */
	budgetBytes?: number
	sleep?: (ms: number) => Promise<void>
	now?: () => number
	onPage?: (info: PacedD1WalkPageCursor) => void | Promise<void>
	/** Checked between pages; when true, return a resumable partial result. */
	shouldStop?: () => boolean
}
export type PacedD1PrevTable = {
	schemaHash: string
	openIndex: () => PacedD1IndexReader | Promise<PacedD1IndexReader>
}

export type PacedD1TableWalkInput = {
	db: PacedD1Database
	table: PacedD1DiscoveredTable
	mode: PacedD1TableMode
	prev: PacedD1PrevTable | null
	writer: PacedD1TableArtifactWriter
	/** Resume after this rowid (exclusive). */
	startAfterRowid?: number | null
	initialPageSize?: number
	partial?: {
		count: number
		checksum: string
		upserts: number
		deletes: number
	}
	opts?: PacedD1WalkerOptions
}

export type PacedD1TableWalkResult =
	| {
			done: true
			manifest: PacedD1TableManifest
			queries: number
			rowsRead: number
			d1RowsRead: number
			bytesOut: number
			queryMs: Array<number>
	  }
	| {
			done: false
			lastRowid: number
			pageSize: number
			count: number
			checksum: string
			upserts: number
			deletes: number
			queries: number
			rowsRead: number
			d1RowsRead: number
			bytesOut: number
			queryMs: Array<number>
	  }

const writerStep = (step: void | Effect.Effect<void, unknown>) =>
	Effect.isEffect(step) ? step : Effect.void

export const hashPacedD1Text = Effect.fn('backup-d1-paced.hashPacedD1Text')(
	function* (value: string) {
		return yield* sha256HexOfText(value)
	},
)

export const discoverPacedD1Schema = Effect.fn(
	'backup-d1-paced.discoverPacedD1Schema',
)(function* (
	db: PacedD1Database,
): Effect.fn.Return<PacedD1SchemaSnapshot, unknown> {
	const master = yield* legacy('backup-d1-paced.sqliteMaster', () =>
		db
			.prepare(
				`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name`,
			)
			.bind()
			.all(),
	)
	const tables: Array<PacedD1DiscoveredTable> = []
	for (const row of master.results) {
		if (row.type !== 'table') continue
		const name = String(row.name)
		if (pacedD1BackupSkipTables.has(name)) continue
		const info = yield* legacy('backup-d1-paced.tableInfo', () =>
			db
				.prepare(`SELECT name, pk FROM pragma_table_info(?) ORDER BY cid`)
				.bind(name)
				.all(),
		)
		const cols = info.results.map((col) => String(col.name))
		const declaredPk = info.results
			.filter((col) => Number(col.pk) > 0)
			.sort((a, b) => Number(a.pk) - Number(b.pk))
			.map((col) => String(col.name))
		const sql = String(row.sql)
		tables.push({
			name,
			sql,
			cols,
			declaredPk,
			pk: ['rowid'],
			schemaHash: yield* hashPacedD1Text(sql),
		})
	}
	const extras: Array<PacedD1SchemaExtra> = []
	for (const row of master.results) {
		if (row.type !== 'index' && row.type !== 'trigger') continue
		const table = String(row.tbl_name)
		if (pacedD1BackupSkipTables.has(table)) continue
		extras.push({
			type: row.type,
			name: String(row.name),
			table,
			sql: String(row.sql),
		})
	}
	const seq = yield* legacy('backup-d1-paced.sqliteSequence', () =>
		db
			.prepare(`SELECT name, seq FROM sqlite_sequence ORDER BY name`)
			.bind()
			.all(),
	).pipe(
		Effect.catch(() =>
			Effect.succeed({ results: [] as Array<Record<string, unknown>> }),
		),
	)
	const sqliteSequence = seq.results.map((row) => ({
		name: String(row.name),
		seq: Number(row.seq),
	}))
	const schemaHash = yield* hashPacedD1Text(
		JSON.stringify(
			master.results
				.filter((row) => !pacedD1BackupSkipTables.has(String(row.tbl_name)))
				.map((row) => row.sql),
		),
	)
	return { tables, extras, schemaHash, sqliteSequence }
})

export function resolvePacedD1TableMode(input: {
	day: string
	tableSchemaHash: string
	prevSchemaHash: string | null | undefined
	forceFullBase: boolean
}): PacedD1TableMode {
	if (input.forceFullBase || pacedD1ForcesFullBase(input.day)) return 'full'
	if (!input.prevSchemaHash || input.prevSchemaHash !== input.tableSchemaHash) {
		return 'full'
	}
	return 'delta'
}

export function createMemoryPacedD1IndexReader(
	tsv: string,
): PacedD1IndexReader {
	const lines = tsv.length === 0 ? [] : tsv.replace(/\n$/, '').split('\n')
	let i = 0
	let cur: PacedD1IndexEntry | null = null
	let done = lines.length === 0
	return {
		peek: () =>
			Effect.sync(() => {
				if (cur || done) return cur
				const line = lines[i++]
				if (line === undefined) {
					done = true
					return null
				}
				cur = parsePacedD1IndexLine(line)
				return cur
			}),
		take() {
			const value = cur
			if (!value) throw new Error('paced D1 index reader take() without peek')
			cur = null
			return value
		},
	}
}

export function createMemoryPacedD1TableWriter(): PacedD1TableArtifactWriter & {
	data: string
	index: string
} {
	const state = { data: '', index: '' }
	return {
		get data() {
			return state.data
		},
		get index() {
			return state.index
		},
		appendData(line: string) {
			state.data += line
		},
		appendIndex(line: string) {
			state.index += line
		},
		finalize: Effect.fnUntraced(function* () {
			return {
				dataSha256: yield* sha256HexOfText(state.data),
				indexSha256: yield* sha256HexOfText(state.index),
			}
		}),
	}
}

/**
 * Walk one table in keyset/rowid pages. Honors `budgetMs` between pages so a
 * crashed or budget-exhausted tick can resume from `lastRowid`.
 */
export const walkPacedD1Table = Effect.fn('backup-d1-paced.walkPacedD1Table')(
	function* (
		input: PacedD1TableWalkInput,
	): Effect.fn.Return<PacedD1TableWalkResult, unknown> {
		const opts = input.opts ?? {}
		const targetMs = opts.targetMs ?? pacedD1BackupDefaultTargetPageMs
		const minPage = opts.minPage ?? pacedD1BackupDefaultMinPage
		const maxPage = opts.maxPage ?? pacedD1BackupDefaultMaxPage
		const maxBytes = opts.maxBytes ?? pacedD1BackupDefaultMaxPageBytes
		const dutyCycle = opts.dutyCycle ?? pacedD1BackupDefaultDutyCycle
		const minGapMs = opts.minGapMs ?? pacedD1BackupDefaultMinGapMs
		const injectedSleep = opts.sleep
		const sleep = (ms: number) =>
			injectedSleep
				? legacy('backup-d1-paced.sleep', () => injectedSleep(ms))
				: Effect.sleep(Duration.millis(ms))
		const injectedNow = opts.now
		const now = injectedNow ? Effect.sync(injectedNow) : Clock.currentTimeMillis
		const started = yield* now
		const onPage = (info: PacedD1WalkPageCursor) => {
			const handler = opts.onPage
			if (!handler) return Effect.void
			return legacy('backup-d1-paced.onPage', () =>
				Promise.resolve(handler(info)),
			)
		}

		const prev = input.prev
		const idx =
			input.mode === 'delta' && prev
				? yield* legacy('backup-d1-paced.openIndex', () =>
						Promise.resolve(prev.openIndex()),
					)
				: createMemoryPacedD1IndexReader('')

		let count = input.partial?.count ?? 0
		let checksum = input.partial?.checksum ?? '0000000000000000'
		let upserts = input.partial?.upserts ?? 0
		let deletes = input.partial?.deletes ?? 0
		let lastRowid = input.startAfterRowid ?? null
		let page = input.initialPageSize ?? minPage
		let queries = 0
		let rowsRead = 0
		let d1RowsRead = 0
		let bytesOut = 0
		const queryMs: Array<number> = []

		// Delta resume reopens the previous index at or before the resume cursor
		// (the host seeks to the persisted part). Keys at or below the cursor were
		// already merge-joined (matched or deleted) in the earlier partial; skip
		// them without emitting another D line.
		if (input.mode === 'delta' && lastRowid !== null) {
			while (true) {
				const prevEntry = yield* idx.peek()
				if (!prevEntry) break
				const prevRowid = Number(prevEntry.k[0])
				if (!(prevRowid <= lastRowid)) break
				idx.take()
			}
		}

		const selCols = ['__rowid', ...input.table.cols]
		const colList = [
			`rowid AS __rowid`,
			...input.table.cols.map((col) => quoteSqlIdentifier(col)),
		].join(', ')

		const emitDelete = Effect.fnUntraced(function* (
			k: Array<PacedD1EncodedCell>,
		) {
			yield* writerStep(input.writer.appendData(formatPacedD1DeleteLine(k)))
			deletes++
		})

		const partialResult = (): Extract<
			PacedD1TableWalkResult,
			{ done: false }
		> => ({
			done: false,
			lastRowid: lastRowid!,
			pageSize: page,
			count,
			checksum,
			upserts,
			deletes,
			queries,
			rowsRead,
			d1RowsRead,
			bytesOut,
			queryMs,
		})

		while (true) {
			if (
				lastRowid !== null &&
				((opts.budgetMs !== undefined &&
					(yield* now) - started >= opts.budgetMs) ||
					(opts.budgetBytes !== undefined && bytesOut >= opts.budgetBytes) ||
					opts.shouldStop?.() === true)
			) {
				return partialResult()
			}

			const sql =
				lastRowid === null
					? `SELECT ${colList} FROM ${quoteSqlIdentifier(input.table.name)} ORDER BY rowid LIMIT ?`
					: `SELECT ${colList} FROM ${quoteSqlIdentifier(input.table.name)} WHERE rowid > ? ORDER BY rowid LIMIT ?`
			const bound =
				lastRowid === null
					? input.db.prepare(sql).bind(page)
					: input.db.prepare(sql).bind(lastRowid, page)
			const res = yield* legacy('backup-d1-paced.page', () => bound.all())
			queries++
			const durationMs = res.meta?.duration ?? 0
			d1RowsRead += res.meta?.rows_read ?? 0
			queryMs.push(durationMs)
			const rows = res.results
			rowsRead += rows.length
			let pageBytes = 0

			for (const obj of rows) {
				const vals = selCols.map((col) => encodePacedD1Cell(obj[col]))
				const k: Array<PacedD1EncodedCell> = [vals[0]!]
				const line = pacedD1RowLine(vals)
				pageBytes += line.length
				const h = yield* hashPacedD1RowLine(line)
				count++
				checksum = addPacedD1Checksum(checksum, h)
				yield* writerStep(
					input.writer.appendIndex(formatPacedD1IndexLine({ h, k })),
				)

				let changed = true
				while (true) {
					const prevEntry = yield* idx.peek()
					if (!prevEntry) break
					const cmp = comparePacedD1Key(prevEntry.k, k)
					if (cmp < 0) {
						yield* emitDelete(idx.take().k)
						continue
					}
					if (cmp === 0) {
						changed = idx.take().h !== h
					}
					break
				}
				if (input.mode === 'full' || changed) {
					yield* writerStep(
						input.writer.appendData(
							formatPacedD1UpsertLine({ h, k, row: line }),
						),
					)
					upserts++
					bytesOut += line.length
				}
				lastRowid = Number(vals[0])
			}

			yield* onPage({
				table: input.table.name,
				ms: durationMs,
				rows: rows.length,
				page,
				lastRowid,
				pageSize: page,
				count,
				checksum,
				upserts,
				deletes,
				phase: 'page',
			})

			if (
				lastRowid !== null &&
				((opts.budgetMs !== undefined &&
					(yield* now) - started >= opts.budgetMs) ||
					(opts.budgetBytes !== undefined && bytesOut >= opts.budgetBytes) ||
					opts.shouldStop?.() === true)
			) {
				return partialResult()
			}

			if (rows.length < page) {
				while (yield* idx.peek()) {
					yield* emitDelete(idx.take().k)
				}
				// Allow the host to flush the last part before finalize hashes the
				// (hopefully empty/small) residual buffer.
				yield* onPage({
					table: input.table.name,
					ms: durationMs,
					rows: rows.length,
					page,
					lastRowid,
					pageSize: page,
					count,
					checksum,
					upserts,
					deletes,
					phase: 'before-finalize',
				})
				const hashes = yield* input.writer.finalize()
				return {
					done: true,
					manifest: {
						mode: input.mode,
						schemaHash: input.table.schemaHash,
						sql: input.table.sql,
						cols: selCols,
						pk: ['rowid'],
						declaredPk: input.table.declaredPk,
						count,
						checksum,
						upserts,
						deletes,
						dataSha256: hashes.dataSha256,
						indexSha256: hashes.indexSha256,
					},
					queries,
					rowsRead,
					d1RowsRead,
					bytesOut,
					queryMs,
				}
			}

			page = adaptPacedPageSize({
				page,
				durationMs,
				pageBytes,
				targetMs,
				minPage,
				maxPage,
				maxBytes,
			})
			yield* sleep(pacedBackupGapMs({ durationMs, dutyCycle, minGapMs }))
		}
	},
)

export function summarizePacedQueryMs(
	queryMs: Array<number>,
	wallMs: number,
	counters: {
		queries: number
		rowsRead: number
		d1RowsRead: number
		bytesOut: number
	},
): PacedD1NightStats {
	const sorted = [...queryMs].sort((a, b) => a - b)
	const at = (p: number) =>
		sorted.length === 0
			? 0
			: sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!
	const sum = sorted.reduce((acc, ms) => acc + ms, 0)
	return {
		wallMs,
		queries: counters.queries,
		rowsRead: counters.rowsRead,
		d1RowsRead: counters.d1RowsRead,
		bytesOut: counters.bytesOut,
		queryMs: {
			p50: at(0.5),
			p95: at(0.95),
			p99: at(0.99),
			max: sorted.length === 0 ? 0 : sorted[sorted.length - 1]!,
			sum,
		},
		dbTimeShare: wallMs > 0 ? sum / wallMs : 0,
	}
}

export const buildPacedD1NightManifest = Effect.fn(
	'backup-d1-paced.buildPacedD1NightManifest',
)(function* (input: {
	databaseName: string
	databaseId: string
	day: string
	startedAt: string
	finishedAt: string
	prevDay: string | null
	prevManifestSha256: string | null
	schema: PacedD1SchemaSnapshot
	schemaStableDuringWalk: boolean
	timeTravelBookmark: string | null
	tables: Record<string, PacedD1TableManifest>
	stats: PacedD1NightStats
	shadow: boolean
}): Effect.fn.Return<
	{ manifest: PacedD1NightManifest; sha256: string },
	unknown
> {
	const manifest: PacedD1NightManifest = {
		schemaVersion: pacedD1BackupSchemaVersion,
		databaseName: input.databaseName,
		databaseId: input.databaseId,
		day: input.day,
		retentionTier: pacedD1RetentionTierForDay(input.day),
		startedAt: input.startedAt,
		finishedAt: input.finishedAt,
		prevDay: input.prevDay,
		prevManifestSha256: input.prevManifestSha256,
		schemaHash: input.schema.schemaHash,
		schemaStableDuringWalk: input.schemaStableDuringWalk,
		timeTravelBookmark: input.timeTravelBookmark,
		extras: input.schema.extras,
		sqliteSequence: input.schema.sqliteSequence,
		tables: input.tables,
		stats: input.stats,
		shadow: input.shadow,
	}
	const raw = `${JSON.stringify(manifest, null, 1)}\n`
	return { manifest, sha256: yield* sha256HexOfText(raw) }
})
