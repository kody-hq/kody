import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	applyDoMigrations,
	tableColumnNames,
} from '#worker/durable-object-migrations.ts'
import { doSqlFromSqlite } from '#worker/test-support/do-sql-from-sqlite.ts'
import { sessionDoMigrations } from './session-do-migrations.ts'

const migrationIds = sessionDoMigrations.map((migration) => migration.id)

function expectCurrentSchema(db: DatabaseSync) {
	const sql = doSqlFromSqlite(db)
	expect(tableColumnNames(sql, 'runs')).toEqual(
		new Set([
			'run_id',
			'state',
			'lease_json',
			'deadline',
			'accept_by',
			'run_record_json',
			'result_json',
			'cancel_reason',
			'started_at',
			'ended_at',
			'created_at',
			'ready_sid',
			'ready_at',
			'hop_recording_parent_json',
		]),
	)
	expect(tableColumnNames(sql, 'queued_failures')).toEqual(
		new Set([
			'run_id',
			'run_record_json',
			'message',
			'name',
			'reason',
			'ended_at',
		]),
	)
	expect(tableColumnNames(sql, 'queued_outcomes')).toEqual(
		new Set([
			'run_id',
			'requester_user_id',
			'message',
			'name',
			'reason',
			'ended_at',
			'parent_run_id',
		]),
	)
	expect(tableColumnNames(sql, 'pending_aborts')).toEqual(
		new Set(['run_id', 'sid']),
	)
	const historyColumns = tableColumnNames(sql, 'history')
	expect(historyColumns.has('failure_reason')).toBe(true)
	expect(historyColumns.has('error_summary')).toBe(true)
	const indexes = db
		.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`)
		.all()
		.map((row) => row['name'])
	expect(indexes).toEqual(
		expect.arrayContaining([
			'history_dispatched',
			'runs_state_deadline',
			'queued_expires_at',
			'queued_outcomes_ended',
		]),
	)
}

test('a fresh session object gets the current schema and ledger', () => {
	const db = new DatabaseSync(':memory:')
	expect(applyDoMigrations(doSqlFromSqlite(db), sessionDoMigrations)).toEqual(
		migrationIds,
	)
	expectCurrentSchema(db)
	expect(applyDoMigrations(doSqlFromSqlite(db), sessionDoMigrations)).toEqual(
		[],
	)
})

test('an interrupted preview settlement survives adding the outcome time', () => {
	using db = new DatabaseSync(':memory:')
	const sql = doSqlFromSqlite(db)
	applyDoMigrations(sql, sessionDoMigrations.slice(0, 6))
	db.exec(
		"INSERT INTO queued_failures VALUES ('a', NULL, 'box paused', 'Unavailable', 'paused')",
	)
	expect(applyDoMigrations(sql, sessionDoMigrations)).toEqual(
		migrationIds.slice(6),
	)
	expect(
		db.prepare('SELECT run_id, reason, ended_at FROM queued_failures').all(),
	).toEqual([{ run_id: 'a', reason: 'paused', ended_at: null }])
})

test('live nonces survive losing the rowid, and code from before the change still works on the table', () => {
	using db = new DatabaseSync(':memory:')
	const sql = doSqlFromSqlite(db)
	const before = sessionDoMigrations.slice(0, 8)
	applyDoMigrations(sql, before)
	db.exec("INSERT INTO nonces VALUES ('b', 200), ('a', 100)")
	expect(applyDoMigrations(sql, sessionDoMigrations)).toEqual([
		'0009-nonces-without-rowid',
	])
	const rows = () =>
		db.prepare('SELECT nonce, expires_at FROM nonces ORDER BY nonce').all()
	expect(rows()).toEqual([
		{ nonce: 'a', expires_at: 100 },
		{ nonce: 'b', expires_at: 200 },
	])

	// A rollback: the shorter list changes nothing, and its statements run.
	expect(applyDoMigrations(sql, before)).toEqual([])
	db.prepare('DELETE FROM nonces WHERE expires_at <= ?').run(100)
	db.prepare('INSERT INTO nonces (nonce, expires_at) VALUES (?, ?)').run(
		'c',
		300,
	)
	expect(rows()).toEqual([
		{ nonce: 'b', expires_at: 200 },
		{ nonce: 'c', expires_at: 300 },
	])
	// Rolling forward again does not rebuild the table.
	expect(applyDoMigrations(sql, sessionDoMigrations)).toEqual([])
})

test('a session object from before the ledger keeps its rows and gains missing columns', () => {
	const db = new DatabaseSync(':memory:')
	db.exec(`CREATE TABLE runs (
		run_id TEXT PRIMARY KEY,
		state TEXT NOT NULL,
		lease_json TEXT NOT NULL,
		deadline INTEGER NOT NULL,
		accept_by INTEGER NOT NULL,
		run_record_json TEXT,
		result_json TEXT,
		cancel_reason TEXT,
		started_at INTEGER,
		ended_at INTEGER,
		created_at INTEGER NOT NULL,
		ready_sid TEXT
	)`)
	db.exec(`CREATE TABLE history (
		run_id TEXT NOT NULL,
		attempt INTEGER NOT NULL,
		requester_user_id TEXT NOT NULL,
		requester_handle TEXT,
		run_org_id TEXT NOT NULL,
		dispatched_at INTEGER NOT NULL,
		started_at INTEGER,
		ended_at INTEGER,
		outcome TEXT,
		cancel_reason TEXT,
		position INTEGER NOT NULL,
		ran_on TEXT,
		failure_reason TEXT,
		PRIMARY KEY (run_id, attempt)
	)`)
	db.exec(
		`INSERT INTO runs (run_id, state, lease_json, deadline, accept_by, created_at, ready_sid)
		 VALUES ('run-1', 'running', '{}', 10, 5, 1, 'sid-1')`,
	)

	expect(applyDoMigrations(doSqlFromSqlite(db), sessionDoMigrations)).toEqual(
		migrationIds,
	)
	expectCurrentSchema(db)
	expect(
		db.prepare(`SELECT run_id, ready_sid, ready_at FROM runs`).all(),
	).toEqual([{ run_id: 'run-1', ready_sid: 'sid-1', ready_at: null }])
})
