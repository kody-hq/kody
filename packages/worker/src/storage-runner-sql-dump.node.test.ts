import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	exportStorageSqlSchema,
	countStorageSqlRows,
	finishStorageSqlImport,
	readStorageSqlRowsPage,
	readStorageSqlSchema,
	stageStorageSqlRows,
	type StorageSqlCursor,
	type StorageSqlExec,
	type StorageSqlStagedTable,
	type StorageSqlValue,
} from './storage-runner-sql-dump.ts'

function toSqliteParams(
	params: ReadonlyArray<StorageSqlValue>,
): Array<SQLInputValue> {
	// Node 26.5's node:sqlite rejects raw ArrayBuffer parameters and requires
	// an ArrayBufferView such as Uint8Array.
	return params.map((param) =>
		param instanceof ArrayBuffer ? new Uint8Array(param) : param,
	)
}

function createExec(db: DatabaseSync): StorageSqlExec {
	return (query, ...params) => {
		const statement = db.prepare(query)
		const sqliteParams = toSqliteParams(params)
		const isRead = /^\s*(select|pragma|with)\b/i.test(query)
		const rows = isRead
			? (statement.all(...sqliteParams) as Array<
					Record<string, StorageSqlValue>
				>)
			: (statement.run(...sqliteParams), [])
		const columnNames = isRead
			? statement.columns().map((column) => column.name)
			: []
		return { toArray: () => rows, columnNames }
	}
}

function copyAll(
	source: StorageSqlExec,
	targetDb: DatabaseSync,
	pageSize = 2,
	target = createExec(targetDb),
) {
	const schema = exportStorageSqlSchema(source)
	const tables: Array<StorageSqlStagedTable> = []
	for (const object of schema) {
		if (object.type !== 'table') continue
		const stagingTable = `kody_staged_${tables.length}`
		let staged: StorageSqlStagedTable | undefined
		let cursor: StorageSqlCursor = null
		do {
			const page = readStorageSqlRowsPage(source, {
				table: object.name,
				cursor,
				pageSize,
			})
			if (page.rows.length > 0) {
				if (!staged) {
					staged = {
						table: object.name,
						stagingTable,
						columns: page.columns,
						hasRowids: page.rowids !== null,
					}
					tables.push(staged)
				}
				stageStorageSqlRows(target, {
					...staged,
					rows: page.rows,
					rowids: page.rowids,
				})
			}
			cursor = page.nextCursor
		} while (cursor !== null)
	}
	targetDb.exec('BEGIN')
	try {
		finishStorageSqlImport(target, { objects: schema, tables })
		targetDb.exec('COMMIT')
	} catch (error) {
		targetDb.exec('ROLLBACK')
		throw error
	}
}

test('returns one large row without folding in the next row', () => {
	const db = new DatabaseSync(':memory:')
	db.exec('CREATE TABLE notes (body TEXT)')
	const body = 'x'.repeat(3 * 1024 * 1024)
	db.prepare('INSERT INTO notes VALUES (?), (?)').run(body, 'next')
	const exec = createExec(db)
	const first = readStorageSqlRowsPage(exec, {
		table: 'notes',
		cursor: null,
		maxBytes: 2 * 1024 * 1024,
	})
	expect(first.rows).toEqual([[body]])
	expect(first.rowids).toEqual([1])
	expect(first.nextCursor).toBe(1)
	expect(
		readStorageSqlRowsPage(exec, {
			table: 'notes',
			cursor: first.nextCursor,
			maxBytes: 2 * 1024 * 1024,
		}),
	).toMatchObject({ rows: [['next']], rowids: [2], nextCursor: null })
})

