import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { z } from 'zod'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { profileCreateCapability } from '#mcp/capabilities/profiles/capabilities.ts'
import { normalizeApiTokenScopes } from '#worker/api-tokens/scopes.ts'
import {
	authorize,
	authorizeOrgWide,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { grantCreatorAccess } from '#worker/orgs/creator-access.ts'
import {
	countPendingInvitesForPerson,
	listOrganizationsForPerson,
	listOrgsForPerson,
	listPendingInvitesForPerson,
	loadLiveOrgBindingForOrg,
	loadOrgBindingForSlug,
} from '#worker/orgs/repo.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import {
	createAuditTestDb,
	createTestOrgAuditWriter,
} from '#worker/test-support/create-audit-db.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	accessGrantCapability,
	accessListCapability,
	accessRevokeCapability,
} from './access-grants.ts'
import {
	inviteAcceptCapability,
	inviteCreateCapability,
	inviteRevokeCapability,
} from './invites.ts'

const migrations = new URL('../../../../migrations/', import.meta.url)
const org = { id: ownerIdFromStored('org-harbor'), slug: 'harbor' }
const room = { type: 'chat', id: 'room-a', orgId: org.id } as const
const target = { resource_type: 'chat', resource_id: room.id } as const
const roles = {
	owner: 'owner',
	alex: 'member',
	drew: 'member',
	visitor: null,
} as const
type Person = keyof typeof roles

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, migrations)
	const db = createD1FromSqlite(sqlite)
	const env = { APP_DB: db, AUDIT_DB: createAuditTestDb() } as Env
	sqlite.exec(`
		INSERT INTO orgs (id, slug, created_at, updated_at) VALUES
			('org-harbor', 'harbor', '2026-01-01', '2026-01-01'),
			('org-elsewhere', 'elsewhere', '2026-01-01', '2026-01-01');
		INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES
			('org-harbor', 'owner', 'owner', '2026-01-01'),
			('org-harbor', 'alex', 'member', '2026-01-01'),
			('org-harbor', 'drew', 'member', '2026-01-01'),
			('org-elsewhere', 'visitor', 'owner', '2026-01-01');
		INSERT INTO chat_rooms (org_id, id, name, kind, created_by, direct_user_id, created_at, deleted_at) VALUES
			('org-harbor', 'room-a', 'Launch', 'room', 'alex', NULL, '2026-01-01', NULL),
			('org-harbor', 'room-b', 'Budget', 'room', 'owner', NULL, '2026-01-01', NULL),
			('org-harbor', 'private', 'Private', 'direct', 'owner', 'alex', '2026-01-01', NULL),
			('org-harbor', 'deleted', 'Past', 'room', 'owner', NULL, '2026-01-01', '2026-03-01'),
			('org-elsewhere', 'foreign', 'Foreign', 'room', 'visitor', NULL, '2026-01-01', NULL);
	`)
	function as(
		person: Person,
		options: {
			profileId?: string
			scopes?: Array<OrgPermission>
			home?: boolean
		} = {},
	) {
		const callerContext = createMcpCallerContext({
			baseUrl: 'https://kody.test',
			source: options.scopes
				? { kind: 'api-token', tokenId: 'tok-ai' }
				: { kind: 'mcp-oauth' },
			user: {
				userId: personIdFromStored(person),
				username: person,
				displayName: person,
				email: `${person}@example.com`,
			},
			orgBinding: options.home
				? {
						org: { id: ownerIdFromStored('org-elsewhere'), slug: 'elsewhere' },
						role: 'owner',
					}
				: { org, role: roles[person] },
			profileId: options.profileId,
			scopes: options.scopes,
		})
		return { env, callerContext, request: callerContext.request }
	}
	return { as, db, env, sqlite }
}

