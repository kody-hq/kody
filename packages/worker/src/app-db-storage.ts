import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	quoteSqlIdentifier,
	quoteSqlString,
} from '@kody-internal/shared/sql-literals.ts'

/** Decimal bytes, like Cloudflare's D1 `file_size` and the DR size contract. */
export const appDbStorageWarnBytes = 2_000_000_000
export const appDbStorageActBytes = 4_000_000_000
/** DR backups refuse a D1 `file_size` at or over this (`maximumSupportedD1BackupBytes`). */
export const appDbStorageDrRefusalBytes = 4_500_000_000
export const appDbStorageTopTablesDefault = 20
export const appDbStorageTopTablesMax = 100
/** Rows sampled per table when `dbstat` is unavailable. */
export const appDbStorageSampleRows = 200
/** D1 allows at most five terms in a compound SELECT. */
const estimateTablesPerQuery = 5

export type AppDbTableSize = {
	name: string
	bytes: number
	/** Exact row count when estimated from samples; null from `dbstat`. */
	rows: number | null
}

export type AppDbStorageReport = {
	measuredAt: string
	totalBytes: number | null
	totalSource: 'd1_meta_size_after' | 'unavailable'
	/**
	 * `dbstat`: page bytes per table including its indexes. `estimated`:
	 * row count times the average sampled row length, without indexes or page
	 * overhead (D1 refused `dbstat`).
	 */
	tableSizeSource: 'dbstat' | 'estimated'
	/**
	 * Why `dbstat` was refused when `tableSizeSource` is `estimated`, plus the
	 * estimate error when that also failed (then `tables` is empty).
	 */
	dbstatError: string | null
	tableCount: number
	tables: Array<AppDbTableSize>
	thresholds: { warnBytes: number; actBytes: number; drRefusalBytes: number }
	percentOf: {
		warn: number | null
		act: number | null
		drRefusal: number | null
	}
}

function percent(value: number | null, of: number) {
	return value === null ? null : Math.round((value / of) * 1000) / 10
}

/** Read the file size from D1 query metadata, when available. */
export async function readAppDbTotalBytes(db: D1Database) {
	const result = await db.prepare('SELECT 1 AS ok').all()
	const size = (result.meta as { size_after?: unknown } | undefined)?.size_after
	return typeof size === 'number' && Number.isFinite(size) && size > 0
		? size
		: null
}

async function readDbstatTableSizes(
	db: D1Database,
): Promise<
	{ ok: true; tables: Array<AppDbTableSize> } | { ok: false; error: string }
> {
	let rows: Array<{ name: string; bytes: number }>
	try {
		rows = await queryDbstat(db)
	} catch (error) {
		return {
			ok: false,
			error: (error instanceof Error ? error.message : String(error)).slice(
				0,
				200,
			),
		}
	}
	return {
		ok: true,
		tables: rows.map((row) => ({
			name: String(row.name),
			bytes: Number(row.bytes) || 0,
			rows: null,
		})),
	}
}

async function queryDbstat(db: D1Database) {
	const { results } = await db
		.prepare(
			`SELECT COALESCE(schema.tbl_name, stat.name) AS name,
				SUM(stat.pgsize) AS bytes
			 FROM dbstat AS stat
			 LEFT JOIN sqlite_schema AS schema ON schema.name = stat.name
			 GROUP BY 1`,
		)
		.all<{ name: string; bytes: number }>()
	return results ?? []
}

async function listTableColumns(db: D1Database) {
	const { results } = await db
		.prepare(
			`SELECT schema.name AS table_name, info.name AS column_name
			 FROM sqlite_schema AS schema
			 JOIN pragma_table_info(schema.name) AS info
			 WHERE schema.type = 'table'
				AND schema.name NOT LIKE 'sqlite_%'
				AND schema.name NOT LIKE '_cf_%'
			 ORDER BY schema.name, info.cid`,
		)
		.all<{ table_name: string; column_name: string }>()
	const columns = new Map<string, Array<string>>()
	for (const row of results ?? []) {
		const list = columns.get(row.table_name) ?? []
		list.push(row.column_name)
		columns.set(row.table_name, list)
	}
	return columns
}

function estimateSelect(table: string, columns: ReadonlyArray<string>) {
	const quoted = quoteSqlIdentifier(table)
	const rowBytes = columns
		.map(
			(column) =>
				`COALESCE(LENGTH(CAST(${quoteSqlIdentifier(column)} AS BLOB)), 0)`,
		)
		.join(' + ')
	return `SELECT ${quoteSqlString(table)} AS name,
		(SELECT COUNT(*) FROM ${quoted}) AS row_count,
		(SELECT AVG(row_bytes) FROM (SELECT ${rowBytes || '0'} AS row_bytes FROM ${quoted} LIMIT ${appDbStorageSampleRows})) AS avg_row_bytes`
}

async function estimateTableSizes(db: D1Database) {
	const columns = [...(await listTableColumns(db))]
	const tables: Array<AppDbTableSize> = []
	for (let index = 0; index < columns.length; index += estimateTablesPerQuery) {
		const chunk = columns.slice(index, index + estimateTablesPerQuery)
		const { results } = await db
			.prepare(
				chunk
					.map(([table, tableColumns]) => estimateSelect(table, tableColumns))
					.join('\nUNION ALL\n'),
			)
			.all<{ name: string; row_count: number; avg_row_bytes: number | null }>()
		for (const row of results ?? []) {
			const rows = Number(row.row_count) || 0
			tables.push({
				name: String(row.name),
				rows,
				bytes: Math.round(rows * (Number(row.avg_row_bytes) || 0)),
			})
		}
	}
	return tables
}

/**
 * Report total `APP_DB` size and its largest tables.
 *
 * See `docs/contributing/architecture/usage-metering.md` for measurement
 * sources and alert thresholds.
 */
export async function readAppDbStorageReport(input: {
	db: D1Database
	limit?: number
	now?: Date
}): Promise<AppDbStorageReport> {
	const limit = Math.max(
		1,
		Math.min(
			input.limit ?? appDbStorageTopTablesDefault,
			appDbStorageTopTablesMax,
		),
	)
	const totalBytes = await readAppDbTotalBytes(input.db)
	const dbstat = await readDbstatTableSizes(input.db)
	const tableSizeSource: AppDbStorageReport['tableSizeSource'] = dbstat.ok
		? 'dbstat'
		: 'estimated'
	let dbstatError = dbstat.ok ? null : dbstat.error
	let tables: Array<AppDbTableSize> = []
	if (dbstat.ok) {
		tables = dbstat.tables
	} else {
		// The total alone decides the storage alert; a failed estimate only
		// drops the table breakdown.
		try {
			tables = await estimateTableSizes(input.db)
		} catch (error) {
			dbstatError = `${dbstatError}; table estimate failed: ${getErrorMessage(error)}`
			console.error('app-db-storage table estimate failed:', error)
		}
	}
	tables.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
	return {
		measuredAt: (input.now ?? new Date()).toISOString(),
		totalBytes,
		totalSource: totalBytes === null ? 'unavailable' : 'd1_meta_size_after',
		tableSizeSource,
		dbstatError,
		tableCount: tables.length,
		tables: tables.slice(0, limit),
		thresholds: {
			warnBytes: appDbStorageWarnBytes,
			actBytes: appDbStorageActBytes,
			drRefusalBytes: appDbStorageDrRefusalBytes,
		},
		percentOf: {
			warn: percent(totalBytes, appDbStorageWarnBytes),
			act: percent(totalBytes, appDbStorageActBytes),
			drRefusal: percent(totalBytes, appDbStorageDrRefusalBytes),
		},
	}
}
