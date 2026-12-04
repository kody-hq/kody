import { DatabaseSync } from 'node:sqlite'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { expect, test } from 'vitest'
import { mintApiToken } from '#worker/api-tokens/service.ts'
import { softDeleteGrant, upsertGrant } from '#worker/orgs/access-writes.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	profileTestCaller,
	profileTestManageGrant,
	seedProfileTestOrg,
} from './caller.test-support.ts'
import {
	createProfile,
	grantToProfile,
	listProfiles,
	requireProfilesCaller,
	revokeProfile,
	updateProfile,
} from './service.ts'
import { purgeProfiles, revokeProfilesForMember } from './store.ts'

const pkg = 'pkg_tools'

function setup(input: { packageExecute?: boolean } = {}) {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	seedProfileTestOrg(sqlite)
	const now = new Date().toISOString()
	sqlite
		.prepare(`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type,
		subject_id, created_by_user_id, created_at, updated_at)
		VALUES ('person-package', 'org_acme', 'package', ?, 'user', 'user_kent', 'user_kent', ?, ?)`)
		.run(pkg, now, now)
	sqlite.exec(
		"INSERT INTO grant_permissions (grant_id, permission) VALUES ('person-package', 'package:read')",
	)
	if (input.packageExecute !== false)
		sqlite.exec(
			"INSERT INTO grant_permissions (grant_id, permission) VALUES ('person-package', 'package:execute')",
		)
	const db = createD1FromSqlite(sqlite)
	const callerFor = (input: Parameters<typeof profileTestCaller>[1]) =>
		profileTestCaller(db, input)
	const count = (sql: string) => (sqlite.prepare(sql).get() as { n: number }).n
	return { sqlite, db, callerFor, count }
}

const readExecute = [
	{
		resourceType: 'package' as const,
		resourceId: pkg,
		permissions: ['package:read' as const, 'package:execute' as const],
	},
]

const reveal = {
	resourceType: 'credential',
	resourceId: 'secret-a',
	permissions: ['secret:read'],
} as const

function giveCredential(
	db: D1Database,
	permissions: Array<OrgPermission>,
	expiresAt?: string,
) {
	return upsertGrant({
		db,
		orgId: 'org_acme',
		resourceType: 'credential',
		resourceId: reveal.resourceId,
		family: 'secret',
		subject: { type: 'user', id: 'user_kent' },
		preset: null,
		permissions,
		expiresAt,
		createdByUserId: 'user_kent',
		audit: createTestOrgAuditWriter(),
	})
}

test.each([
	{ role: 'owner', permissions: ['secret:read'], allowed: true },
	{ role: 'admin', permissions: ['secret:read'], allowed: true },
	{ role: 'admin', permissions: [], allowed: false },
	{ role: 'member', permissions: ['secret:read'], allowed: true },
	{ role: 'member', permissions: ['secret:manage_access'], allowed: false },
	{
		role: 'member',
		permissions: ['secret:read'],
		finite: true,
		allowed: false,
	},
] as const)(
	'profile create and grant check live $role holdings: $permissions $finite',
	async ({ role, permissions, allowed, ...options }) => {
		const { db, callerFor, count, sqlite } = setup()
		sqlite
			.prepare(
				"UPDATE org_memberships SET role = ? WHERE user_id = 'user_kent'",
			)
			.run(role)
		const caller = callerFor({ role })
		if (permissions.length) {
			await giveCredential(
				db,
				[...permissions],
				'finite' in options
					? new Date(Date.now() + 60_000).toISOString()
					: undefined,
			)
		}
		const empty = await createProfile(caller, { name: 'empty' })
		const creation = createProfile(caller, { name: 'reveal', grants: [reveal] })
		const check = async (operation: Promise<unknown>) => {
			if (allowed) await expect(operation).resolves.toBeTruthy()
			else
				await expect(operation).rejects.toMatchObject({
					code: 'profile_grant_exceeds_caller',
				})
		}
		await check(creation)
		await check(
			grantToProfile(caller, {
				profileId: empty.id,
				grant: reveal,
				preset: null,
				label: 'secret-a',
			}),
		)
		expect(count('SELECT COUNT(*) AS n FROM profiles')).toBe(allowed ? 2 : 1)
		expect(
			count("SELECT COUNT(*) AS n FROM grants WHERE subject_type = 'profile'"),
		).toBe(allowed ? 2 : 0)
	},
)

test('outside collaborators cannot start or administer a profile in the shared org', async () => {
	const { callerFor, count } = setup()
	const { env, request } = callerFor({ role: null, userId: 'user_other' })
	await expect(
		requireProfilesCaller({
			env,
			callerContext: { request } as Parameters<
				typeof requireProfilesCaller
			>[0]['callerContext'],
		}),
	).rejects.toMatchObject({ code: 'not_allowed' })
	expect(count('SELECT COUNT(*) AS n FROM profiles')).toBe(0)
})

