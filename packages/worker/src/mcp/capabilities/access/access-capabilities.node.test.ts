import { upsertGrant } from '#worker/orgs/access-writes.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { compileAccessForRequest } from '#worker/authorization/access-compile.ts'
import { LivePersonRequiredError } from '#worker/authorization/authorize.ts'
import { orgEpochFromRow } from '#worker/mcp-auth-cache.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import {
	deriveRequestContext,
	type RequestSource,
} from '#worker/request-context/request-context.ts'
import { silenceExpectedConsoleErrors } from '#worker/test-support/console-spies.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import {
	accessGrantCapability,
	accessRevokeCapability,
} from './access-grants.ts'
import { inviteAcceptCapability, inviteCreateCapability } from './invites.ts'
import { orgCreateCapability, orgMemberListCapability } from './org-members.ts'
import {
	teamCreateCapability,
	teamDeleteCapability,
	teamListCapability,
	teamMemberAddCapability,
	teamMemberRemoveCapability,
} from './teams.ts'

async function createDb(input?: { allMigrations: boolean }) {
	const sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	if (input?.allMigrations) {
		applyAllMigrations(
			sqlite,
			new URL('../../../../migrations/', import.meta.url),
		)
		return db
	}
	await ensureOrgsTestSchema(db)
	await ensureUsersTestSchema({ db })
	return db
}