test('copies tables, indexes, triggers, and rows with stable rowids', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	const source = createExec(sourceDb)
	const target = createExec(targetDb)
	sourceDb.exec(`
		CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL, blob BLOB);
		CREATE INDEX notes_body ON notes (body);
		CREATE TABLE tags (name TEXT PRIMARY KEY, uses INTEGER) WITHOUT ROWID;
		CREATE TABLE audit (note_id INTEGER);
		CREATE TRIGGER notes_audit AFTER INSERT ON notes BEGIN
			INSERT INTO audit (note_id) VALUES (new.id);
		END;
	`)
	for (const id of [3, 7, 9, 20, 41]) {
		sourceDb
			.prepare('INSERT INTO notes (id, body, blob) VALUES (?, ?, ?)')
			.run(id, `note ${id}`, new Uint8Array([id, 1, 2]))
	}
	sourceDb.prepare(`INSERT INTO tags VALUES ('a', 1), ('b', 2), ('c', 3)`).run()

	copyAll(source, targetDb)

	expect(countStorageSqlRows(target)).toEqual(countStorageSqlRows(source))
	expect(countStorageSqlRows(target)).toEqual({ audit: 5, notes: 5, tags: 3 })
	expect(
		targetDb.prepare('SELECT id, body, blob FROM notes ORDER BY id').all(),
	).toEqual(
		sourceDb.prepare('SELECT id, body, blob FROM notes ORDER BY id').all(),
	)
	expect(
		readStorageSqlSchema(target).map(({ type, name }) => `${type}:${name}`),
	).toEqual([
		'table:audit',
		'table:notes',
		'table:tags',
		'index:notes_body',
		'trigger:notes_audit',
	])
	targetDb.prepare(`INSERT INTO notes (id, body) VALUES (100, 'later')`).run()
	expect(countStorageSqlRows(target).audit).toBe(6)
})

test('refuses to replay a schema into storage that already has tables', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	sourceDb.exec('CREATE TABLE a (x)')
	targetDb.exec('CREATE TABLE b (y)')
	expect(() =>
		finishStorageSqlImport(createExec(targetDb), {
			objects: readStorageSqlSchema(createExec(sourceDb)),
			tables: [],
		}),
	).toThrow('Target storage already has SQL tables.')
})

test('promotes a large staged table under a page cap that cannot fit two copies', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	targetDb.exec('PRAGMA page_size = 1024; PRAGMA max_page_count = 80')
	sourceDb.exec(`
		CREATE TABLE notes (body TEXT);
		WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 120)
		INSERT INTO notes SELECT printf('%0450d', i) FROM n;
	`)

	copyAll(createExec(sourceDb), targetDb, 8)

	expect(
		targetDb.prepare('SELECT rowid, body FROM notes ORDER BY rowid').all(),
	).toEqual(
		sourceDb.prepare('SELECT rowid, body FROM notes ORDER BY rowid').all(),
	)
	expect(
		readStorageSqlSchema(createExec(targetDb)).map(({ name }) => name),
	).toEqual(['notes'])
})

function dumpTable(db: DatabaseSync, table: string) {
	return db.prepare(`SELECT _rowid_ AS rid, * FROM "${table}" ORDER BY 1`).all()
}

test('preserves user columns that collide with rowid names and the rowid alias', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	sourceDb.exec(`
		CREATE TABLE legacy (__kody_rowid INTEGER, body TEXT);
		CREATE TABLE dup (ROWID INTEGER, body TEXT);
		CREATE TABLE keyed (id INTEGER PRIMARY KEY, body TEXT);
		CREATE TABLE both_names (rowid TEXT, __kody_rowid TEXT, body TEXT);
	`)
	sourceDb.exec(`INSERT INTO legacy VALUES (42, 'a'), (NULL, 'b'), (7, 'c')`)
	for (let index = 0; index < 9; index += 1) {
		sourceDb.prepare('INSERT INTO dup VALUES (1, ?)').run(`row ${index}`)
	}
	for (const id of [5, 9, 300]) {
		sourceDb.prepare('INSERT INTO keyed VALUES (?, ?)').run(id, `key ${id}`)
	}
	sourceDb.exec(`INSERT INTO both_names VALUES ('r', 'k', 'x')`)
	sourceDb.exec(`DELETE FROM legacy WHERE body = 'b'`)

	copyAll(createExec(sourceDb), targetDb, 8)

	for (const table of ['legacy', 'dup', 'keyed', 'both_names']) {
		expect(dumpTable(targetDb, table)).toEqual(dumpTable(sourceDb, table))
	}
	expect(dumpTable(targetDb, 'dup')).toHaveLength(9)
	expect(dumpTable(targetDb, 'legacy')).toEqual([
		{ rid: 1, __kody_rowid: 42, body: 'a' },
		{ rid: 3, __kody_rowid: 7, body: 'c' },
	])
})

test('refuses before writing when every rowid spelling is a declared column', () => {
	const sourceDb = new DatabaseSync(':memory:')
	sourceDb.exec('CREATE TABLE shadowed (rowid, _ROWID_, oid)')
	expect(() => exportStorageSqlSchema(createExec(sourceDb))).toThrow(
		'declares columns named rowid, _rowid_, and oid',
	)
})

