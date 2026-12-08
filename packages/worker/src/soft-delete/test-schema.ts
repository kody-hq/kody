import { softDeleteTables } from './tables.ts'

export function isDuplicateColumnError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	return message.includes('duplicate column name')
}

function isMissingTableError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	return message.includes('no such table')
}

/**
 * Workers-unit D1 does not apply migrations. Add `deleted_at` to tables that
 * production code filters with liveDeletedAtSql.
 */
export async function ensureSoftDeleteTestColumns(
	db: D1Database,
	tables: ReadonlyArray<string> = softDeleteTables,
) {
	for (const table of tables) {
		try {
			await db.prepare(`ALTER TABLE ${table} ADD COLUMN deleted_at TEXT`).run()
		} catch (error) {
			// Column already present, or this test schema does not create the table.
			if (!isDuplicateColumnError(error) && !isMissingTableError(error)) {
				throw error
			}
		}
	}
}