test('profiles cannot give themselves access or delegate beyond the parent snapshot', async () => {
	const { db, callerFor } = setup()
	await giveCredential(db, ['secret:read'])
	const person = callerFor({})
	const parent = await createProfile(person, {
		name: 'limited',
		grants: [profileTestManageGrant],
	})
	const caller = callerFor({ profileId: parent.id })
	await expect(
		createProfile(caller, { name: 'escalated', grants: [reveal] }),
	).rejects.toMatchObject({ code: 'profile_grant_exceeds_parent' })
	await expect(
		grantToProfile(caller, {
			profileId: parent.id,
			grant: reveal,
			preset: null,
			label: 'secret-a',
		}),
	).rejects.toMatchObject({ code: 'not_allowed' })
})

test('a token cannot pass a missing scope to a profile', async () => {
	const { db, callerFor, count } = setup()
	const caller = callerFor({})
	await giveCredential(db, ['secret:read'])
	const profile = await createProfile(caller, {
		name: 'temporary',
		expiresAt: new Date(Date.now() + 60_000).toISOString(),
	})
	const token = await mintApiToken({
		db,
		userId: caller.actor.userId,
		orgId: caller.orgId,
		name: 'test',
		scopes: ['profile:manage'],
		idleTtlSeconds: 3600,
		maxLifetimeSeconds: 86400,
		createdVia: 'api',
	})
	caller.request.credential = {
		...caller.request.credential,
		kind: 'api-token',
		id: token.id,
		scopes: ['profile:manage'],
	}
	await expect(
		createProfile(caller, {
			name: 'revealing',
			grants: [reveal],
			expiresAt: profile.expiresAt,
		}),
	).rejects.toMatchObject({ code: 'profile_grant_exceeds_caller' })
	await expect(
		grantToProfile(caller, {
			profileId: profile.id,
			grant: reveal,
			preset: null,
			label: 'secret-a',
		}),
	).rejects.toMatchObject({ code: 'profile_grant_exceeds_caller' })
	expect(
		count("SELECT COUNT(*) AS n FROM grants WHERE subject_type = 'profile'"),
	).toBe(0)
})

test.each(['create', 'grant'] as const)(
	'a token cannot %s a Reveal grant that outlives it',
	async (operation) => {
		const { db, callerFor, count } = setup()
		const caller = callerFor({})
		await giveCredential(db, ['secret:read'])
		const profile = await createProfile(caller, { name: 'existing' })
		const token = await mintApiToken({
			db,
			userId: caller.actor.userId,
			orgId: caller.orgId,
			name: 'finite',
			scopes: ['profile:manage', 'secret:read'],
			idleTtlSeconds: 3600,
			maxLifetimeSeconds: 86400,
			createdVia: 'api',
		})
		caller.request.credential = {
			...caller.request.credential,
			kind: 'api-token',
			id: token.id,
			scopes: ['profile:manage', 'secret:read'],
		}
		const attempt =
			operation === 'create'
				? createProfile(caller, { name: 'permanent', grants: [reveal] })
				: grantToProfile(caller, {
						profileId: profile.id,
						grant: reveal,
						preset: null,
						label: 'secret-a',
					})
		await expect(attempt).rejects.toThrow(/cannot outlive this API token/)
		expect(count('SELECT COUNT(*) AS n FROM profiles')).toBe(1)
		expect(
			count("SELECT COUNT(*) AS n FROM grants WHERE subject_type = 'profile'"),
		).toBe(0)
	},
)

test.each(['create', 'grant'] as const)(
	'profile %s rolls back if the source grant is revoked at commit',
	async (op) => {
		const { db, callerFor, count } = setup()
		const caller = callerFor({})
		const held = await giveCredential(db, ['secret:read'])
		const profile = await createProfile(caller, { name: 'existing' })
		const batch = db.batch.bind(db)
		db.batch = async (statements) => {
			db.batch = batch
			await softDeleteGrant({
				db,
				orgId: caller.orgId,
				grantId: held.id,
				audit: createTestOrgAuditWriter(),
			})
			return batch(statements)
		}
		const operation =
			op === 'create'
				? createProfile(caller, { name: 'racing', grants: [reveal] })
				: grantToProfile(caller, {
						profileId: profile.id,
						grant: reveal,
						preset: null,
						label: 'secret-a',
					})
		await expect(operation).rejects.toThrow('Access changed before the write')
		expect(count('SELECT COUNT(*) AS n FROM profiles')).toBe(1)
		expect(
			count("SELECT COUNT(*) AS n FROM grants WHERE subject_type = 'profile'"),
		).toBe(0)
	},
)

