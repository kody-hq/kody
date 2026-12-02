import { expect, test } from 'vitest'
import { createMigratedDb } from '#worker/test-support/account-export.ts'
import { buildRecapRollupReport } from './recap-report.ts'

test('reports aggregate coverage without ids', async () => {
	const { sqlite, db } = createMigratedDb()
	const insert = sqlite.prepare(
		`INSERT INTO recap_monthly_rollups (user_id, subject_kind, month, source, executes, searches, active_days)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
	)
	insert.run('person-1', 'user', '2026-12', 'events', 3, 2, 1)
	insert.run('person-1', 'org', '2026-12', 'events', 3, 2, 1)
	insert.run('org-1', 'org', '2025-06', 'usage_rollups', 9, null, null)
	const report = await buildRecapRollupReport(db)
	expect(report).toMatchObject({
		rows: 3,
		users: 1,
		orgs: 2,
		months: 2,
		firstMonth: '2025-06',
		lastMonth: '2026-12',
		bySource: [
			{ source: 'events', rows: 2, users: 1, orgs: 1 },
			{ source: 'usage_rollups', rows: 1, users: 0, orgs: 1 },
		],
	})
	expect(report.emptyFields).toContainEqual({ field: 'searches', nullRows: 1 })
	expect(report.emptyFields).toContainEqual({ field: 'publishes', nullRows: 3 })
	expect(JSON.stringify(report)).not.toMatch(/person-1|org-1/)
})