test('keeps AUTOINCREMENT high-water marks after deleted rows', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	sourceDb.exec(`
		CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT);
		CREATE TABLE emptied (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT);
		CREATE TABLE plain (id INTEGER PRIMARY KEY, body TEXT);
		INSERT INTO events (body) VALUES ('a'), ('b'), ('c');
		DELETE FROM events WHERE id = 3;
		INSERT INTO emptied (body) VALUES ('a'), ('b');
		DELETE FROM emptied;
		INSERT INTO plain (body) VALUES ('a'), ('b');
		DELETE FROM plain WHERE id = 2;
	`)

	copyAll(createExec(sourceDb), targetDb)

	const sequences = (db: DatabaseSync) =>
		db.prepare('SELECT name, seq FROM sqlite_sequence ORDER BY name').all()
	expect(sequences(targetDb)).toEqual(sequences(sourceDb))
	for (const db of [sourceDb, targetDb]) {
		db.exec(`
			INSERT INTO events (body) VALUES ('next');
			INSERT INTO emptied (body) VALUES ('next');
			INSERT INTO plain (body) VALUES ('next');
		`)
	}
	for (const table of ['events', 'emptied', 'plain']) {
		expect(dumpTable(targetDb, table)).toEqual(dumpTable(sourceDb, table))
	}
	expect(
		targetDb.prepare(`SELECT id FROM events WHERE body = 'next'`).get(),
	).toEqual({ id: 4 })
	expect(
		targetDb.prepare(`SELECT id FROM emptied WHERE body = 'next'`).get(),
	).toEqual({ id: 3 })
	expect(
		targetDb.prepare(`SELECT id FROM plain WHERE body = 'next'`).get(),
	).toEqual({ id: 2 })
})

test('omits generated columns and lets the target recompute them', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	sourceDb.exec(`
		CREATE TABLE measures (
			id INTEGER PRIMARY KEY,
			base INTEGER,
			doubled INTEGER GENERATED ALWAYS AS (base * 2) STORED,
			label TEXT GENERATED ALWAYS AS ('#' || id) VIRTUAL
		);
		CREATE INDEX measures_doubled ON measures (doubled);
		CREATE TABLE keyed (
			name TEXT PRIMARY KEY,
			base INTEGER,
			upper_name TEXT GENERATED ALWAYS AS (upper(name)) STORED
		) WITHOUT ROWID;
	`)
	for (const base of [1, null, 3, 4, null]) {
		sourceDb.prepare('INSERT INTO measures (base) VALUES (?)').run(base)
	}
	for (const name of ['a', 'b', 'c']) {
		sourceDb
			.prepare('INSERT INTO keyed (name, base) VALUES (?, ?)')
			.run(name, 1)
	}

	copyAll(createExec(sourceDb), targetDb, 2)

	expect(dumpTable(targetDb, 'measures')).toEqual(
		dumpTable(sourceDb, 'measures'),
	)
	expect(targetDb.prepare('SELECT * FROM keyed ORDER BY name').all()).toEqual(
		sourceDb.prepare('SELECT * FROM keyed ORDER BY name').all(),
	)
	expect(
		readStorageSqlRowsPage(createExec(sourceDb), {
			table: 'measures',
			cursor: null,
		}).columns,
	).toEqual(['id', 'base'])
})

test('copies virtual tables through their rowid', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	sourceDb.exec(`
		CREATE VIRTUAL TABLE docs USING fts5(title, body);
		INSERT INTO docs (rowid, title, body) VALUES (4, 'a', 'alpha'), (9, 'b', 'beta');
	`)
	copyAll(createExec(sourceDb), targetDb)
	expect(
		targetDb
			.prepare(`SELECT rowid, title FROM docs WHERE docs MATCH 'beta'`)
			.all(),
	).toEqual([{ rowid: 9, title: 'b' }])
})

function countingExec(db: DatabaseSync) {
	const queries: Array<string> = []
	const inner = createExec(db)
	const exec: StorageSqlExec = (query, ...params) => {
		queries.push(query)
		return inner(query, ...params)
	}
	return { exec, queries }
}

const isFullSchemaScan = (query: string) =>
	/PRAGMA table_list\s*$/.test(query) || query.includes('WHERE sql IS NOT NULL')

