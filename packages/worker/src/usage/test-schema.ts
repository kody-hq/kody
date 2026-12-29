/**
 * Mirrors the local usage aggregation schemas for
 * `*.workers.test.ts` suites, which run against a local D1 database without
 * applying migrations.
 */
const usageTableStatements = [
	`CREATE TABLE usage_rollups (
	user_id TEXT NOT NULL,
	metric TEXT NOT NULL,
	month TEXT NOT NULL,
	event_count INTEGER NOT NULL DEFAULT 0,
	error_count INTEGER NOT NULL DEFAULT 0,
	caught_count INTEGER NOT NULL DEFAULT 0,
	total_duration_ms INTEGER NOT NULL DEFAULT 0,
	total_cpu_ms INTEGER NOT NULL DEFAULT 0,
	total_bytes INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
	PRIMARY KEY (user_id, metric, month)
);`,
	`CREATE INDEX idx_usage_rollups_user_month
ON usage_rollups(user_id, month);`,
	`CREATE TABLE usage_attribution_daily (
	user_id TEXT NOT NULL,
	day TEXT NOT NULL,
	package_id TEXT NOT NULL,
	meter TEXT NOT NULL,
	units REAL NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
	actor_user_id TEXT,
	automation_source TEXT,
	PRIMARY KEY (user_id, day, package_id, meter)
);`,
	`CREATE INDEX idx_usage_attribution_daily_user_month
ON usage_attribution_daily(user_id, day);`,
	`CREATE TABLE package_app_visitor_attribution_daily (
	user_id TEXT NOT NULL,
	day TEXT NOT NULL,
	package_id TEXT NOT NULL,
	visitor_user_id TEXT NOT NULL DEFAULT '',
	visitor_profile_id TEXT NOT NULL DEFAULT '',
	billed_org_id TEXT NOT NULL DEFAULT '',
	meter TEXT NOT NULL,
	units REAL NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
	PRIMARY KEY (
		user_id, day, package_id, visitor_user_id, visitor_profile_id,
		billed_org_id, meter
	)
);`,
	`CREATE TABLE usage_connection_daily (
	user_id TEXT NOT NULL,
	day TEXT NOT NULL,
	credential_kind TEXT NOT NULL,
	holder_user_id TEXT NOT NULL,
	credential_id TEXT NOT NULL,
	package_id TEXT NOT NULL,
	event_type TEXT NOT NULL,
	units REAL NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
	PRIMARY KEY (
		user_id, day, credential_kind, holder_user_id, credential_id,
		package_id, event_type
	)
);`,
]

export async function ensureUsageRollupsTestSchema(db: D1Database) {
	const statements = [
		`DROP TABLE IF EXISTS usage_connection_daily;`,
		`DROP TABLE IF EXISTS package_app_visitor_attribution_daily;`,
		`DROP TABLE IF EXISTS usage_attribution_daily;`,
		`DROP TABLE IF EXISTS usage_rollups;`,
		...usageTableStatements,
	]
	for (const statement of statements) {
		await db.prepare(statement).run()
	}
}

/**
 * Same tables without dropping rows, for suites that only need the monthly
 * safety cap gate and local usage writes to find them.
 */
export async function ensureUsageTablesExistTestSchema(db: D1Database) {
	for (const statement of usageTableStatements) {
		await db
			.prepare(
				statement
					.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS ')
					.replace('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS '),
			)
			.run()
	}
}
