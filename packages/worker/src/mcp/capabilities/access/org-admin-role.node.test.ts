import { DatabaseSync } from 'node:sqlite'
import { orgPermissions } from '@kody-internal/shared/org-permissions.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { rolePresets } from '#worker/authorization/access-compile.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { inviteLinkCreatorStillValid } from '#worker/orgs/invite-link-redeem.ts'
import { inviteLinkCreateCapability } from './invite-links.ts'
import { inviteCreateCapability, inviteRevokeCapability } from './invites.ts'
import {
	orgMemberRemoveCapability,
	orgMemberUpdateCapability,
} from './org-members.ts'
import { accessGrantCapability } from './access-grants.ts'
import { requireOrgPermission } from './shared.ts'

const ts = '2026-01-01T00:00:00.000Z'
const people = {
	owner: testStableUserIdFromEmail('admin-role-owner@example.com'),
	owner2: testStableUserIdFromEmail('admin-role-owner2@example.com'),
	admin: testStableUserIdFromEmail('admin-role-admin@example.com'),
	admin2: testStableUserIdFromEmail('admin-role-admin2@example.com'),
	member: testStableUserIdFromEmail('admin-role-member@example.com'),
	manager: testStableUserIdFromEmail('admin-role-manager@example.com'),
	biller: testStableUserIdFromEmail('admin-role-biller@example.com'),
}
type Person = keyof typeof people
const roles: Record<Person, OrgRole> = {
	owner: 'owner',
	owner2: 'owner',
	admin: 'admin',
	admin2: 'admin',
	member: 'member',
	manager: 'member',
	biller: 'billing',
}

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(
		sqlite,
		new URL('../../../../migrations/', import.meta.url),
	)
	const db = createD1FromSqlite(sqlite)
	const orgId = ownerIdFromStored('org-admin-role')
	await db
		.prepare(
			`INSERT INTO orgs (
				id, slug, display_name, plan, entitlement_ladder, created_at, updated_at
			) VALUES (?, 'admin-role', 'Admin Role', 'free', 'public', ?, ?)`,
		)
		.bind(orgId, ts, ts)
		.run()
	for (const person of Object.keys(people) as Array<Person>) {
		await db
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, ?, ?)`,
			)
			.bind(orgId, people[person], roles[person], ts)
			.run()
	}
	// The manager is a Member granted member:write and member:delete.
	await db
		.prepare(
			`INSERT INTO grants (
				id, org_id, resource_type, resource_id, subject_type, subject_id,
				created_by_user_id, created_at, updated_at
			) VALUES ('grant-manager', ?, 'org', ?, 'user', ?, ?, ?, ?)`,
		)
		.bind(orgId, orgId, people.manager, people.owner, ts, ts)
		.run()
	await db
		.prepare(
			`INSERT INTO grant_permissions (grant_id, permission)
			 VALUES ('grant-manager', 'member:write'), ('grant-manager', 'member:delete')`,
		)
		.run()
	const env = { APP_DB: db, AUDIT_DB: createAuditTestDb() } as Env
	function as(person: Person) {
		return {
			env,
			callerContext: createMcpCallerContext({
				source: { kind: 'mcp-oauth' },
				baseUrl: 'https://heykody.dev',
				user: {
					userId: personIdFromStored(people[person]),
					email: `admin-role-${person}@example.com`,
					displayName: person,
				},
				orgBinding: {
					org: { id: orgId, slug: 'admin-role' },
					role: roles[person],
				},
			}),
		}
	}
	async function roleOf(person: Person) {
		const row = await db
			.prepare(
				`SELECT role, deleted_at FROM org_memberships
				 WHERE org_id = ? AND user_id = ?`,
			)
			.bind(orgId, people[person])
			.first<{ role: string; deleted_at: string | null }>()
		return row?.deleted_at ? 'removed' : row?.role
	}
	return { as, roleOf, db, orgId }
}

test('the Admin preset is every org permission except org:delete', () => {
	expect(rolePresets.admin.has('org:delete')).toBe(false)
	expect([...rolePresets.admin].sort()).toEqual(
		orgPermissions.filter((p) => p !== 'org:delete').sort(),
	)
})

test('an Admin cannot delete the org', async () => {
	const { as } = await setup()
	const ctx = as('admin')
	const request = ctx.callerContext.request!
	const access = await computeEffectivePermissions({ env: ctx.env, request })
	expect(access.isOwner).toBe(false)
	expect(access.isAdmin).toBe(true)
	expect(access.permissions.has('org:delete')).toBe(false)
	await expect(requireOrgPermission(ctx, 'org:delete')).rejects.toThrow(
		/org:delete/,
	)
	await expect(requireOrgPermission(ctx, 'member:delete')).resolves.toBeTruthy()
	await expect(
		requireOrgPermission(as('owner'), 'org:delete'),
	).resolves.toBeTruthy()
})

test('an Admin cannot demote or change an Owner', async () => {
	const { as, roleOf } = await setup()
	for (const role of ['admin', 'member', 'billing'] as const) {
		await expect(
			orgMemberUpdateCapability.handler(
				{ user_id: people.owner, role },
				as('admin'),
			),
		).rejects.toThrow(/Only an Owner can change the Owner role/)
	}
	expect(await roleOf('owner')).toBe('owner')
})

test('an Admin cannot promote anyone, including themselves, to Owner', async () => {
	const { as, roleOf } = await setup()
	for (const target of ['admin', 'admin2', 'member'] as const) {
		await expect(
			orgMemberUpdateCapability.handler(
				{ user_id: people[target], role: 'owner' },
				as('admin'),
			),
		).rejects.toThrow(/Only an Owner can change the Owner role/)
	}
	await expect(
		inviteCreateCapability.handler(
			{ kind: 'membership', email: 'new-owner@example.com', role: 'owner' },
			as('admin'),
		),
	).rejects.toThrow(/Only an Owner can invite another Owner/)
	expect(await roleOf('admin')).toBe('admin')
	expect(await roleOf('member')).toBe('member')
})

test('only an Owner revokes an Owner invite, and only an Owner or Admin revokes an Admin invite', async () => {
	const { as } = await setup()
	async function createInvite(role: OrgRole) {
		const { invite } = await inviteCreateCapability.handler(
			{ kind: 'membership', email: `pending-${role}@example.com`, role },
			as('owner'),
		)
		return invite.id
	}
	const ownerInvite = await createInvite('owner')
	await expect(
		inviteRevokeCapability.handler({ invite_id: ownerInvite }, as('admin')),
	).rejects.toThrow(/Only an Owner can revoke an Owner invite/)
	await expect(
		inviteRevokeCapability.handler({ invite_id: ownerInvite }, as('manager')),
	).rejects.toThrow(/Only an Owner can revoke an Owner invite/)
	await expect(
		inviteRevokeCapability.handler({ invite_id: ownerInvite }, as('owner2')),
	).resolves.toMatchObject({ status: 'revoked' })

	const adminInvite = await createInvite('admin')
	await expect(
		inviteRevokeCapability.handler({ invite_id: adminInvite }, as('manager')),
	).rejects.toThrow(/Only an Owner or Admin can revoke an Admin invite/)
	await expect(
		inviteRevokeCapability.handler({ invite_id: adminInvite }, as('admin')),
	).resolves.toMatchObject({ status: 'revoked' })

	const memberInvite = await createInvite('member')
	await expect(
		inviteRevokeCapability.handler({ invite_id: memberInvite }, as('manager')),
	).resolves.toMatchObject({ status: 'revoked' })
})

test('an Admin cannot remove an Owner', async () => {
	const { as, roleOf } = await setup()
	await expect(
		orgMemberRemoveCapability.handler({ user_id: people.owner2 }, as('admin')),
	).rejects.toThrow(/Only an Owner can remove an Owner/)
	expect(await roleOf('owner2')).toBe('owner')
})

test('an Admin manages Admins, Members, and Billing', async () => {
	const { as, roleOf } = await setup()
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.member, role: 'admin' },
			as('admin'),
		),
	).resolves.toMatchObject({ role: 'admin' })
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.admin2, role: 'billing' },
			as('admin'),
		),
	).resolves.toMatchObject({ role: 'billing' })
	await expect(
		orgMemberRemoveCapability.handler({ user_id: people.admin2 }, as('admin')),
	).resolves.toMatchObject({ removed: true })
	expect(await roleOf('member')).toBe('admin')
	expect(await roleOf('admin2')).toBe('removed')
})

test('a Member granted member:write cannot reach the Admin or Owner role', async () => {
	const { as, roleOf } = await setup()
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.member, role: 'admin' },
			as('manager'),
		),
	).rejects.toThrow(/Only an Owner or Admin can change the Admin role/)
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.manager, role: 'admin' },
			as('manager'),
		),
	).rejects.toThrow(/Only an Owner or Admin can change the Admin role/)
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.admin, role: 'member' },
			as('manager'),
		),
	).rejects.toThrow(/Only an Owner or Admin can change the Admin role/)
	await expect(
		orgMemberRemoveCapability.handler({ user_id: people.admin }, as('manager')),
	).rejects.toThrow(/Only an Owner or Admin can remove an Admin/)
	await expect(
		inviteCreateCapability.handler(
			{ kind: 'membership', email: 'new-admin@example.com', role: 'admin' },
			as('manager'),
		),
	).rejects.toThrow(/Only an Owner or Admin can invite an Admin/)
	expect(await roleOf('member')).toBe('member')
	expect(await roleOf('admin')).toBe('admin')
})

test('a Member granted member:write cannot assign or remove the Billing role', async () => {
	const { as, roleOf } = await setup()
	for (const target of ['manager', 'member'] as const) {
		await expect(
			orgMemberUpdateCapability.handler(
				{ user_id: people[target], role: 'billing' },
				as('manager'),
			),
		).rejects.toThrow(/Only an Owner or Admin can change the Billing role/)
	}
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.biller, role: 'member' },
			as('manager'),
		),
	).rejects.toThrow(/Only an Owner or Admin can change the Billing role/)
	await expect(
		inviteCreateCapability.handler(
			{ kind: 'membership', email: 'new-biller@example.com', role: 'billing' },
			as('manager'),
		),
	).rejects.toThrow(/Only an Owner or Admin can invite a Billing member/)
	await expect(
		inviteLinkCreateCapability.handler(
			{ kind: 'membership', role: 'billing' },
			as('manager'),
		),
	).rejects.toThrow(/Only an Owner or Admin can invite a Billing member/)
	expect(await roleOf('manager')).toBe('member')
	expect(await roleOf('member')).toBe('member')
	expect(await roleOf('biller')).toBe('billing')
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.member, role: 'member' },
			as('manager'),
		),
	).resolves.toMatchObject({ role: 'member' })
})

test('a Member granted member:write cannot revoke a Billing invite', async () => {
	const { as } = await setup()
	const created = await inviteCreateCapability.handler(
		{ kind: 'membership', email: 'new-biller@example.com', role: 'billing' },
		as('owner'),
	)
	await expect(
		inviteRevokeCapability.handler(
			{ invite_id: created.invite.id },
			as('manager'),
		),
	).rejects.toThrow(/Only an Owner or Admin can revoke a Billing invite/)
	await expect(
		inviteRevokeCapability.handler(
			{ invite_id: created.invite.id },
			as('admin'),
		),
	).resolves.toMatchObject({ status: 'revoked' })
})

test('a Billing invite link stops working when its creator is not an Owner or Admin', async () => {
	const { db, orgId } = await setup()
	const link = (createdByUserId: string, role: 'member' | 'billing') => ({
		orgId,
		createdByUserId,
		target: { kind: 'membership' as const, role },
	})
	expect(
		await inviteLinkCreatorStillValid(db, link(people.manager, 'billing')),
	).toBe(false)
	expect(
		await inviteLinkCreatorStillValid(db, link(people.manager, 'member')),
	).toBe(true)
	expect(
		await inviteLinkCreatorStillValid(db, link(people.admin, 'billing')),
	).toBe(true)
})

test('an Owner or Admin can assign and remove the Billing role', async () => {
	const { as, roleOf } = await setup()
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.member, role: 'billing' },
			as('owner'),
		),
	).resolves.toMatchObject({ role: 'billing' })
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.biller, role: 'member' },
			as('admin'),
		),
	).resolves.toMatchObject({ role: 'member' })
	expect(await roleOf('member')).toBe('billing')
	expect(await roleOf('biller')).toBe('member')
})

test('an Owner can make and unmake Admins', async () => {
	const { as, roleOf } = await setup()
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.admin, role: 'owner' },
			as('owner'),
		),
	).resolves.toMatchObject({ role: 'owner' })
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: people.admin2, role: 'member' },
			as('owner'),
		),
	).resolves.toMatchObject({ role: 'member' })
	expect(await roleOf('admin')).toBe('owner')
	expect(await roleOf('admin2')).toBe('member')
})

test('Admins can grant organization-wide management but only Owners can grant deletion', async () => {
	const { as, orgId } = await setup()
	const grant = (actor: Person, permission: 'package:execute' | 'org:delete') =>
		accessGrantCapability.handler(
			{
				resource_type: 'org',
				resource_id: orgId,
				subject_type: 'user',
				subject_id: people.member,
				permissions: [permission],
			},
			as(actor),
		)
	expect((await grant('admin', 'package:execute')).grant.permissions).toContain(
		'package:execute',
	)
	await expect(grant('admin', 'org:delete')).rejects.toThrow(
		'Only an Owner can grant org:delete',
	)
	expect((await grant('owner', 'org:delete')).grant.permissions).toContain(
		'org:delete',
	)
})
