import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	clearPackageAppSpendCache,
	loadPackageAppSpendCached,
	packageAppSpendGet,
} from './package-app-spend.ts'

test('package app spend reads only this package and the current UTC month', async () => {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	sqlite.exec(`
		CREATE TABLE usage_attribution_daily (
			user_id TEXT NOT NULL,
			day TEXT NOT NULL,
			package_id TEXT NOT NULL,
			meter TEXT NOT NULL,
			units REAL NOT NULL,
			updated_at TEXT NOT NULL,
			actor_user_id TEXT,
			automation_source TEXT,
			PRIMARY KEY (user_id, day, package_id, meter)
		);
	`)
	const insert = sqlite.prepare(
		`INSERT INTO usage_attribution_daily
			(user_id, day, package_id, meter, units, updated_at, actor_user_id)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
	)
	insert.run(
		'org-a',
		'2026-05-02',
		'package-a',
		'unique_worker_days',
		2,
		'now',
		'visitor-a',
	)
	insert.run(
		'org-a',
		'2026-05-02',
		'package-a',
		'durable_object_rows_read',
		1_000_000,
		'now',
		'visitor-b',
	)
	insert.run(
		'org-a',
		'2026-05-02',
		'package-b',
		'unique_worker_days',
		9,
		'now',
		null,
	)
	insert.run(
		'org-b',
		'2026-05-02',
		'package-a',
		'unique_worker_days',
		7,
		'now',
		null,
	)
	insert.run(
		'org-a',
		'2026-04-30',
		'package-a',
		'unique_worker_days',
		11,
		'now',
		null,
	)
	insert.run(
		'org-a',
		'2026-06-01',
		'package-a',
		'unique_worker_days',
		13,
		'now',
		null,
	)

	for (const [day, units] of [
		['2026-05-02', 24],
		['2026-05-03', 1],
	] as const) {
		insert.run(
			'org-a',
			day,
			'package-a',
			'customer_code_cpu_ms',
			units,
			'now',
			'visitor-a',
		)
	}
	insert.run(
		'org-a',
		'2026-05-03',
		'package-a',
		'capability_proxy_cpu',
		1_000_000,
		'now',
		null,
	)
	const result = await packageAppSpendGet({
		db,
		orgId: 'org-a',
		packageId: 'package-a',
		now: new Date('2026-05-15T10:00:00.000Z'),
	})

	expect(result).toEqual({
		month: '2026-05',
		creditsMicroUsd: 10_001,
		days: [
			{
				day: '2026-05-02',
				creditsMicroUsd: 10_000,
				meters: [
					{ meter: 'customer_code_cpu_ms', units: 24, creditsMicroUsd: 0 },
					{
						meter: 'durable_object_rows_read',
						units: 1_000_000,
						creditsMicroUsd: 2_000,
					},
					{
						meter: 'unique_worker_days',
						units: 2,
						creditsMicroUsd: 8_000,
					},
				],
			},
			{
				day: '2026-05-03',
				creditsMicroUsd: 1,
				meters: [
					{ meter: 'customer_code_cpu_ms', units: 1, creditsMicroUsd: 1 },
				],
			},
		],
	})
	expect(JSON.stringify(result)).not.toContain('visitor-a')
	expect(JSON.stringify(result)).not.toContain('org-a')
	sqlite.close()
})

test('loadPackageAppSpendCached caches per package and month and prefers a D1 read replica session', async () => {
	clearPackageAppSpendCache()
	const sqlite = new DatabaseSync(':memory:')
	const baseDb = createD1FromSqlite(sqlite)
	sqlite.exec(`
		CREATE TABLE usage_attribution_daily (
			user_id TEXT NOT NULL,
			day TEXT NOT NULL,
			package_id TEXT NOT NULL,
			meter TEXT NOT NULL,
			units REAL NOT NULL,
			updated_at TEXT NOT NULL,
			actor_user_id TEXT,
			automation_source TEXT,
			PRIMARY KEY (user_id, day, package_id, meter)
		);
	`)
	sqlite
		.prepare(
			`INSERT INTO usage_attribution_daily
				(user_id, day, package_id, meter, units, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		)
		.run('org-a', '2026-05-02', 'package-a', 'unique_worker_days', 3, 'now')

	const sessionPrepare = vi.fn((query: string) => baseDb.prepare(query))
	const withSession = vi.fn((_constraint: string) => ({
		prepare: sessionPrepare,
	}))
	const db = Object.assign(Object.create(baseDb), {
		withSession,
	}) as unknown as D1Database

	const now = new Date('2026-05-15T10:00:00.000Z')
	const first = await loadPackageAppSpendCached({
		db,
		orgId: 'org-a',
		packageId: 'package-a',
		now,
	})
	const second = await loadPackageAppSpendCached({
		db,
		orgId: 'org-a',
		packageId: 'package-a',
		now,
	})
	expect(first.creditsMicroUsd).toBe(12_000)
	expect(second).toEqual(first)
	expect(withSession).toHaveBeenCalledTimes(1)
	expect(withSession).toHaveBeenCalledWith('first-unconstrained')
	expect(sessionPrepare).toHaveBeenCalledTimes(1)

	clearPackageAppSpendCache()
	sqlite.close()
})
