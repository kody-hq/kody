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

export type StorageSqlStagedTable = {
	table: string
	stagingTable: string
	columns: Array<string>
	/** Staged rows carry their source rowids. */
	hasRowids?: boolean
}

const schemaObjectOrder: Record<StorageSqlSchemaObject['type'], number> = {
	table: 0,
	index: 1,
	view: 2,
	trigger: 3,
}

const maxRowsPageSize = 500
const promotionBatchSize = 8
const sqlTextEncoder = new TextEncoder()

function boundRows(
	records: Array<Record<string, StorageSqlValue>>,
	pageSize: number,
	maxBytes: number | undefined,
) {
	const page = records.slice(0, pageSize)
	if (maxBytes === undefined) return page
	let totalBytes = 0
	for (const [index, record] of page.entries()) {
		const bytes = Object.values(record).reduce<number>(
			(sum, value) =>
				sum +
				(typeof value === 'string'
					? sqlTextEncoder.encode(value).byteLength
					: value instanceof ArrayBuffer
						? value.byteLength
						: 8),
			0,
		)
		if (totalBytes + bytes > maxBytes) {
			if (index === 0)
				throw new Error('A storage SQL row exceeds the transfer page size.')
			return page.slice(0, index)
		}
		totalBytes += bytes
	}
	return page
}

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

function declaresAutoincrement(sql: string) {
	const code = sql.replace(
		/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
		' ',
	)
	return /\bAUTOINCREMENT\b/i.test(code)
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
		// Only AUTOINCREMENT tables consult sqlite_sequence; other rows are stray.
		return sequence === undefined || !declaresAutoincrement(object.sql)
			? object
			: { ...object, sequence }
	})
}

/**
 * One page of a table's rows. Rowid tables page by rowid and keep it, so a
 * restore preserves row identity and INTEGER PRIMARY KEY values; WITHOUT ROWID
 * tables page by offset in primary-key order.
 */
