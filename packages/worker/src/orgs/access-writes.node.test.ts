import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
	brandPersonKeyedOwner,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { assignUserRole } from '#worker/identity/permissions-db.ts'
import { compileAccessForRequest } from '#worker/authorization/access-compile.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { withAccessEpochWriteGuard } from '#worker/test-support/access-epoch-write-guard.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { FreeOrgLimitError } from './billing.ts'
import { offboardOrgMember } from './offboarding.ts'
import {
	addOrgMember,
	createInvite,
	createOrg,
	getInviteById,
	getGrantById,
	markInviteDeclined,
	markInviteRevoked,
	OrgSlugValidationError,
	softDeleteGrant,
	updateOrgMemberRole,
	upsertGrant,
} from './access-writes.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'

async function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	return withAccessEpochWriteGuard(createD1FromSqlite(sqlite))
}

test('createOrg and upsertGrant are visible when access is compiled', async () => {
	const db = await createDb()
	const creatorId = testStableUserIdFromEmail('creator@example.com')
	const org = await createOrg({
		db,
		env: {} as Env,
		slug: 'Rocket-Co',
		displayName: 'Rocket Co',
		createdByUserId: creatorId,
		audit: createTestOrgAuditWriter(),
	})
	expect(org.slug).toBe('rocket-co')
	expect(org.id).toMatch(/^[a-f0-9]{64}$/)
	expect(org.id).not.toBe(creatorId)

	const memberId = testStableUserIdFromEmail('member@example.com')
	const packageId = crypto.randomUUID()
	const grant = await upsertGrant({
		db,
		orgId: org.id,
		resourceType: 'package',
		resourceId: packageId,
		family: 'package',
		subject: { type: 'user', id: memberId },
		preset: 'use',
		permissions: null,
		createdByUserId: creatorId,
		audit: createTestOrgAuditWriter(),
	})
	expect(grant.permissions).toEqual(['package:read', 'package:execute'])

	const orgId: string = org.id
	const request = deriveRequestContext({
		user: {
			userId: personIdFromStored(memberId),
			username: 'member',
		},
		source: { kind: 'session' },
		orgBinding: {
			org: { id: ownerIdFromStored(orgId), slug: org.slug },
			role: 'member',
		},
	})
	const compiled = await compileAccessForRequest({ db, request })
	const packagePermissions = compiled.resourcePermissions.get(
		`package:${packageId}`,
	)
	expect(packagePermissions?.has('package:read')).toBe(true)
	expect(packagePermissions?.has('package:execute')).toBe(true)
	expect(compiled.orgPermissions.has('package:write')).toBe(false)
	expect(compiled.orgPermissions.has('org:execute')).toBe(true)
})

test('old grant and invite readers tolerate migrated and backfilled permissions', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = withAccessEpochWriteGuard(createD1FromSqlite(sqlite))
	const actorId = testStableUserIdFromEmail('compat-actor@example.com')
	const memberId = testStableUserIdFromEmail('compat-member@example.com')
	const audit = createTestOrgAuditWriter()
	const org = await createOrg({
		db,
		env: {} as Env,
		slug: 'compat',
		displayName: 'Compat',
		createdByUserId: actorId,
		audit,
	})
	const resourceId = crypto.randomUUID()
	const grant = await upsertGrant({
		db,
		orgId: org.id,
		resourceType: 'credential',
		resourceId,
		family: 'secret',
		subject: { type: 'user', id: memberId },
		preset: null,
		permissions: ['secret:read_local'],
		createdByUserId: actorId,
		audit,
	})
	sqlite
		.prepare(
			"UPDATE grants SET backfill_source = 'unified-resource-permissions' WHERE id = ?",
		)
		.run(grant.id)
	sqlite
		.prepare(
			"UPDATE grant_permissions SET permission = 'secret:read' WHERE grant_id = ?",
		)
		.run(grant.id)
	sqlite
		.prepare(
			"INSERT INTO grant_permissions (grant_id, permission) VALUES (?, 'secret:view')",
		)
		.run(grant.id)
	const orgId: string = org.id
	const request = deriveRequestContext({
		user: { userId: personIdFromStored(memberId), username: 'member' },
		source: { kind: 'session' },
		orgBinding: {
			org: { id: ownerIdFromStored(orgId), slug: org.slug },
			role: 'member',
		},
	})
	expect(
		(await compileAccessForRequest({ db, request })).resourcePermissions.get(
			`credential:${resourceId}`,
		),
	).toEqual(new Set(['secret:read_local']))
	expect(
		await getGrantById({ db, orgId: org.id, grantId: grant.id }),
	).toMatchObject({ permissions: ['secret:read_local'] })
	const invite = await createInvite({
		db,
		orgId: org.id,
		kind: 'grant',
		resourceType: 'credential',
		resourceId,
		permissions: ['secret:read_local'],
		inviteeEmail: 'compat-invite@example.com',
		invitedByUserId: actorId,
		tokenHash: 'compat-token-hash',
		audit,
	})
	sqlite
		.prepare('UPDATE invites SET permissions_json = ? WHERE id = ?')
		.run(JSON.stringify(['secret:read', 'secret:view']), invite.id)
	expect(
		await getInviteById({ db, orgId: org.id, inviteId: invite.id }),
	).toMatchObject({ permissions: ['secret:read_local'] })
})