test('reuses table layouts across pages instead of rescanning the schema', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	sourceDb.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)')
	const insert = sourceDb.prepare('INSERT INTO notes (body) VALUES (?)')
	for (let index = 0; index < 800; index += 1) insert.run(`note ${index}`)
	const source = countingExec(sourceDb)
	const target = countingExec(targetDb)

	copyAll(source.exec, targetDb, 8, target.exec)

	expect(dumpTable(targetDb, 'notes')).toEqual(dumpTable(sourceDb, 'notes'))
	const all = [...source.queries, ...target.queries]
	expect(all.filter(isFullSchemaScan).length).toBeLessThanOrEqual(6)
	expect(
		all.filter((query) => query.includes('pragma_table_xinfo')),
	).toHaveLength(2)
	const pageReads = source.queries.filter((query) =>
		query.startsWith('SELECT rowid AS'),
	)
	expect(pageReads).toHaveLength(100)
	expect(source.queries.length).toBeLessThanOrEqual(pageReads.length * 2 + 10)
	// Staged inserts, one staging CREATE per page, three statements per promotion batch.
	expect(target.queries.length).toBeLessThanOrEqual(800 + 100 + 300 + 20)
})

test('a schema change between pages refreshes the cached table layout', () => {
	const db = new DatabaseSync(':memory:')
	const exec = createExec(db)
	db.exec(`
		CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);
		INSERT INTO notes (body) VALUES ('a'), ('b'), ('c');
	`)
	const first = readStorageSqlRowsPage(exec, {
		table: 'notes',
		cursor: null,
		pageSize: 2,
	})
	expect(first.columns).toEqual(['id', 'body'])
	db.exec(`ALTER TABLE notes ADD COLUMN extra TEXT DEFAULT 'x'`)
	const second = readStorageSqlRowsPage(exec, {
		table: 'notes',
		cursor: first.nextCursor,
		pageSize: 2,
	})
	expect(second).toEqual({
		columns: ['id', 'body', 'extra'],
		rows: [[3, 'c', 'x']],
		rowids: [3],
		nextCursor: null,
	})
	db.exec('DROP TABLE notes')
	expect(() =>
		readStorageSqlRowsPage(exec, { table: 'notes', cursor: null }),
	).toThrow('Storage SQL table notes does not exist.')
})

test('refuses to promote rowid table rows staged without their rowids', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	sourceDb.exec(`
		CREATE TABLE notes (body TEXT);
		INSERT INTO notes VALUES ('a'), ('b');
		DELETE FROM notes WHERE body = 'a';
	`)
	const source = createExec(sourceDb)
	const target = createExec(targetDb)
	const page = readStorageSqlRowsPage(source, { table: 'notes', cursor: null })
	const staged = {
		table: 'notes',
		stagingTable: 'kody_staged_0',
		columns: page.columns,
	}
	stageStorageSqlRows(target, { ...staged, rows: page.rows })
	expect(() =>
		finishStorageSqlImport(target, {
			objects: exportStorageSqlSchema(source),
			tables: [staged],
		}),
	).toThrow('Storage SQL rows for notes arrived without rowids.')
})

test('ignores sqlite_sequence rows for tables without AUTOINCREMENT', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	sourceDb.exec(`
		CREATE TABLE gone (id INTEGER PRIMARY KEY AUTOINCREMENT);
		DROP TABLE gone;
		CREATE TABLE plain (
			id INTEGER PRIMARY KEY, /* AUTOINCREMENT */
			body TEXT DEFAULT 'AUTOINCREMENT',
			"autoincrement" TEXT -- AUTOINCREMENT
		);
		INSERT INTO plain (body) VALUES ('a');
		INSERT INTO sqlite_sequence (name, seq) VALUES ('plain', 50);
	`)

	copyAll(createExec(sourceDb), targetDb)

	expect(dumpTable(targetDb, 'plain')).toEqual(dumpTable(sourceDb, 'plain'))
	expect(
		exportStorageSqlSchema(createExec(sourceDb)).find(
			({ name }) => name === 'plain',
		),
	).not.toHaveProperty('sequence')
})

