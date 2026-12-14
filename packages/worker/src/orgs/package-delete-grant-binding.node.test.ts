import { readFileSync } from 'node:fs'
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
			) VALUES
				('invite-1', ?1, 'grant', 'package', ?2, 'read', 'bob', 'hash-1',
					'pending', ?1, '2999-01-01T00:00:00.000Z', ?3),
				('invite-2', ?1, 'grant', 'app', ?2, 'use', 'bob', 'hash-2',
					'pending', ?1, '2999-01-01T00:00:00.000Z', ?3)`,
		)
		.bind(ownerId, packageId, now)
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
	const invites = await db
		.prepare(`SELECT id, status FROM invites ORDER BY id`)
		.all<{ id: string; status: string }>()
	expect(invites.results).toEqual([
		{ id: 'invite-1', status: 'revoked' },
		{ id: 'invite-2', status: 'revoked' },
	])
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

test('a grant held by a package as its subject is revoked when the package is deleted', async () => {
	const { db, ownerId, packageId } = await seed()
	await db
		.prepare(
			`INSERT INTO grants (
				id, org_id, resource_type, resource_id, subject_type, subject_id,
				preset, created_by_user_id, created_at, updated_at
			) VALUES ('grant-pkg', ?1, 'credential', 'cred-1', 'package', ?2,
				'use', ?1, ?3, ?3)`,
		)
		.bind(ownerId, packageId, now)
		.run()

	await deleteSavedPackage(db, {
		userId: ownerIdFromStored(ownerId),
		packageId,
	})

	const grant = await db
		.prepare(`SELECT deleted_at FROM grants WHERE id = 'grant-pkg'`)
		.first<{ deleted_at: string | null }>()
	expect(grant?.deleted_at).toEqual(expect.any(String))
})

test('the package-subject migration keeps every existing grant row', () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrationsDirectory, {
		before: '0430-grants-package-subject.sql',
	})
	sqlite.exec(`
		INSERT INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at, backfill_source
		) VALUES
			('g1', 'org-a', 'credential', 'cred-1', 'user', 'person-1', 'use',
				'person-1', '${now}', '${now}', NULL),
			('g2', 'org-a', 'package', 'pkg-1', 'org', 'org-a', 'read',
				'person-1', '${now}', '${now}', 'backfill-1');
	`)
	const read = () =>
		sqlite.prepare(`SELECT * FROM grants ORDER BY id`).all() as Array<unknown>
	const before = read()
	sqlite.exec(
		readFileSync(
			new URL('0430-grants-package-subject.sql', migrationsDirectory),
			'utf8',
		),
	)
	expect(read()).toEqual(before)
})