test('a member with a pre-chat cache creates a room as a profile and gains manage only there', async () => {
	const { as, env, sqlite } = setup()
	sqlite.exec(`
		INSERT INTO access_cache (org_id, user_id, epoch, compiled_json, computed_at)
		VALUES ('org-harbor', 'alex', 0, '{"format":5,"isOwner":false,"orgPermissions":["org:read","profile:manage"],"resourcePermissions":{}}', '2026-01-01');
	`)
	await authorizeOrgWide(as('alex'), 'chat:create')
	await expect(authorize(as('alex'), 'chat:read', room)).rejects.toMatchObject({
		code: 'missing_permission',
	})
	const profile = await profileCreateCapability.handler(
		{
			name: 'coordinator',
			grants: [
				{
					resource_type: 'org',
					resource_id: org.id,
					permissions: ['chat:create'],
				},
			],
		},
		as('alex'),
	)
	const { id: profileId } = z.object({ id: z.string() }).parse(profile)
	const creator = as('alex', { profileId })
	const creation = {
		env,
		orgId: org.id,
		creatorUserId: 'alex',
		creatorProfileId: profileId,
		creatorRequest: creator.request,
		resources: [{ resourceType: 'chat', resourceId: room.id }] as const,
	}
	// Creation authorizes first, then returns the new room on this same request.
	await runWithRequestContext(
		new Request('https://kody.test/api', { method: 'POST' }),
		async () => {
			await authorizeOrgWide(creator, 'chat:create')
			expect(await grantCreatorAccess(creation)).toEqual({ granted: 2 })
			await authorize(creator, 'chat:read', room)
		},
	)
	expect(await grantCreatorAccess(creation)).toEqual({ granted: 0 })
	for (const actor of [as('alex'), as('alex', { profileId })]) {
		for (const permission of [
			'chat:read',
			'chat:write',
			'chat:manage_access',
			'chat:delete',
		] as const) {
			await authorize(actor, permission, room)
		}
		expect(await loadResourceListScope(actor, 'chat:read', 'chat')).toEqual({
			kind: 'granted',
			ids: new Set([room.id]),
		})
		await expect(authorizeOrgWide(actor, 'chat:read')).rejects.toMatchObject({
			code: 'missing_permission',
		})
	}
	const token = as('alex', {
		profileId,
		scopes: normalizeApiTokenScopes(['chat:read']),
	})
	await authorize(token, 'chat:read', room)
	await expect(authorize(token, 'chat:write', room)).rejects.toMatchObject({
		code: 'credential_scope',
	})
	await expect(
		authorize(token, 'chat:read', {
			...room,
			orgId: ownerIdFromStored('org-elsewhere'),
		}),
	).rejects.toMatchObject({ code: 'wrong_org' })
	await expect(
		accessListCapability.handler({ resource_type: 'chat' }, as('drew')),
	).resolves.toEqual({ grants: [] })
})

test('a direct conversation stays out of sharing even when its creator acts as a profile', async () => {
	const { as, env } = setup()
	const profile = await profileCreateCapability.handler(
		{ name: 'assistant' },
		as('owner'),
	)
	const { id: profileId } = z.object({ id: z.string() }).parse(profile)
	const direct = { ...room, id: 'private' }
	expect(
		await grantCreatorAccess({
			env,
			orgId: org.id,
			creatorUserId: 'owner',
			creatorProfileId: profileId,
			resources: [{ resourceType: 'chat', resourceId: direct.id }],
		}),
	).toEqual({ granted: 1 })
	await authorize(as('owner', { profileId }), 'chat:read', direct)
	await expect(
		accessGrantCapability.handler(
			{
				resource_type: 'chat',
				resource_id: direct.id,
				preset: 'read',
				subject_type: 'profile',
				subject_id: profileId,
			},
			as('owner'),
		),
	).rejects.toThrow(/Chat room was not found/)
	await expect(
		accessListCapability.handler({ resource_type: 'chat' }, as('owner')),
	).resolves.toEqual({ grants: [] })
})