test('pages WITHOUT ROWID tables with composite, DESC, and BLOB primary keys by keyset cursor without OFFSET', () => {
	const sourceDb = new DatabaseSync(':memory:')
	const targetDb = new DatabaseSync(':memory:')
	sourceDb.exec(`
		CREATE TABLE kv_asc (
			ns TEXT,
			seq INTEGER,
			raw BLOB,
			val TEXT,
			PRIMARY KEY (ns, seq, raw)
		) WITHOUT ROWID;
		CREATE TABLE kv_mixed (
			ns TEXT,
			rank INTEGER,
			code TEXT COLLATE NOCASE,
			val TEXT,
			PRIMARY KEY (ns ASC, rank DESC, code ASC)
		) WITHOUT ROWID;
	`)
	const insertAsc = sourceDb.prepare(
		'INSERT INTO kv_asc (ns, seq, raw, val) VALUES (?, ?, ?, ?)',
	)
	for (const ns of ['a', 'b']) {
		for (const seq of [1, 2]) {
			for (const b of [1, 2]) {
				insertAsc.run(ns, seq, new Uint8Array([b, seq]), `${ns}-${seq}-${b}`)
			}
		}
	}
	const insertMixed = sourceDb.prepare(
		'INSERT INTO kv_mixed (ns, rank, code, val) VALUES (?, ?, ?, ?)',
	)
	for (const [ns, rank, code, val] of [
		['a', 10, 'alpha', '1'],
		['a', 10, 'Beta', '2'],
		['a', 5, 'gamma', '3'],
		['b', 20, 'delta', '4'],
		['b', 1, 'epsilon', '5'],
	] as const) {
		insertMixed.run(ns, rank, code, val)
	}

	const queries: Array<string> = []
	const baseExec = createExec(sourceDb)
	const trackedExec: StorageSqlExec = (query, ...params) => {
		if (/^SELECT/i.test(query) && /FROM "(kv_asc|kv_mixed)"/.test(query)) {
			queries.push(query)
		}
		return baseExec(query, ...params)
	}

	for (const table of ['kv_asc', 'kv_mixed']) {
		let cursor: StorageSqlCursor = null
		const seen: Array<Array<StorageSqlValue>> = []
		let pages = 0
		do {
			const page = readStorageSqlRowsPage(trackedExec, {
				table,
				cursor,
				pageSize: 2,
			})
			seen.push(...page.rows)
			pages += 1
			// Round-trip the continuation cursor through JSON like stage-storage does.
			cursor =
				page.nextCursor === null
					? null
					: (JSON.parse(JSON.stringify(page.nextCursor)) as StorageSqlCursor)
		} while (cursor !== null)
		expect(pages).toBeGreaterThan(2)
		expect(seen).toHaveLength(table === 'kv_asc' ? 8 : 5)
	}

	expect(queries.length).toBeGreaterThan(4)
	for (const query of queries) {
		expect(query).not.toMatch(/\bOFFSET\b/i)
	}

	// Verify full copy produces identical rows on the target.
	copyAll(createExec(sourceDb), targetDb, 2)
	expect(
		targetDb
			.prepare('SELECT ns, seq, raw, val FROM kv_asc ORDER BY ns, seq, raw')
			.all(),
	).toEqual(
		sourceDb
			.prepare('SELECT ns, seq, raw, val FROM kv_asc ORDER BY ns, seq, raw')
			.all(),
	)
	expect(
		targetDb
			.prepare(
				'SELECT ns, rank, code, val FROM kv_mixed ORDER BY ns ASC, rank DESC, code COLLATE NOCASE ASC',
			)
			.all(),
	).toEqual(
		sourceDb
			.prepare(
				'SELECT ns, rank, code, val FROM kv_mixed ORDER BY ns ASC, rank DESC, code COLLATE NOCASE ASC',
			)
			.all(),
	)
})

