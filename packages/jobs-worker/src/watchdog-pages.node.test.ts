import { DatabaseSync } from 'node:sqlite'
import { expect, test, onTestFinished } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	advanceStuckSkippedJobNextRunAt,
	listSilentlyOverdueJobRowsPage,
	listStuckSkippedJobRowsPage,
} from '@kody-internal/shared/jobs/repo.ts'

const overdueBeforeIso = '2026-09-21T12:00:00.000Z'
const nowIso = '2026-09-21T13:00:00.000Z'
const future = '2026-09-21T14:00:00.000Z'

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, new URL('../migrations/', import.meta.url))
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries })
	function insert(
		id: string,
		due: string,
		options: {
			enabled?: number
			killed?: number
			expires?: string
			lease?: string
			retry?: string
			completed?: string
		} = {},
	) {
		sqlite
			.prepare(`INSERT INTO jobs (id,user_id,name,source_id,storage_id,schedule_json,timezone,caller_context_json,created_at,updated_at,next_run_at,enabled,kill_switch_enabled,expires_at,claim_token,lease_expires_at,retry_scheduled_for,last_completed_scheduled_for)
    VALUES (?,'owner',?,'src',?,'{}','UTC','{}',?,?,?,?,?,?,?,?,?,?)`)
			.run(
				id,
				id,
				id,
				nowIso,
				nowIso,
				due,
				options.enabled ?? 1,
				options.killed ?? 0,
				options.expires ?? null,
				options.lease ? 'claimed' : null,
				options.lease ?? null,
				options.retry ?? null,
				options.completed ?? null,
			)
	}
	return { sqlite, db, queries, insert }
}

test('watchdog uses range scans and index order even when the due and stuck pages are empty', async () => {
	const { sqlite, db, queries, insert } = setup()
	insert('healthy', future, { completed: overdueBeforeIso })
	expect(
		await listSilentlyOverdueJobRowsPage(db, {
			overdueBeforeIso,
			nowIso,
			after: null,
			limit: 25,
		}),
	).toEqual([])
	expect(
		await listStuckSkippedJobRowsPage(db, { nowIso, afterId: null, limit: 25 }),
	).toEqual([])
	function explain(query: string, ...values: Array<number | string>) {
		return sqlite
			.prepare('EXPLAIN QUERY PLAN ' + query)
			.all(...values)
			.map((r) => String(r['detail']))
			.join('\n')
	}
	const due = explain(queries[0]!, '', '', nowIso, overdueBeforeIso, nowIso, 25)
	const stuck = explain(queries[1]!, '', nowIso, 25)
	expect(due).toMatch(/SEARCH jobs USING INDEX idx_jobs_watchdog_due/)
	expect(stuck).toMatch(/SEARCH jobs USING INDEX idx_jobs_watchdog_stuck/)
	expect(due + stuck).not.toContain('TEMP B-TREE')
})

test('overdue pagination orders by time then id and respects expiry, disabled states, leases and retry occurrences', async () => {
	const { db, insert } = setup()
	insert('earliest', '2026-09-20T12:00:00.000Z')
	insert('c', overdueBeforeIso)
	insert('b', overdueBeforeIso, { lease: nowIso })
	insert('a', overdueBeforeIso, {
		completed: overdueBeforeIso,
		retry: '2026-09-19T12:00:00.000Z',
	})
	insert('leased', overdueBeforeIso, { lease: future })
	insert('done', overdueBeforeIso, { completed: overdueBeforeIso })
	insert('disabled', overdueBeforeIso, { enabled: 0 })
	insert('expired', overdueBeforeIso, { expires: nowIso })
	insert('killed', overdueBeforeIso, { killed: 1 })
	insert('early', nowIso)
	const params = { overdueBeforeIso, nowIso, limit: 2 }
	const first = await listSilentlyOverdueJobRowsPage(db, {
		...params,
		after: null,
	})
	const second = await listSilentlyOverdueJobRowsPage(db, {
		...params,
		after: first[1]!,
	})
	expect(first.map((row) => row.id)).toEqual(['earliest', 'a'])
	expect(second.map((row) => row.id)).toEqual(['b', 'c'])
	expect(
		await listSilentlyOverdueJobRowsPage(db, { ...params, after: second[1]! }),
	).toEqual([])
})

test('stuck pagination includes completed retries and a repaired occurrence leaves the partial index', async () => {
	const { db, insert } = setup()
	insert('a', overdueBeforeIso, { completed: overdueBeforeIso })
	insert('b', future, { completed: overdueBeforeIso, retry: overdueBeforeIso })
	insert('c', overdueBeforeIso, { completed: overdueBeforeIso, retry: nowIso })
	insert('expired', overdueBeforeIso, {
		completed: overdueBeforeIso,
		expires: nowIso,
	})
	insert('disabled', overdueBeforeIso, {
		completed: overdueBeforeIso,
		enabled: 0,
	})
	insert('killed', overdueBeforeIso, { completed: overdueBeforeIso, killed: 1 })
	const page = (afterId: string | null) =>
		listStuckSkippedJobRowsPage(db, { nowIso, afterId, limit: 1 })
	expect((await page(null)).map((r) => r.id)).toEqual(['a'])
	expect((await page('a')).map((r) => r.id)).toEqual(['b'])
	expect(await page('b')).toEqual([])
	expect(
		await advanceStuckSkippedJobNextRunAt({
			db,
			userId: 'owner',
			jobId: 'b',
			nextRunAt: '2026-09-21T15:00:00.000Z',
			updatedAt: nowIso,
		}),
	).toBe(true)
	expect(await page('a')).toEqual([])
})
