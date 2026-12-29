import {
	addPacedD1Checksum,
	bindPacedD1PrimaryKey,
	comparePacedD1Key,
	encodePacedD1Cell,
	formatPacedD1DeleteLine,
	formatPacedD1IndexLine,
	formatPacedD1UpsertLine,
	hashPacedD1RowLine,
	parsePacedD1IndexLine,
	pacedD1RowLine,
	pacedD1ArtifactKey,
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
	pacedD1PrimaryKeySchemaVersion,
	pacedD1ForcesFullBase,
	pacedD1RetentionTierForDay,
	type PacedD1NightManifest,
	type PacedD1NightStats,
	type PacedD1SchemaExtra,
	type PacedD1TableManifest,
	type PacedD1TableMode,
} from './backup-d1-paced.ts'
import { isRetryableD1StorageUnavailabilityError } from './d1-retry.ts'
import { maxD1BoundParameters } from './chunk.ts'
import { quoteSqlIdentifier } from './sql-literals.ts'
import { utf8ByteLength } from './backup-restore-safety.ts'

export type PacedD1QueryMeta = {
	duration?: number
	rows_read?: number
}

export function pacedD1KeysetPredicate(order: string, values: Array<string>) {
	return values.length === 1
		? `${order} > ${values[0]}`
		: `(${order}) > (${values.join(', ')})`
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
	pk: Array<string>
	keyKind?: 'primary'
	schemaHash: string
}

export function pacedD1WalkColumns(table: PacedD1DiscoveredTable) {
	return table.keyKind === 'primary' ? table.cols : ['__rowid', ...table.cols]
}

export type PacedD1SchemaSnapshot = {
	tables: Array<PacedD1DiscoveredTable>
	extras: Array<PacedD1SchemaExtra>
	schemaHash: string
	sqliteSequence: Array<{ name: string; seq: number }>
}

export type PacedD1IndexReader = {
	peek: () => Promise<PacedD1IndexEntry | null>
	take: () => PacedD1IndexEntry
}

export type PacedD1TableArtifactWriter = {
	appendData: (line: string) => void | Promise<void>
	appendIndex: (line: string) => void | Promise<void>
	finalize: () => Promise<{ dataSha256: string; indexSha256: string }>
}

