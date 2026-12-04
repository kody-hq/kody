import { DatabaseSync } from 'node:sqlite'
import { permissionsForGrantPreset } from '@kody-internal/shared/grant-presets.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { expect, test, vi } from 'vitest'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { acceptWebsiteInvite } from '#app/handlers/account-invites.ts'
import { setExecutionContextShareForUser } from '#app/handlers/execution-contexts.ts'
import {
	grantOrganizationReadAccess,
	revokeOrganizationGrants,
} from '#app/handlers/org-grants.ts'
import { joinWebsiteOrganization } from '#app/handlers/org-invite-join.ts'
import {
	createOrganizationInviteLink,
	inviteOrganizationMember,
	loadOrgMembersData,
	setOrganizationMemberRole,
} from '#app/handlers/org-members.ts'
import { grantOrganizationSubjectAccess } from '#app/handlers/org-subject-access.ts'
import {
	addOrganizationTeamMember,
	loadOrgTeamsData,
} from '#app/handlers/org-teams.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { rolePresets } from '#worker/authorization/access-compile.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import {
	accessGrantCapability,
	accessRevokeCapability,
} from '#mcp/capabilities/access/access-grants.ts'
import {
	inviteLinkAcceptCapability,
	inviteLinkCreateCapability,
} from '#mcp/capabilities/access/invite-links.ts'
import {
	inviteAcceptCapability,
	inviteCreateCapability,
} from '#mcp/capabilities/access/invites.ts'
import { orgMemberUpdateCapability } from '#mcp/capabilities/access/org-members.ts'
import { teamMemberAddCapability } from '#mcp/capabilities/access/teams.ts'
import { executionContextShareSetCapability } from '#mcp/capabilities/execution-contexts/capabilities.ts'

vi.mock('#worker/orgs/seat-sync-after-membership.ts', () => ({
	syncSeatsAfterMembershipChange: vi.fn(),
}))

const orgId = ownerIdFromStored('delegation-org')
const actorId = personIdFromStored(
	testStableUserIdFromEmail('actor@example.com'),
)
const memberId = personIdFromStored(
	testStableUserIdFromEmail('member@example.com'),
)
const guestId = personIdFromStored(
	testStableUserIdFromEmail('guest@example.com'),
)
const packageId = 'delegated-package'
const teamId = 'delegated-team'
const contextId = 'ec_delegated'
const now = new Date().toISOString()
const expiry = new Date(Date.now() + 600_000).toISOString()
const later = new Date(Date.now() + 1_200_000).toISOString()
const manage = 'package:manage_access'
const read = 'package:read'
const operations = ['member:write', 'team:write'] as const

type ActorFixture = {
	role: OrgRole | null
	holdings?: ReadonlyArray<OrgPermission>
	finite?: boolean
	credential?: 'profile' | 'token'
}

