import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { ensureOrgsTestSchema } from './orgs-test-schema.ts'
import {
	deletePersonalOrgForRollback,
	ensurePersonalOrg,
	provisionPersonalOrg,
} from './provision.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

async function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	await ensureOrgsTestSchema(db)
	return db
}

test('provisionPersonalOrg creates org, owner membership, and handle', async () => {
	const db = await createDb()
	const stableUserId = testStableUserIdFromEmail('ada@example.com')
	const createdAt = '2026-01-02T00:00:00.000Z'
	await provisionPersonalOrg(db, {
		stableUserId,
		username: 'Ada',
		createdAt,
		plan: 'free',
	})

	const org = await db
		.prepare(`SELECT id, slug, plan FROM orgs WHERE id = ?`)
		.bind(stableUserId)
		.first<{ id: string; slug: string; plan: string }>()
	expect(org).toEqual({ id: stableUserId, slug: 'ada', plan: 'free' })
	await expect(
		db
			.prepare(
				'SELECT activated_at FROM unified_permission_coverage WHERE org_id = ?',
			)
			.bind(stableUserId)
			.first(),
	).resolves.toEqual({ activated_at: createdAt })

	const membership = await db
		.prepare(
			`SELECT org_id, user_id, role FROM org_memberships WHERE org_id = ?`,
		)
		.bind(stableUserId)
		.first<{ org_id: string; user_id: string; role: string }>()
	expect(membership).toEqual({
		org_id: stableUserId,
		user_id: stableUserId,
		role: 'owner',
	})

	const handle = await db
		.prepare(`SELECT handle, user_id, org_id FROM handles WHERE handle = ?`)
		.bind('ada')
		.first<{ handle: string; user_id: string; org_id: string }>()
	expect(handle).toEqual({
		handle: 'ada',
		user_id: stableUserId,
		org_id: stableUserId,
	})
})

test('ensurePersonalOrg is idempotent when the personal org already exists', async () => {
	const db = await createDb()
	const stableUserId = testStableUserIdFromEmail('idempotent@example.com')
	const input = {
		stableUserId,
		username: 'idem',
		createdAt: '2026-01-02T00:00:00.000Z',
	}
	await provisionPersonalOrg(db, input)
	await ensurePersonalOrg(db, { ...input, username: 'idem-renamed' })

	const orgCount = await db
		.prepare(`SELECT COUNT(*) AS count FROM orgs WHERE id = ?`)
		.bind(stableUserId)
		.first<{ count: number }>()
	expect(orgCount?.count).toBe(1)

	const org = await db
		.prepare(`SELECT slug FROM orgs WHERE id = ?`)
		.bind(stableUserId)
		.first<{ slug: string }>()
	expect(org?.slug).toBe('idem')
})

test('deletePersonalOrgForRollback removes a distinct orgId and frees the handle', async () => {
	const db = await createDb()
	const stableUserId = testStableUserIdFromEmail('rollback@example.com')
	const orgId = testStableUserIdFromEmail('rollback-org@example.com')
	expect(orgId).not.toBe(stableUserId)
	await provisionPersonalOrg(db, {
		stableUserId,
		orgId,
		username: 'rollback-user',
		createdAt: '2026-01-02T00:00:00.000Z',
	})

	await deletePersonalOrgForRollback(db, stableUserId, orgId)

	expect(
		await db.prepare(`SELECT id FROM orgs WHERE id = ?`).bind(orgId).first(),
	).toBeNull()
	expect(
		await db
			.prepare(`SELECT 1 AS ok FROM org_memberships WHERE org_id = ?`)
			.bind(orgId)
			.first(),
	).toBeNull()
	expect(
		await db
			.prepare(`SELECT handle FROM handles WHERE handle = ?`)
			.bind('rollback-user')
			.first(),
	).toBeNull()

	await provisionPersonalOrg(db, {
		stableUserId,
		orgId,
		username: 'rollback-user',
		createdAt: '2026-01-03T00:00:00.000Z',
	})
	const retried = await db
		.prepare(`SELECT id, slug FROM orgs WHERE id = ?`)
		.bind(orgId)
		.first<{ id: string; slug: string }>()
	expect(retried).toEqual({ id: orgId, slug: 'rollback-user' })
})