async function insertPerson(
	db: D1Database,
	input: { personId: string; username: string; email: string },
) {
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id)
			 VALUES (?, ?, 'x', ?)`,
		)
		.bind(input.username, input.email, input.personId)
		.run()
}

function capabilityContext(input: {
	db: D1Database
	userId: string
	email: string
	username: string
	org?: { id: string; slug: string; role: OrgRole | null }
	auditDb?: D1Database
	source?: RequestSource
}) {
	return {
		env: {
			APP_DB: input.db,
			AUDIT_DB: input.auditDb ?? createAuditTestDb(),
		} as Env,
		callerContext: createMcpCallerContext({
			source: input.source ?? { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(input.userId),
				email: input.email,
				displayName: input.username,
				username: input.username,
			},
			orgBinding: input.org
				? {
						org: {
							id: ownerIdFromStored(input.org.id),
							slug: input.org.slug,
						},
						role: input.org.role,
					}
				: undefined,
		}),
	}
}

async function seedAuthority(
	db: D1Database,
	orgId: string,
	userId: string,
	resourceType: 'org' | 'package',
	resourceId: string,
	permissions: ReadonlyArray<OrgPermission>,
) {
	await upsertGrant({
		db,
		orgId,
		resourceType,
		resourceId,
		subject: { type: 'user', id: userId },
		preset: null,
		permissions,
		createdByUserId: userId,
		audit: createTestOrgAuditWriter(),
	})
}

test('package use grants compile only read and execute access', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'owneruser',
	})
	const owner = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner@example.com',
		username: 'owneruser',
	})
	const created = await orgCreateCapability.handler(
		{ slug: 'Rocket-Co', display_name: 'Rocket Co' },
		owner,
	)
	const guestId = testStableUserIdFromEmail('guest@example.com')
	const packageId = crypto.randomUUID()
	await seedAuthority(db, created.org.id, ownerId, 'package', packageId, [
		'package:manage_access',
		'package:read',
		'package:execute',
	])
	await accessGrantCapability.handler(
		{
			resource_type: 'package',
			resource_id: packageId,
			subject_type: 'user',
			subject_id: guestId,
			preset: 'use',
		},
		capabilityContext({
			db,
			userId: ownerId,
			email: 'owner@example.com',
			username: 'owneruser',
			org: { id: created.org.id, slug: created.org.slug, role: 'owner' },
		}),
	)
	const request = deriveRequestContext({
		user: {
			userId: personIdFromStored(guestId),
			username: 'guestuser',
		},
		source: { kind: 'session' },
		orgBinding: {
			org: { id: ownerIdFromStored(created.org.id), slug: 'rocket-co' },
			role: 'member',
		},
	})
	const compiled = await compileAccessForRequest({ db, request })
	expect(
		compiled.resourcePermissions
			.get(`package:${packageId}`)
			?.has('package:execute'),
	).toBe(true)
	expect(
		compiled.resourcePermissions
			.get(`package:${packageId}`)
			?.has('package:read'),
	).toBe(true)
	expect(compiled.orgPermissions.has('package:write')).toBe(false)
})

test.each([
	{
		label: 'Owner with a grant',
		role: 'owner',
		holdings: ['package:manage_access', 'package:read'],
		allowed: true,
	},
	{
		label: 'Admin with a grant',
		role: 'admin',
		holdings: ['package:manage_access', 'package:read'],
		allowed: true,
	},
	{
		label: 'Admin without a grant',
		role: 'admin',
		holdings: [],
		allowed: true,
	},
	{
		label: 'Member with a grant',
		role: 'member',
		holdings: ['package:manage_access', 'package:read'],
		allowed: true,
	},
	{
		label: 'Member with only Modify',
		role: 'member',
		holdings: ['package:manage_access'],
		allowed: false,
	},
	{
		label: 'outside collaborator with a grant',
		role: null,
		holdings: ['package:manage_access', 'package:read'],
		allowed: true,
	},
] as const)(
	'accessGrant caps $label to their actual holdings',
	async ({ role, holdings, allowed }) => {
		const db = await createDb()
		const orgId = 'org-matrix'
		const personId = testStableUserIdFromEmail('actor@example.com')
		const recipientId = testStableUserIdFromEmail('recipient@example.com')
		const now = new Date().toISOString()
		await db
			.prepare(
				`CREATE TABLE saved_packages (
					id TEXT, user_id TEXT, name TEXT, kody_id TEXT, description TEXT,
					tags_json TEXT, search_text TEXT, source_id TEXT, has_app INTEGER,
					has_skills INTEGER, hidden INTEGER, is_private INTEGER,
					is_internet_visible INTEGER, locked_at TEXT, codemods_opted_out_at TEXT,
					created_at TEXT, updated_at TEXT, deleted_at TEXT
				)`,
			)
			.run()
		await db
			.prepare(`INSERT INTO orgs (id, slug, created_at, updated_at)
		VALUES (?, 'matrix', ?, ?)`)
			.bind(orgId, now, now)
			.run()
		if (role) {
			await db
				.prepare(`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			VALUES (?, ?, ?, ?)`)
				.bind(orgId, personId, role, now)
				.run()
		}
		if (holdings.length)
			await seedAuthority(
				db,
				orgId,
				personId,
				'package',
				'pkg-matrix',
				holdings,
			)
		const ctx = capabilityContext({
			db,
			userId: personId,
			email: 'actor@example.com',
			username: 'actor',
			org: { id: orgId, slug: 'matrix', role },
		})
		const grant = (subjectId: string, permission: OrgPermission) =>
			accessGrantCapability.handler(
				{
					resource_type: 'package',
					resource_id: 'pkg-matrix',
					subject_type: 'user',
					subject_id: subjectId,
					permissions: [permission],
				},
				ctx,
			)
		if (allowed) {
			await expect(grant(recipientId, 'package:read')).resolves.toMatchObject({
				grant: { subject_id: recipientId, permissions: ['package:read'] },
			})
		} else {
			await expect(grant(recipientId, 'package:read')).rejects.toThrow(
				/Missing package:/,
			)
		}
		if (role === 'owner' || role === 'admin') {
			await expect(grant(personId, 'package:write')).resolves.toMatchObject({
				grant: { subject_id: personId, permissions: ['package:write'] },
			})
		} else {
			await expect(grant(personId, 'package:write')).rejects.toThrow(
				/Missing package:/,
			)
		}
	},
)

test('teamCreate refuses the personal organization', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner-personal-team@example.com')
	await insertPerson(db, {
		personId: ownerId,
		username: 'personalteamowner',
		email: 'owner-personal-team@example.com',
	})
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'personalteamowner',
	})
	const ownerOnPersonal = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner-personal-team@example.com',
		username: 'personalteamowner',
	})
	await expect(
		teamCreateCapability.handler(
			{ slug: 'core', name: 'Core' },
			ownerOnPersonal,
		),
	).rejects.toThrow(/team organizations/i)
})

test('inviteCreate membership refuses the personal organization', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner-personal-invite@example.com')
	await insertPerson(db, {
		personId: ownerId,
		username: 'personalowner',
		email: 'owner-personal-invite@example.com',
	})
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'personalowner',
	})
	const ownerOnPersonal = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner-personal-invite@example.com',
		username: 'personalowner',
	})
	await expect(
		inviteCreateCapability.handler(
			{ kind: 'membership', email: 'guest@example.com', role: 'member' },
			ownerOnPersonal,
		),
	).rejects.toBeInstanceOf(McpCallerError)
	await expect(
		inviteCreateCapability.handler(
			{ kind: 'membership', email: 'guest@example.com', role: 'member' },
			ownerOnPersonal,
		),
	).rejects.toThrow(/personal organization/i)
})

test('inviteCreate prompt names the org and inviteAccept writes membership', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner2@example.com')
	const guestId = testStableUserIdFromEmail('guest2@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'owneracct',
	})
	await provisionPersonalOrg(db, {
		stableUserId: guestId,
		username: 'guestacct',
	})
	const ownerOnPersonal = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner2@example.com',
		username: 'owneracct',
	})
	const created = await orgCreateCapability.handler(
		{ slug: 'northwind' },
		ownerOnPersonal,
	)
	const ownerOnOrg = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner2@example.com',
		username: 'owneracct',
		org: { id: created.org.id, slug: created.org.slug, role: 'owner' },
	})
	const invited = await inviteCreateCapability.handler(
		{ kind: 'membership', email: 'Guest2@Example.com', role: 'member' },
		ownerOnOrg,
	)
	expect(invited.prompt).toContain(invited.token)
	expect(invited.token).toMatch(/^[a-f0-9]{64}$/)

	const wrongAccount = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner2@example.com',
		username: 'owneracct',
	})
	await expect(
		inviteAcceptCapability.handler({ token: invited.token }, wrongAccount),
	).rejects.toBeInstanceOf(McpCallerError)

	const guestAuditDb = createAuditTestDb()
	const guest = capabilityContext({
		db,
		userId: guestId,
		email: 'guest2@example.com',
		username: 'guestacct',
		auditDb: guestAuditDb,
	})
	const accepted = await inviteAcceptCapability.handler(
		{ token: invited.token },
		guest,
	)
	expect(accepted).toEqual({
		invite_id: invited.invite.id,
		org_id: created.org.id,
		org_slug: 'northwind',
		kind: 'membership',
		status: 'accepted',
	})
	const membership = await db
		.prepare(
			`SELECT role FROM org_memberships
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL`,
		)
		.bind(created.org.id, guestId)
		.first<{ role: string }>()
	expect(membership?.role).toBe('member')

	const stored = await db
		.prepare(`SELECT token_hash, status FROM invites WHERE id = ?`)
		.bind(invited.invite.id)
		.first<{ token_hash: string; status: string }>()
	expect(stored?.status).toBe('accepted')
	expect(stored?.token_hash).not.toBe(invited.token)

	// Acceptance is recorded only after the membership write landed.
	const auditRows = await guestAuditDb
		.prepare(
			`SELECT action FROM org_audit_events
			 WHERE org_id = ? ORDER BY rowid ASC`,
		)
		.bind(created.org.id)
		.all<{ action: string }>()
	expect(auditRows.results.map((row) => row.action)).toEqual([
		'member.added',
		'invite.accepted',
	])
})

test('orgMemberList returns live members and requires member:read', async () => {
	const db = await createDb({ allMigrations: true })
	await ensureUsersTestSchema({ db, columns: ['avatar_key'] })
	const ownerId = testStableUserIdFromEmail('lister@example.com')
	const guestId = testStableUserIdFromEmail('listed@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'lister',
	})
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, display_name)
			 VALUES ('lister', 'lister@example.com', 'x', ?, 'Lister')`,
		)
		.bind(ownerId)
		.run()
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, display_name)
			 VALUES ('listed', 'listed@example.com', 'x', ?, 'Listed')`,
		)
		.bind(guestId)
		.run()
	const created = await orgCreateCapability.handler(
		{ slug: 'listed-co' },
		capabilityContext({
			db,
			userId: ownerId,
			email: 'lister@example.com',
			username: 'lister',
		}),
	)
	await db
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', '2026-01-02T00:00:00.000Z')`,
		)
		.bind(created.org.id, guestId)
		.run()
	const listed = await orgMemberListCapability.handler(
		{},
		capabilityContext({
			db,
			userId: ownerId,
			email: 'lister@example.com',
			username: 'lister',
			org: { id: created.org.id, slug: created.org.slug, role: 'owner' },
		}),
	)
	expect(
		listed.members.map((member) => [
			member.username,
			member.role,
			member.credential_count,
		]),
	).toEqual([
		['lister', 'owner', 0],
		['listed', 'member', 0],
	])

	await expect(
		orgMemberListCapability.handler(
			{},
			capabilityContext({
				db,
				userId: guestId,
				email: 'listed@example.com',
				username: 'listed',
				org: { id: created.org.id, slug: created.org.slug, role: 'member' },
			}),
		),
	).resolves.toMatchObject({
		members: expect.arrayContaining([
			expect.objectContaining({ username: 'lister' }),
		]),
	})
})

