/**
 * Copy a StorageRunner's SQL tables (package `packageStorage().sql(...)`
 * data) between Durable Objects. KV entries already move through
 * `exportStorage` / `importStorage`; those list only the KV API, so SQL tables
 * need their own dump. Kept free of Durable Object imports so node tests can
 * drive it over `node:sqlite`.
 */

export type StorageSqlValue = string | number | null | ArrayBuffer

type StorageSqlCursorLike = {
	toArray(): Array<Record<string, StorageSqlValue>>
	readonly columnNames: Array<string>
}

export type StorageSqlExec = (
	query: string,
	...params: Array<StorageSqlValue>
) => StorageSqlCursorLike

export type StorageSqlSchemaObject = {
	type: 'table' | 'index' | 'trigger' | 'view'
	name: string
	tableName: string
	sql: string
	withoutRowid: boolean
	/** AUTOINCREMENT high-water mark from `sqlite_sequence`, when the table has one. */
	sequence?: number
}

export type StorageSqlRowsPage = {
	/** Writable declared columns; generated columns are left for the target to compute. */
	columns: Array<string>
	rows: Array<Array<StorageSqlValue>>
	/** Each row's intrinsic rowid for rowid tables; null for WITHOUT ROWID tables. */
	rowids: Array<number> | null
	/** Pass back as `cursor` for the next page; null when the table is done. */
	nextCursor: number | null
}

const schemaObjectOrder: Record<StorageSqlSchemaObject['type'], number> = {
	table: 0,
	index: 1,
	view: 2,
	trigger: 3,
}

const maxRowsPageSize = 500

function quoteIdentifier(name: string) {
	return `"${name.replaceAll('"', '""')}"`
}

function isUserSchemaObjectName(name: string) {
	return !name.startsWith('sqlite_') && !name.startsWith('_cf_')
}

/**
 * Shadow tables belong to a virtual table (FTS5 and friends): replaying the
 * virtual table recreates them, and copying its rows refills them.
 */
function readTableList(exec: StorageSqlExec) {
	const withoutRowid = new Set<string>()
	const shadow = new Set<string>()
	for (const row of exec(`PRAGMA table_list`).toArray()) {
		if (row.schema !== 'main') continue
		const name = String(row.name)
		if (row.type === 'shadow') shadow.add(name)
		if (row.type === 'table' && Number(row.wr) === 1) withoutRowid.add(name)
	}
	return { withoutRowid, shadow }
}

/** User-created SQL objects, tables first, so a replay creates them in order. */
export function readStorageSqlSchema(
	exec: StorageSqlExec,
): Array<StorageSqlSchemaObject> {
	const { withoutRowid, shadow } = readTableList(exec)
	const objects: Array<StorageSqlSchemaObject> = []
	for (const row of exec(
		`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL`,
	).toArray()) {
		const type = String(row.type)
		const name = String(row.name)
		const tableName = String(row.tbl_name)
		if (
			type !== 'table' &&
			type !== 'index' &&
			type !== 'trigger' &&
			type !== 'view'
		) {
			continue
		}
		if (!isUserSchemaObjectName(name) || !isUserSchemaObjectName(tableName)) {
			continue
		}
		if (shadow.has(name) || shadow.has(tableName)) continue
		objects.push({
			type,
			name,
			tableName,
			sql: String(row.sql),
			withoutRowid: type === 'table' && withoutRowid.has(name),
		})
	}
	return objects.sort(
		(left, right) =>
			schemaObjectOrder[left.type] - schemaObjectOrder[right.type] ||
			left.name.localeCompare(right.name),
	)
}

/** Spellings SQLite accepts for a rowid table's intrinsic key. */
const rowidNames = ['rowid', '_rowid_', 'oid']

type StorageSqlTablePlan = {
	name: string
	sql: string
	withoutRowid: boolean
	columns: Array<string>
	/** An intrinsic rowid spelling no declared column shadows; null for WITHOUT ROWID. */
	rowidName: string | null
	/** Result alias for the rowid that no declared column uses. */
	rowidAlias: string
}

/**
 * Validated table layouts per `exec`, reused across transfer pages while the
 * table's `CREATE` statement is unchanged.
 */
const tablePlans = new WeakMap<
	StorageSqlExec,
	Map<string, StorageSqlTablePlan>
>()

