import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import {
	loadOrgMemberCreation,
	updateOrgMemberCreation,
} from '#worker/orgs/member-creation.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import {
	bumpAccessEpochStatement,
	compileAccessForRequest,
	withoutUnifiedPermissionLegacyFloor,
} from './access-compile.ts'

async function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	await ensureOrgsTestSchema(db)
	return db
}

async function seedOwner(db: D1Database, email: string) {
	const userId = testStableUserIdFromEmail(email)
	const username = `u${userId.slice(0, 8)}`
	await provisionPersonalOrg(db, {
		stableUserId: userId,
		username,
	})
	return { userId, username }
}

test('owner compiles org authority but no resource permissions without grants', async () => {
	const db = await createDb()
	const { userId, username } = await seedOwner(db, 'owner@example.com')
	const request = deriveRequestContext({
		user: {
			userId: personIdFromStored(userId),
			username,
		},
		source: { kind: 'session' },
		orgBinding: {
			org: { id: ownerIdFromStored(userId), slug: username },
			role: 'owner',
		},
	})
	const compiled = await withoutUnifiedPermissionLegacyFloor(() =>
		compileAccessForRequest({ db, request }),
	)
	expect(compiled.isOwner).toBe(true)
	expect(compiled.orgPermissions.has('org:delete')).toBe(true)
	expect(compiled.orgPermissions.has('package:write')).toBe(false)
	expect(compiled.resourcePermissions.size).toBe(0)
})

test('live owners retain the legacy resource floor until the org is activated, even without a cutover snapshot', async () => {
	const db = await createDb()
	const { userId, username } = await seedOwner(db, 'legacy-owner@example.com')
	const request = deriveRequestContext({
		user: { userId: personIdFromStored(userId), username },
		source: { kind: 'session' },
		orgBinding: {
			org: { id: ownerIdFromStored(userId), slug: username },
			role: 'owner',
		},
	})
	const access = await compileAccessForRequest({ db, request })
	expect(access.orgPermissions.has('package:write')).toBe(true)
	expect(access.orgPermissions.has('integration:view')).toBe(true)
	expect(access.orgPermissions.has('machine_capability:use')).toBe(false)
	const strict = await withoutUnifiedPermissionLegacyFloor(() =>
		compileAccessForRequest({ db, request }),
	)
	expect(strict.orgPermissions.has('package:write')).toBe(false)
	await db
		.prepare('INSERT INTO unified_permission_coverage VALUES (?, ?2, 0, ?2)')
		.bind(userId, '2026-12-01T00:00:00.000Z')
		.run()
	expect(
		(await compileAccessForRequest({ db, request })).orgPermissions.has(
			'package:write',
		),
	).toBe(false)
})

test('a Use grant on a package plus the ad-hoc rule grants org:execute', async () => {
	const db = await createDb()
	const { userId, username } = await seedOwner(db, 'owner2@example.com')
	const memberId = testStableUserIdFromEmail('member@example.com')
	const now = new Date().toISOString()
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(userId, memberId, now)
		.run()
	const grantId = crypto.randomUUID()
	const packageId = crypto.randomUUID()
	await db
		.prepare(
			`INSERT INTO grants (
				id, org_id, resource_type, resource_id, subject_type, subject_id,
				preset, created_by_user_id, created_at, updated_at
			) VALUES (?, ?, 'package', ?, 'user', ?, 'use', ?, ?, ?)`,
		)
		.bind(grantId, userId, packageId, memberId, userId, now, now)
		.run()
	await db
		.prepare(
			`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?), (?, ?)`,
		)
		.bind(grantId, 'package:read', grantId, 'package:execute')
		.run()

	const request = deriveRequestContext({
		user: {
			userId: personIdFromStored(memberId),
			username: 'member',
		},
		source: { kind: 'session' },
		orgBinding: {
			org: { id: ownerIdFromStored(userId), slug: username },
			role: 'member',
		},
	})
	const compiled = await compileAccessForRequest({ db, request })
	expect(compiled.isOwner).toBe(false)
	expect(compiled.orgPermissions.has('org:execute')).toBe(true)
	expect(
		compiled.resourcePermissions
			.get(`package:${packageId}`)
			?.has('package:execute'),
	).toBe(true)
	expect(compiled.orgPermissions.has('package:write')).toBe(false)
})