test('inviteAccept rejects invites for suspended orgs', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner3@example.com')
	const guestId = testStableUserIdFromEmail('guest3@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'owneracct3',
	})
	await provisionPersonalOrg(db, {
		stableUserId: guestId,
		username: 'guestacct3',
	})
	const ownerOnPersonal = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner3@example.com',
		username: 'owneracct3',
	})
	const created = await orgCreateCapability.handler(
		{ slug: 'paused-co' },
		ownerOnPersonal,
	)
	const ownerOnOrg = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner3@example.com',
		username: 'owneracct3',
		org: { id: created.org.id, slug: created.org.slug, role: 'owner' },
	})
	const invited = await inviteCreateCapability.handler(
		{ kind: 'membership', email: 'guest3@example.com', role: 'member' },
		ownerOnOrg,
	)
	await db
		.prepare(
			`UPDATE orgs SET suspended_at = '2026-01-05T00:00:00.000Z' WHERE id = ?`,
		)
		.bind(created.org.id)
		.run()

	const guest = capabilityContext({
		db,
		userId: guestId,
		email: 'guest3@example.com',
		username: 'guestacct3',
	})
	await expect(
		inviteAcceptCapability.handler({ token: invited.token }, guest),
	).rejects.toThrow('organization is not active')
	const stored = await db
		.prepare(`SELECT status FROM invites WHERE id = ?`)
		.bind(invited.invite.id)
		.first<{ status: string }>()
	expect(stored?.status).toBe('pending')
})