test('protectLastOwner blocks demotion and removal when only one owner remains', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('solo-owner@example.com')
	const org = await createOrg({
		db,
		env: {} as Env,
		slug: 'solo',
		createdByUserId: ownerId,
		audit: createTestOrgAuditWriter(),
	})
	await expect(
		updateOrgMemberRole({
			db,
			orgId: org.id,
			userId: ownerId,
			role: 'member',
			protectLastOwner: true,
			audit: createTestOrgAuditWriter(),
		}),
	).rejects.toThrow(/last Owner cannot be demoted/)
	await expect(
		offboardOrgMember({
			appDb: db,
			env: { APP_DB: db } as Env,
			orgId: brandPersonKeyedOwner(org.id),
			memberUserId: ownerId,
			memberLeftVoluntarily: true,
		}),
	).rejects.toThrow('cannot_remove_last_owner')
	const stillOwner = await db
		.prepare(
			`SELECT role, deleted_at FROM org_memberships
			 WHERE org_id = ? AND user_id = ?`,
		)
		.bind(org.id, ownerId)
		.first<{ role: string; deleted_at: string | null }>()
	expect(stillOwner).toEqual({ role: 'owner', deleted_at: null })
})

test('removing a member soft-deletes their direct user grants', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('grant-owner@example.com')
	const memberId = testStableUserIdFromEmail('grant-member@example.com')
	const org = await createOrg({
		db,
		env: {} as Env,
		slug: 'grants',
		createdByUserId: ownerId,
		audit: createTestOrgAuditWriter(),
	})
	await addOrgMember({
		db,
		orgId: org.id,
		userId: memberId,
		role: 'member',
		invitedByUserId: ownerId,
		audit: createTestOrgAuditWriter(),
	})
	const packageId = crypto.randomUUID()
	const grant = await upsertGrant({
		db,
		orgId: org.id,
		resourceType: 'package',
		resourceId: packageId,
		family: 'package',
		subject: { type: 'user', id: memberId },
		preset: 'use',
		permissions: null,
		createdByUserId: ownerId,
		audit: createTestOrgAuditWriter(),
	})
	await offboardOrgMember({
		appDb: db,
		env: { APP_DB: db } as Env,
		orgId: brandPersonKeyedOwner(org.id),
		memberUserId: memberId,
		memberLeftVoluntarily: true,
	})
	const membership = await db
		.prepare(
			`SELECT deleted_at FROM org_memberships
			 WHERE org_id = ? AND user_id = ?`,
		)
		.bind(org.id, memberId)
		.first<{ deleted_at: string | null }>()
	expect(membership?.deleted_at).toBeTruthy()
	const storedGrant = await db
		.prepare(`SELECT deleted_at FROM grants WHERE id = ? AND org_id = ?`)
		.bind(grant.id, org.id)
		.first<{ deleted_at: string | null }>()
	expect(storedGrant?.deleted_at).toBeTruthy()
})