test('WITHOUT ROWID keyset paging preserves non-finite REAL keys, 64-bit integer keys, and legacy numeric offset scans', () => {
	const db = new DatabaseSync(':memory:')
	db.exec(`
		CREATE TABLE real_keys (k REAL PRIMARY KEY, v TEXT) WITHOUT ROWID;
		INSERT INTO real_keys VALUES (-9e999, 'neg-inf'), (-1.5, 'neg'), (0.0, 'zero'), (9e999, 'pos-inf');

		CREATE TABLE big_int_keys (id INTEGER PRIMARY KEY, label TEXT) WITHOUT ROWID;
		INSERT INTO big_int_keys VALUES
			(9007199254740992, 'r0'),
			(9007199254740993, 'r1'),
			(9007199254740994, 'r2'),
			(9007199254740995, 'r3'),
			(9007199254740996, 'r4'),
			(9007199254740997, 'r5'),
			(9007199254740998, 'r6'),
			(9007199254740999, 'r7'),
			(9007199254741000, 'r8'),
			(9007199254741001, 'r9');

		CREATE TABLE legacy_idx (id TEXT PRIMARY KEY, v INTEGER, w INTEGER) WITHOUT ROWID;
		CREATE INDEX legacy_idx_vw ON legacy_idx (v, w, id);
		INSERT INTO legacy_idx VALUES ('a', 3, 3), ('b', 2, 2), ('c', 1, 1);
	`)
	const exec = createExec(db)

	// 1. Non-finite REAL keys survive JSON round-trip without truncating remaining rows.
	let cursor: StorageSqlCursor = null
	const realLabels: Array<StorageSqlValue> = []
	do {
		const page = readStorageSqlRowsPage(exec, {
			table: 'real_keys',
			cursor,
			pageSize: 1,
		})
		for (const row of page.rows) realLabels.push(row[1]!)
		cursor =
			page.nextCursor === null
				? null
				: (JSON.parse(JSON.stringify(page.nextCursor)) as StorageSqlCursor)
	} while (cursor !== null)
	expect(realLabels).toEqual(['neg-inf', 'neg', 'zero', 'pos-inf'])

	// 2. Large 64-bit integer keys above MAX_SAFE_INTEGER page without skipping rows
	// even when the SQLite driver rounds returned integer columns to JS number (like DO SQLite).
	const doRoundingExec: StorageSqlExec = (query, ...params) => {
		const statement = db.prepare(query)
		statement.setReadBigInts(true)
		const rows = statement
			.all(...toSqliteParams(params))
			.map((row) =>
				Object.fromEntries(
					Object.entries(row).map(([key, value]) => [
						key,
						typeof value === 'bigint' ? Number(value) : value,
					]),
				),
			) as Array<Record<string, StorageSqlValue>>
		return {
			toArray: () => rows,
			columnNames: rows[0] ? Object.keys(rows[0]) : [],
		}
	}
	cursor = null
	const bigIntLabels: Array<StorageSqlValue> = []
	do {
		const page = readStorageSqlRowsPage(doRoundingExec, {
			table: 'big_int_keys',
			cursor,
			pageSize: 8,
		})
		for (const row of page.rows) bigIntLabels.push(row[1]!)
		cursor =
			page.nextCursor === null
				? null
				: (JSON.parse(JSON.stringify(page.nextCursor)) as StorageSqlCursor)
	} while (cursor !== null)
	expect(bigIntLabels).toEqual([
		'r0',
		'r1',
		'r2',
		'r3',
		'r4',
		'r5',
		'r6',
		'r7',
		'r8',
		'r9',
	])

	// 3. Legacy numeric offset cursors preserve original unordered scan and numeric cursors.
	const legacyFirst = db
		.prepare('SELECT "id", "v", "w" FROM "legacy_idx" LIMIT ? OFFSET ?')
		.all(1, 0) as Array<{ id: string }>
	const legacyRest: Array<string> = []
	let legacyCursor: StorageSqlCursor = 1
	while (legacyCursor !== null) {
		const page = readStorageSqlRowsPage(exec, {
			table: 'legacy_idx',
			cursor: legacyCursor,
			pageSize: 1,
		})
		for (const row of page.rows) legacyRest.push(String(row[0]))
		if (page.nextCursor !== null) {
			expect(typeof page.nextCursor).toBe('number')
		}
		legacyCursor = page.nextCursor
	}
	expect([legacyFirst[0]!.id, ...legacyRest].sort()).toEqual(['a', 'b', 'c'])

	// 4. Mixed integer and text keys in an affinityless WITHOUT ROWID table:
	// unary `+` on CAST(? AS INTEGER) strips INTEGER affinity so text `'0'`
	// is not coerced to numeric `0` when paging past integer `1`.
	db.exec(`CREATE TABLE mixed_affinity (k PRIMARY KEY, v TEXT) WITHOUT ROWID`)
	db.prepare('INSERT INTO mixed_affinity (k, v) VALUES (?, ?)').run(1, 'int-1')
	db.prepare('INSERT INTO mixed_affinity (k, v) VALUES (?, ?)').run(
		'0',
		'text-0',
	)
	const mixedRows: Array<Array<StorageSqlValue>> = []
	let mixedCursor: StorageSqlCursor = null
	for (;;) {
		const page = readStorageSqlRowsPage(exec, {
			table: 'mixed_affinity',
			cursor: mixedCursor,
			pageSize: 1,
		})
		mixedRows.push(...page.rows)
		if (page.nextCursor === null) break
		mixedCursor = JSON.parse(
			JSON.stringify(page.nextCursor),
		) as StorageSqlCursor
	}
	expect(mixedRows).toEqual([
		[1, 'int-1'],
		['0', 'text-0'],
	])
})
