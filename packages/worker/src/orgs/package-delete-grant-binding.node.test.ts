import { DatabaseSync } from 'node:sqlite'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import {
	deleteSavedPackage,
	insertSavedPackage,
} from '#worker/package-registry/repo.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import {
	listOrganizationsForPerson,
	listOrgsForPerson,
	loadLiveOrgBindingForOrg,
	loadOrgBindingsForSlugs,
} from './repo.ts'

const migrationsDirectory = new URL('../../migrations/', import.meta.url)
const now = '2026-01-04T00:00:00.000Z'

async function seed() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	await ensureOrgsTestSchema(db)
	const ownerId = testStableUserIdFromEmail('gus@example.com')
	const collaboratorId = testStableUserIdFromEmail('ada@example.com')
	for (const [stableUserId, username] of [
		[ownerId, 'gus'],
		[collaboratorId, 'ada'],
	] as const) {
		await provisionPersonalOrg(db, { stableUserId, username, createdAt: now })
	}
	const packageId = crypto.randomUUID()
	await insertSavedPackage(
		db,
		{
			id: packageId,
			user_id: ownerIdFromStored(ownerId),
			name: '@gus/notes',
			kody_id: 'notes',
			description: 'notes',
			tags_json: '[]',
			search_text: null,
			source_id: `source-${packageId}`,
			has_app: 1,
			has_skills: 0,
			hidden: 0,
			is_private: 1,
			created_at: now,
			updated_at: now,
		},
		null,
		{ stamp: false },
	)
	for (const resourceType of ['package', 'app'] as const) {
		await upsertGrant({
			db,
			orgId: ownerId,
			resourceType,
			resourceId: packageId,
			family: resourceType,
			subject: { type: 'user', id: collaboratorId },
			preset: 'use',
			permissions: null,
			createdByUserId: ownerId,
			audit: createTestOrgAuditWriter(),
		})
	}
	const readEpoch = async () =>
		(
			await db
				.prepare(`SELECT access_epoch FROM orgs WHERE id = ?`)
				.bind(ownerId)
				.first<{ access_epoch: number }>()
		)?.access_epoch
	return { db, ownerId, collaboratorId, packageId, readEpoch }
}

async function bindingsFor(db: D1Database, personId: string, orgId: string) {
	return {
		forOrg: await loadLiveOrgBindingForOrg(db, personId, orgId),
		forSlug: (await loadOrgBindingsForSlugs(db, personId, ['gus'])).get('gus'),
		listed: (await listOrgsForPerson(db, personId)).map((org) => org.slug),
		organizations: (await listOrganizationsForPerson(db, personId)).map(
			(org) => org.slug,
		),
	}
}

test('deleting the only shared package unbinds a grant-only collaborator', async () => {
	const { db, ownerId, collaboratorId, packageId, readEpoch } = await seed()
	expect(await bindingsFor(db, collaboratorId, ownerId)).toEqual({
		forOrg: { org: { id: ownerId, slug: 'gus' }, role: null },
		forSlug: { org: { id: ownerId, slug: 'gus' }, role: null },
		listed: ['ada', 'gus'],
		organizations: ['ada', 'gus'],
	})
	await db
		.prepare(
			`INSERT INTO invites (
				id, org_id, kind, resource_type, resource_id, preset, invitee_username,
				token_hash, status, invited_by_user_id, expires_at, created_at
			) VALUES ('invite-1', ?, 'grant', 'package', ?, 'read', 'bob', 'hash-1',
				'pending', ?, '2999-01-01T00:00:00.000Z', ?)`,
		)
		.bind(ownerId, packageId, ownerId, now)
		.run()
	const epochBefore = await readEpoch()

	expect(
		await deleteSavedPackage(db, {
			userId: ownerIdFromStored(ownerId),
			packageId,
		}),
	).toBe(true)

	expect(await bindingsFor(db, collaboratorId, ownerId)).toEqual({
		forOrg: null,
		forSlug: undefined,
		listed: ['ada'],
		organizations: ['ada'],
	})
	const liveGrants = await db
		.prepare(
			`SELECT COUNT(*) AS count FROM grants
			 WHERE resource_id = ? AND deleted_at IS NULL`,
		)
		.bind(packageId)
		.first<{ count: number }>()
	expect(liveGrants?.count).toBe(0)
	const invite = await db
		.prepare(`SELECT status FROM invites WHERE id = 'invite-1'`)
		.first<{ status: string }>()
	expect(invite?.status).toBe('revoked')
	expect(await readEpoch()).toBeGreaterThan(epochBefore ?? 0)
})

test('a grant left live on a missing package never binds the collaborator', async () => {
	const { db, ownerId, collaboratorId, packageId } = await seed()
	await db
		.prepare(`DROP TRIGGER package_grants_revoke_on_saved_package_delete`)
		.run()
	await db
		.prepare(`DELETE FROM saved_packages WHERE id = ?`)
		.bind(packageId)
		.run()
	const liveGrants = await db
		.prepare(
			`SELECT COUNT(*) AS count FROM grants
			 WHERE resource_id = ? AND deleted_at IS NULL`,
		)
		.bind(packageId)
		.first<{ count: number }>()
	expect(liveGrants?.count).toBe(2)

	expect(await bindingsFor(db, collaboratorId, ownerId)).toEqual({
		forOrg: null,
		forSlug: undefined,
		listed: ['ada'],
		organizations: ['ada'],
	})
})