test('write helpers record org audit events for the acting person', async () => {
	const db = await createDb()
	const auditDb = createAuditTestDb()
	const ownerId = testStableUserIdFromEmail('owner@example.com')
	const memberId = testStableUserIdFromEmail('member@example.com')
	const audit = createTestOrgAuditWriter({
		db: auditDb,
		appDb: db,
		actorUserId: ownerId,
	})
	const org = await createOrg({
		db,
		env: {} as Env,
		slug: 'auditco',
		createdByUserId: ownerId,
		audit,
	})
	await addOrgMember({
		db,
		orgId: org.id,
		userId: memberId,
		role: 'member',
		invitedByUserId: ownerId,
		audit,
	})
	await updateOrgMemberRole({
		db,
		orgId: org.id,
		userId: memberId,
		role: 'billing',
		audit,
	})
	// Re-adding a live member and re-applying the same role are no-ops.
	await addOrgMember({
		db,
		orgId: org.id,
		userId: memberId,
		role: 'owner',
		invitedByUserId: ownerId,
		audit,
	})
	await updateOrgMemberRole({
		db,
		orgId: org.id,
		userId: memberId,
		role: 'billing',
		audit,
	})
	const grant = await upsertGrant({
		db,
		orgId: org.id,
		resourceType: 'package',
		resourceId: 'pkg-1',
		family: 'package',
		subject: { type: 'user', id: memberId },
		preset: 'use',
		permissions: null,
		createdByUserId: ownerId,
		audit,
	})

	const rows = await auditDb
		.prepare(
			`SELECT action, actor_user_id, target_user_id, resource_type, resource_id
			 FROM org_audit_events WHERE org_id = ? ORDER BY rowid ASC`,
		)
		.bind(org.id)
		.all<{
			action: string
			actor_user_id: string | null
			target_user_id: string | null
			resource_type: string | null
			resource_id: string | null
		}>()
	expect(rows.results).toEqual([
		{
			action: 'org.created',
			actor_user_id: ownerId,
			target_user_id: null,
			resource_type: null,
			resource_id: null,
		},
		{
			action: 'member.added',
			actor_user_id: ownerId,
			target_user_id: memberId,
			resource_type: null,
			resource_id: null,
		},
		{
			action: 'member.role_changed',
			actor_user_id: ownerId,
			target_user_id: memberId,
			resource_type: null,
			resource_id: null,
		},
		{
			action: 'grant.created',
			actor_user_id: ownerId,
			target_user_id: memberId,
			resource_type: 'package',
			resource_id: 'pkg-1',
		},
	])
	expect(grant.permissions).toEqual(['package:read', 'package:execute'])
})

/** Runs `raceWinner` just before the next batch, after any precheck read. */
function raceBeforeNextBatch(db: D1Database, raceWinner: () => void) {
	return new Proxy(db, {
		get(target, prop, receiver) {
			if (prop === 'batch') {
				return async (statements: Array<D1PreparedStatement>) => {
					raceWinner()
					return target.batch(statements)
				}
			}
			const value = Reflect.get(target, prop, receiver)
			return typeof value === 'function' ? value.bind(target) : value
		},
	})
}