test('orgCreate surfaces the free-org cap instead of Access change failed', async () => {
	const db = await createDb()
	const creatorId = testStableUserIdFromEmail('capped@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: creatorId,
		username: 'cappeduser',
	})
	const ctx = capabilityContext({
		db,
		userId: creatorId,
		email: 'capped@example.com',
		username: 'cappeduser',
	})
	await orgCreateCapability.handler({ slug: 'capped-team' }, ctx)
	await expect(
		orgCreateCapability.handler({ slug: 'capped-overflow' }, ctx),
	).rejects.toThrow('You already own 2 free organizations')
	await expect(
		orgCreateCapability.handler({ slug: 'capped-overflow' }, ctx),
	).rejects.toBeInstanceOf(McpCallerError)
})

test('orgCreate rejects reserved and malformed slugs with the shared validation', async () => {
	const db = await createDb()
	const creatorId = testStableUserIdFromEmail('creator@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: creatorId,
		username: 'creator',
	})
	const ctx = capabilityContext({
		db,
		userId: creatorId,
		email: 'creator@example.com',
		username: 'creator',
	})
	await expect(
		orgCreateCapability.handler({ slug: 'admin' }, ctx),
	).rejects.toThrow('This username is reserved.')
	for (const slug of ['me', 'ME']) {
		await expect(orgCreateCapability.handler({ slug }, ctx)).rejects.toThrow(
			'This username is reserved.',
		)
	}
	await expect(
		orgCreateCapability.handler({ slug: '-bad-' }, ctx),
	).rejects.toThrow(/3 to 32 characters/)
	const orgs = await db
		.prepare(`SELECT COUNT(*) AS n FROM orgs WHERE id != ?`)
		.bind(creatorId)
		.first<{ n: number }>()
	expect(orgs?.n).toBe(0)
})