test('only live rooms in this org and direct conversations with this guest bind the guest', async () => {
	const { db, sqlite, as } = setup()
	const held = async () => [
		Boolean(await loadLiveOrgBindingForOrg(db, 'visitor', org.id)),
		Boolean(await loadOrgBindingForSlug(db, 'visitor', org.slug)),
		(await listOrgsForPerson(db, 'visitor')).some(
			(row) => row.slug === org.slug,
		),
		(await listOrganizationsForPerson(db, 'visitor')).some(
			(row) => row.slug === org.slug,
		),
	]
	const addGrant = (resourceId: string) =>
		upsertGrant({
			db,
			orgId: org.id,
			resourceType: 'chat',
			resourceId,
			subject: { type: 'user', id: 'visitor' },
			preset: 'contribute',
			permissions: null,
			createdByUserId: 'owner',
			audit: createTestOrgAuditWriter(),
		})
	// Model stale rows left after deletion, a move, or a participant change.
	for (const id of ['foreign', 'deleted', 'private']) {
		const grant = await addGrant(id)
		await expect(
			accessRevokeCapability.handler({ grant_id: grant.id }, as('owner')),
		).rejects.toThrow(/Chat room was not found/)
	}
	expect(await held()).toEqual([false, false, false, false])
	sqlite.exec(
		"UPDATE chat_rooms SET direct_user_id = 'visitor' WHERE id = 'private'",
	)
	expect(await held()).toEqual([true, true, true, true])
	await expect(
		accessListCapability.handler({ resource_type: 'chat' }, as('owner')),
	).resolves.toEqual({ grants: [] })
	await addGrant(room.id)
	sqlite.exec(
		"UPDATE chat_rooms SET deleted_at = '2026-03-01' WHERE id = 'private'",
	)
	expect(await held()).toEqual([true, true, true, true])
	sqlite.exec(
		"UPDATE chat_rooms SET deleted_at = '2026-03-01' WHERE id = 'room-a'",
	)
	expect(await held()).toEqual([false, false, false, false])
})

test('everyone grants apply only to the selected room and never to outside collaborators', async () => {
	const { as } = setup()
	const { grant } = await accessGrantCapability.handler(
		{
			...target,
			subject_type: 'org',
			subject_id: org.id,
			preset: 'read',
		},
		as('owner'),
	)
	await authorize(as('drew'), 'chat:read', room)
	await expect(
		authorize(as('drew'), 'chat:read', { ...room, id: 'room-b' }),
	).rejects.toMatchObject({ code: 'missing_permission' })
	await expect(
		authorize(as('visitor'), 'chat:read', room),
	).rejects.toMatchObject({ code: 'missing_permission' })
	await accessRevokeCapability.handler({ grant_id: grant.id }, as('owner'))
	await expect(authorize(as('drew'), 'chat:read', room)).rejects.toMatchObject({
		code: 'missing_permission',
	})
})

test('a profile can narrow access to one room, and loses it when the person loses it', async () => {
	const { as } = setup()
	const { grant } = await accessGrantCapability.handler(
		{
			...target,
			subject_type: 'user',
			subject_id: 'drew',
			preset: 'contribute',
		},
		as('owner'),
	)
	expect(grant.permissions).toEqual(['chat:read', 'chat:write'])
	const profile = await profileCreateCapability.handler(
		{ name: 'reader' },
		as('drew'),
	)
	const { id: profileId } = z.object({ id: z.string() }).parse(profile)
	const request = {
		...target,
		subject_type: 'profile',
		subject_id: profileId,
	} as const
	await expect(
		accessGrantCapability.handler({ ...request, preset: 'manage' }, as('drew')),
	).rejects.toMatchObject({ code: 'profile_grant_exceeds_caller' })
	const { grant: profileGrant } = await accessGrantCapability.handler(
		{ ...request, preset: 'read' },
		as('drew'),
	)
	await authorize(as('drew', { profileId }), 'chat:read', room)
	const child = (permissions: Array<OrgPermission>) =>
		profileCreateCapability.handler(
			{
				parent_profile_id: profileId,
				name: 'child',
				grants: [{ ...target, permissions }],
			},
			as('drew'),
		)
	await expect(child(['chat:write'])).rejects.toMatchObject({
		code: 'profile_grant_exceeds_parent',
	})
	const { id: childId } = z
		.object({ id: z.string() })
		.parse(await child(['chat:read']))
	await authorize(as('drew', { profileId: childId }), 'chat:read', room)
	await expect(
		authorize(as('drew', { profileId }), 'chat:write', room),
	).rejects.toMatchObject({ code: 'profile_grant' })
	await expect(
		accessGrantCapability.handler(
			{ ...target, subject_type: 'user', subject_id: 'alex', preset: 'use' },
			as('drew'),
		),
	).rejects.toThrow(/chat:manage_access/)
	await accessRevokeCapability.handler({ grant_id: grant.id }, as('owner'))
	await expect(
		authorize(as('drew', { profileId }), 'chat:read', room),
	).rejects.toMatchObject({ code: 'missing_permission' })
	await accessRevokeCapability.handler(
		{ grant_id: profileGrant.id },
		as('drew'),
	)
	await expect(
		accessListCapability.handler(request, as('drew')),
	).resolves.toEqual({ grants: [] })
})