test('revoking, declining, or deleting after losing a race fails without auditing', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = withAccessEpochWriteGuard(createD1FromSqlite(sqlite))
	const auditDb = createAuditTestDb()
	const ownerId = testStableUserIdFromEmail('owner@example.com')
	const recipientId = testStableUserIdFromEmail('recipient@example.com')
	const audit = createTestOrgAuditWriter({
		db: auditDb,
		appDb: db,
		actorUserId: ownerId,
	})
	const org = await createOrg({
		db,
		env: {} as Env,
		slug: 'raceco',
		createdByUserId: ownerId,
		audit,
	})
	const newInvite = (tokenHash: string) =>
		createInvite({
			db,
			orgId: org.id,
			kind: 'grant',
			resourceType: 'package',
			resourceId: 'pkg-race',
			preset: 'use',
			inviteeEmail: 'recipient@example.com',
			invitedByUserId: ownerId,
			tokenHash,
			audit,
		})
	const acceptFirst = (inviteId: string) =>
		raceBeforeNextBatch(db, () => {
			sqlite
				.prepare(
					`UPDATE invites SET status = 'accepted', accepted_by_user_id = ?
					 WHERE id = ? AND status = 'pending'`,
				)
				.run(recipientId, inviteId)
		})

	const revoked = await newInvite('race-revoke')
	await expect(
		markInviteRevoked({
			db: acceptFirst(revoked.id),
			orgId: org.id,
			inviteId: revoked.id,
			audit,
		}),
	).rejects.toThrow('Only a pending invite can be revoked.')

	const declined = await newInvite('race-decline')
	await expect(
		markInviteDeclined({
			db: acceptFirst(declined.id),
			orgId: org.id,
			inviteId: declined.id,
			declinedByUserId: recipientId,
			audit,
		}),
	).rejects.toThrow('Only a pending invite can be declined.')

	for (const invite of [revoked, declined]) {
		expect(
			await getInviteById({ db, orgId: org.id, inviteId: invite.id }),
		).toMatchObject({ status: 'accepted' })
	}

	const grant = await upsertGrant({
		db,
		orgId: org.id,
		resourceType: 'package',
		resourceId: 'pkg-race',
		family: 'package',
		subject: { type: 'user', id: recipientId },
		preset: 'use',
		permissions: null,
		createdByUserId: ownerId,
		audit,
	})
	await softDeleteGrant({ db, orgId: org.id, grantId: grant.id, audit })
	sqlite
		.prepare(`UPDATE grants SET deleted_at = NULL WHERE id = ?`)
		.run(grant.id)
	await expect(
		softDeleteGrant({
			db: raceBeforeNextBatch(db, () => {
				sqlite
					.prepare(`UPDATE grants SET deleted_at = ? WHERE id = ?`)
					.run(new Date().toISOString(), grant.id)
			}),
			orgId: org.id,
			grantId: grant.id,
			audit,
		}),
	).rejects.toThrow('Grant was not found in this org.')

	const rows = await auditDb
		.prepare(
			`SELECT action FROM org_audit_events WHERE org_id = ? ORDER BY rowid ASC`,
		)
		.bind(org.id)
		.all<{ action: string }>()
	expect(rows.results.map((row) => row.action)).toEqual([
		'org.created',
		'invite.created',
		'invite.created',
		'grant.created',
		'grant.revoked',
	])
	const outbox = await db
		.prepare(`SELECT payload_json FROM org_audit_outbox`)
		.all<{ payload_json: string }>()
	expect(
		outbox.results.map(
			(row) => (JSON.parse(row.payload_json) as { action: string }).action,
		),
	).not.toContain('invite.revoked')
})