function fixture({
	role,
	holdings = [manage, read],
	finite,
	credential,
}: ActorFixture) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	let onGuard: (() => void) | undefined
	const batch = db.batch.bind(db)
	db.batch = (statements) => {
		if (
			onGuard &&
			statements.some((statement) =>
				(statement as unknown as { query: string }).query.includes(
					'INSERT INTO access_write_guard',
				),
			)
		) {
			const mutate = onGuard
			onGuard = undefined
			mutate()
		}
		return batch(statements)
	}
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		EXECUTION_CONTEXT_SESSION: {
			idFromName: (name: string) => name,
			get: () => ({
				recordAudit: async () => {},
				getStatus: async () => ({ online: false, acceptingRuns: false }),
			}),
		},
	} as unknown as Env
	const org = { id: orgId, slug: 'delegation' }
	sqlite
		.prepare(
			`INSERT INTO orgs
		(id, slug, members_can_create_packages, members_can_create_credentials, created_at, updated_at)
		VALUES (?, ?, 0, 0, ?, ?)`,
		)
		.run(orgId, org.slug, now, now)
	for (const [id, username] of [
		[actorId, 'actor'],
		[memberId, 'member'],
		[guestId, 'guest'],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO users (stable_user_id, username, email, password_hash)
			VALUES (?, ?, ?, 'x')`,
			)
			.run(id, username, `${username}@example.com`)
	}
	sqlite
		.prepare(
			"INSERT INTO orgs (id, slug, created_at, updated_at) VALUES (?, 'guest', ?, ?)",
		)
		.run(guestId, now, now)
	const insertMembership = sqlite.prepare(
		'INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
	)
	if (role) insertMembership.run(orgId, actorId, role, now)
	insertMembership.run(orgId, memberId, 'member', now)
	insertMembership.run(guestId, guestId, 'owner', now)
	sqlite
		.prepare(
			"INSERT INTO teams (id, org_id, slug, name, created_at, updated_at) VALUES (?, ?, 'team', 'Team', ?, ?)",
		)
		.run(teamId, orgId, now, now)
	sqlite
		.prepare(
			"INSERT INTO saved_packages (id, user_id, kody_id, name, description, source_id) VALUES (?, ?, 'delegated', 'Delegated', '', 'delegation-source')",
		)
		.run(packageId, orgId)
	function seedGrant(
		id: string,
		resourceType: 'package' | 'org' | 'execution_context',
		subjectType: 'user' | 'team' | 'profile',
		subjectId: string,
		permissions: ReadonlyArray<OrgPermission>,
		expiresAt: string | null = null,
	) {
		sqlite
			.prepare(
				`INSERT INTO grants
			(id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at, expires_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				orgId,
				resourceType,
				resourceType === 'org'
					? orgId
					: resourceType === 'execution_context'
						? contextId
						: packageId,
				subjectType,
				subjectId,
				actorId,
				now,
				now,
				expiresAt,
			)
		for (const permission of permissions) {
			sqlite
				.prepare(
					'INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)',
				)
				.run(id, permission)
		}
	}
	seedGrant(
		'actor-package',
		'package',
		'user',
		actorId,
		credential ? [...holdings, 'package:write'] : holdings,
		finite ? expiry : null,
	)
	if (role === 'member' || role === null)
		seedGrant(
			'actor-org',
			'org',
			'user',
			actorId,
			operations,
			finite ? expiry : null,
		)
	seedGrant('team-package', 'package', 'team', teamId, [read])
	const scopes = [
		...new Set<OrgPermission>([
			...rolePresets.owner,
			...operations,
			...holdings,
		]),
	]
	if (credential === 'profile') {
		sqlite
			.prepare(
				`INSERT INTO profiles
			(id, org_id, acting_user_id, name, depth, created_by_user_id, created_at, updated_at, expires_at)
			VALUES ('profile', ?, ?, 'Delegator', 1, ?, ?, ?, ?)`,
			)
			.run(orgId, actorId, actorId, now, now, expiry)
		seedGrant('profile-package', 'package', 'profile', 'profile', holdings)
		seedGrant('profile-org', 'org', 'profile', 'profile', [
			...rolePresets.owner,
		])
	}
	if (credential === 'token') {
		sqlite
			.prepare(
				`INSERT INTO api_tokens
			(id, user_id, org_id, name, token_hash, scopes_json, idle_ttl_seconds, expires_at, max_expires_at, created_via, created_at, updated_at)
			VALUES ('token', ?, ?, 'Delegator', 'fixture-hash', ?, 3600, ?, ?, 'test', ?, ?)`,
			)
			.run(actorId, orgId, JSON.stringify(scopes), expiry, expiry, now, now)
	}
	function context(
		userId: typeof actorId,
		username: string,
		transport: 'mcp' | 'ui',
	) {
		const isActor = userId === actorId
		const mcpUser = {
			userId,
			username,
			email: `${username}@example.com`,
			displayName: username,
		}
		const callerContext = createMcpCallerContext({
			baseUrl: 'https://kody.test',
			user: mcpUser,
			source:
				isActor && credential === 'token'
					? { kind: 'api-token', tokenId: 'token' }
					: { kind: transport === 'ui' ? 'session' : 'mcp-oauth' },
			orgBinding:
				isActor || userId === memberId
					? { org, role: isActor ? role : 'member' }
					: undefined,
			profileId: isActor && credential === 'profile' ? 'profile' : undefined,
			scopes: isActor && credential === 'token' ? scopes : undefined,
		})
		const user = {
			mcpUser,
			request: callerContext.request,
			username,
			email: mcpUser.email,
			emailVerified: true,
		} as AuthenticatedAppUser
		return {
			env,
			callerContext,
			user,
			orgSlug: org.slug,
			request: new Request('https://kody.test/@delegation/-/members'),
		}
	}
	const mcp = context(actorId, 'actor', 'mcp')
	const ui = context(actorId, 'actor', 'ui')
	return {
		sqlite,
		db,
		env,
		mcp,
		ui,
		context,
		seedGrant,
		beforeGuard: (callback: () => void) => {
			onGuard = callback
		},
	}
}

