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
import { createChatRoom } from '#worker/chat/directory.ts'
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
	const env = {
		APP_DB: db,
		AUDIT_DB: createAuditTestDb(),
		CHAT_ROOM: {
			idFromName: (name: string) => name,
			get: () => ({ command: async () => ({ ok: true, value: {} }) }),
		},
	} as unknown as Env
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
			profileChain?: Array<string>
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
			profileChain: options.profileChain,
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
	// Creation authorizes first, then returns the new room on this same request.
	const created = await runWithRequestContext(
		new Request('https://kody.test/api', { method: 'POST' }),
		async () => {
			await authorizeOrgWide(creator, 'chat:create')
			const result = await createChatRoom(creator, {
				type: 'create',
				name: 'Handoff',
			})
			expect(result.room.canManage).toBe(true)
			return { ...room, id: result.room.id }
		},
	)
	expect(
		await grantCreatorAccess({
			env,
			orgId: org.id,
			creatorUserId: 'alex',
			creatorProfileId: profileId,
			resources: [{ resourceType: 'chat', resourceId: created.id }],
		}),
	).toEqual({ granted: 0 })
	for (const actor of [as('alex'), as('alex', { profileId })]) {
		for (const permission of [
			'chat:read',
			'chat:write',
			'chat:manage_access',
			'chat:delete',
		] as const) {
			await authorize(actor, permission, created)
		}
		expect(await loadResourceListScope(actor, 'chat:read', 'chat')).toEqual({
			kind: 'granted',
			ids: new Set([created.id]),
		})
		await expect(authorizeOrgWide(actor, 'chat:read')).rejects.toMatchObject({
			code: 'missing_permission',
		})
	}
	const token = as('alex', {
		profileId,
		scopes: normalizeApiTokenScopes(['chat:read']),
	})
	await authorize(token, 'chat:read', created)
	await expect(authorize(token, 'chat:write', created)).rejects.toMatchObject({
		code: 'credential_scope',
	})
	await expect(
		authorize(token, 'chat:read', {
			...created,
			orgId: ownerIdFromStored('org-elsewhere'),
		}),
	).rejects.toMatchObject({ code: 'wrong_org' })
	await expect(
		accessListCapability.handler({ resource_type: 'chat' }, as('drew')),
	).resolves.toEqual({ grants: [] })
})

test('a failed DM grant rolls back the pair, creator grants and audit intents before retry', async () => {
	const { as, sqlite } = setup()
	sqlite.exec(`
		INSERT INTO users (username,email,password_hash,stable_user_id)
		VALUES ('drew','drew@example.com','unused','drew');
		CREATE TRIGGER fail_peer BEFORE INSERT ON chat_grants
		WHEN NEW.resource_type='chat' AND NEW.subject_id='drew'
		BEGIN SELECT RAISE(ABORT,'peer grant failed'); END;
	`)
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
	const start = () =>
		createChatRoom(as('alex', { profileId }), {
			type: 'create',
			kind: 'direct',
			username: 'drew',
			name: 'Private',
		})
	const snapshot = () => [
		sqlite.prepare('SELECT * FROM chat_rooms').all(),
		sqlite.prepare('SELECT * FROM all_grants').all(),
		sqlite.prepare('SELECT * FROM grant_permissions').all(),
		sqlite.prepare('SELECT * FROM org_audit_outbox').all(),
	]
	const before = snapshot()
	await expect(start()).rejects.toThrow(/peer grant failed/)
	expect(snapshot()).toEqual(before)
	sqlite.exec('DROP TRIGGER fail_peer')
	const direct = (await start()).room
	expect((await start()).room.id).toBe(direct.id)
	const parties = () =>
		sqlite
			.prepare(
				"SELECT subject_id FROM chat_grants WHERE resource_type='chat' AND resource_id=? AND deleted_at IS NULL ORDER BY subject_id",
			)
			.all(direct.id)
			.map((row) => row.subject_id)
	expect(parties()).toEqual(['alex', 'drew', profileId].sort())
	sqlite
		.prepare(
			"UPDATE chat_grants SET deleted_at='2026-04-01' WHERE resource_id=? AND subject_id='drew'",
		)
		.run(direct.id)
	await start()
	expect(parties()).toEqual(['alex', profileId].sort())
})

