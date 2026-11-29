import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { softDeleteTables } from './tables.ts'

/**
 * Workers-unit D1 does not apply migrations. Add `deleted_at` to tables that
 * production code filters with liveDeletedAtSql.
 */
export const ensureSoftDeleteTestColumns = Effect.fn(
	'soft-delete.ensureTestColumns',
)(function* (db: D1Database, tables: ReadonlyArray<string> = softDeleteTables) {
	for (const table of tables) {
		// Column already present on CREATE TABLE or a prior ensure call.
		yield* d1('soft-delete.addTestColumn', () =>
			db.prepare(`ALTER TABLE ${table} ADD COLUMN deleted_at TEXT`).run(),
		).pipe(Effect.ignore)
	}
})