const actors = [
	{
		label: 'Owner',
		role: 'owner',
		grants: true,
		team: true,
		invite: true,
		roleChange: true,
	},
	{
		label: 'Admin with a grant',
		role: 'admin',
		grants: true,
		team: true,
		invite: true,
		roleChange: true,
	},
	{
		label: 'Admin without a grant',
		role: 'admin',
		holdings: [],
		grants: false,
		team: false,
		invite: true,
		roleChange: true,
	},
	{
		label: 'Member holding the permission',
		role: 'member',
		grants: true,
		team: true,
		invite: true,
		roleChange: false,
	},
	{
		label: 'Member holding only Modify on the resource',
		role: 'member',
		holdings: [manage],
		grants: false,
		team: false,
		invite: true,
		roleChange: false,
	},
	{
		label: 'outside collaborator',
		role: null,
		grants: true,
		team: false,
		invite: false,
		roleChange: false,
	},
	{
		label: 'finite profile',
		role: 'owner',
		credential: 'profile',
		grants: false,
		team: false,
		invite: false,
		roleChange: false,
	},
	{
		label: 'API token',
		role: 'owner',
		credential: 'token',
		grants: false,
		team: false,
		invite: false,
		roleChange: false,
	},
] as const satisfies ReadonlyArray<
	ActorFixture & {
		label: string
		grants: boolean
		team: boolean
		invite: boolean
		roleChange: boolean
	}
>

async function allowed<T>(promise: Promise<T>) {
	return promise.then(
		() => true,
		(error: unknown) => {
			expect(error).toMatchObject({
				name: expect.stringMatching(/^(McpCallerError|AuthorizationError)$/),
			})
			return false
		},
	)
}

test('web options hide billing and teams that a delegated member cannot confer', async () => {
	const { ui } = fixture({ role: 'member', holdings: [] })
	const org = {
		id: orgId,
		slug: 'delegation',
		displayName: null,
		avatarUrl: null,
		personal: false,
		role: 'member' as const,
	}
	const members = await loadOrgMembersData({ ...ui, org })
	expect(members.inviteRoles).toContain('member')
	expect(members.inviteRoles).not.toContain('billing')
	expect(members.roleOptions?.member).not.toContain('billing')
	expect(members.inviteTeamIds).not.toContain(teamId)
	const teams = await loadOrgTeamsData({ ...ui, org })
	expect(teams.teams.map(({ id }) => id)).toContain(teamId)
	expect(teams.addMemberTeamIds).not.toContain(teamId)
	expect(teams.createInviteLinkTeamIds).not.toContain(teamId)
})

test.each(actors)('resource grant/revoke caps $label', async (actor) => {
	const t = fixture(actor)
	const args = {
		resource_type: 'package',
		resource_id: packageId,
		subject_type: 'user',
	} as const
	const grant = (
		subject_id: string,
		permission: OrgPermission,
		expires_at?: string,
	) =>
		accessGrantCapability.handler(
			{ ...args, subject_id, permissions: [permission], expires_at },
			t.mcp,
		)
	expect(await allowed(grant(guestId, read))).toBe(actor.grants)
	const implicitlyHoldsWrite =
		actor.role === 'owner' && !('credential' in actor)
	expect(await allowed(grant(actorId, 'package:write'))).toBe(
		implicitlyHoldsWrite,
	)
	expect(await allowed(grant(guestId, 'package:write'))).toBe(
		implicitlyHoldsWrite,
	)
	if ('credential' in actor) {
		expect(await allowed(grant(guestId, read, expiry))).toBe(true)
		expect(await allowed(grant(guestId, read, later))).toBe(false)
	}
	t.seedGrant('recipient-package', 'package', 'user', memberId, [read])
	t.sqlite
		.prepare(
			"UPDATE grants SET deleted_at = ? WHERE subject_id = ? AND resource_type = 'package'",
		)
		.run(now, guestId)
	t.sqlite.prepare('UPDATE orgs SET access_epoch = access_epoch + 1').run()
	t.seedGrant('recipient-write', 'package', 'user', guestId, ['package:write'])
	expect(
		await allowed(
			accessRevokeCapability.handler({ grant_id: 'recipient-write' }, t.mcp),
		),
	).toBe(implicitlyHoldsWrite)
	expect(
		await allowed(
			accessRevokeCapability.handler({ grant_id: 'recipient-package' }, t.mcp),
		),
	).toBe(actor.grants || 'credential' in actor)
})

