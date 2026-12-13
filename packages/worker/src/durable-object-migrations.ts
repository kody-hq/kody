/**
 * Ordered, recorded schema migrations for Durable Object SQLite storage.
 *
 * Each migration runs once per object, in list order, and its id is stored in
 * `_migrations`. Objects created before the ledger existed replay every
 * migration once, so `up` steps must tolerate schema that is already there:
 * use `CREATE ... IF NOT EXISTS` and {@link addColumnIfMissing} instead of
 * catching `ALTER TABLE` errors. Never edit or reorder a shipped migration;
 * append a new one.
 */
export type DoMigrationSql = {
	exec: (
		query: string,
		...bindings: Array<string | number | null>
	) => { toArray: () => Array<Record<string, unknown>> }
}

export type DoMigration = {
	id: string
	up: (sql: DoMigrationSql) => void
}

export const doMigrationsTable = '_migrations'

function assertUniqueMigrationIds(migrations: ReadonlyArray<DoMigration>) {
	const seen = new Set<string>()
	for (const { id } of migrations) {
		if (!id.trim()) throw new Error('Durable Object migration id is empty')
		if (seen.has(id)) {
			throw new Error(`Duplicate Durable Object migration id: ${id}`)
		}
		seen.add(id)
	}
}

/** Applies pending migrations and returns the ids it ran, in order. */
export function applyDoMigrations(
	sql: DoMigrationSql,
	migrations: ReadonlyArray<DoMigration>,
	now: () => number = Date.now,
): Array<string> {
	assertUniqueMigrationIds(migrations)
	sql.exec(
		`CREATE TABLE IF NOT EXISTS ${doMigrationsTable} (
			id TEXT PRIMARY KEY,
			applied_at INTEGER NOT NULL
		)`,
	)
	const applied = new Set(
		sql
			.exec(`SELECT id FROM ${doMigrationsTable}`)
			.toArray()
			.map((row) => String(row['id'])),
	)
	const ran: Array<string> = []
	for (const migration of migrations) {
		if (applied.has(migration.id)) continue
		migration.up(sql)
		sql.exec(
			`INSERT INTO ${doMigrationsTable} (id, applied_at) VALUES (?, ?)`,
			migration.id,
			now(),
		)
		ran.push(migration.id)
	}
	return ran
}

export function tableColumnNames(sql: DoMigrationSql, table: string) {
	return new Set(
		sql
			.exec(`PRAGMA table_info(${table})`)
			.toArray()
			.map((column) => String(column['name'])),
	)
}

/** `ALTER TABLE ... ADD COLUMN` that is a no-op when the column exists. */
export function addColumnIfMissing(
	sql: DoMigrationSql,
	table: string,
	column: string,
	definition: string,
) {
	if (tableColumnNames(sql, table).has(column)) return
	sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}
