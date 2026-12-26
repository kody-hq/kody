import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { afterEach, expect, test, vi } from 'vitest'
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
import { fileTreeAccess } from '#worker/files/tree-access.ts'
import type { FileMetadata } from '#universal/files.ts'
import {
	bumpAccessEpochStatement,
	compileAccessForActor,
	compileAccessForActorInOrgs,
	compileAccessForRequest,
	withoutAccessCacheWrites,
} from './access-compile.ts'
import { AuthorizationUnavailableError } from './authorization-unavailable.ts'
import { computeEffectivePermissions, hasOwnerAuthority } from './authorize.ts'

afterEach(() => {
	vi.useRealTimers()
})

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
			if (!sql.includes('SELECT o.id, o.access_epoch')) return statement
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

test('team Admins honor direct file grants inside a restricted folder and respect revocation and token scopes', async () => {
	const db = await createDb()
	const { userId: ownerId, username } = await seedOwner(
		db,
		'restricted-owner@example.com',
	)
	const adminId = testStableUserIdFromEmail('restricted-admin@example.com')
	const now = new Date().toISOString()
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'admin', ?)`,
		)
		.bind(ownerId, adminId, now)
		.run()

	const makeAdminRequest = (scopes?: ReadonlyArray<OrgPermission>) =>
		deriveRequestContext({
			user: {
				userId: personIdFromStored(adminId),
				username: 'team-admin',
			},
			source: scopes
				? { kind: 'api-token', tokenId: 'tok_scoped' }
				: { kind: 'session' },
			...(scopes ? { scopes } : {}),
			orgBinding: {
				org: { id: ownerIdFromStored(ownerId), slug: username },
				role: 'admin',
			},
		})

	const dirId = crypto.randomUUID()
	const childId = crypto.randomUUID()
	const files = new Map<string, FileMetadata>([
		[
			dirId,
			{
				id: dirId,
				name: 'Restricted Guide',
				mediaType: 'application/vnd.kody.directory',
				revisionId: null,
				revisions: [],
				accessMode: 'restricted',
				createdAt: now,
				updatedAt: now,
			},
		],
		[
			childId,
			{
				id: childId,
				parentId: dirId,
				name: 'setup.md',
				mediaType: 'text/markdown',
				revisionId: 'rev-1',
				revisions: [],
				accessMode: 'inherit',
				createdAt: now,
				updatedAt: now,
			},
		],
	])

	const env = { APP_DB: db } as Env

	// Without a direct grant on the restricted directory, Admin is denied on the child.
	const beforeEffective = await computeEffectivePermissions({
		env,
		request: makeAdminRequest(),
	})
	expect(beforeEffective.isOwner).toBe(false)
	expect(beforeEffective.isAdmin).toBe(true)
	expect(hasOwnerAuthority(beforeEffective)).toBe(true)
	expect(beforeEffective.permissions.has('org:delete')).toBe(false)
	expect(fileTreeAccess(beforeEffective, files, 'file:read', childId)).toEqual({
		allowed: false,
		error: expect.objectContaining({
			code: 'missing_permission',
			permission: 'file:read',
			resource: expect.objectContaining({ type: 'file', id: dirId }),
		}),
	})

	// Grant Admin direct file:read on the restricted directory and bump epoch.
	const grantId = crypto.randomUUID()
	await db.batch([
		db
			.prepare(
				`INSERT INTO grants (
					id, org_id, resource_type, resource_id, subject_type, subject_id,
					preset, created_by_user_id, created_at, updated_at
				) VALUES (?, ?, 'file', ?, 'user', ?, 'read', ?, ?, ?)`,
			)
			.bind(grantId, ownerId, dirId, adminId, ownerId, now, now),
		db
			.prepare(
				`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, 'file:read')`,
			)
			.bind(grantId),
		bumpAccessEpochStatement(db, ownerId),
	])

	// Cold compile + warm access_cache hit both allow reading the inheriting child
	// while preserving isAdmin and keeping org:delete off.
	for (let pass = 0; pass < 2; pass++) {
		const effective = await computeEffectivePermissions({
			env,
			request: makeAdminRequest(),
		})
		expect(effective.isOwner).toBe(false)
		expect(effective.isAdmin).toBe(true)
		expect(hasOwnerAuthority(effective)).toBe(true)
		expect(effective.permissions.has('org:delete')).toBe(false)
		expect(fileTreeAccess(effective, files, 'file:read', childId)).toEqual({
			allowed: true,
		})
	}

	// Token scope limitations still apply even with the direct grant.
	const scopedEffective = await computeEffectivePermissions({
		env,
		request: makeAdminRequest(['package:read']),
	})
	expect(fileTreeAccess(scopedEffective, files, 'file:read', childId)).toEqual({
		allowed: false,
		error: expect.objectContaining({
			code: 'credential_scope',
			permission: 'file:read',
		}),
	})

	// Revoking the direct grant and bumping epoch denies the next read.
	await db.batch([
		db
			.prepare(`DELETE FROM grant_permissions WHERE grant_id = ?`)
			.bind(grantId),
		db.prepare(`DELETE FROM grants WHERE id = ?`).bind(grantId),
		bumpAccessEpochStatement(db, ownerId),
	])
	const afterRevoke = await computeEffectivePermissions({
		env,
		request: makeAdminRequest(),
	})
	expect(fileTreeAccess(afterRevoke, files, 'file:read', childId)).toEqual({
		allowed: false,
		error: expect.objectContaining({
			code: 'missing_permission',
			permission: 'file:read',
			resource: expect.objectContaining({ type: 'file', id: dirId }),
		}),
	})

	// A cached entry at the same epoch must never carry permissions across a
	// different live role (Admin -> Member, Billing -> Member, Member -> Admin).
	const orgId = ownerIdFromStored(ownerId)
	const demotedCompiled = await compileAccessForActor({
		db,
		orgId,
		userId: adminId,
		role: 'member',
	})
	expect(demotedCompiled.isAdmin).toBeUndefined()
	expect(demotedCompiled.orgPermissions.has('member:write')).toBe(false)

	const billingCompiled = await compileAccessForActor({
		db,
		orgId,
		userId: adminId,
		role: 'billing',
	})
	expect(billingCompiled.orgPermissions.has('billing:write')).toBe(true)

	const afterBillingDemoted = await compileAccessForActor({
		db,
		orgId,
		userId: adminId,
		role: 'member',
	})
	expect(afterBillingDemoted.orgPermissions.has('billing:write')).toBe(false)

	const repromotedCompiled = await compileAccessForActor({
		db,
		orgId,
		userId: adminId,
		role: 'admin',
	})
	expect(repromotedCompiled.isAdmin).toBe(true)
	expect(repromotedCompiled.orgPermissions.has('org:delete')).toBe(false)
})

const cacheUserId = 'cached-member'
const cacheNow = new Date('2026-11-01T12:00:00.000Z')

/**
 * Orgs whose cache rows claim `org:delete`, which no Member compile grants,
 * so the permission shows whether a compile trusted its cache row.
 */
async function createCacheDb(orgCount = 1) {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(cacheNow)
	const sqlite = new DatabaseSync(':memory:')
	const queries: Array<string> = []
	let afterRead = () => {}
	const db = createD1FromSqlite(sqlite, {
		queries,
		maxBindings: 100,
		onQueryRows: () => afterRead(),
	})
	await ensureOrgsTestSchema(db)
	const orgIds = Array.from({ length: orgCount }, (_, index) =>
		ownerIdFromStored(`org-${index}`),
	)
	const insertOrg = sqlite.prepare(
		`INSERT INTO orgs (id, slug, display_name, access_epoch, created_at, updated_at)
		 VALUES (?, ?, ?, 0, '', '')`,
	)
	for (const orgId of orgIds) insertOrg.run(orgId, orgId, orgId)
	const plant = (
		orgId: string,
		row: {
			userId?: string
			epoch?: number
			json?: string
			validUntil?: string
		} = {},
	) =>
		sqlite
			.prepare(
				`INSERT INTO access_cache (org_id, user_id, epoch, compiled_json, computed_at, valid_until)
				 VALUES (?, ?, ?, ?, '', ?)`,
			)
			.run(
				orgId,
				row.userId ?? cacheUserId,
				row.epoch ?? 0,
				row.json ??
					JSON.stringify({
						format: 8,
						role: 'member',
						isOwner: false,
						orgPermissions: ['org:delete'],
						resourcePermissions: {},
					}),
				row.validUntil ?? null,
			)
	/** Whether each org's compile trusted its row, and the SQL it took. */
	const compile = async () => {
		queries.length = 0
		const compiled = await compileAccessForActorInOrgs({
			db,
			userId: cacheUserId,
			orgs: orgIds.map((orgId) => ({ orgId, role: 'member' as const })),
		})
		return {
			trusted: compiled.map((access) =>
				access.orgPermissions.has('org:delete'),
			),
			queries: [...queries],
		}
	}
	return {
		sqlite,
		orgIds,
		plant,
		compile,
		onRead: (callback: () => void) => {
			afterRead = callback
		},
	}
}

test('a current cache row answers a compile with one statement', async () => {
	const { orgIds, plant, compile } = await createCacheDb()
	plant(orgIds[0]!, { validUntil: '2026-11-01T12:00:01.000Z' })
	const { trusted, queries } = await compile()
	expect(trusted).toEqual([true])
	expect(queries).toHaveLength(1)
})

const expiresDuringRead = '2026-11-01T12:00:01.000Z'

test.each([
	['is missing', null],
	['belongs to another person', { userId: 'someone-else' }],
	['has an older epoch', { epoch: -1 }],
	['has a newer epoch', { epoch: 1 }],
	['expires while it is read', { validUntil: expiresDuringRead }],
	['is corrupt', { json: '{"format":8,"role":"member"' }],
])('a compile recomputes when its cache row %s', async (_, row) => {
	const { orgIds, plant, compile, onRead } = await createCacheDb()
	if (row) plant(orgIds[0]!, row)
	onRead(() => vi.setSystemTime(new Date(expiresDuringRead)))
	expect((await compile()).trusted).toEqual([false])
	// The recompile replaced the row, so the next compile is a hit.
	const next = await compile()
	expect(next.trusted).toEqual([false])
	expect(next.queries).toHaveLength(1)
})

test('a batch over the bound-parameter limit trusts only its current rows', async () => {
	// 99 org ids and the person fill one statement, so the 100th needs another.
	const { orgIds, plant, compile } = await createCacheDb(100)
	for (const index of [0, 98, 99]) plant(orgIds[index]!)
	plant(orgIds[1]!, { epoch: 1 })
	const { trusted, queries } = await compile()
	expect(trusted.flatMap((hit, index) => (hit ? [index] : []))).toEqual([
		0, 98, 99,
	])
	expect(
		queries.filter((sql) => sql.includes('JOIN access_cache')),
	).toHaveLength(2)
	expect((await compile()).queries).toHaveLength(2)
})

test('a read-only compile neither trusts nor touches the cache', async () => {
	const { sqlite, orgIds, plant, compile } = await createCacheDb()
	plant(orgIds[0]!)
	const rows = () => sqlite.prepare(`SELECT * FROM access_cache`).all()
	const before = rows()
	const { trusted, queries } = await withoutAccessCacheWrites(compile)
	expect(trusted).toEqual([false])
	expect(queries.filter((sql) => sql.includes('access_cache'))).toEqual([])
	expect(rows()).toEqual(before)
})

test('a deleted org errors even with a current cache row', async () => {
	const { sqlite, orgIds, plant, compile } = await createCacheDb()
	plant(orgIds[0]!)
	sqlite.exec(`UPDATE orgs SET deleted_at = '2026-11-01'`)
	await expect(compile()).rejects.toThrow('Org org-0 was not found')
})

test('a database without an orgs table reports the org as not found', async () => {
	await expect(
		compileAccessForActor({
			db: createD1FromSqlite(new DatabaseSync(':memory:')),
			orgId: ownerIdFromStored('org-0'),
			userId: cacheUserId,
			role: 'member',
		}),
	).rejects.toThrow('Org org-0 was not found')
})
