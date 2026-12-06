import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	checkpointBackfill,
	markBackfillFailed,
	readBackfillProgress,
	stageBackfillInventoryPage,
	startOrResumeBackfill,
} from './unified-permission-backfill-ledger.ts'

test('retries preserve an org cursor without letting a stale attempt advance it or block another org', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec(`INSERT INTO orgs (id, slug, created_at, updated_at) VALUES
		('a', 'alpha', '2026-12-01', '2026-12-01'), ('b', 'beta', '2026-12-01', '2026-12-01')`)
	const db = createD1FromSqlite(sqlite)
	const start = (orgId: string, workflowId: string) =>
		startOrResumeBackfill({ db, orgId, workflowId })
	const original = (await start('a', 'run-1'))!
	expect(await start('a', 'run-2')).toBeNull()
	const page = {
		db,
		previous: original,
		phase: 'apply' as const,
		cursorJson: '{"after":"grant-25"}',
		planned: 40,
		applied: 25,
	}
	const advanced = (await checkpointBackfill(page))!
	expect(advanced).toMatchObject({ sequence: 1, phase: 'apply', applied: 25 })
	expect(await checkpointBackfill(page)).toBeNull()
	expect(await markBackfillFailed(db, original)).toBeNull()
	expect(await markBackfillFailed(db, advanced)).toMatchObject({
		failed_at: expect.any(String),
	})
	expect(await start('b', 'run-b')).toMatchObject({
		phase: 'inventory',
		sequence: 0,
	})
	const resumed = (await start('a', 'run-2'))!
	expect(resumed).toMatchObject({
		workflow_id: 'run-2',
		cursor_json: page.cursorJson,
		sequence: 1,
		applied: 25,
		failed_at: null,
	})
	expect(await checkpointBackfill({ ...page, previous: advanced })).toBeNull()
	expect(await readBackfillProgress(db, 'a')).toEqual(resumed)
	const complete = await checkpointBackfill({
		...page,
		previous: resumed,
		phase: 'complete',
		cursorJson: null,
	})
	sqlite.exec(
		"INSERT INTO unified_permission_coverage (org_id, verified_at, verified_epoch) VALUES ('a', '2026-12-01', 0)",
	)
	expect(await start('a', 'fresh')).toBeNull()
	sqlite.exec("UPDATE orgs SET access_epoch = 1 WHERE id = 'a'")
	expect(await start('a', 'fresh')).toMatchObject({
		workflow_id: 'fresh',
		sequence: complete?.sequence,
		phase: 'verify',
		cursor_json: null,
	})
	expect(await start('a', 'concurrent')).toBeNull()
})

test('ambiguous credentials are marked without dropping other resources or the page checkpoint', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec(`INSERT INTO orgs (id, slug, created_at, updated_at) VALUES
		('a', 'alpha', '2026-12-01', '2026-12-01')`)
	const db = createD1FromSqlite(sqlite)
	const original = (await startOrResumeBackfill({
		db,
		orgId: 'a',
		workflowId: 'run',
	}))!
	const resource = {
		id: 'credential-1',
		type: 'credential',
		family: 'integration',
		creator: null,
		createdAt: '2026-12-01',
	}
	const page = {
		db,
		previous: original,
		source: 1,
		resources: [resource],
		nextCursor: { source: 2, after: null },
	}
	const advanced = (await stageBackfillInventoryPage(page))!
	expect(advanced).toMatchObject({ sequence: 1, phase: 'inventory' })
	await expect(stageBackfillInventoryPage(page)).resolves.toBeNull()
	await expect(
		stageBackfillInventoryPage({
			...page,
			previous: advanced,
			source: 2,
			resources: [{ ...resource, id: 'credential-2' }, resource],
		}),
	).resolves.toMatchObject({ sequence: 2, phase: 'inventory' })
	expect(
		sqlite
			.prepare(
				'SELECT resource_id, identity_conflict FROM unified_permission_backfill_inventory ORDER BY resource_id',
			)
			.all(),
	).toEqual([
		{ resource_id: resource.id, identity_conflict: 1 },
		{ resource_id: 'credential-2', identity_conflict: 0 },
	])
})