test('a member who manages a room can invite and revoke an outside collaborator', async () => {
	const { as, db, env } = setup()
	await grantCreatorAccess({
		env,
		orgId: org.id,
		creatorUserId: 'alex',
		resources: [{ resourceType: 'chat', resourceId: room.id }],
	})
	const invitation = {
		...target,
		kind: 'grant',
		username: 'visitor',
		preset: 'contribute',
	} as const
	const pending = await inviteCreateCapability.handler(invitation, as('alex'))
	const viewer = {
		username: 'visitor',
		email: 'visitor@example.com',
		emailVerified: true,
		now: new Date().toISOString(),
	}
	expect(await listPendingInvitesForPerson(db, viewer)).toEqual([
		expect.objectContaining({
			id: pending.invite.id,
			resourceType: 'chat',
			preset: 'contribute',
		}),
	])
	await inviteRevokeCapability.handler(
		{ invite_id: pending.invite.id },
		as('alex'),
	)
	expect(await listPendingInvitesForPerson(db, viewer)).toEqual([])
	const accept = (token: string) =>
		inviteAcceptCapability.handler({ token }, as('visitor', { home: true }))
	await expect(accept(pending.token)).rejects.toThrow(/revoked/)
	const { token } = await inviteCreateCapability.handler(invitation, as('alex'))
	await expect(accept(token)).resolves.toMatchObject({
		status: 'accepted',
		org_id: org.id,
	})
	expect(await loadLiveOrgBindingForOrg(db, 'visitor', org.id)).toEqual({
		org,
		role: null,
	})
	await authorize(as('visitor'), 'chat:write', room)
	await expect(
		authorize(as('visitor'), 'chat:read', { ...room, id: 'room-b' }),
	).rejects.toMatchObject({ code: 'missing_permission' })
	await expect(authorize(as('visitor'), 'chat:create')).rejects.toMatchObject({
		code: 'missing_permission',
	})
	const listed = await accessListCapability.handler(
		{ ...target, subject_type: 'user', subject_id: 'visitor' },
		as('alex'),
	)
	expect(listed.grants).toHaveLength(1)
	await accessRevokeCapability.handler(
		{ grant_id: listed.grants[0]!.id },
		as('alex'),
	)
	expect(await loadLiveOrgBindingForOrg(db, 'visitor', org.id)).toBeNull()
	await expect(
		authorize(as('visitor'), 'chat:read', room),
	).rejects.toMatchObject({ code: 'missing_permission' })
})

