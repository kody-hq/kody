import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import {
	d1LockRetryMaxAttempts,
	readD1RetryAttempts,
} from '#worker/d1-retry.ts'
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
} from './access-compile.ts'
import { AuthorizationUnavailableError } from './authorization-unavailable.ts'
import { computeEffectivePermissions } from './authorize.ts'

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

test('owner compile returns every permission without reading grants', async () => {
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
	const compiled = await compileAccessForRequest({ db, request })
	expect(compiled.isOwner).toBe(true)
	expect(compiled.orgPermissions.has('package:write')).toBe(true)
	expect(compiled.resourcePermissions.size).toBe(0)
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

test.each(['recovers', 'exhausts retries'])(
	'authorization %s after temporary D1 overload reading the org epoch',
	async (outcome) => {
		const db = await createDb()
		const { requestFor } = await seedMember(db, 'retry@example.com')
		const overload = new Error(
			'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
		)
		const prepare = db.prepare.bind(db)
		let attempts = 0
		const spy = vi.spyOn(db, 'prepare').mockImplementation((sql) => {
			const statement = prepare(sql)
			if (!sql.includes('SELECT id, access_epoch')) return statement
			attempts++
			if (attempts === 1 || outcome === 'exhausts retries') {
				const bind = statement.bind.bind(statement)
				vi.spyOn(statement, 'bind').mockImplementation((...values) => {
					const bound = bind(...values)
					vi.spyOn(bound, 'all').mockRejectedValueOnce(overload)
					return bound
				})
			}
			return statement
		})
		vi.useFakeTimers()
		try {
			const permissions = computeEffectivePermissions({
				env: { APP_DB: db } as Env,
				request: requestFor('member'),
			})
			const assertion =
				outcome === 'recovers'
					? expect(
							permissions.then((access) => access.permissions.has('org:read')),
						).resolves.toBe(true)
					: expect(permissions).rejects.toBeInstanceOf(
							AuthorizationUnavailableError,
						)
			await vi.runAllTimersAsync()
			await assertion
			expect(attempts).toBe(outcome === 'recovers' ? 2 : d1LockRetryMaxAttempts)
			if (outcome === 'exhausts retries') {
				expect(
					readD1RetryAttempts(
						await permissions.catch((error: unknown) => error),
					),
				).toBe(d1LockRetryMaxAttempts)
			}
		} finally {
			spy.mockRestore()
			vi.useRealTimers()
		}
	},
)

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