test('an audit write failure is reported without undoing the access change', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner@example.com')
	const memberId = testStableUserIdFromEmail('member@example.com')
	const org = await createOrg({
		db,
		env: {} as Env,
		slug: 'auditco',
		createdByUserId: ownerId,
		audit: createTestOrgAuditWriter(),
	})
	const failingAuditDb = {
		prepare() {
			throw new Error('AUDIT_DB is unavailable')
		},
	} as unknown as D1Database
	await addOrgMember({
		db,
		orgId: org.id,
		userId: memberId,
		role: 'member',
		invitedByUserId: ownerId,
		audit: createTestOrgAuditWriter({
			db: failingAuditDb,
			appDb: db,
			actorUserId: ownerId,
		}),
	})
	const outbox = await db
		.prepare(`SELECT id, org_id, payload_json FROM org_audit_outbox`)
		.all<{ id: string; org_id: string; payload_json: string }>()
	expect(outbox.results).toHaveLength(1)
	expect(outbox.results[0]?.org_id).toBe(org.id)
	expect(JSON.parse(outbox.results[0]?.payload_json ?? '{}')).toMatchObject({
		action: 'member.added',
		orgId: org.id,
	})
	const membership = await db
		.prepare(
			`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(org.id, memberId)
		.first<{ role: string }>()
	expect(membership?.role).toBe('member')
})

test('createOrg rejects reserved and claimed handles via the shared claim helper', async () => {
	const db = await createDb()
	const creatorId = testStableUserIdFromEmail('claimer@example.com')
	await expect(
		createOrg({
			db,
			env: {} as Env,
			slug: 'admin',
			createdByUserId: creatorId,
			audit: createTestOrgAuditWriter(),
		}),
	).rejects.toBeInstanceOf(OrgSlugValidationError)
	await expect(
		createOrg({
			db,
			env: {} as Env,
			slug: 'admin',
			createdByUserId: creatorId,
			audit: createTestOrgAuditWriter(),
		}),
	).rejects.toThrow('This username is reserved.')
	for (const slug of ['me', 'ME']) {
		await expect(
			createOrg({
				db,
				env: {} as Env,
				slug,
				createdByUserId: creatorId,
				audit: createTestOrgAuditWriter(),
			}),
		).rejects.toThrow('This username is reserved.')
	}

	const taken = await createOrg({
		db,
		env: {} as Env,
		slug: 'already-taken',
		createdByUserId: creatorId,
		audit: createTestOrgAuditWriter(),
	})
	await expect(
		createOrg({
			db,
			env: {} as Env,
			slug: taken.slug,
			createdByUserId: testStableUserIdFromEmail('other@example.com'),
			audit: createTestOrgAuditWriter(),
		}),
	).rejects.toThrow('That name is taken.')
})

test('createOrg refuses a third free org inside the insert and leaves no partial rows', async () => {
	const db = await createDb()
	const creatorId = testStableUserIdFromEmail('capped@example.com')
	for (const slug of ['capped-one', 'capped-two']) {
		await createOrg({
			db,
			env: {} as Env,
			slug,
			createdByUserId: creatorId,
			audit: createTestOrgAuditWriter(),
		})
	}

	await expect(
		createOrg({
			db,
			env: {} as Env,
			slug: 'capped-three',
			createdByUserId: creatorId,
			audit: createTestOrgAuditWriter(),
		}),
	).rejects.toBeInstanceOf(FreeOrgLimitError)

	const org = await db
		.prepare(`SELECT id FROM orgs WHERE slug = 'capped-three'`)
		.first<{ id: string }>()
	expect(org).toBeNull()
	const handle = await db
		.prepare(`SELECT handle FROM handles WHERE handle = 'capped-three'`)
		.first<{ handle: string }>()
	expect(handle).toBeNull()
	const owned = await db
		.prepare(
			`SELECT COUNT(*) AS count FROM org_memberships WHERE user_id = ? AND role = 'owner' AND deleted_at IS NULL`,
		)
		.bind(creatorId)
		.first<{ count: number }>()
	expect(owned?.count).toBe(2)
})

async function seedUser(db: D1Database, email: string, username: string) {
	const stableUserId = testStableUserIdFromEmail(email)
	await db
		.prepare(
			`INSERT INTO users (email, username, password_hash, stable_user_id)
			 VALUES (?, ?, 'x', ?)`,
		)
		.bind(email, username, stableUserId)
		.run()
	return stableUserId
}

async function makeSiteAdmin(db: D1Database, stableUserId: string) {
	const user = await db
		.prepare(`SELECT id FROM users WHERE stable_user_id = ?`)
		.bind(stableUserId)
		.first<{ id: number }>()
	await assignUserRole({ db, userId: user!.id, roleName: 'admin' })
}

test('createOrg refuses reserved slugs for non-admins', async () => {
	const db = await createDb()
	const creatorId = await seedUser(db, 'plain@example.com', 'plain-person')
	await expect(
		createOrg({
			db,
			env: {} as Env,
			slug: 'kody-ops',
			createdByUserId: creatorId,
			audit: createTestOrgAuditWriter(),
		}),
	).rejects.toBeInstanceOf(OrgSlugValidationError)
})

test('createOrg lets a site admin take a reserved slug and audits the bypass', async () => {
	const db = await createDb()
	const adminId = await seedUser(db, 'site-admin@example.com', 'site-admin-one')
	await makeSiteAdmin(db, adminId)
	const audit = createTestOrgAuditWriter({ actorUserId: adminId })
	const org = await createOrg({
		db,
		env: {} as Env,
		slug: 'kody-ops',
		profileVisibility: 'private',
		createdByUserId: adminId,
		audit,
	})
	expect(org.slug).toBe('kody-ops')
	const rows = await audit.db
		.prepare(
			`SELECT action, details_json FROM org_audit_events WHERE org_id = ? ORDER BY rowid ASC`,
		)
		.bind(org.id)
		.all<{ action: string; details_json: string | null }>()
	const bypass = rows.results.find(
		(row) => row.action === 'org.name_policy_bypassed',
	)
	expect(JSON.parse(bypass?.details_json ?? '{}')).toMatchObject({
		slug: 'kody-ops',
		surface: 'org_create',
		site_admin_user_id: adminId,
		bypassed_checks: ['built_in_reserved'],
	})
	await expect(
		createOrg({
			db,
			env: {} as Env,
			slug: 'kody-ops',
			createdByUserId: adminId,
			audit,
		}),
	).rejects.toBeInstanceOf(OrgSlugValidationError)
	await expect(
		createOrg({
			db,
			env: {} as Env,
			slug: 'kody_ops!',
			createdByUserId: adminId,
			audit,
		}),
	).rejects.toBeInstanceOf(OrgSlugValidationError)
})