test.each(['grant', 'revoke'] as const)(
	'access %s rechecks the grantor at commit and leaves the target untouched',
	async (operation) => {
		const t = fixture({ role: 'member' })
		if (operation === 'revoke') {
			t.seedGrant('recipient-package', 'package', 'user', memberId, [read])
		}
		t.beforeGuard(() => {
			t.sqlite
				.prepare(
					"DELETE FROM grant_permissions WHERE grant_id = 'actor-package' AND permission = ?",
				)
				.run(read)
			t.sqlite.prepare('UPDATE orgs SET access_epoch = access_epoch + 1').run()
		})
		const mutation =
			operation === 'grant'
				? accessGrantCapability.handler(
						{
							resource_type: 'package',
							resource_id: packageId,
							subject_type: 'user',
							subject_id: memberId,
							permissions: [read],
						},
						t.mcp,
					)
				: accessRevokeCapability.handler(
						{ grant_id: 'recipient-package' },
						t.mcp,
					)
		await expect(mutation).rejects.toThrow(/Access changed/)
		expect(
			t.sqlite
				.prepare(
					'SELECT id FROM grants WHERE subject_id = ? AND deleted_at IS NULL',
				)
				.all(memberId),
		).toEqual(operation === 'grant' ? [] : [{ id: 'recipient-package' }])
	},
)

function contextFixture(
	actor: ActorFixture,
	contextPermissions: ReadonlyArray<OrgPermission>,
) {
	const t = fixture(actor)
	t.sqlite
		.prepare(
			`INSERT INTO execution_contexts (id, org_id, operator_user_id, all_members,
			name, public_key_jwk, thumbprint, created_at)
			VALUES (?, ?, ?, 0, 'box', '{}', 'thumb_box', ?)`,
		)
		.run(contextId, orgId, memberId, now)
	t.sqlite
		.exec(`INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
		SELECT 'execution-contexts', id, 1 FROM users`)
	if (contextPermissions.length > 0)
		t.seedGrant(
			'actor-context',
			'execution_context',
			'user',
			actorId,
			contextPermissions,
			actor.finite ? expiry : null,
		)
	return t
}

test.each(actors)('context share caps delegation for $label', async (actor) => {
	const manageContext = 'execution_context:manage_access'
	const use = permissionsForGrantPreset('execution_context', 'use')
	const hasUse = actor.grants && actor.role !== 'owner'
	const holdings: ReadonlyArray<OrgPermission> = hasUse
		? [...use, manageContext]
		: 'holdings' in actor && actor.holdings.length > 0
			? (['execution_context:read', manageContext] as const)
			: []
	for (const transport of 'credential' in actor ? ['mcp'] : ['ui', 'mcp']) {
		const t = contextFixture(actor, holdings)
		const share = async (
			subjectId: string,
			username: string,
			preset: 'manage' | 'use',
		) =>
			transport === 'ui'
				? (
						await setExecutionContextShareForUser({
							...t.ui,
							contextId,
							subject: { kind: 'user', username },
							preset,
						})
					).ok
				: executionContextShareSetCapability
						.handler({ id: contextId, user_id: subjectId, preset }, t.mcp)
						.then(
							() => true,
							(error: unknown) => {
								expect(error).toMatchObject({
									name: expect.stringMatching(
										/^(ExecutionContextError|AuthorizationError|McpCallerError)$/,
									),
								})
								return false
							},
						)
		expect(await share(actorId, 'actor', 'manage')).toBe(false)
		expect(await share(guestId, 'guest', 'manage')).toBe(false)
		expect(await share(guestId, 'guest', 'use')).toBe(hasUse)
	}
})