test('org grants that hand out Owner-held permissions require an Owner', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'owneruser',
	})
	const created = await orgCreateCapability.handler(
		{ slug: 'delegateco' },
		capabilityContext({
			db,
			userId: ownerId,
			email: 'owner@example.com',
			username: 'owneruser',
		}),
	)
	const org = { id: created.org.id, slug: created.org.slug }
	const delegateId = testStableUserIdFromEmail('delegate@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: delegateId,
		username: 'delegateuser',
	})
	const owner = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner@example.com',
		username: 'owneruser',
		org: { ...org, role: 'owner' },
	})
	const delegated = await accessGrantCapability.handler(
		{
			resource_type: 'org',
			resource_id: org.id,
			subject_type: 'user',
			subject_id: delegateId,
			permissions: ['member:read', 'member:write', 'team:read'],
		},
		owner,
	)
	expect(delegated.grant.permissions).toEqual([
		'member:read',
		'member:write',
		'team:read',
	])

	const delegate = capabilityContext({
		db,
		userId: delegateId,
		email: 'delegate@example.com',
		username: 'delegateuser',
		org: { ...org, role: null },
	})
	const otherId = testStableUserIdFromEmail('other@example.com')
	for (const permission of [
		'member:write',
		'member:delete',
		'package:write',
		'package:publish',
		'app:execute',
		'app:manage_access',
	] as const) {
		for (const subjectId of [delegateId, otherId]) {
			await expect(
				accessGrantCapability.handler(
					{
						resource_type: 'org',
						resource_id: org.id,
						subject_type: 'user',
						subject_id: subjectId,
						permissions: [permission],
					},
					delegate,
				),
			).rejects.toThrow(
				new McpCallerError(
					`Only an Owner can grant ${permission} on an organization.`,
				),
			)
		}
	}

	await expect(
		accessGrantCapability.handler(
			{
				resource_type: 'org',
				resource_id: org.id,
				subject_type: 'user',
				subject_id: delegateId,
				permissions: ['billing:write'],
			},
			owner,
		),
	).rejects.toThrow(
		new McpCallerError('Permission billing:write cannot be granted on org.'),
	)

	const teamRead = await accessGrantCapability.handler(
		{
			resource_type: 'org',
			resource_id: org.id,
			subject_type: 'user',
			subject_id: otherId,
			permissions: ['team:read'],
		},
		delegate,
	)
	expect(teamRead.grant.permissions).toEqual(['team:read'])
})

