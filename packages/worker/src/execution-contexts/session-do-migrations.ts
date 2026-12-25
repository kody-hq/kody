import {
	addColumnIfMissing,
	type DoMigration,
} from '#worker/durable-object-migrations.ts'

/**
 * Schema for `ExecutionContextSessionV1` storage. Append new migrations; the
 * ids are recorded in each object's `_migrations` table.
 */
export const sessionDoMigrations: ReadonlyArray<DoMigration> = [
	{
		id: '0001-base-tables',
		up(sql) {
			sql.exec(
				`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
			)
			sql.exec(
				`CREATE TABLE IF NOT EXISTS tickets (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)`,
			)
			sql.exec(
				`CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)`,
			)
			sql.exec(`CREATE TABLE IF NOT EXISTS runs (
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
				created_at INTEGER NOT NULL
			)`)
			sql.exec(`CREATE TABLE IF NOT EXISTS history (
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
				PRIMARY KEY (run_id, attempt)
			)`)
			sql.exec(`CREATE TABLE IF NOT EXISTS queued (
				run_id TEXT PRIMARY KEY,
				request_json TEXT NOT NULL,
				lease_json TEXT NOT NULL,
				run_record_json TEXT,
				requires_json TEXT NOT NULL,
				position INTEGER NOT NULL,
				expires_at INTEGER NOT NULL,
				created_at INTEGER NOT NULL
			)`)
			sql.exec(`CREATE TABLE IF NOT EXISTS parent_run_records (
				run_id TEXT PRIMARY KEY,
				handle_json TEXT NOT NULL
			)`)
			sql.exec(`CREATE TABLE IF NOT EXISTS audit (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				at INTEGER NOT NULL,
				event TEXT NOT NULL,
				actor_user_id TEXT,
				actor_handle TEXT,
				org_id TEXT,
				detail_json TEXT
			)`)
			sql.exec(
				`CREATE INDEX IF NOT EXISTS history_dispatched ON history (dispatched_at)`,
			)
			sql.exec(
				`CREATE INDEX IF NOT EXISTS runs_state_deadline ON runs (state, deadline)`,
			)
			sql.exec(
				`CREATE INDEX IF NOT EXISTS runs_created_at ON runs (created_at)`,
			)
			sql.exec(
				`CREATE INDEX IF NOT EXISTS nonces_expires_at ON nonces (expires_at)`,
			)
			sql.exec(
				`CREATE INDEX IF NOT EXISTS tickets_expires_at ON tickets (expires_at)`,
			)
			sql.exec(`CREATE INDEX IF NOT EXISTS audit_at ON audit (at)`)
			sql.exec(
				`CREATE INDEX IF NOT EXISTS queued_expires_at ON queued (expires_at)`,
			)
		},
	},
	{
		// ready_sid: the socket that must send `run.ready` before the run
		// starts (NULL for a daemon that starts on `run.commit`). ready_at:
		// when it did. A lost run with ready_sid and no ready_at never started.
		id: '0002-runs-ready-handshake',
		up(sql) {
			addColumnIfMissing(sql, 'runs', 'ready_sid', 'TEXT')
			addColumnIfMissing(sql, 'runs', 'ready_at', 'INTEGER')
		},
	},
	{
		id: '0003-runs-hop-recording-parent',
		up(sql) {
			addColumnIfMissing(sql, 'runs', 'hop_recording_parent_json', 'TEXT')
		},
	},
	{
		id: '0004-history-failure-detail',
		up(sql) {
			addColumnIfMissing(sql, 'history', 'failure_reason', 'TEXT')
			addColumnIfMissing(sql, 'history', 'error_summary', 'TEXT')
		},
	},
	{
		// An ended queue entry must survive a reset until its record writes
		// finish, while never being eligible for dispatch again.
		id: '0005-queued-failures',
		up(sql) {
			sql.exec(`CREATE TABLE IF NOT EXISTS queued_failures (
				run_id TEXT PRIMARY KEY,
				run_record_json TEXT,
				message TEXT NOT NULL,
				name TEXT NOT NULL,
				reason TEXT
			)`)
		},
	},
	{
		// Keep a release tied to its original socket until the frame is sent.
		id: '0006-pending-aborts',
		up(sql) {
			sql.exec(`CREATE TABLE IF NOT EXISTS pending_aborts (
				run_id TEXT PRIMARY KEY,
				sid TEXT NOT NULL
			)`)
		},
	},
	{
		// Preview sessions may already have queued failures from before we
		// preserved the original outcome time across settlement retries.
		id: '0007-queued-failure-ended-at',
		up(sql) {
			addColumnIfMissing(sql, 'queued_failures', 'ended_at', 'INTEGER')
		},
	},
	{
		// A parent can arrive after the queue entry and the pending
		// notification are gone. Retain only the outcome, never the request.
		id: '0008-queued-outcomes',
		up(sql) {
			sql.exec(`CREATE TABLE IF NOT EXISTS queued_outcomes (
				run_id TEXT PRIMARY KEY,
				requester_user_id TEXT NOT NULL,
				message TEXT NOT NULL,
				name TEXT NOT NULL,
				reason TEXT,
				ended_at INTEGER NOT NULL,
				parent_run_id TEXT
			)`)
			sql.exec(
				'CREATE INDEX IF NOT EXISTS queued_outcomes_ended ON queued_outcomes (ended_at)',
			)
		},
	},
	{
		// Without a rowid or an expiry index, a nonce costs one row write to
		// add and one to delete. The name and columns stay, so code from
		// before this migration still works on the table. Live rows are kept.
		id: '0009-nonces-without-rowid',
		up(sql) {
			sql.exec(`CREATE TABLE nonces_next (
				nonce TEXT PRIMARY KEY,
				expires_at INTEGER NOT NULL
			) WITHOUT ROWID`)
			sql.exec(
				`INSERT INTO nonces_next (nonce, expires_at)
				 SELECT nonce, expires_at FROM nonces`,
			)
			sql.exec(`DROP TABLE nonces`)
			sql.exec(`ALTER TABLE nonces_next RENAME TO nonces`)
		},
	},
]