test.each(['ui', 'mcp'] as const)(
	'%s cannot share a context permanently using a finite Use share',
	async (transport) => {
		const t = contextFixture({ role: 'member', finite: true }, [
			...permissionsForGrantPreset('execution_context', 'use'),
			'execution_context:manage_access',
		])
		if (transport === 'ui') {
			expect(
				await setExecutionContextShareForUser({
					...t.ui,
					contextId,
					subject: { kind: 'org' },
					preset: 'use',
				}),
			).toMatchObject({ ok: false })
		} else {
			await expect(
				executionContextShareSetCapability.handler(
					{ id: contextId, preset: 'use', all_members: true },
					t.mcp,
				),
			).rejects.toThrow(/longer than you hold it/i)
		}
		expect(
			t.sqlite
				.prepare('SELECT all_members FROM execution_contexts WHERE id = ?')
				.get(contextId),
		).toEqual({ all_members: 0 })
	},
)

test('context sharing aborts the write if Use is revoked before commit', async () => {
	const t = contextFixture({ role: 'member' }, [
		...permissionsForGrantPreset('execution_context', 'use'),
		'execution_context:manage_access',
	])
	t.beforeGuard(() => {
		t.sqlite
			.prepare(
				"DELETE FROM grant_permissions WHERE grant_id = 'actor-context' AND permission = 'execution_context:execute'",
			)
			.run()
		t.sqlite.prepare('UPDATE orgs SET access_epoch = access_epoch + 1').run()
	})
	await expect(
		executionContextShareSetCapability.handler(
			{ id: contextId, user_id: guestId, preset: 'use' },
			t.mcp,
		),
	).rejects.toThrow(/Access changed/)
	expect(
		t.sqlite
			.prepare(
				'SELECT id FROM grants WHERE resource_id = ? AND subject_id = ? AND deleted_at IS NULL',
			)
			.get(contextId, guestId),
	).toBeUndefined()
})

test.each(actors)(
	'team add and role change agree across handlers for $label',
	async (actor) => {
		for (const transport of ['ui', 'mcp'] as const) {
			const t = fixture(actor)
			expect(
				transport === 'mcp'
					? await allowed(
							teamMemberAddCapability.handler(
								{ team_id: teamId, user_id: actorId },
								t.mcp,
							),
						)
					: (
							await addOrganizationTeamMember({
								...t.ui,
								teamId,
								userId: actorId,
							})
						).data.ok,
			).toBe(actor.team)
			expect(
				transport === 'mcp'
					? await allowed(
							orgMemberUpdateCapability.handler(
								{ user_id: memberId, role: 'admin' },
								t.mcp,
							),
						)
					: (
							await setOrganizationMemberRole({
								...t.ui,
								userId: memberId,
								role: 'admin',
							})
						).data.ok,
			).toBe(actor.roleChange)
			expect(
				transport === 'mcp'
					? await allowed(
							orgMemberUpdateCapability.handler(
								{ user_id: actorId, role: 'owner' },
								t.mcp,
							),
						)
					: (
							await setOrganizationMemberRole({
								...t.ui,
								userId: actorId,
								role: 'owner',
							})
						).data.ok,
			).toBe(actor.role === 'owner')
		}
	},
)

test.each(actors)(
	'membership invite and link creation agree across handlers for $label',
	async (actor) => {
		for (const transport of ['ui', 'mcp'] as const) {
			const t = fixture(actor)
			expect(
				transport === 'mcp'
					? await allowed(
							inviteCreateCapability.handler(
								{ kind: 'membership', username: 'guest' },
								t.mcp,
							),
						)
					: (await inviteOrganizationMember({ ...t.ui, username: 'guest' }))
							.data.ok,
			).toBe(actor.invite)
			expect(
				transport === 'mcp'
					? await allowed(
							inviteCreateCapability.handler(
								{ kind: 'membership', username: 'guest', team_ids: [teamId] },
								t.mcp,
							),
						)
					: (
							await inviteOrganizationMember({
								...t.ui,
								username: 'guest',
								teamIds: [teamId],
							})
						).data.ok,
			).toBe(actor.invite && actor.team)
			expect(
				transport === 'mcp'
					? await allowed(
							inviteLinkCreateCapability.handler({ team_ids: [teamId] }, t.mcp),
						)
					: (await createOrganizationInviteLink({ ...t.ui, teamIds: [teamId] }))
							.data.ok,
			).toBe(actor.invite && actor.team)
		}
	},
)

