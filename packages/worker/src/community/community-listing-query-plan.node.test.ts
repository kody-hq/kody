import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { getCommunityListingByOwnerAndKodyId } from './repo.ts'

test('the owner and kody id lookup seeks the active listing index', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const queries: Array<string> = []
	await getCommunityListingByOwnerAndKodyId(
		createD1FromSqlite(sqlite, { queries }),
		{ ownerUserId: 'owner-1', kodyId: 'tool' },
	)
	expect(queries).toHaveLength(1)
	const plan = sqlite
		.prepare(`EXPLAIN QUERY PLAN ${queries[0]}`)
		.all('owner-1', 'tool')
		.map((row) => row['detail'])
	expect(plan).toContain(
		'SEARCH community_listings USING INDEX idx_community_listings_owner_kody_id_active (owner_user_id=? AND kody_id=?)',
	)
})
