import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	credentialAttributionLogRetentionDays,
	getRetentionPolicyCoverage,
	pruneCredentialAttributionLogForRetention,
	pruneUsageDailyForRetention,
	usageDailyRetentionMonths,
} from './retention.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

const now = new Date('2026-11-30T12:00:00.000Z')

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE credential_attribution_log (
			day TEXT NOT NULL,
			owner_id TEXT NOT NULL,
			credential_id TEXT NOT NULL,
			PRIMARY KEY (day, owner_id, credential_id)
		);
		CREATE TABLE usage_attribution_daily (
			user_id TEXT NOT NULL,
			day TEXT NOT NULL,
			package_id TEXT NOT NULL,
			meter TEXT NOT NULL,
			units REAL NOT NULL DEFAULT 0,
			PRIMARY KEY (user_id, day, package_id, meter)
		);
	`)
	return { sqlite, db: createD1FromSqlite(sqlite) }
}

function days(sqlite: DatabaseSync, table: string) {
	return (
		sqlite.prepare(`SELECT day FROM ${table} ORDER BY day`).all() as Array<{
			day: string
		}>
	).map((row) => row.day)
}

test('credential attribution log keeps the 31 UTC days the admin report reads', async () => {
	expect(credentialAttributionLogRetentionDays).toBe(31)
	const { sqlite, db } = createDb()
	const insert = sqlite.prepare(
		'INSERT INTO credential_attribution_log VALUES (?, ?, ?)',
	)
	for (const day of ['2026-10-30', '2026-10-31', '2026-11-30']) {
		insert.run(day, 'owner-1', 'cred-1')
	}
	await expect(
		pruneCredentialAttributionLogForRetention({ db, now }),
	).resolves.toEqual({ selected: 1, deleted: 1 })
	expect(days(sqlite, 'credential_attribution_log')).toEqual([
		'2026-10-31',
		'2026-11-30',
	])
})

test('daily usage keeps the current month and the 24 before it, so the current billing month is never pruned', async () => {
	expect(usageDailyRetentionMonths).toBe(24)
	const { sqlite, db } = createDb()
	const insert = sqlite.prepare(
		`INSERT INTO usage_attribution_daily (user_id, day, package_id, meter, units)
		VALUES ('user-1', ?, 'pkg-1', 'unique_worker_days', 1)`,
	)
	for (const day of ['2024-10-31', '2024-11-01', '2026-11-01', '2026-11-30']) {
		insert.run(day)
	}
	const first = await pruneUsageDailyForRetention({
		db,
		table: 'usage_attribution_daily',
		now,
		batchSize: 1,
	})
	expect(first).toEqual({ selected: 1, deleted: 1 })
	await expect(
		pruneUsageDailyForRetention({
			db,
			table: 'usage_attribution_daily',
			now,
		}),
	).resolves.toEqual({ selected: 0, deleted: 0 })
	expect(days(sqlite, 'usage_attribution_daily')).toEqual([
		'2024-11-01',
		'2026-11-01',
		'2026-11-30',
	])
})

test('every APP_DB *_events and *_daily table has a retention policy or a stated disposition', () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const tables = (
		sqlite
			.prepare(
				`SELECT name FROM sqlite_schema
				WHERE type = 'table'
					AND (name LIKE '%\\_events' ESCAPE '\\' OR name LIKE '%\\_daily' ESCAPE '\\')
				ORDER BY name`,
			)
			.all() as Array<{ name: string }>
	).map((row) => row.name)
	expect(tables).toEqual([
		'community_activity_events',
		'credential_local_read_events',
		'credential_raw_signing_events',
		'durable_object_duration_coverage_daily',
		'durable_object_duration_daily',
		'email_delivery_alert_events',
		'package_app_visitor_attribution_daily',
		'stripe_webhook_events',
		'system_email_delivery_events',
		'usage_attribution_daily',
		'usage_connection_daily',
	])
	const covered = getRetentionPolicyCoverage()
	expect(tables.filter((table) => !covered.has(table))).toEqual([])
})
