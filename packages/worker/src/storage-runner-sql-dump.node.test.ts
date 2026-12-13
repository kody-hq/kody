import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	countStorageSqlRows,
	finishStorageSqlImport,
	readStorageSqlRowsPage,
	readStorageSqlSchema,
	stageStorageSqlRows,
	type StorageSqlExec,
	type StorageSqlStagedTable,
	type StorageSqlValue,
} from './storage-runner-sql-dump.ts'

function createExec(db: DatabaseSync): StorageSqlExec {
	return (query, ...params) => {
		const statement = db.prepare(query)
		const isRead = /^\s*(select|pragma|with)\b/i.test(query)
		const rows = isRead
			? (statement.all(...(params as Array<SQLInputValue>)) as Array<
					Record<string, StorageSqlValue>
				>)
			: (statement.run(...(params as Array<SQLInputValue>)), [])
		const columnNames = isRead
			? statement.columns().map((column) => column.name)
			: []
		return { toArray: () => rows, columnNames }
	}
}

function copyAll(source: StorageSqlExec, targetDb: DatabaseSync, pageSize = 2) {
	const target = createExec(targetDb)
	const schema = readStorageSqlSchema(source)
	const tables: Array<StorageSqlStagedTable> = []
	for (const object of schema) {
		if (object.type !== 'table') continue
		const stagingTable = `kody_staged_${tables.length}`
		let staged: StorageSqlStagedTable | undefined
		let cursor: number | null = null
		do {
			const page = readStorageSqlRowsPage(source, {
				table: object.name,
				cursor,
				pageSize,
			})
			if (page.rows.length > 0) {
				if (!staged) {
					staged = { table: object.name, stagingTable, columns: page.columns }
					tables.push(staged)
				}
				stageStorageSqlRows(target, { ...staged, rows: page.rows })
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
