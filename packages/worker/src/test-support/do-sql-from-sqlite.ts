import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { DoMigrationSql } from '#worker/durable-object-migrations.ts'

/** Durable Object `ctx.storage.sql`-shaped facade over `node:sqlite`. */
export function doSqlFromSqlite(db: DatabaseSync): DoMigrationSql {
	return {
		exec(query, ...bindings) {
			const statement = db.prepare(query)
			const rows =
				statement.columns().length > 0
					? (statement.all(...(bindings as Array<SQLInputValue>)) as Array<
							Record<string, unknown>
						>)
					: (statement.run(...(bindings as Array<SQLInputValue>)), [])
			return { toArray: () => rows }
		},
	}
}
