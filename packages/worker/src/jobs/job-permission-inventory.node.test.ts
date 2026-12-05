import { DatabaseSync } from 'node:sqlite'
import { createD1JobsStore } from '@kody-internal/shared/jobs/store.ts'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'

test('job permission inventory pages only live jobs from the requested owner', async () => {
	using sqlite = new DatabaseSync(':memory:')
	sqlite.exec(`
		CREATE TABLE jobs (
			id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL,
			created_by_user_id TEXT, deleted_at TEXT, deleting_at TEXT
		);
		INSERT INTO jobs VALUES
			('1', 'owner', '2026-12-01', 'creator', NULL, NULL),
			('2', 'other', '2026-12-01', 'other', NULL, NULL),
			('3', 'owner', '2026-12-01', 'creator', '2026-12-02', NULL),
			('4', 'owner', '2026-12-01', 'creator', NULL, '2026-12-02'),
			('5', 'owner', '2026-12-01', NULL, NULL, NULL);
	`)
	const jobs = createD1JobsStore(createD1FromSqlite(sqlite))
	const page = (afterId: string | null, limit = 1) =>
		jobs.listJobPermissionInventory({ userId: 'owner', afterId, limit })
	expect(await page(null)).toEqual([
		{ id: '1', createdAt: '2026-12-01', creator: 'creator' },
	])
	expect(await page('1')).toEqual([
		{ id: '5', createdAt: '2026-12-01', creator: null },
	])
	expect(await page('5')).toEqual([])
	await expect(page(null, 101)).rejects.toThrow('page size')
})