export type PacedD1WalkPageCursor = {
	table: string
	ms: number
	rows: number
	page: number
	lastRowid: number | null
	lastKey?: Array<PacedD1EncodedCell>
	pageSize: number
	count: number
	checksum: string
	upserts: number
	deletes: number
	phase: 'page' | 'delete' | 'before-finalize'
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
	 * Returns at a resumable cursor once exceeded.
	 */
	budgetBytes?: number
	sleep?: (ms: number) => Promise<void>
	now?: () => number
	onPage?: (info: PacedD1WalkPageCursor) => void | Promise<void>
	onQueryError?: (info: {
		table: string
		pageSize: number
		error: unknown
		deferred: boolean
	}) => void
	/** Checked at resumable cursors; when true, return a partial result. */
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
	/** Resume after this rowid (exclusive), including a deleted rowid. */
	startAfterRowid?: number | null
	startAfterKey?: Array<PacedD1EncodedCell>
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
			yieldReason:
				| 'wall-budget'
				| 'byte-budget'
				| 'd1-backoff'
				| 'stop-requested'
			lastRowid: number | null
			lastKey?: Array<PacedD1EncodedCell>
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

function defaultSleep(ms: number) {
	return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

export async function hashPacedD1Text(value: string): Promise<string> {
	return sha256HexOfText(value)
}

export async function discoverPacedD1Schema(
	db: PacedD1Database,
): Promise<PacedD1SchemaSnapshot> {
	const master = await db
		.prepare(
			`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name`,
		)
		.bind()
		.all()
	const tables: Array<PacedD1DiscoveredTable> = []
	const withoutRowid = new Set(
		(
			await db
				.prepare(
					"SELECT name FROM pragma_table_list WHERE schema = 'main' AND wr = 1",
				)
				.bind()
				.all()
		).results.map((row) => String(row.name)),
	)
	for (const row of master.results) {
		if (row.type !== 'table') continue
		const name = String(row.name)
		if (pacedD1BackupSkipTables.has(name)) continue
		const info = await db
			.prepare(`SELECT name, pk FROM pragma_table_info(?) ORDER BY cid`)
			.bind(name)
			.all()
		const cols = info.results.map((col) => String(col.name))
		const declaredPk = info.results
			.filter((col) => Number(col.pk) > 0)
			.sort((a, b) => Number(a.pk) - Number(b.pk))
			.map((col) => String(col.name))
		const sql = String(row.sql)
		const primary = withoutRowid.has(name)
		if (primary) {
			if (!name.length || declaredPk.length >= maxD1BoundParameters)
				throw new Error(
					`paced D1 cannot page primary key for table ${JSON.stringify(name)}`,
				)
			const order = (
				await db
					.prepare(
						`SELECT x.name, x.coll, x."desc" AS descending
				 FROM pragma_index_list(?) AS i JOIN pragma_index_xinfo(i.name) AS x
				 WHERE i.origin = 'pk' AND x."key" = 1 ORDER BY x.seqno`,
					)
					.bind(name)
					.all()
			).results
			if (
				!declaredPk.length ||
				order.length !== declaredPk.length ||
				order.some(
					(key, index) =>
						key.name !== declaredPk[index] ||
						key.coll !== 'BINARY' ||
						key.descending !== 0,
				)
			)
				throw new Error(`paced D1 unsupported primary key order: ${name}`)
			if (/\bCOLLATE\b/i.test(sql)) {
				const order = declaredPk.map(quoteSqlIdentifier).join(', ')
				const placeholders = declaredPk.map(() => '?')
				const plan = await db
					.prepare(
						`EXPLAIN QUERY PLAN SELECT 1 FROM ${quoteSqlIdentifier(name)} WHERE ${pacedD1KeysetPredicate(order, placeholders)} ORDER BY ${order} LIMIT 1`,
					)
					.bind(...placeholders.map(() => null))
					.all()
				if (
					!plan.results.some((row) =>
						/USING PRIMARY KEY/i.test(String(row.detail)),
					) ||
					plan.results.some((row) =>
						/\b(?:SCAN|TEMP B-TREE)\b/i.test(String(row.detail)),
					)
				)
					throw new Error(
						`paced D1 primary key cannot be paged in index order: ${name}`,
					)
			}
		}
		tables.push({
			name,
			sql,
			cols,
			declaredPk,
			pk: primary ? declaredPk : ['rowid'],
			...(primary ? { keyKind: 'primary' as const } : {}),
			schemaHash: await hashPacedD1Text(sql),
		})
	}
	const extras: Array<PacedD1SchemaExtra> = []
	for (const row of master.results) {
		if (row.type !== 'index' && row.type !== 'trigger' && row.type !== 'view')
			continue
		const table = String(row.tbl_name)
		if (pacedD1BackupSkipTables.has(table)) continue
		extras.push({
			type: row.type,
			name: String(row.name),
			table,
			sql: String(row.sql),
		})
	}
	// SQLite creates sqlite_sequence only once a table uses AUTOINCREMENT.
	const hasSqliteSequence = master.results.some(
		(row) => row.type === 'table' && row.name === 'sqlite_sequence',
	)
	const seqRows = hasSqliteSequence
		? (
				await db
					.prepare(`SELECT name, seq FROM sqlite_sequence ORDER BY name`)
					.bind()
					.all()
			).results
		: []
	const sqliteSequence = seqRows.map((row) => ({
		name: String(row.name),
		seq: Number(row.seq),
	}))
	const schemaHash = await hashPacedD1Text(
		JSON.stringify(
			master.results
				.filter((row) => !pacedD1BackupSkipTables.has(String(row.tbl_name)))
				.map((row) => row.sql),
		),
	)
	return { tables, extras, schemaHash, sqliteSequence }
}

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
		async peek() {
			if (cur || done) return cur
			const line = lines[i++]
			if (line === undefined) {
				done = true
				return null
			}
			cur = parsePacedD1IndexLine(line)
			return cur
		},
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
		async finalize() {
			return {
				dataSha256: await sha256HexOfText(state.data),
				indexSha256: await sha256HexOfText(state.index),
			}
		},
	}
}

