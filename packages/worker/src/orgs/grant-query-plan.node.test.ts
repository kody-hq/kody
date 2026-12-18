import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { listGrants } from './access-writes.ts'

test('listGrants seeks live resource grants across both sources', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries })
	const insert = sqlite.prepare(`INSERT INTO grants (
    id, org_id, resource_type, resource_id, subject_type, subject_id,
    created_by_user_id, created_at, updated_at, deleted_at, backfill_source
  ) VALUES (?, 'org-1', ?, 'item', 'user', 'person', 'owner', '2026-01-01', '2026-01-01', ?, ?)`)
	for (const resourceType of ['package', 'credential', 'machine_capability']) {
		insert.run(resourceType + '-live', resourceType, null, null)
		insert.run(resourceType + '-backfill', resourceType, null, 'imported')
		insert.run(resourceType + '-deleted', resourceType, '2026-01-02', null)
		expect(() =>
			insert.run(resourceType + '-duplicate', resourceType, null, null),
		).toThrow(/UNIQUE/)
		queries.length = 0
		const rows = await listGrants({
			db,
			orgId: 'org-1',
			resourceType,
			resourceId: 'item',
		})
		expect(rows.map((row) => row.id)).toEqual([
			resourceType + '-backfill',
			resourceType + '-live',
		])
		expect(queries).toHaveLength(1)
		const plan = sqlite
			.prepare('EXPLAIN QUERY PLAN ' + queries[0])
			.all('org-1', resourceType, 'item')
			.map((row) => row['detail'])
			.join('\n')
		expect(plan).toContain(
			'grants_live_resource (org_id=? AND resource_type=? AND resource_id=?)',
		)
	}
})