test('member and billing grant changes need a live person; other grants do not', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner-live@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'liveowner',
	})
	const ownerIdentity = {
		db,
		userId: ownerId,
		email: 'owner-live@example.com',
		username: 'liveowner',
	}
	const created = await orgCreateCapability.handler(
		{ slug: 'liveco' },
		capabilityContext(ownerIdentity),
	)
	const org = {
		id: created.org.id,
		slug: created.org.slug,
		role: 'owner' as const,
	}
	const live = capabilityContext({ ...ownerIdentity, org })
	const scheduled = capabilityContext({
		...ownerIdentity,
		org,
		source: {
			kind: 'schedule',
			jobId: 'job-1',
			enablement: {
				id: 'enablement-1',
				enabler: {
					userId: personIdFromStored(ownerId),
					username: 'liveowner',
				},
				role: 'owner',
			},
		},
	})
	const subjectId = testStableUserIdFromEmail('subject-live@example.com')
	const otherSubjectId = testStableUserIdFromEmail('other-live@example.com')
	const memberGrant = {
		resource_type: 'org' as const,
		resource_id: org.id,
		subject_type: 'user' as const,
		subject_id: subjectId,
		permissions: ['member:read'],
	}

	await expect(
		accessGrantCapability.handler(memberGrant as never, scheduled),
	).rejects.toMatchObject({
		name: 'LivePersonRequiredError',
		capabilityName: 'accessGrant',
	})
	const granted = await accessGrantCapability.handler(
		memberGrant as never,
		live,
	)
	await expect(
		accessGrantCapability.handler(
			{ ...memberGrant, permissions: ['team:read'] } as never,
			scheduled,
		),
	).rejects.toMatchObject({
		name: 'LivePersonRequiredError',
		capabilityName: 'accessGrant',
	})

	const teamRead = await accessGrantCapability.handler(
		{
			...memberGrant,
			subject_id: otherSubjectId,
			permissions: ['team:read'],
		} as never,
		scheduled,
	)
	expect(teamRead.grant.permissions).toEqual(['team:read'])

	const orgPreset = accessGrantCapability.handler(
		{
			...memberGrant,
			subject_id: otherSubjectId,
			permissions: undefined,
			preset: 'manage',
		} as never,
		scheduled,
	)
	await expect(orgPreset).rejects.toThrow(
		'Grant presets do not apply to the org resource',
	)
	await expect(orgPreset).rejects.not.toBeInstanceOf(LivePersonRequiredError)

	const memberId = testStableUserIdFromEmail('member-live@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: memberId,
		username: 'livemember',
	})
	const scheduledMember = capabilityContext({
		db,
		userId: memberId,
		email: 'member-live@example.com',
		username: 'livemember',
		org: { ...org, role: 'member' },
		source: {
			kind: 'schedule',
			jobId: 'job-2',
			enablement: {
				id: 'enablement-2',
				enabler: {
					userId: personIdFromStored(memberId),
					username: 'livemember',
				},
				role: 'member',
			},
		},
	})
	await expect(
		accessGrantCapability.handler(
			{ ...memberGrant, permissions: ['team:read'] } as never,
			scheduledMember,
		),
	).rejects.toMatchObject({
		name: 'AuthorizationError',
		permission: 'member:write',
	})
	await expect(
		accessRevokeCapability.handler(
			{ grant_id: granted.grant.id },
			scheduledMember,
		),
	).rejects.toMatchObject({
		name: 'AuthorizationError',
		permission: 'member:write',
	})

	await expect(
		accessRevokeCapability.handler({ grant_id: granted.grant.id }, scheduled),
	).rejects.toMatchObject({
		name: 'LivePersonRequiredError',
		capabilityName: 'accessRevoke',
	})
	await expect(
		accessRevokeCapability.handler({ grant_id: teamRead.grant.id }, scheduled),
	).resolves.toMatchObject({ revoked: true })
	await expect(
		accessRevokeCapability.handler({ grant_id: granted.grant.id }, live),
	).resolves.toMatchObject({ revoked: true })
})

test('org grants carry read-only resource permissions but refuse writes outside packages and apps', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner-read@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'readowner',
	})
	const created = await orgCreateCapability.handler(
		{ slug: 'readco' },
		capabilityContext({
			db,
			userId: ownerId,
			email: 'owner-read@example.com',
			username: 'readowner',
		}),
	)
	const org = { id: created.org.id, slug: created.org.slug }
	const owner = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner-read@example.com',
		username: 'readowner',
		org: { ...org, role: 'owner' },
	})
	const memberId = testStableUserIdFromEmail('reader@example.com')
	await seedAuthority(db, org.id, ownerId, 'org', org.id, [
		'job:read',
		'app:read',
		'package:read',
	])
	const granted = await accessGrantCapability.handler(
		{
			resource_type: 'org',
			resource_id: org.id,
			subject_type: 'user',
			subject_id: memberId,
			permissions: ['job:read', 'app:read', 'package:read'],
		},
		owner,
	)
	expect([...granted.grant.permissions].sort()).toEqual([
		'app:read',
		'job:read',
		'package:read',
	])

	for (const permission of [
		'job:write',
		'job:execute',
		'secret:use',
		'secret:read',
		'memory:read',
	]) {
		await expect(
			accessGrantCapability.handler(
				{
					resource_type: 'org',
					resource_id: org.id,
					subject_type: 'user',
					subject_id: memberId,
					permissions: [permission],
				},
				owner,
			),
		).rejects.toThrow(
			new McpCallerError(`Permission ${permission} cannot be granted on org.`),
		)
	}

	const compiled = await compileAccessForRequest({
		db,
		request: deriveRequestContext({
			user: { userId: personIdFromStored(memberId), username: 'reader' },
			source: { kind: 'session' },
			orgBinding: {
				org: { id: ownerIdFromStored(org.id), slug: org.slug },
				role: 'member',
			},
		}),
	})
	for (const permission of ['job:read', 'app:read', 'package:read'] as const) {
		expect(compiled.orgPermissions.has(permission)).toBe(true)
	}
	for (const permission of [
		'job:write',
		'job:execute',
		'app:execute',
		'package:execute',
		'package:write',
		'org:execute',
	] as const) {
		expect(compiled.orgPermissions.has(permission)).toBe(false)
	}
})

