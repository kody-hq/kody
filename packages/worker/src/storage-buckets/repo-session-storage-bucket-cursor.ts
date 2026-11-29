import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'

/**
 * Workers-unit D1 does not apply SQL migrations; production deploy does.
 * CREATE TABLE IF NOT EXISTS keeps local workers-unit and node-sqlite
 * fixtures aligned with 0012-repo-session-storage-bucket-cursor.sql.
 */
const ensureRepoSessionStorageBucketCursorSchema = Effect.fn(
	'storage-buckets.ensureRepoSessionCursorSchema',
)(function* (db: D1Database) {
	yield* d1('storage-buckets.createRepoSessionCursorTable', () =>
		db
			.prepare(
				`CREATE TABLE IF NOT EXISTS repo_session_storage_bucket_cursor (
				singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
				position TEXT NOT NULL DEFAULT '',
				updated_at TEXT NOT NULL
			)`,
			)
			.run(),
	)
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('storage-buckets.initializeRepoSessionCursor', () =>
		db
			.prepare(
				`INSERT OR IGNORE INTO repo_session_storage_bucket_cursor
			(singleton, position, updated_at)
			VALUES (1, '', ?)`,
			)
			.bind(now)
			.run(),
	)
})

export const readRepoSessionStorageBucketCursor = Effect.fn(
	'storage-buckets.readRepoSessionCursor',
)(function* (db: D1Database) {
	yield* ensureRepoSessionStorageBucketCursorSchema(db)
	const row = yield* d1('storage-buckets.selectRepoSessionCursor', () =>
		db
			.prepare(
				`SELECT position FROM repo_session_storage_bucket_cursor
			WHERE singleton = 1`,
			)
			.first<{ position: string }>(),
	)
	return row?.position ?? ''
})

export const writeRepoSessionStorageBucketCursor = Effect.fn(
	'storage-buckets.writeRepoSessionCursor',
)(function* (input: { db: D1Database; position: string; now?: Date }) {
	yield* ensureRepoSessionStorageBucketCursorSchema(input.db)
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	yield* d1('storage-buckets.updateRepoSessionCursor', () =>
		input.db
			.prepare(
				`UPDATE repo_session_storage_bucket_cursor
			SET position = ?, updated_at = ?
			WHERE singleton = 1`,
			)
			.bind(input.position, now.toISOString())
			.run(),
	)
})