test.each(['ui', 'mcp'] as const)(
	'%s rejects finite role and team delegation',
	async (transport) => {
		const t = fixture({ role: 'member', finite: true })
		t.sqlite
			.prepare(
				"INSERT INTO grant_permissions (grant_id, permission) VALUES ('actor-org', 'billing:read'), ('actor-org', 'billing:write')",
			)
			.run()
		const changeRole = () =>
			transport === 'mcp'
				? allowed(
						orgMemberUpdateCapability.handler(
							{ user_id: memberId, role: 'billing' },
							t.mcp,
						),
					)
				: setOrganizationMemberRole({
						...t.ui,
						userId: memberId,
						role: 'billing',
					}).then((result) => result.data.ok)
		expect(await changeRole()).toBe(false)
		expect(
			transport === 'mcp'
				? await allowed(
						teamMemberAddCapability.handler(
							{ team_id: teamId, user_id: actorId },
							t.mcp,
						),
					)
				: (
						await addOrganizationTeamMember({
							...t.ui,
							teamId,
							userId: actorId,
						})
					).data.ok,
		).toBe(false)
		expect(
			transport === 'mcp'
				? await allowed(
						inviteCreateCapability.handler(
							{ kind: 'membership', username: 'guest' },
							t.mcp,
						),
					)
				: (await inviteOrganizationMember({ ...t.ui, username: 'guest' })).data
						.ok,
		).toBe(false)
		expect(
			transport === 'mcp'
				? await allowed(inviteLinkCreateCapability.handler({}, t.mcp))
				: (await createOrganizationInviteLink(t.ui)).data.ok,
		).toBe(false)
		t.sqlite
			.prepare("UPDATE grants SET expires_at = NULL WHERE id = 'actor-org'")
			.run()
		t.sqlite.prepare('UPDATE orgs SET access_epoch = access_epoch + 1').run()
		expect(await changeRole()).toBe(true)
	},
)

test('a team gaining a grant at commit cannot be used to self-escalate', async () => {
	const t = fixture({ role: 'member' })
	t.beforeGuard(() => {
		t.sqlite
			.prepare(
				"INSERT INTO grant_permissions (grant_id, permission) VALUES ('team-package', 'package:write')",
			)
			.run()
		t.sqlite.prepare('UPDATE orgs SET access_epoch = access_epoch + 1').run()
	})
	await expect(
		teamMemberAddCapability.handler(
			{ team_id: teamId, user_id: actorId },
			t.mcp,
		),
	).rejects.toThrow(/Access changed/)
	expect(t.sqlite.prepare('SELECT * FROM team_members').all()).toEqual([])
})

test('a role change cannot overwrite the role that won the commit race', async () => {
	const t = fixture({ role: 'owner' })
	t.beforeGuard(() => {
		t.sqlite
			.prepare("UPDATE org_memberships SET role = 'billing' WHERE user_id = ?")
			.run(memberId)
	})
	await expect(
		orgMemberUpdateCapability.handler(
			{ user_id: memberId, role: 'admin' },
			t.mcp,
		),
	).rejects.toThrow(/Access changed/)
	expect(
		t.sqlite
			.prepare('SELECT role FROM org_memberships WHERE user_id = ?')
			.get(memberId),
	).toEqual({ role: 'billing' })
})

