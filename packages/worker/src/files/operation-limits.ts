import { McpCallerError } from '#worker/errors/caller-error.ts'

// A workspace can import in bursts without turning its storage purchase into
// unbounded R2 operations. Browser reads, cleanup and exports keep working.
const budgets = {
	read: { burst: 25_000, hourly: 1_250 },
	write: { burst: 25_000, hourly: 100 },
	public: { burst: 25_000, hourly: 1_250 },
} as const
export type FileTraffic = keyof typeof budgets

export function admitFileOperation(
	sql: SqlStorage,
	kind: FileTraffic,
	now = Date.now(),
) {
	const { burst, hourly } = budgets[kind]
	const last = sql
		.exec<{ tokens: number; updated: number }>(
			'SELECT tokens,updated FROM file_operation_budget WHERE kind=?',
			kind,
		)
		.toArray()[0]
	const available = last
		? Math.min(
				burst,
				last.tokens + (Math.max(0, now - last.updated) * hourly) / 3_600_000,
			)
		: burst
	if (available < 1)
		throw new McpCallerError(
			'This workspace has a lot of automated file activity. Try again shortly.',
			{
				retryAfterSeconds: Math.ceil(((1 - available) * 3600) / hourly),
			},
		)
	sql.exec(
		'INSERT OR REPLACE INTO file_operation_budget (kind,tokens,updated) VALUES (?,?,?)',
		kind,
		available - 1,
		Math.max(now, last?.updated ?? 0),
	)
}

/** Leave room below the 10 GB SQLite limit for indexes, cleanup and exports. */
export function checkCatalogCapacity(sql: SqlStorage) {
	if (sql.databaseSize >= 8_000_000_000)
		throw new McpCallerError(
			'This workspace has too many files or saved versions. Free up space in Trash or contact support.',
		)
}