function buildTablePlan(
	exec: StorageSqlExec,
	table: string,
	sql: string,
): StorageSqlTablePlan {
	const listed = exec(
		`SELECT type, wr FROM pragma_table_list(?) WHERE schema = 'main'`,
		table,
	).toArray()[0]
	if (!listed || (listed.type !== 'table' && listed.type !== 'virtual')) {
		throw new Error(`Storage SQL table ${table} does not exist.`)
	}
	const withoutRowid = listed.type === 'table' && Number(listed.wr) === 1
	const declared = exec(
		`SELECT name, hidden FROM pragma_table_xinfo(?)`,
		table,
	).toArray()
	const taken = new Set(declared.map((row) => String(row.name).toLowerCase()))
	const rowidName = withoutRowid
		? null
		: (rowidNames.find((name) => !taken.has(name)) ?? null)
	if (!withoutRowid && rowidName === null) {
		throw new Error(
			`Storage SQL table ${table} declares columns named rowid, _rowid_, and oid, so its rows cannot be copied with their identity.`,
		)
	}
	let rowidAlias = '__kody_rowid'
	for (let suffix = 1; taken.has(rowidAlias.toLowerCase()); suffix += 1) {
		rowidAlias = `__kody_rowid_${suffix}`
	}
	return {
		name: table,
		sql,
		withoutRowid,
		columns: declared
			.filter((row) => Number(row.hidden) === 0)
			.map((row) => String(row.name)),
		rowidName,
		rowidAlias,
	}
}

function requireTablePlan(exec: StorageSqlExec, table: string) {
	const [master] = exec(
		`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
		table,
	).toArray()
	if (!master || master.sql === null || !isUserSchemaObjectName(table)) {
		throw new Error(`Storage SQL table ${table} does not exist.`)
	}
	const sql = String(master.sql)
	let plans = tablePlans.get(exec)
	if (!plans) {
		plans = new Map()
		tablePlans.set(exec, plans)
	}
	const cached = plans.get(table)
	if (cached?.sql === sql) return cached
	const plan = buildTablePlan(exec, table, sql)
	plans.set(table, plan)
	return plan
}

function readSqlSequences(exec: StorageSqlExec) {
	const sequences = new Map<string, number>()
	const [table] = exec(
		`SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'`,
	).toArray()
	if (!table) return sequences
	for (const row of exec(`SELECT name, seq FROM sqlite_sequence`).toArray()) {
		sequences.set(String(row.name), Number(row.seq))
	}
	return sequences
}

/**
 * The schema to replay on a transfer target, with AUTOINCREMENT high-water
 * marks. Validates every table's layout first, so an uncopyable table stops the
 * transfer before anything is written.
 */
export function exportStorageSqlSchema(
	exec: StorageSqlExec,
): Array<StorageSqlSchemaObject> {
	const objects = readStorageSqlSchema(exec)
	const sequences = readSqlSequences(exec)
	return objects.map((object) => {
		if (object.type !== 'table') return object
		requireTablePlan(exec, object.name)
		const sequence = sequences.get(object.name)
		return sequence === undefined ? object : { ...object, sequence }
	})
}

/**
 * One page of a table's rows. Rowid tables page by rowid and keep it, so a
 * restore preserves row identity and INTEGER PRIMARY KEY values; WITHOUT ROWID
 * tables page by offset in primary-key order.
 */
export function readStorageSqlRowsPage(
	exec: StorageSqlExec,
	input: { table: string; cursor: number | null; pageSize?: number },
): StorageSqlRowsPage {
	const plan = requireTablePlan(exec, input.table)
	const pageSize = Math.min(
		Math.max(1, Math.trunc(input.pageSize ?? maxRowsPageSize)),
		maxRowsPageSize,
	)
	const quoted = quoteIdentifier(plan.name)
	const columns = plan.columns
	const columnList = columns.map(quoteIdentifier).join(', ')
	if (plan.rowidName === null) {
		const offset = input.cursor ?? 0
		const records = exec(
			`SELECT ${columnList} FROM ${quoted} LIMIT ? OFFSET ?`,
			pageSize + 1,
			offset,
		).toArray()
		const page = records.slice(0, pageSize)
		return {
			columns,
			rows: page.map((record) =>
				columns.map((column) => record[column] ?? null),
			),
			rowids: null,
			nextCursor: records.length > pageSize ? offset + pageSize : null,
		}
	}
	const rowid = plan.rowidName
	const select = `SELECT ${rowid} AS ${quoteIdentifier(plan.rowidAlias)}${columns.length > 0 ? `, ${columnList}` : ''} FROM ${quoted}`
	const records =
		input.cursor === null
			? exec(`${select} ORDER BY ${rowid} LIMIT ?`, pageSize + 1).toArray()
			: exec(
					`${select} WHERE ${rowid} > ? ORDER BY ${rowid} LIMIT ?`,
					input.cursor,
					pageSize + 1,
				).toArray()
	const page = records.slice(0, pageSize)
	const rowids = page.map((record) => Number(record[plan.rowidAlias]))
	const last = rowids.at(-1)
	return {
		columns,
		rows: page.map((record) => columns.map((column) => record[column] ?? null)),
		rowids,
		nextCursor: records.length > pageSize && last !== undefined ? last : null,
	}
}