/**
 * Walk one table in keyset/rowid pages, yielding at page or delete cursors.
 */
export async function walkPacedD1Table(
	input: PacedD1TableWalkInput,
): Promise<PacedD1TableWalkResult> {
	const opts = input.opts ?? {}
	const targetMs = opts.targetMs ?? pacedD1BackupDefaultTargetPageMs
	const minPage = opts.minPage ?? pacedD1BackupDefaultMinPage
	const maxPage = opts.maxPage ?? pacedD1BackupDefaultMaxPage
	const maxBytes = opts.maxBytes ?? pacedD1BackupDefaultMaxPageBytes
	const dutyCycle = opts.dutyCycle ?? pacedD1BackupDefaultDutyCycle
	const minGapMs = opts.minGapMs ?? pacedD1BackupDefaultMinGapMs
	const sleep = opts.sleep ?? defaultSleep
	const now = opts.now ?? Date.now
	const started = now()

	const idx =
		input.mode === 'delta' && input.prev
			? await input.prev.openIndex()
			: createMemoryPacedD1IndexReader('')

	let count = input.partial?.count ?? 0
	let checksum = input.partial?.checksum ?? '0000000000000000'
	let upserts = input.partial?.upserts ?? 0
	let deletes = input.partial?.deletes ?? 0
	let lastRowid = input.startAfterRowid ?? null
	let lastKey = input.startAfterKey
	const primaryKey =
		input.table.keyKind === 'primary' ? input.table.pk : undefined
	if (lastKey) {
		if (!primaryKey)
			throw new Error('primary-key cursor on paced D1 rowid table')
		pacedD1ArtifactKey(lastKey, primaryKey)
	}
	if (primaryKey && lastRowid !== null)
		throw new Error('rowid cursor on paced D1 primary-key table')
	const cursorKey = () => lastKey ?? (lastRowid === null ? null : [lastRowid])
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
	const resumeKey = cursorKey()
	if (input.mode === 'delta' && resumeKey !== null) {
		while (true) {
			const prev = await idx.peek()
			if (!prev) break
			if (primaryKey) pacedD1ArtifactKey(prev.k, primaryKey)
			if (comparePacedD1Key(prev.k, resumeKey) > 0) break
			idx.take()
		}
	}

	const selCols = pacedD1WalkColumns(input.table)
	const keyIndexes = primaryKey?.map((col) => selCols.indexOf(col))
	const colList = [
		...(primaryKey ? [] : [`rowid AS __rowid`]),
		...input.table.cols.map((col) => quoteSqlIdentifier(col)),
	].join(', ')

	const advanceCursor = (k: Array<PacedD1EncodedCell>) => {
		if (primaryKey) lastKey = k
		else lastRowid = Number(k[0])
	}

	const partialResult = (
		yieldReason: Extract<
			PacedD1TableWalkResult,
			{ done: false }
		>['yieldReason'],
	): Extract<PacedD1TableWalkResult, { done: false }> => ({
		done: false,
		yieldReason,
		lastRowid,
		...(lastKey ? { lastKey } : {}),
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

	const getYieldReason = () => {
		if (cursorKey() === null) return null
		if (opts.budgetMs !== undefined && now() - started >= opts.budgetMs)
			return 'wall-budget'
		if (opts.budgetBytes !== undefined && bytesOut >= opts.budgetBytes)
			return 'byte-budget'
		return opts.shouldStop?.() === true ? 'stop-requested' : null
	}

	const checkpoint = (
		phase: PacedD1WalkPageCursor['phase'],
		ms = 0,
		rows = 0,
	) =>
		opts.onPage?.({
			table: input.table.name,
			ms,
			rows,
			page,
			lastRowid,
			...(lastKey ? { lastKey } : {}),
			pageSize: page,
			count,
			checksum,
			upserts,
			deletes,
			phase,
		})

	const emitDelete = async (k: Array<PacedD1EncodedCell>) => {
		const line = formatPacedD1DeleteLine(k)
		await input.writer.appendData(line)
		deletes++
		bytesOut += utf8ByteLength(line)
		// The deleted key precedes the next live row in both input streams.
		advanceCursor(k)
		await checkpoint('delete')
		return getYieldReason()
	}

	while (true) {
		const beforePageYield = getYieldReason()
		if (beforePageYield) return partialResult(beforePageYield)

		const key = cursorKey()
		const order = primaryKey?.map(quoteSqlIdentifier).join(', ') ?? 'rowid'
		const where = key
			? ` WHERE ${pacedD1KeysetPredicate(
					order,
					key.map(() => '?'),
				)}`
			: ''
		const sql = `SELECT ${colList} FROM ${quoteSqlIdentifier(input.table.name)}${where} ORDER BY ${order} LIMIT ?`
		let res: PacedD1QueryResult
		try {
			res = await input.db
				.prepare(sql)
				.bind(...(key ? bindPacedD1PrimaryKey(key) : []), page)
				.all()
		} catch (error) {
			const deferred = isRetryableD1StorageUnavailabilityError(error)
			opts.onQueryError?.({
				table: input.table.name,
				pageSize: page,
				error,
				deferred,
			})
			if (!deferred) throw error
			page = Math.max(1, Math.floor(page / 2))
			return partialResult('d1-backoff')
		}
		queries++
		const durationMs = res.meta?.duration ?? 0
		d1RowsRead += res.meta?.rows_read ?? 0
		queryMs.push(durationMs)
		const rows = res.results
		rowsRead += rows.length
		let pageBytes = 0

		for (const obj of rows) {
			const vals = selCols.map((col) => encodePacedD1Cell(obj[col]))
			const k = keyIndexes
				? keyIndexes.map((index) => vals[index]!)
				: [vals[0]!]
			if (primaryKey) pacedD1ArtifactKey(k, primaryKey)
			let previousHash: string | undefined
			while (true) {
				const prev = await idx.peek()
				if (!prev) break
				if (primaryKey) pacedD1ArtifactKey(prev.k, primaryKey)
				const cmp = comparePacedD1Key(prev.k, k)
				if (cmp < 0) {
					const reason = await emitDelete(idx.take().k)
					if (reason) return partialResult(reason)
					continue
				}
				if (cmp === 0) {
					previousHash = idx.take().h
				}
				break
			}
			const line = pacedD1RowLine(vals)
			pageBytes += line.length
			const h = await hashPacedD1RowLine(line)
			count++
			checksum = addPacedD1Checksum(checksum, h)
			await input.writer.appendIndex(formatPacedD1IndexLine({ h, k }))
			if (input.mode === 'full' || previousHash !== h) {
				await input.writer.appendData(
					formatPacedD1UpsertLine({ h, k, row: line }),
				)
				upserts++
				bytesOut += line.length
			}
			advanceCursor(k)
		}

		await checkpoint('page', durationMs, rows.length)

		const afterPageYield = getYieldReason()
		if (afterPageYield) return partialResult(afterPageYield)

		if (rows.length < page) {
			while (await idx.peek()) {
				const key = idx.take().k
				if (primaryKey) pacedD1ArtifactKey(key, primaryKey)
				const reason = await emitDelete(key)
				if (reason) return partialResult(reason)
			}
			// Allow the host to flush the last part before finalize hashes the
			// (hopefully empty/small) residual buffer.
			await checkpoint('before-finalize', durationMs, rows.length)
			const hashes = await input.writer.finalize()
			return {
				done: true,
				manifest: {
					mode: input.mode,
					schemaHash: input.table.schemaHash,
					sql: input.table.sql,
					cols: selCols,
					pk: input.table.pk,
					...(input.table.keyKind ? { keyKind: input.table.keyKind } : {}),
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
		await sleep(pacedBackupGapMs({ durationMs, dutyCycle, minGapMs }))
	}
}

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

export async function buildPacedD1NightManifest(input: {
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
}): Promise<{ manifest: PacedD1NightManifest; sha256: string }> {
	const manifest: PacedD1NightManifest = {
		schemaVersion: Object.values(input.tables).some(
			(table) => table.keyKind === 'primary',
		)
			? pacedD1PrimaryKeySchemaVersion
			: pacedD1BackupSchemaVersion,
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
	return { manifest, sha256: await sha256HexOfText(raw) }
}