test('bumping access_epoch invalidates the cache on the next compile', async () => {
	const db = await createDb()
	const { userId, username } = await seedOwner(db, 'owner3@example.com')
	const memberId = testStableUserIdFromEmail('member2@example.com')
	const now = new Date().toISOString()
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(userId, memberId, now)
		.run()
	const request = deriveRequestContext({
		user: {
			userId: personIdFromStored(memberId),
			username: 'member',
		},
		source: { kind: 'session' },
		orgBinding: {
			org: { id: ownerIdFromStored(userId), slug: username },
			role: 'member',
		},
	})
	const first = await compileAccessForRequest({ db, request })
	expect(first.epoch).toBe(0)
	await bumpAccessEpochStatement(db, userId).run()
	const second = await compileAccessForRequest({ db, request })
	expect(second.epoch).toBe(1)
})

async function seedMember(db: D1Database, ownerEmail: string) {
	const { userId, username } = await seedOwner(db, ownerEmail)
	const memberId = testStableUserIdFromEmail(`member-of-${ownerEmail}`)
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.bind(userId, memberId, new Date().toISOString())
		.run()
	const requestFor = (role: 'owner' | 'member') =>
		deriveRequestContext({
			user: {
				userId: personIdFromStored(role === 'owner' ? userId : memberId),
				username: role,
			},
			source: { kind: 'session' },
			orgBinding: {
				org: { id: ownerIdFromStored(userId), slug: username },
				role,
			},
		})
	return { orgId: userId, requestFor }
}

test('Members can create credentials but not packages by default', async () => {
	const db = await createDb()
	const { requestFor } = await seedMember(db, 'defaults@example.com')
	const member = await compileAccessForRequest({
		db,
		request: requestFor('member'),
	})
	expect(member.orgPermissions.has('secret:create')).toBe(true)
	expect(member.orgPermissions.has('integration:create')).toBe(true)
	expect(member.orgPermissions.has('package:create')).toBe(false)
	// Creating never brings write on what others made.
	for (const write of ['secret:write', 'integration:write', 'package:write']) {
		expect(member.orgPermissions.has(write as never)).toBe(false)
	}
})

test('member settings change what every Member compiles, never Owners', async () => {
	const db = await createDb()
	const { orgId, requestFor } = await seedMember(db, 'settings@example.com')
	const audit = createTestOrgAuditWriter({ appDb: db })

	const enabled = await updateOrgMemberCreation(db, {
		orgId,
		packages: true,
		credentials: false,
		audit,
	})
	expect(enabled).toMatchObject({
		ok: true,
		changed: true,
		settings: { packages: true, credentials: false },
	})
	expect(await loadOrgMemberCreation(db, orgId)).toEqual({
		packages: true,
		credentials: false,
	})
	const member = await compileAccessForRequest({
		db,
		request: requestFor('member'),
	})
	expect(member.epoch).toBe(1)
	expect(member.orgPermissions.has('package:create')).toBe(true)
	expect(member.orgPermissions.has('secret:create')).toBe(false)
	expect(member.orgPermissions.has('integration:create')).toBe(false)

	const owner = await compileAccessForRequest({
		db,
		request: requestFor('owner'),
	})
	expect(owner.orgPermissions.has('secret:create')).toBe(true)
	expect(owner.orgPermissions.has('package:create')).toBe(true)

	// Saving the same values writes nothing and keeps the cache.
	expect(
		await updateOrgMemberCreation(db, { orgId, packages: true, audit }),
	).toMatchObject({ ok: true, changed: false })
	expect(
		(await compileAccessForRequest({ db, request: requestFor('member') }))
			.epoch,
	).toBe(1)
})
