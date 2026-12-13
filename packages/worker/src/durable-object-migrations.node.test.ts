import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	addColumnIfMissing,
	applyDoMigrations,
	tableColumnNames,
	type DoMigration,
} from '#worker/durable-object-migrations.ts'
import { doSqlFromSqlite } from '#worker/test-support/do-sql-from-sqlite.ts'

const migrations: Array<DoMigration> = [
	{
		id: '0001-items',
		up(sql) {
			sql.exec(`CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY)`)
		},
	},
	{
		id: '0002-items-label',
		up(sql) {
			addColumnIfMissing(sql, 'items', 'label', 'TEXT')
		},
	},
]

function appliedIds(db: DatabaseSync) {
	return db
		.prepare('SELECT id FROM _migrations ORDER BY rowid')
		.all()
		.map((row) => row['id'])
}

test('applies pending migrations once, in order, and records them', () => {
	const db = new DatabaseSync(':memory:')
	const sql = doSqlFromSqlite(db)

	expect(applyDoMigrations(sql, migrations, () => 42)).toEqual([
		'0001-items',
		'0002-items-label',
	])
	expect(tableColumnNames(sql, 'items')).toEqual(new Set(['id', 'label']))
	expect(db.prepare('SELECT id, applied_at FROM _migrations').all()).toEqual([
		{ id: '0001-items', applied_at: 42 },
		{ id: '0002-items-label', applied_at: 42 },
	])

	expect(applyDoMigrations(sql, migrations)).toEqual([])

	const next = [
		...migrations,
		{
			id: '0003-items-rank',
			up: (s: typeof sql) => addColumnIfMissing(s, 'items', 'rank', 'INTEGER'),
		},
	]
	expect(applyDoMigrations(sql, next)).toEqual(['0003-items-rank'])
	expect(appliedIds(db)).toEqual([
		'0001-items',
		'0002-items-label',
		'0003-items-rank',
	])
})

test('objects created before the ledger replay migrations over existing schema', () => {
	const db = new DatabaseSync(':memory:')
	db.exec(`CREATE TABLE items (id TEXT PRIMARY KEY, label TEXT)`)
	db.exec(`INSERT INTO items (id, label) VALUES ('a', 'kept')`)

	expect(applyDoMigrations(doSqlFromSqlite(db), migrations)).toEqual([
		'0001-items',
		'0002-items-label',
	])
	expect(db.prepare('SELECT id, label FROM items').all()).toEqual([
		{ id: 'a', label: 'kept' },
	])
})

test('a failing migration is not recorded and later migrations do not run', () => {
	const db = new DatabaseSync(':memory:')
	const sql = doSqlFromSqlite(db)
	const failing: Array<DoMigration> = [
		migrations[0]!,
		{
			id: '0002-broken',
			up() {
				throw new Error('boom')
			},
		},
		migrations[1]!,
	]

	expect(() => applyDoMigrations(sql, failing)).toThrow('boom')
	expect(appliedIds(db)).toEqual(['0001-items'])
	expect(tableColumnNames(sql, 'items').has('label')).toBe(false)
})

test('rejects duplicate or empty migration ids before running anything', () => {
	const db = new DatabaseSync(':memory:')
	const sql = doSqlFromSqlite(db)

	expect(() =>
		applyDoMigrations(sql, [migrations[0]!, migrations[0]!]),
	).toThrow('Duplicate Durable Object migration id: 0001-items')
	expect(() => applyDoMigrations(sql, [{ id: ' ', up() {} }])).toThrow(
		'migration id is empty',
	)
	expect(
		db.prepare(`SELECT name FROM sqlite_master WHERE name = 'items'`).all(),
	).toEqual([])
})