test('teamDelete soft-deletes, keeps grants inert, and frees the slug', async () => {
	// This schema has no execution_contexts table, so ending leases logs.
	silenceExpectedConsoleErrors(['execution-context-member-lease-end-failed'])
	const db = await createDb()
	const auditDb = createAuditTestDb()
	const ownerId = testStableUserIdFromEmail('owner-team-delete@example.com')
	await insertPerson(db, {
		personId: ownerId,
		username: 'teamdeleteowner',
		email: 'owner-team-delete@example.com',
	})
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'teamdeleteowner',
	})
	const created = await orgCreateCapability.handler(
		{ slug: 'deleteco' },
		capabilityContext({
			db,
			userId: ownerId,
			email: 'owner-team-delete@example.com',
			username: 'teamdeleteowner',
		}),
	)
	const org = { id: created.org.id, slug: created.org.slug }
	const owner = capabilityContext({
		db,
		userId: ownerId,
		email: 'owner-team-delete@example.com',
		username: 'teamdeleteowner',
		org: { ...org, role: 'owner' },
		auditDb,
	})
	const people = {
		seat: {
			id: testStableUserIdFromEmail('seat@example.com'),
			username: 'seatuser',
			email: 'seat@example.com',
		},
		writer: {
			id: testStableUserIdFromEmail('writer@example.com'),
			username: 'writeruser',
			email: 'writer@example.com',
		},
	}
	for (const person of Object.values(people)) {
		await insertPerson(db, {
			personId: person.id,
			username: person.username,
			email: person.email,
		})
		await db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, 'member', ?)`,
			)
			.bind(org.id, person.id, new Date().toISOString())
			.run()
	}
	const asPerson = (person: (typeof people)['seat']) =>
		capabilityContext({
			db,
			userId: person.id,
			email: person.email,
			username: person.username,
			org: { ...org, role: 'member' },
			auditDb,
		})

	const team = await teamCreateCapability.handler(
		{ slug: 'core', name: 'Core' },
		owner,
	)
	await teamMemberAddCapability.handler(
		{ team_slug: 'core', user_id: people.seat.id },
		owner,
	)
	const packageId = crypto.randomUUID()
	await seedAuthority(db, org.id, ownerId, 'package', packageId, [
		'package:manage_access',
		'package:read',
		'package:execute',
	])
	await accessGrantCapability.handler(
		{
			resource_type: 'package',
			resource_id: packageId,
			subject_type: 'team',
			subject_id: team.team.id,
			preset: 'use',
		},
		owner,
	)
	const seatRequest = deriveRequestContext({
		user: {
			userId: personIdFromStored(people.seat.id),
			username: people.seat.username,
		},
		source: { kind: 'session' },
		orgBinding: {
			org: { id: ownerIdFromStored(org.id), slug: org.slug },
			role: 'member',
		},
	})
	const before = await compileAccessForRequest({ db, request: seatRequest })
	expect(
		before.resourcePermissions
			.get(`package:${packageId}`)
			?.has('package:execute'),
	).toBe(true)

	expect(teamDeleteCapability.contextRuns).toBe('deny')
	expect(teamDeleteCapability.orgPermission).toBe('team:write')
	expect(teamDeleteCapability.destructive).toBe(true)

	await expect(
		teamDeleteCapability.handler(
			{ team_slug: 'core' },
			asPerson(people.writer),
		),
	).rejects.toThrow(/team:write/)

	await accessGrantCapability.handler(
		{
			resource_type: 'org',
			resource_id: org.id,
			subject_type: 'user',
			subject_id: people.writer.id,
			permissions: ['team:write'],
		},
		owner,
	)
	expect(teamMemberRemoveCapability.orgPermission).toBe('team:write')
	await teamMemberAddCapability.handler(
		{ team_slug: 'core', user_id: people.writer.id },
		owner,
	)
	await teamMemberRemoveCapability.handler(
		{ team_slug: 'core', user_id: people.writer.id },
		asPerson(people.writer),
	)
	const epochBefore = orgEpochFromRow(
		await db
			.prepare(`SELECT access_epoch, suspended_at FROM orgs WHERE id = ?`)
			.bind(org.id)
			.first(),
	)
	const deleted = await teamDeleteCapability.handler(
		{ team_slug: 'core' },
		asPerson(people.writer),
	)
	expect(deleted).toEqual({
		team_id: team.team.id,
		slug: 'core',
		deleted: true,
	})
	const epochAfter = orgEpochFromRow(
		await db
			.prepare(`SELECT access_epoch, suspended_at FROM orgs WHERE id = ?`)
			.bind(org.id)
			.first(),
	)
	expect(epochAfter).toBeGreaterThan(epochBefore ?? 0)
	expect(before.epoch).toBeLessThan(epochAfter ?? 0)

	const row = await db
		.prepare(`SELECT deleted_at FROM teams WHERE id = ?`)
		.bind(team.team.id)
		.first<{ deleted_at: string | null }>()
	expect(row?.deleted_at).toBeTruthy()
	const kept = await db
		.prepare(
			`SELECT COUNT(*) AS n FROM grants
			 WHERE subject_type = 'team' AND subject_id = ? AND deleted_at IS NULL`,
		)
		.bind(team.team.id)
		.first<{ n: number }>()
	expect(kept?.n).toBe(1)

	const audit = await auditDb
		.prepare(
			`SELECT action, resource_id FROM org_audit_events
			 WHERE org_id = ? AND action = 'team.deleted'`,
		)
		.bind(org.id)
		.all<{ action: string; resource_id: string }>()
	expect(audit.results).toEqual([
		{ action: 'team.deleted', resource_id: team.team.id },
	])

	const after = await compileAccessForRequest({ db, request: seatRequest })
	expect(after.epoch).toBe(epochAfter)
	expect(after.resourcePermissions.has(`package:${packageId}`)).toBe(false)

	const listed = await teamListCapability.handler({}, owner)
	expect(listed.teams.map((t: { slug: string }) => t.slug)).not.toContain(
		'core',
	)
	await expect(
		teamMemberAddCapability.handler(
			{ team_slug: 'core', user_id: people.writer.id },
			owner,
		),
	).rejects.toThrow(/not found/i)
	await expect(
		teamDeleteCapability.handler({ team_id: team.team.id }, owner),
	).rejects.toThrow(/not found/i)

	const recreated = await teamCreateCapability.handler(
		{ slug: 'core', name: 'Core again' },
		owner,
	)
	expect(recreated.team.id).not.toBe(team.team.id)
	await teamMemberAddCapability.handler(
		{ team_slug: 'core', user_id: people.seat.id },
		owner,
	)
	const reborn = await compileAccessForRequest({ db, request: seatRequest })
	expect(reborn.resourcePermissions.has(`package:${packageId}`)).toBe(false)
})

test('inviteAccept refuses a member invite once its inviter can no longer invite', async () => {
	const db = await createDb()
	const ownerId = testStableUserIdFromEmail('owner9@example.com')
	const guestId = testStableUserIdFromEmail('guest9@example.com')
	await provisionPersonalOrg(db, {
		stableUserId: ownerId,
		username: 'owneracct9',
	})
	await provisionPersonalOrg(db, {
		stableUserId: guestId,
		username: 'guestacct9',
	})
	const created = await orgCreateCapability.handler(
		{ slug: 'demoted-co' },
		capabilityContext({
			db,
			userId: ownerId,
			email: 'owner9@example.com',
			username: 'owneracct9',
		}),
	)
	const invited = await inviteCreateCapability.handler(
		{ kind: 'membership', email: 'guest9@example.com', role: 'member' },
		capabilityContext({
			db,
			userId: ownerId,
			email: 'owner9@example.com',
			username: 'owneracct9',
			org: { id: created.org.id, slug: created.org.slug, role: 'owner' },
		}),
	)
	await db
		.prepare(
			`UPDATE org_memberships SET role = 'billing' WHERE org_id = ? AND user_id = ?`,
		)
		.bind(created.org.id, ownerId)
		.run()

	await expect(
		inviteAcceptCapability.handler(
			{ token: invited.token },
			capabilityContext({
				db,
				userId: guestId,
				email: 'guest9@example.com',
				username: 'guestacct9',
			}),
		),
	).rejects.toThrow('the inviter can no longer grant this access')
})