test('a person creates a profile with a snapshot of their own access', async () => {
	const { callerFor, count } = setup()
	const profile = await createProfile(callerFor({}), {
		name: 'release-bot',
		grants: readExecute,
	})
	expect(profile).toMatchObject({
		name: 'release-bot',
		depth: 1,
		status: 'active',
		chain: [{ name: 'release-bot' }],
		grants: [
			{
				resourceType: 'package',
				resourceId: pkg,
				permissions: expect.arrayContaining([
					'package:read',
					'package:execute',
				]),
			},
		],
	})
	expect(
		count(
			`SELECT COUNT(*) AS n FROM grants WHERE subject_type = 'profile' AND subject_id = '${profile.id}'`,
		),
	).toBe(1)
	// Profile grants never bump the org's access epoch.
	expect(count(`SELECT COUNT(*) AS n FROM orgs WHERE access_epoch > 0`)).toBe(0)
})

test('a profile cannot get access its creator lacks', async () => {
	const { callerFor } = setup({ packageExecute: false })
	await expect(
		createProfile(callerFor({}), {
			name: 'bot',
			grants: readExecute,
		}),
	).rejects.toMatchObject({ code: 'profile_grant_exceeds_caller' })
})

test('a sub-profile is capped by its parent: grants, expiry, and depth', async () => {
	const { callerFor } = setup()
	const me = callerFor({})
	const parent = await createProfile(me, {
		name: 'agent',
		expiresAt: '2099-01-01T00:00:00Z',
		grants: [
			{
				resourceType: 'package',
				resourceId: pkg,
				permissions: ['package:read'],
			},
		],
	})
	await expect(
		createProfile(me, {
			name: 'helper',
			parentProfileId: parent.id,
			grants: readExecute,
		}),
	).rejects.toMatchObject({ code: 'profile_grant_exceeds_parent' })
	await expect(
		createProfile(me, {
			name: 'helper',
			parentProfileId: parent.id,
			expiresAt: '2100-01-01T00:00:00Z',
		}),
	).rejects.toMatchObject({ code: 'profile_expiry_extension' })
	const child = await createProfile(me, {
		name: 'helper',
		parentProfileId: parent.id,
		grants: [
			{
				resourceType: 'package',
				resourceId: pkg,
				permissions: ['package:read'],
			},
		],
	})
	expect(child).toMatchObject({
		depth: 2,
		expiresAt: '2099-01-01T00:00:00.000Z',
		chain: [{ name: 'agent' }, { name: 'helper' }],
	})
	let tip = child
	for (const name of ['l3', 'l4', 'l5']) {
		tip = await createProfile(me, { name, parentProfileId: tip.id })
	}
	expect(tip.depth).toBe(5)
	await expect(
		createProfile(me, { name: 'l6', parentProfileId: tip.id }),
	).rejects.toMatchObject({ code: 'profile_depth_exceeded' })
})

test('names are unique per parent, and org-wide grants are refused', async () => {
	const { callerFor } = setup()
	const me = callerFor({})
	await createProfile(me, { name: 'bot' })
	await expect(createProfile(me, { name: 'bot' })).rejects.toMatchObject({
		code: 'profile_name_taken',
	})
	await expect(
		createProfile(me, {
			name: 'wide',
			grants: [
				{
					resourceType: 'org' as never,
					resourceId: 'org_acme',
					permissions: ['package:read'],
				},
			],
		}),
	).rejects.toMatchObject({ code: 'profile_grant_not_allowed' })
})

test('a profile cannot edit itself, an ancestor, or a sibling; it can edit a descendant', async () => {
	const { callerFor } = setup()
	const me = callerFor({})
	const root = await createProfile(me, {
		name: 'root',
		grants: [profileTestManageGrant],
	})
	const a = await createProfile(me, {
		name: 'a',
		parentProfileId: root.id,
		grants: [profileTestManageGrant],
	})
	const b = await createProfile(me, { name: 'b', parentProfileId: root.id })
	const aChild = await createProfile(me, { name: 'a1', parentProfileId: a.id })
	const asA = callerFor({ profileId: a.id })
	const soon = '2098-01-01T00:00:00Z'
	for (const target of [a, root, b]) {
		await expect(
			updateProfile(asA, { profileId: target.id, expiresAt: soon }),
		).rejects.toMatchObject({ code: expect.stringMatching(/not_/) })
	}
	await expect(
		updateProfile(asA, { profileId: aChild.id, expiresAt: soon }),
	).resolves.toMatchObject({ expiresAt: '2098-01-01T00:00:00.000Z' })
	// A profile creating a profile makes a sub-profile of itself.
	const made = await createProfile(asA, { name: 'a2' })
	expect(made.chain.map((entry) => entry.name)).toEqual(['root', 'a', 'a2'])
	expect(made.createdByProfileId).toBe(a.id)
	expect((await listProfiles(asA)).map((p) => p.name).sort()).toEqual([
		'a1',
		'a2',
	])
})

