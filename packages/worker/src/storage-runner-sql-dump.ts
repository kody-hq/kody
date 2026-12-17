export const orgTransferSqlRowsPerPage = 4

/**
 * Copy a StorageRunner's SQL tables (package `packageStorage().sql(...)`
 * data) between Durable Objects. KV entries already move through
 * `exportStorage` / `importStorage`; those list only the KV API, so SQL tables
 * need their own dump. Kept free of Durable Object imports so node tests can
 * drive it over `node:sqlite`.
 */

export type StorageSqlValue = string | number | null | ArrayBuffer

/**
 * JSON-safe encoding of a primary-key column value for `WITHOUT ROWID` table
 * continuation cursors (preserves `ArrayBuffer` blobs across JSON storage).
 */
export type StorageSqlKeyValue =
	| { kind: 'null' }
	| { kind: 'int64'; value: string }
	| { kind: 'nonfinite'; value: 'Infinity' | '-Infinity' }
	| { kind: 'number'; value: number }
	| { kind: 'string'; value: string }
	| { kind: 'blob'; base64: string }

/**
 * Continuation cursor for `readStorageSqlRowsPage`. Rowid tables use the last
 * row's numeric rowid; `WITHOUT ROWID` tables use the last row's primary-key
 * tuple (numeric offsets remain accepted for in-flight rolling deploys;
 * Permanent: callers and serialized transfer cursors may span worker deploys).
 */
export type StorageSqlCursor =
	| number
	| { key: Array<StorageSqlKeyValue> }
	| null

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
	nextCursor: StorageSqlCursor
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
			return page.slice(0, Math.max(1, index))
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

type StorageSqlPrimaryKeyColumn = {
	name: string
	desc: boolean
	collation: string
	/** Collision-free alias for lossless integer text read (`CAST(col AS TEXT)`). */
	intTextAlias: string
}

type StorageSqlTablePlan = {
	name: string
	sql: string
	withoutRowid: boolean
	columns: Array<string>
	/** Primary key columns in index order for WITHOUT ROWID keyset paging. */
	primaryKey: Array<StorageSqlPrimaryKeyColumn>
	/** An intrinsic rowid spelling no declared column shadows; null for WITHOUT ROWID. */
	rowidName: string | null
	/** Result alias for the rowid that no declared column uses. */
	rowidAlias: string
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = ''
	for (let offset = 0; offset < bytes.length; offset += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
	}
	return btoa(binary)
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
	const binary = atob(base64)
	const bytes = new Uint8Array(binary.length)
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index)
	}
	return bytes.buffer
}

function encodeKeyValue(
	value: StorageSqlValue,
	intText?: StorageSqlValue,
): StorageSqlKeyValue {
	if (typeof intText === 'string') return { kind: 'int64', value: intText }
	if (value === null) return { kind: 'null' }
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			if (Number.isNaN(value)) {
				throw new Error('Unsupported storage SQL key value: NaN.')
			}
			return {
				kind: 'nonfinite',
				value: value > 0 ? 'Infinity' : '-Infinity',
			}
		}
		return { kind: 'number', value }
	}
	if (typeof value === 'string') return { kind: 'string', value }
	if (value instanceof ArrayBuffer) {
		return { kind: 'blob', base64: bytesToBase64(new Uint8Array(value)) }
	}
	if (ArrayBuffer.isView(value)) {
		const view = value as ArrayBufferView
		return {
			kind: 'blob',
			base64: bytesToBase64(
				new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
			),
		}
	}
	throw new Error(`Unsupported storage SQL key value: ${typeof value}.`)
}

function decodeKeyValue(value: StorageSqlKeyValue): StorageSqlValue {
	switch (value.kind) {
		case 'null':
			return null
		case 'int64':
			return value.value
		case 'nonfinite':
			return value.value === 'Infinity' ? Infinity : -Infinity
		case 'number':
			return value.value
		case 'string':
			return value.value
		case 'blob':
			return base64ToArrayBuffer(value.base64)
	}
}