test.each(actors)(
	'invite acceptance and link redemption use current person holdings of $label',
	async (actor) => {
		for (const transport of ['ui', 'mcp'] as const) {
			const t = fixture(actor)
			const invite = inviteCreateCapability.handler(
				{
					kind: 'grant',
					username: 'guest',
					resource_type: 'package',
					resource_id: packageId,
					permissions: [read],
				},
				t.mcp,
			)
			const link = inviteLinkCreateCapability.handler(
				{
					kind: 'resource',
					resource_type: 'package',
					resource_id: packageId,
					preset: 'read',
				},
				t.mcp,
			)
			if (!actor.grants) {
				expect(await Promise.all([allowed(invite), allowed(link)])).toEqual([
					false,
					false,
				])
				continue
			}
			const [addressed, shareable] = await Promise.all([invite, link])
			const guest = t.context(guestId, 'guest', transport)
			const accept = async () =>
				transport === 'ui'
					? (
							await acceptWebsiteInvite({
								...guest,
								inviteId: addressed.invite.id,
							})
						).data.ok
					: await allowed(
							inviteAcceptCapability.handler({ token: addressed.token }, guest),
						)
			const redeem = async () =>
				transport === 'ui'
					? (
							await joinWebsiteOrganization({
								...guest,
								token: shareable.token,
							})
						).data.ok
					: await allowed(
							inviteLinkAcceptCapability.handler(
								{ token: shareable.token },
								guest,
							),
						)
			t.sqlite
				.prepare("UPDATE grants SET expires_at = ? WHERE id = 'actor-package'")
				.run(expiry)
			t.sqlite.prepare('UPDATE orgs SET access_epoch = access_epoch + 1').run()
			if (actor.role === 'owner' && !('credential' in actor)) {
				expect(await redeem()).toBe(true)
				expect(await accept()).toBe(true)
				continue
			}
			expect(await accept()).toBe(false)
			expect(await redeem()).toBe(false)
			t.sqlite
				.prepare(
					"UPDATE grants SET expires_at = NULL WHERE id = 'actor-package'",
				)
				.run()
			t.sqlite.prepare('UPDATE orgs SET access_epoch = access_epoch + 1').run()
			expect(await redeem()).toBe(true)
			expect(await accept()).toBe(true)
		}
	},
)

test.each(actors)(
	'resource invites and links cannot be issued above $label holdings',
	async (actor) => {
		const t = fixture(actor)
		const ownerSession = actor.role === 'owner' && !('credential' in actor)
		const invite = (username: string) =>
			allowed(
				inviteCreateCapability.handler(
					{
						kind: 'grant',
						resource_type: 'package',
						resource_id: packageId,
						permissions: ['package:write'],
						username,
					},
					t.mcp,
				),
			)
		expect(await invite('guest')).toBe(ownerSession)
		if (!ownerSession) expect(await invite('actor')).toBe(false)
		expect(
			await allowed(
				inviteLinkCreateCapability.handler(
					{
						kind: 'resource',
						resource_type: 'package',
						resource_id: packageId,
						preset: 'contribute',
					},
					t.mcp,
				),
			),
		).toBe(ownerSession)
		if (!ownerSession) {
			expect(t.sqlite.prepare('SELECT id FROM invites').all()).toEqual([])
			expect(t.sqlite.prepare('SELECT id FROM org_invite_links').all()).toEqual(
				[],
			)
		}
	},
)

test.each(['invite', 'link'] as const)(
	'issuer authority changing at %s commit leaves no access',
	async (kind) => {
		const t = fixture({ role: 'member' })
		const guest = t.context(guestId, 'guest', 'mcp')
		const invite =
			kind === 'invite'
				? await inviteCreateCapability.handler(
						{
							kind: 'grant',
							username: 'guest',
							resource_type: 'package',
							resource_id: packageId,
							permissions: [read],
						},
						t.mcp,
					)
				: await inviteLinkCreateCapability.handler(
						{
							kind: 'resource',
							resource_type: 'package',
							resource_id: packageId,
							preset: 'read',
						},
						t.mcp,
					)
		t.beforeGuard(() => {
			t.sqlite
				.prepare("UPDATE grants SET deleted_at = ? WHERE id = 'actor-package'")
				.run(now)
			t.sqlite.prepare('UPDATE orgs SET access_epoch = access_epoch + 1').run()
		})
		expect(
			await (kind === 'invite'
				? allowed(
						inviteAcceptCapability.handler({ token: invite.token }, guest),
					)
				: allowed(
						inviteLinkAcceptCapability.handler({ token: invite.token }, guest),
					)),
		).toBe(false)
		expect(
			t.sqlite
				.prepare(
					'SELECT id FROM grants WHERE subject_id = ? AND deleted_at IS NULL',
				)
				.all(guestId),
		).toEqual([])
		expect(t.sqlite.prepare('SELECT status FROM invites').all()).toEqual(
			kind === 'invite' ? [{ status: 'pending' }] : [],
		)
		expect(
			t.sqlite.prepare('SELECT use_count FROM org_invite_links').all(),
		).toEqual(kind === 'link' ? [{ use_count: 0 }] : [])
	},
)