function applySqlSequence(exec: StorageSqlExec, table: string, seq: number) {
	const [current] = exec(
		`SELECT seq FROM sqlite_sequence WHERE name = ?`,
		table,
	).toArray()
	if (!current) {
		exec(`INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)`, table, seq)
	} else if (Number(current.seq) < seq) {
		exec(`UPDATE sqlite_sequence SET seq = ? WHERE name = ?`, seq, table)
	}
}

/**
 * Replay schema objects. The `tables` phase runs first against an empty
 * storage (refusing a non-empty one); the `finish` phase adds indexes, views,
 * and triggers after the rows are copied, so triggers do not fire on the copy.
 */
export function writeStorageSqlSchema(
	exec: StorageSqlExec,
	input: { objects: Array<StorageSqlSchemaObject>; phase: 'tables' | 'finish' },
) {
	if (input.phase === 'tables' && readStorageSqlSchema(exec).length > 0) {
		throw new Error('Target storage already has SQL tables.')
	}
	let sequencesWritten = 0
	if (input.phase === 'finish') {
		for (const object of input.objects) {
			if (object.type === 'table' && object.sequence !== undefined) {
				applySqlSequence(exec, object.name, object.sequence)
				sequencesWritten += 1
			}
		}
	}
	const ordered = input.objects
		.filter((object) =>
			input.phase === 'tables'
				? object.type === 'table'
				: object.type !== 'table',
		)
		.sort(
			(left, right) =>
				schemaObjectOrder[left.type] - schemaObjectOrder[right.type],
		)
	for (const object of ordered) {
		if (!isUserSchemaObjectName(object.name)) {
			throw new Error(`Refusing reserved SQL object name ${object.name}.`)
		}
		exec(object.sql)
	}
	return { sequencesWritten }
}

export function writeStorageSqlRows(
	exec: StorageSqlExec,
	input: {
		table: string
		columns: Array<string>
		rows: Array<Array<StorageSqlValue>>
		rowids?: Array<number> | null
	},
) {
	const plan = requireTablePlan(exec, input.table)
	if (input.rows.length === 0) return 0
	const rowids = input.rowids ?? null
	if (rowids && rowids.length !== input.rows.length) {
		throw new Error(`Rowids do not match rows for ${plan.name}.`)
	}
	if (rowids && plan.rowidName === null) {
		throw new Error(`Storage SQL table ${plan.name} has no rowid.`)
	}
	const writable = new Set(plan.columns)
	for (const column of input.columns) {
		if (!writable.has(column)) {
			throw new Error(
				`Storage SQL column ${column} of ${plan.name} is not writable.`,
			)
		}
	}
	const targets = [
		...(rowids && plan.rowidName ? [plan.rowidName] : []),
		...input.columns.map(quoteIdentifier),
	]
	if (targets.length === 0) return 0
	const placeholders = targets.map(() => '?').join(', ')
	const statement = `INSERT INTO ${quoteIdentifier(plan.name)} (${targets.join(', ')}) VALUES (${placeholders})`
	let written = 0
	for (const [index, row] of input.rows.entries()) {
		if (row.length !== input.columns.length) {
			throw new Error(`Row width does not match columns for ${plan.name}.`)
		}
		exec(statement, ...(rowids ? [rowids[index]!, ...row] : row))
		written += 1
	}
	return written
}

/** Row count per user table, for verifying a copy. */
export function countStorageSqlRows(exec: StorageSqlExec) {
	const counts: Record<string, number> = {}
	for (const object of readStorageSqlSchema(exec)) {
		if (object.type !== 'table') continue
		const [row] = exec(
			`SELECT COUNT(*) AS count FROM ${quoteIdentifier(object.name)}`,
		).toArray()
		counts[object.name] = Number(row?.count ?? 0)
	}
	return counts
}