function readWithoutRowidPrimaryKey(
	exec: StorageSqlExec,
	table: string,
	declared: Array<Record<string, StorageSqlValue>>,
	taken: Set<string>,
): Array<StorageSqlPrimaryKeyColumn> {
	const allocateAlias = (index: number) => {
		let alias = `__kody_pk_int_${index}`
		while (taken.has(alias.toLowerCase())) alias = `_${alias}`
		taken.add(alias.toLowerCase())
		return alias
	}
	const [pkIndex] = exec(
		`SELECT name FROM pragma_index_list(?) WHERE origin = 'pk' LIMIT 1`,
		table,
	).toArray()
	if (pkIndex?.name) {
		const keyColumns = exec(
			`SELECT name, desc, coll FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno ASC`,
			String(pkIndex.name),
		)
			.toArray()
			.filter((row) => typeof row.name === 'string')
			.map((row, index) => ({
				name: String(row.name),
				desc: Number(row.desc) === 1,
				collation:
					typeof row.coll === 'string' && row.coll ? row.coll : 'BINARY',
				intTextAlias: allocateAlias(index),
			}))
		if (keyColumns.length > 0) return keyColumns
	}
	return declared
		.filter((row) => Number(row.pk) > 0)
		.sort((left, right) => Number(left.pk) - Number(right.pk))
		.map((row, index) => ({
			name: String(row.name),
			desc: false,
			collation: 'BINARY',
			intTextAlias: allocateAlias(index),
		}))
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
		`SELECT name, hidden, pk FROM pragma_table_xinfo(?)`,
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
	const primaryKey = withoutRowid
		? readWithoutRowidPrimaryKey(exec, table, declared, taken)
		: []
	if (withoutRowid && primaryKey.length === 0) {
		throw new Error(
			`Storage SQL WITHOUT ROWID table ${table} has no readable primary key.`,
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
		primaryKey,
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

function buildKeysetWhereClause(
	primaryKey: ReadonlyArray<StorageSqlPrimaryKeyColumn>,
	keys: ReadonlyArray<StorageSqlKeyValue>,
): { clause: string; params: Array<StorageSqlValue> } {
	const columnExpr = (pk: StorageSqlPrimaryKeyColumn) =>
		`${quoteIdentifier(pk.name)} COLLATE ${quoteIdentifier(pk.collation)}`
	const valueExpr = (key: StorageSqlKeyValue) =>
		key.kind === 'int64' ? 'CAST(? AS INTEGER)' : '?'
	const values = keys.map(decodeKeyValue)
	if (primaryKey.length === 1) {
		const pk = primaryKey[0]!
		return {
			clause: `${columnExpr(pk)} ${pk.desc ? '<' : '>'} ${valueExpr(keys[0]!)}`,
			params: [values[0]!],
		}
	}
	if (primaryKey.every((pk) => !pk.desc)) {
		return {
			clause: `(${primaryKey.map(columnExpr).join(', ')}) > (${keys.map(valueExpr).join(', ')})`,
			params: [...values],
		}
	}
	if (primaryKey.every((pk) => pk.desc)) {
		return {
			clause: `(${primaryKey.map(columnExpr).join(', ')}) < (${keys.map(valueExpr).join(', ')})`,
			params: [...values],
		}
	}
	const branches: Array<string> = []
	const params: Array<StorageSqlValue> = []
	for (let index = 0; index < primaryKey.length; index += 1) {
		const terms: Array<string> = []
		for (let prefix = 0; prefix < index; prefix += 1) {
			terms.push(
				`${columnExpr(primaryKey[prefix]!)} = ${valueExpr(keys[prefix]!)}`,
			)
			params.push(values[prefix]!)
		}
		const current = primaryKey[index]!
		terms.push(
			`${columnExpr(current)} ${current.desc ? '<' : '>'} ${valueExpr(keys[index]!)}`,
		)
		params.push(values[index]!)
		branches.push(`(${terms.join(' AND ')})`)
	}
	return { clause: branches.join(' OR '), params }
}

/**
 * One page of a table's rows. Rowid tables page by rowid and keep it, so a
 * restore preserves row identity and INTEGER PRIMARY KEY values; WITHOUT ROWID
 * tables page by primary-key continuation cursor in primary-key order.
 */
export function readStorageSqlRowsPage(
	exec: StorageSqlExec,
	input: {
		table: string
		cursor: StorageSqlCursor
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
		// Preserve the legacy unordered OFFSET scan and numeric cursor stream
		// for in-flight rolling-deploy transfers that started on an older worker.
		// Permanent: serialized transfer cursors may span worker deploys.
		if (typeof input.cursor === 'number') {
			const records = exec(
				`SELECT ${columnList} FROM ${quoted} LIMIT ? OFFSET ?`,
				pageSize + 1,
				input.cursor,
			).toArray()
			const page = boundRows(records, pageSize, input.maxBytes)
			return {
				columns,
				rows: page.map((record) =>
					columns.map((column) => record[column] ?? null),
				),
				rowids: null,
				nextCursor:
					records.length > page.length ? input.cursor + page.length : null,
			}
		}
		const pkIntSelectList = plan.primaryKey
			.map(
				(pk) =>
					`CASE WHEN typeof(${quoteIdentifier(pk.name)}) = 'integer' THEN CAST(${quoteIdentifier(pk.name)} AS TEXT) END AS ${quoteIdentifier(pk.intTextAlias)}`,
			)
			.join(', ')
		const selectList = pkIntSelectList
			? `${columnList}, ${pkIntSelectList}`
			: columnList
		const orderBy = plan.primaryKey
			.map(
				(pk) =>
					`${quoteIdentifier(pk.name)} COLLATE ${quoteIdentifier(pk.collation)} ${pk.desc ? 'DESC' : 'ASC'}`,
			)
			.join(', ')
		let records: Array<Record<string, StorageSqlValue>>
		if (input.cursor === null) {
			records = exec(
				`SELECT ${selectList} FROM ${quoted} ORDER BY ${orderBy} LIMIT ?`,
				pageSize + 1,
			).toArray()
		} else {
			if (input.cursor.key.length !== plan.primaryKey.length) {
				throw new Error(
					`Storage SQL key cursor length mismatch for ${plan.name}.`,
				)
			}
			const { clause, params } = buildKeysetWhereClause(
				plan.primaryKey,
				input.cursor.key,
			)
			records = exec(
				`SELECT ${selectList} FROM ${quoted} WHERE ${clause} ORDER BY ${orderBy} LIMIT ?`,
				...params,
				pageSize + 1,
			).toArray()
		}
		const page = boundRows(records, pageSize, input.maxBytes)
		const last = page.at(-1)
		return {
			columns,
			rows: page.map((record) =>
				columns.map((column) => record[column] ?? null),
			),
			rowids: null,
			nextCursor:
				records.length > page.length && last !== undefined
					? {
							key: plan.primaryKey.map((pk) =>
								encodeKeyValue(last[pk.name] ?? null, last[pk.intTextAlias]),
							),
						}
					: null,
		}
	}
	if (input.cursor !== null && typeof input.cursor !== 'number') {
		throw new Error(
			`Storage SQL rowid table ${plan.name} requires a numeric cursor.`,
		)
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