export function readStorageSqlRowsPage(
	exec: StorageSqlExec,
	input: {
		table: string
		cursor: number | null
		pageSize?: number
		maxBytes?: number
	},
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
		const page = boundRows(records, pageSize, input.maxBytes)
		return {
			columns,
			rows: page.map((record) =>
				columns.map((column) => record[column] ?? null),
			),
			rowids: null,
			nextCursor: records.length > page.length ? offset + page.length : null,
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
	const page = boundRows(records, pageSize, input.maxBytes)
	const rowids = page.map((record) => Number(record[plan.rowidAlias]))
	const last = rowids.at(-1)
	return {
		columns,
		rows: page.map((record) => columns.map((column) => record[column] ?? null)),
		rowids,
		nextCursor:
			records.length > page.length && last !== undefined ? last : null,
	}
}

function stagedColumns(columns: Array<string>) {
	return columns.map((_, index) => `c${index}`).join(', ')
}

/**
 * Stage one page of a table's rows on the target. A staged rowid table keeps
 * each source rowid as the staging row's own rowid (the `cN` staging columns
 * never shadow it), so promotion can restore row identity.
 */
export function stageStorageSqlRows(
	exec: StorageSqlExec,
	input: StorageSqlStagedTable & {
		rows: Array<Array<StorageSqlValue>>
		rowids?: Array<number> | null
	},
) {
	const rowids = input.rowids ?? null
	if (rowids && rowids.length !== input.rows.length) {
		throw new Error(`Rowids do not match rows for ${input.table}.`)
	}
	const stagingTable = quoteIdentifier(input.stagingTable)
	const columns = stagedColumns(input.columns)
	exec(`CREATE TABLE IF NOT EXISTS ${stagingTable} (${columns})`)
	const targets = rowids ? `rowid, ${columns}` : columns
	const placeholders = [
		...(rowids ? ['?'] : []),
		...input.columns.map(() => '?'),
	]
	const statement = `INSERT INTO ${stagingTable} (${targets}) VALUES (${placeholders.join(', ')})`
	for (const [index, row] of input.rows.entries()) {
		if (row.length !== input.columns.length) {
			throw new Error(`Row width does not match columns for ${input.table}.`)
		}
		exec(statement, ...(rowids ? [rowids[index]!, ...row] : row))
	}
	return { rowidsStaged: rowids?.length ?? 0 }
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

export function writeStorageSqlSchema(
	exec: StorageSqlExec,
	input: { objects: Array<StorageSqlSchemaObject>; phase: 'tables' | 'finish' },
) {
	if (input.phase === 'tables' && readStorageSqlSchema(exec).length > 0)
		throw new Error('Target storage already has SQL tables.')
	for (const object of input.objects) {
		if (!isUserSchemaObjectName(object.name))
			throw new Error(`Refusing reserved SQL object name ${object.name}.`)
		if (input.phase === 'tables' && object.type === 'table') exec(object.sql)
		if (input.phase === 'finish') {
			if (object.type !== 'table') exec(object.sql)
			else if (object.sequence !== undefined)
				applySqlSequence(exec, object.name, object.sequence)
		}
	}
}

export function writeStorageSqlRows(
	exec: StorageSqlExec,
	input: Pick<StorageSqlRowsPage, 'columns' | 'rows' | 'rowids'> & {
		table: string
	},
) {
	const plan = requireTablePlan(exec, input.table)
	const { columns, rows, rowids } = input
	if (
		columns.length !== plan.columns.length ||
		columns.some((column, index) => column !== plan.columns[index])
	)
		throw new Error(`Storage SQL columns do not match ${plan.name}.`)
	const rowid = plan.rowidName
	if (
		(rowid !== null) !== (rowids !== null) ||
		(rowids && rowids.length !== rows.length)
	)
		throw new Error(`Rowids do not match rows for ${plan.name}.`)
	const targets = [...(rowid ? [rowid] : []), ...columns]
	const statement = `INSERT INTO ${quoteIdentifier(plan.name)} (${targets.map(quoteIdentifier).join(', ')}) VALUES (${targets.map(() => '?').join(', ')})`
	for (const [index, row] of rows.entries()) {
		if (row.length !== columns.length)
			throw new Error(`Row width does not match columns for ${plan.name}.`)
		exec(statement, ...(rowids ? [rowids[index]!, ...row] : row))
	}
}

/** Promote staged rows and validate them inside one target SQL transaction. */
export function finishStorageSqlImport(
	exec: StorageSqlExec,
	input: {
		objects: Array<StorageSqlSchemaObject>
		tables: Array<StorageSqlStagedTable>
	},
) {
	const stagingTables = new Set(
		input.tables.map(({ stagingTable }) => stagingTable),
	)
	if (readStorageSqlSchema(exec).some(({ name }) => !stagingTables.has(name))) {
		throw new Error('Target storage already has SQL tables.')
	}
	for (const object of input.objects) {
		if (!isUserSchemaObjectName(object.name)) {
			throw new Error(`Refusing reserved SQL object name ${object.name}.`)
		}
	}

	exec('PRAGMA defer_foreign_keys = ON')
	for (const type of ['table', 'index'] as const) {
		for (const object of input.objects) {
			if (object.type === type) exec(object.sql)
		}
	}
	for (const { table, stagingTable, columns, hasRowids } of input.tables) {
		const plan = requireTablePlan(exec, table)
		const writable = new Set(plan.columns)
		for (const column of columns) {
			if (!writable.has(column)) {
				throw new Error(
					`Storage SQL column ${column} of ${plan.name} is not writable.`,
				)
			}
		}
		if (hasRowids && plan.rowidName === null) {
			throw new Error(`Storage SQL table ${plan.name} has no rowid.`)
		}
		// Rows staged without their rowids would be renumbered on promotion.
		if (!hasRowids && plan.rowidName !== null) {
			throw new Error(
				`Storage SQL rows for ${plan.name} arrived without rowids.`,
			)
		}
		const staged = quoteIdentifier(stagingTable)
		const targets = [
			...(hasRowids && plan.rowidName ? [plan.rowidName] : []),
			...columns.map(quoteIdentifier),
		].join(', ')
		const sources = `${hasRowids ? 'rowid, ' : ''}${stagedColumns(columns)}`
		const insert = `INSERT INTO ${quoteIdentifier(plan.name)} (${targets})
			 SELECT ${sources} FROM ${staged}`
		// Reuse freed pages instead of holding two complete copies of a large table.
		for (;;) {
			const [batch] = exec(
				`SELECT rowid FROM ${staged} ORDER BY rowid LIMIT 1 OFFSET ?`,
				promotionBatchSize - 1,
			).toArray()
			if (!batch) {
				exec(`${insert} ORDER BY rowid`)
				break
			}
			const through = batch.rowid ?? null
			exec(`${insert} WHERE rowid <= ? ORDER BY rowid`, through)
			exec(`DELETE FROM ${staged} WHERE rowid <= ?`, through)
		}
		exec(`DROP TABLE ${staged}`)
	}
	let sequencesWritten = 0
	for (const object of input.objects) {
		if (object.type === 'table' && object.sequence !== undefined) {
			applySqlSequence(exec, object.name, object.sequence)
			sequencesWritten += 1
		}
	}
	const [violation] = exec('PRAGMA foreign_key_check').toArray()
	if (violation) {
		throw new Error(
			`Storage SQL foreign key check failed: ${violation.table} references ${violation.parent}.`,
		)
	}
	// Triggers must not run while historical rows are restored.
	for (const type of ['view', 'trigger'] as const) {
		for (const object of input.objects) {
			if (object.type === type) exec(object.sql)
		}
	}
	return { sequencesWritten }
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