test.each(actors.filter((actor) => actor.role !== null))(
	'website and MCP grant/revoke agree for $label',
	async (actor) => {
		const t = fixture(actor)
		const web = await grantOrganizationSubjectAccess({
			...t.ui,
			userId: memberId,
			items: [
				{ resourceType: 'package', resourceId: packageId, preset: 'read' },
			],
		})
		expect(web.data).toMatchObject({ results: [{ ok: actor.grants }] })
		expect(
			await allowed(
				accessGrantCapability.handler(
					{
						resource_type: 'package',
						resource_id: packageId,
						subject_type: 'user',
						subject_id: memberId,
						permissions: [read],
					},
					t.mcp,
				),
			),
		).toBe(actor.grants)
		const revoke = fixture(actor)
		revoke.seedGrant('recipient-package', 'package', 'user', memberId, [read])
		const ui = await revokeOrganizationGrants({
			...revoke.ui,
			grantIds: ['recipient-package'],
		})
		expect(ui.data).toMatchObject({
			results: [
				{
					ok: actor.grants || 'credential' in actor,
				},
			],
		})
	},
)

test.each(actors)(
	'finite resource holdings cap delegation for $label',
	async (actor) => {
		const t = fixture({ ...actor, finite: true })
		const grant = (expires_at: string) =>
			allowed(
				accessGrantCapability.handler(
					{
						resource_type: 'package',
						resource_id: packageId,
						subject_type: 'user',
						subject_id: guestId,
						permissions: [read],
						expires_at,
					},
					t.mcp,
				),
			)
		expect(
			await grant(new Date(Date.parse(expiry) - 60_000).toISOString()),
		).toBe(actor.grants || 'credential' in actor)
		expect(await grant(later)).toBe(
			actor.role === 'owner' && !('credential' in actor),
		)
	},
)

test.each(actors.filter((actor) => actor.role !== null))(
	'org-wide grants cap both handlers for $label',
	async (actor) => {
		for (const transport of ['ui', 'mcp'] as const) {
			const t = fixture(actor)
			const grant = (subjectId: string) =>
				transport === 'mcp'
					? allowed(
							accessGrantCapability.handler(
								{
									resource_type: 'org',
									resource_id: orgId,
									subject_type: 'user',
									subject_id: subjectId,
									permissions: ['job:read'],
								},
								t.mcp,
							),
						)
					: grantOrganizationReadAccess({
							...t.ui,
							subject: `user:${subjectId}`,
							permissions: ['job:read'],
						}).then((result) => result.data.ok)
			const ownerSession = actor.role === 'owner' && !('credential' in actor)
			expect(await grant(memberId)).toBe(ownerSession)
			expect(await grant(actorId)).toBe(ownerSession && transport === 'mcp')
		}
	},
)

test.each(['ui', 'mcp'] as const)(
	'%s caps an org grant at the lifetime of the held permission',
	async (transport) => {
		const t = fixture({ role: 'member', finite: true })
		t.sqlite
			.prepare(
				"INSERT INTO grant_permissions (grant_id, permission) VALUES ('actor-org', 'job:read')",
			)
			.run()
		const mcpGrant = (expires_at?: string) =>
			allowed(
				accessGrantCapability.handler(
					{
						resource_type: 'org',
						resource_id: orgId,
						subject_type: 'user',
						subject_id: memberId,
						permissions: ['job:read'],
						expires_at,
					},
					t.mcp,
				),
			)
		const grant = () =>
			transport === 'mcp'
				? mcpGrant()
				: grantOrganizationReadAccess({
						...t.ui,
						subject: `user:${memberId}`,
						permissions: ['job:read'],
					}).then((result) => result.data.ok)
		expect(await grant()).toBe(false)
		if (transport === 'mcp') {
			expect(await mcpGrant(later)).toBe(false)
			expect(await mcpGrant(expiry)).toBe(true)
		}
		t.sqlite
			.prepare("UPDATE grants SET expires_at = NULL WHERE id = 'actor-org'")
			.run()
		t.sqlite.prepare('UPDATE orgs SET access_epoch = access_epoch + 1').run()
		expect(await grant()).toBe(true)
	},
)