test('grant targets and profile snapshots exclude direct, deleted, and foreign rooms, even for owners', async () => {
	const { as } = setup()
	const owner = as('owner')
	for (const resource_id of ['foreign', 'deleted', 'private']) {
		const invalid = { ...target, resource_id, preset: 'read' } as const
		await expect(
			accessGrantCapability.handler(
				{ ...invalid, subject_type: 'user', subject_id: 'drew' },
				owner,
			),
		).rejects.toThrow(/Chat room was not found/)
		await expect(
			inviteCreateCapability.handler(
				{ ...invalid, kind: 'grant', username: 'visitor' },
				owner,
			),
		).rejects.toThrow(/Chat room was not found/)
		await expect(
			profileCreateCapability.handler(
				{
					name: 'reader',
					grants: [
						{ resource_type: 'chat', resource_id, permissions: ['chat:read'] },
					],
				},
				owner,
			),
		).rejects.toMatchObject({ code: 'profile_grant_not_allowed' })
	}
	await expect(
		accessGrantCapability.handler(
			{
				resource_type: 'org',
				resource_id: org.id,
				subject_type: 'user',
				subject_id: 'drew',
				permissions: ['chat:read'],
			},
			owner,
		),
	).rejects.toThrow(/cannot be granted on org/)
	await expect(
		profileCreateCapability.handler(
			{
				name: 'reader',
				grants: [
					{
						resource_type: 'org',
						resource_id: org.id,
						permissions: ['chat:read'],
					},
				],
			},
			owner,
		),
	).rejects.toMatchObject({ code: 'profile_grant_not_allowed' })
})

test('invite acceptance rechecks the room and current sharing authority before writing a grant', async () => {
	const { as, sqlite, db } = setup()
	const invitation = {
		...target,
		kind: 'grant',
		username: 'visitor',
		preset: 'read',
	} as const
	const { grant } = await accessGrantCapability.handler(
		{ ...target, subject_type: 'user', subject_id: 'alex', preset: 'manage' },
		as('owner'),
	)
	const fromMember = await inviteCreateCapability.handler(
		invitation,
		as('alex'),
	)
	await accessRevokeCapability.handler({ grant_id: grant.id }, as('owner'))
	const accept = (token: string) =>
		inviteAcceptCapability.handler({ token }, as('visitor', { home: true }))
	await expect(accept(fromMember.token)).rejects.toThrow(/can no longer grant/)
	const fromOwner = await inviteCreateCapability.handler(
		invitation,
		as('owner'),
	)
	sqlite.exec(
		"UPDATE chat_rooms SET deleted_at = '2026-02-01' WHERE id = 'room-a'",
	)
	await expect(accept(fromOwner.token)).rejects.toThrow(
		/no longer valid|revoked/,
	)
	expect(
		await countPendingInvitesForPerson(db, {
			username: 'visitor',
			email: 'visitor@example.com',
			now: new Date().toISOString(),
		}),
	).toBe(0)
	expect(
		sqlite
			.prepare("SELECT COUNT(*) AS n FROM grants WHERE subject_id = 'visitor'")
			.get(),
	).toEqual({ n: 0 })
})

test('the chat migration retains existing grants and the package mirror and deletion triggers', () => {
	const db = new DatabaseSync(':memory:')
	const before = '0487-chat-grants.sql'
	applyAllMigrations(db, migrations, { before })
	db.exec(`
		INSERT INTO grants (rowid, id, org_id, resource_type, resource_id, subject_type, subject_id, preset, created_by_user_id, created_at, updated_at, backfill_source, deleted_at, origin, expires_at, allow_unmappable_credential_changes)
		VALUES (2, 'g1','org-a','credential','cred-1','package','p','use','person-1','now','now','allowed_packages',NULL,'manual',NULL,0),
			(8,'g2','org-a','package','pkg-1','profile','prf','read','person-1','now','now',NULL,'now','created','2028',1);
		INSERT INTO grant_permissions VALUES ('g2','package:read');
	`)
	const snapshot = () => [
		db.prepare('SELECT rowid, * FROM grants ORDER BY rowid').all(),
		db.prepare('SELECT * FROM grant_permissions').all(),
		db
			.prepare(
				"SELECT name FROM sqlite_master WHERE (type = 'index' AND tbl_name = 'grants') OR (type = 'trigger' AND sql LIKE '%grants%') ORDER BY name",
			)
			.all(),
	]
	const previous = snapshot()
	db.exec(readFileSync(new URL(before, migrations), 'utf8'))
	expect(snapshot()).toEqual(previous)
})