test('starting the same DM from both accounts commits exactly one pair and no orphan grants', async () => {
	const { as, sqlite } = setup()
	sqlite.exec(`INSERT INTO users (username,email,password_hash,stable_user_id) VALUES
	 ('alex','alex@example.com','unused','alex'), ('drew','drew@example.com','unused','drew')`)
	const start = (person: 'alex' | 'drew', username: string) =>
		createChatRoom(as(person), {
			type: 'create',
			kind: 'direct',
			username,
			name: 'Private',
		})
	const [first, second] = await Promise.all([
		start('alex', 'drew'),
		start('drew', 'alex'),
	])
	expect(first.room.id).toBe(second.room.id)
	expect(first.room.canWrite && second.room.canWrite).toBe(true)
	expect(
		sqlite
			.prepare("SELECT resource_id FROM chat_grants WHERE resource_type='chat'")
			.all(),
	).toEqual([{ resource_id: first.room.id }, { resource_id: first.room.id }])
	// A second deleted person can share the same anonymization marker.
	sqlite.exec(
		"UPDATE chat_rooms SET created_by='deleted-user', direct_user_id='deleted-user' WHERE kind='direct'",
	)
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

test('a long-lived reader checks the live profile parents even with an old chain hint', async () => {
	const { as, sqlite } = setup()
	const create = async (name: string, parent_profile_id?: string) => {
		const profile = await profileCreateCapability.handler(
			{
				name,
				parent_profile_id,
				grants: [{ ...target, permissions: ['chat:read'] }],
			},
			as('owner'),
		)
		return z.object({ id: z.string() }).parse(profile).id
	}
	const parent = await create('artist')
	const child = await create('reviewer', parent)
	const allowed = (profileChain: Array<string>) =>
		authorize(
			as('owner', { profileId: child, profileChain }),
			'chat:read',
			room,
		)
	const hints = [[parent, child], [child], ['another-parent', child]]
	for (const chain of hints) await allowed(chain)
	const revoked = sqlite
		.prepare(`UPDATE chat_grants SET deleted_at = '2026-01-01'
			WHERE subject_type = 'profile' AND subject_id = ? AND resource_type = 'chat'`)
		.run(parent)
	expect(revoked.changes).toBe(1)
	for (const chain of hints) {
		await expect(allowed(chain)).rejects.toMatchObject({
			code: 'profile_grant',
		})
	}
	sqlite
		.prepare("UPDATE profiles SET revoked_at = '2026-01-01' WHERE id = ?")
		.run(parent)
	for (const chain of hints) {
		await expect(allowed(chain)).rejects.toMatchObject({
			code: 'profile_inactive',
		})
	}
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
			.prepare(
				"SELECT COUNT(*) AS n FROM all_grants WHERE subject_id = 'visitor'",
			)
			.get(),
	).toEqual({ n: 0 })
})

test('the chat migration retains existing grants and the package mirror and deletion triggers', () => {
	const db = new DatabaseSync(':memory:')
	const before = '0491-chat.sql'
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
	const migration = readFileSync(new URL(before, migrations), 'utf8')
	db.exec(migration)
	expect(snapshot()).toEqual(previous)
	// The PR preview may already have applied this schema under an older prefix.
	db.exec(`INSERT INTO chat_rooms (org_id, id, name, kind, created_by, created_at)
		VALUES ('org-a','room-a','Studio','room','person-1','now');
		INSERT INTO chat_grants (id,org_id,resource_type,resource_id,subject_type,subject_id,created_by_user_id,created_at,updated_at)
		VALUES ('grant-a','org-a','chat','room-a','user','person-1','person-1','now','now');
		INSERT INTO grant_permissions VALUES ('grant-a','chat:read');`)
	db.exec(migration)
	expect(
		db
			.prepare(
				"SELECT r.name, p.permission FROM chat_rooms r JOIN all_grants g ON g.org_id=r.org_id AND g.resource_type='chat' AND g.resource_id=r.id JOIN grant_permissions p ON p.grant_id=g.id WHERE r.id='room-a'",
			)
			.all(),
	).toEqual([{ name: 'Studio', permission: 'chat:read' }])
})