test('expiry only shortens', async () => {
	const { callerFor } = setup()
	const me = callerFor({})
	const bot = await createProfile(me, {
		name: 'bot',
		expiresAt: '2099-01-01T00:00:00Z',
	})
	await expect(
		updateProfile(me, { profileId: bot.id, expiresAt: '2100-01-01T00:00:00Z' }),
	).rejects.toMatchObject({ code: 'profile_expiry_extension' })
	await expect(
		updateProfile(me, { profileId: bot.id, expiresAt: '2098-01-01T00:00:00Z' }),
	).resolves.toMatchObject({ expiresAt: '2098-01-01T00:00:00.000Z' })
})

test('an Owner lists and revokes another member’s profile but cannot edit it; revoke cascades and is final', async () => {
	const { callerFor } = setup()
	const me = callerFor({})
	const root = await createProfile(me, { name: 'root' })
	const child = await createProfile(me, {
		name: 'child',
		parentProfileId: root.id,
	})
	const owner = callerFor({ userId: 'user_owner', isOwner: true })
	const stranger = callerFor({ userId: 'user_other' })
	expect(await listProfiles(stranger)).toEqual([])
	await expect(
		listProfiles(stranger, { allMembers: true }),
	).rejects.toMatchObject({ code: 'not_allowed' })
	expect(await listProfiles(owner, { allMembers: true })).toHaveLength(2)
	await expect(
		updateProfile(owner, {
			profileId: root.id,
			expiresAt: '2098-01-01T00:00:00Z',
		}),
	).rejects.toMatchObject({ code: 'not_allowed' })
	await expect(
		revokeProfile(stranger, { profileId: root.id }),
	).rejects.toMatchObject({ status: 403 })
	expect(await revokeProfile(owner, { profileId: root.id })).toMatchObject({
		status: 'revoked',
	})
	const [listedChild] = (await listProfiles(me)).filter(
		(p) => p.id === child.id,
	)
	expect(listedChild?.status).toBe('parent_inactive')
	await expect(
		createProfile(me, { name: 'late', parentProfileId: child.id }),
	).rejects.toMatchObject({ code: 'profile_inactive' })
	await expect(
		updateProfile(me, {
			profileId: root.id,
			expiresAt: '2098-01-01T00:00:00Z',
		}),
	).rejects.toMatchObject({ code: 'profile_inactive' })
})

test('offboarding revokes a member’s profiles and purge removes them with their grants after 30 days', async () => {
	const { callerFor, db, count, sqlite } = setup()
	const me = callerFor({})
	const root = await createProfile(me, { name: 'root', grants: readExecute })
	await createProfile(me, {
		name: 'child',
		parentProfileId: root.id,
		grants: readExecute,
	})
	await createProfile(callerFor({ userId: 'user_cole' }), { name: 'keep' })
	await revokeProfilesForMember(db, {
		orgId: 'org_acme',
		userId: 'user_kent',
		now: '2026-01-01T00:00:00.000Z',
	})
	expect(
		count(`SELECT COUNT(*) AS n FROM profiles WHERE revoked_at IS NOT NULL`),
	).toBe(2)
	await purgeProfiles(db, { now: new Date('2026-01-15T00:00:00.000Z') })
	expect(count(`SELECT COUNT(*) AS n FROM profiles`)).toBe(3)
	sqlite.exec('PRAGMA foreign_keys = ON')
	const purged = await purgeProfiles(db, {
		now: new Date('2026-02-15T00:00:00.000Z'),
	})
	expect(purged).toMatchObject({ profiles: 2, grants: 2 })
	expect(count(`SELECT COUNT(*) AS n FROM profiles`)).toBe(1)
	expect(
		count(`SELECT COUNT(*) AS n FROM grants WHERE subject_type = 'profile'`),
	).toBe(0)
})

test('purge removes a revoked profile with descendants that never expire', async () => {
	const { callerFor, db, count } = setup()
	const me = callerFor({})
	const root = await createProfile(me, { name: 'root', grants: readExecute })
	await createProfile(me, {
		name: 'child',
		parentProfileId: root.id,
		grants: readExecute,
	})
	await revokeProfile(me, { profileId: root.id })
	const purged = await purgeProfiles(db, {
		now: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
	})
	expect(purged.profiles).toBe(2)
	expect(count(`SELECT COUNT(*) AS n FROM profiles`)).toBe(0)
})
