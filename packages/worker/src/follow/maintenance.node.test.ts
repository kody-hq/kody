import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi, onTestFinished } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { runFollowMaintenance } from './maintenance.ts'
import { flushPendingWindow } from './push-ingress.ts'
import { loadFollowMaintenanceProgress } from './repo.ts'

vi.mock('./push-ingress.ts', () => ({ flushPendingWindow: vi.fn() }))

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const pages: Array<number> = [],
		queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, {
		queries,
		onQueryRows: (n) => pages.push(n),
	})
	const run = (step = 0) =>
		runFollowMaintenance({
			env: { APP_DB: db } as Env,
			now: new Date(Date.parse('2026-09-25T12:00:00.000Z') + step * 300_000),
		})
	return { sqlite, db, pages, queries, run }
}

test('pending windows advance through ties with a bounded payload, retry failures and preserve concurrent writes', async () => {
	const { sqlite, db, pages, queries, run } = setup()
	sqlite.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<121)
 INSERT INTO follow_push_pending (target_kind,target_id,window_started_at,ref,commits_json,total_commits_count,updated_at)
 SELECT 'repo',printf('item-%03d',i),CASE WHEN i=121 THEN '2026-09-26' ELSE '2026-09-23' END,'main','[]',0,'2026-09-23' FROM n`)
	const tried: Array<string> = []
	vi.mocked(flushPendingWindow).mockImplementation(async ({ pending }) => {
		tried.push(pending.targetId)
		if (pending.targetId === 'item-002')
			sqlite.exec(
				`UPDATE follow_push_pending SET revision=revision+1 WHERE target_id='item-002'`,
			)
		return pending.targetId !== 'item-001'
	})
	expect((await run()).flushed).toBe(98)
	expect(tried).toHaveLength(100)
	expect(Math.max(...pages)).toBeLessThanOrEqual(20)
	expect((await loadFollowMaintenanceProgress(db)).pending_id).toBe('item-100')
	expect((await run(1)).flushed).toBe(20)
	expect(new Set(tried).size).toBe(120)
	expect((await loadFollowMaintenanceProgress(db)).pending_id).toBe('')
	vi.mocked(flushPendingWindow).mockResolvedValue(true)
	expect((await run(2)).flushed).toBe(2)
	expect(
		sqlite.prepare('SELECT target_id FROM follow_push_pending').all(),
	).toEqual([{ target_id: 'item-121' }])
	const pending = queries.find(
		(q) => q.includes('FROM follow_push_pending') && q.includes('ORDER BY'),
	)!
	const plan = sqlite
		.prepare('EXPLAIN QUERY PLAN ' + pending)
		.all('2026', '', '', '', 20)
		.map((row) => row['detail'])
		.join()
	expect(plan).toContain('follow_push_pending_due_idx')
	expect(plan).not.toContain('TEMP B-TREE')
})

test('bounded age and orphan sweeps reach the same rows as full cleanup, including ownership mismatches and paused follows', async () => {
	const { sqlite, db, run } = setup()
	sqlite.exec(`INSERT INTO follows(id,follower_org_id,creator_user_id,target_kind,target_id,target_owner_id,target_name,status,created_at,updated_at) VALUES
 ('live','owner','actor','repo','one','repo-owner','one','active','2026','2026'),
 ('paused','owner','actor','repo','two','repo-owner','two','paused','2026','2026');
 UPDATE follows SET paused_at='2025' WHERE id='paused';
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1800)
 INSERT INTO follow_recent_updates(id,follower_org_id,follow_id,event,dedupe_key,detail_json,occurred_at,created_at)
 SELECT 'update-'||i,CASE WHEN i%7=0 THEN 'different' ELSE 'owner' END,
   CASE WHEN i%9=0 THEN 'missing' WHEN i%4=0 THEN 'paused' ELSE 'live' END,
   'published','event-'||i,'{}','2026-09-25',CASE WHEN i<=501 THEN '2025' ELSE '2026-09-25' END FROM n`)
	const expected = sqlite
		.prepare(
			`SELECT id FROM follow_recent_updates WHERE created_at>'2026-08-26' AND follow_id='live' AND follower_org_id='owner' ORDER BY id`,
		)
		.all()
	expect((await run()).pausedDeleted).toBe(1)
	const progress = await loadFollowMaintenanceProgress(db)
	expect(progress.sweep_after).toBeGreaterThan(0)
	expect(progress.sweep_through).toBe(1800)
	for (let i = 1; i < 5; i++) await run(i)
	expect(
		sqlite.prepare('SELECT id FROM follow_recent_updates ORDER BY id').all(),
	).toEqual(expected)
	expect((await loadFollowMaintenanceProgress(db)).sweep_after).toBe(0)
	expect((await run(5)).recentUpdatesDeleted).toBe(0)
})
