import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { z } from 'zod'
import {
	chatRoomPermissions,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import { permissionsForGrantPreset } from '@kody-internal/shared/grant-presets.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	profileCreateCapability,
	profileListCapability,
} from '#mcp/capabilities/profiles/capabilities.ts'
import { normalizeApiTokenScopes } from '#worker/api-tokens/scopes.ts'
import {
	authorize,
	authorizeOrgWide,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import { upsertGrant } from '#worker/orgs/access-writes.ts'
import { grantCreatorAccess } from '#worker/orgs/creator-access.ts'
import { planProfileCreatorGrants } from '#worker/profiles/creator-grants.ts'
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
	sqlite.exec(`INSERT INTO users (username,email,password_hash,stable_user_id,experiments_opt_in)
		SELECT user_id, user_id || '@example.com', 'unused', user_id, 1 FROM org_memberships`)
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

test('a member with a pre-DM cache creates a room as a profile and gains manage only there', async () => {
	const { as, env, sqlite } = setup()
	sqlite.exec(`
		INSERT INTO access_cache (org_id, user_id, epoch, compiled_json, computed_at)
		VALUES ('org-harbor', 'alex', 0, '{"format":6,"isOwner":false,"orgPermissions":["org:read","profile:manage","chat:create"],"resourcePermissions":{}}', '2026-01-01');
	`)
	await authorizeOrgWide(as('alex'), 'chat:create')
	await authorizeOrgWide(as('alex'), 'chat:dm')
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
	await expect(authorizeOrgWide(creator, 'chat:dm')).rejects.toMatchObject({
		code: 'profile_grant',
	})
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
		for (const permission of chatRoomPermissions) {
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
	const allMembers = (scopes: Array<OrgPermission>) =>
		profileListCapability.handler(
			{ all_members: true },
			as('owner', { scopes }),
		)
	expect(JSON.stringify(await allMembers(['profile:manage']))).not.toContain(
		created.id,
	)
	expect(
		JSON.stringify(await allMembers(['profile:manage', 'chat:read'])),
	).toContain(created.id)
})

test.each(['chat:create', 'chat:dm'] as const)(
	'%s grants each creator profile access only to the new conversation and respects later parent changes',
	async (permission) => {
		const { as, sqlite, db } = setup()
		const profile = async (name: string, parent_profile_id?: string) => {
			const created = await profileCreateCapability.handler(
				{
					name,
					parent_profile_id,
					grants: [
						{
							resource_type: 'org',
							resource_id: org.id,
							permissions: [permission],
						},
					],
				},
				as('alex'),
			)
			return z.object({ id: z.string() }).parse(created).id
		}
		const parent = await profile('parent')
		const child = await profile('child', parent)
		for (const resourceId of ['room-a', 'deleted', 'private']) {
			expect(
				await planProfileCreatorGrants({
					db,
					orgId: org.id,
					profileId: child,
					createdByUserId: 'alex',
					chatCreationPermission: permission,
					resources: [{ resourceType: 'chat', resourceId }],
				}),
			).toEqual([])
		}
		const actor = () => as('alex', { profileId: child, profileChain: [child] })
		const shared = { type: 'create', name: 'Check-in' } as const
		const direct = { ...shared, kind: 'direct', username: 'drew' } as const
		const isDirect = permission === 'chat:dm'
		const action = isDirect ? direct : shared
		await expect(
			createChatRoom(actor(), isDirect ? shared : direct),
		).rejects.toMatchObject({ code: 'profile_grant' })
		// Even if the request already cached authorization, a parent that
		// loses its creation grant cannot participate in a new creator batch.
		const stale = actor()
		await authorizeOrgWide(stale, permission)
		const updateParent = (permissions: Array<OrgPermission>) =>
			accessGrantCapability.handler(
				{
					resource_type: 'org',
					resource_id: org.id,
					subject_type: 'profile',
					subject_id: parent,
					permissions,
				},
				as('alex'),
			)
		await updateParent(['org:read'])
		await expect(createChatRoom(stale, action)).rejects.toThrow(
			/creating profile/,
		)
		expect(
			sqlite.prepare('SELECT COUNT(*) AS n FROM chat_grants').get(),
		).toEqual({ n: 0 })
		await updateParent([permission])
		const { room: created } = await createChatRoom(actor(), action)
		const resource = { ...room, id: created.id }
		for (const profileId of [parent, child]) {
			const caller = as('alex', { profileId })
			for (const action of chatRoomPermissions) {
				await authorize(caller, action, resource)
			}
			expect(await loadResourceListScope(caller, 'chat:read', 'chat')).toEqual({
				kind: 'granted',
				ids: new Set([created.id]),
			})
		}
		const token = as('alex', { profileId: child, scopes: ['chat:read'] })
		await authorize(token, 'chat:read', resource)
		await expect(
			authorize(token, 'chat:react', resource),
		).rejects.toMatchObject({
			code: 'credential_scope',
		})
		if (isDirect) {
			// A DM can't be shared through accessGrant. A profile owner can
			// still revoke its creator grant, and retries must not restore it.
			const grant = sqlite
				.prepare(
					"SELECT id FROM chat_grants WHERE subject_type='profile' AND subject_id=? AND resource_id=? AND deleted_at IS NULL",
				)
				.get(parent, created.id)
			await accessRevokeCapability.handler(
				{ grant_id: z.string().parse(grant?.id) },
				as('alex'),
			)
			await expect(createChatRoom(actor(), direct)).rejects.toMatchObject({
				code: 'profile_grant',
			})
			await expect(
				authorize(actor(), 'chat:read', resource),
			).rejects.toMatchObject({
				code: 'profile_grant',
			})
		} else {
			await accessGrantCapability.handler(
				{
					resource_type: 'chat',
					resource_id: created.id,
					subject_type: 'profile',
					subject_id: parent,
					permissions: ['chat:read', 'chat:react'],
				},
				as('alex'),
			)
			await authorize(actor(), 'chat:read', resource)
			await authorize(actor(), 'chat:react', resource)
			await expect(
				authorize(actor(), 'chat:thread', resource),
			).rejects.toMatchObject({
				code: 'profile_grant',
			})
		}
	},
)

test('a failed DM grant rolls back the pair, creator grants and audit intents before retry', async () => {
	const { as, sqlite } = setup()
	sqlite.exec(`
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
					permissions: ['chat:dm'],
				},
			],
		},
		as('alex'),
	)
	const { id: profileId } = z.object({ id: z.string() }).parse(profile)
	await expect(
		authorizeOrgWide(as('alex', { profileId }), 'chat:create'),
	).rejects.toMatchObject({
		code: 'profile_grant',
	})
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
	for (const permission of chatRoomPermissions) {
		await authorize(as('alex', { profileId }), permission, {
			...room,
			id: direct.id,
		})
	}
	const allMembers = await profileListCapability.handler(
		{ all_members: true },
		as('owner'),
	)
	expect(JSON.stringify(allMembers)).not.toContain(direct.id)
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

test('an invited creator without a seat gets access to just their new room and DM', async () => {
	const { as, sqlite } = setup()
	await accessGrantCapability.handler(
		{
			resource_type: 'org',
			resource_id: org.id,
			subject_type: 'user',
			subject_id: 'visitor',
			permissions: ['chat:create', 'chat:dm'],
		},
		as('owner'),
	)
	const shared = await createChatRoom(as('visitor'), {
		type: 'create',
		name: 'Handoff',
	})
	const dm = await createChatRoom(as('visitor'), {
		type: 'create',
		kind: 'direct',
		username: 'drew',
		name: 'Discuss',
	})
	expect(shared.room.canManage).toBe(true)
	expect(dm.room.canWrite).toBe(true)
	expect(dm.room.canManage).toBe(false)
	expect(
		sqlite
			.prepare(
				"SELECT resource_id FROM chat_grants WHERE subject_id='visitor' AND deleted_at IS NULL ORDER BY resource_id",
			)
			.all(),
	).toEqual(
		[shared.room.id, dm.room.id].sort().map((resource_id) => ({ resource_id })),
	)
	await expect(authorize(as('visitor'), 'chat:read', room)).rejects.toThrow(
		/chat:read/,
	)
})

test('a DM creator keeps private access across demotion, without restoring a revoked grant', async () => {
	const { as, sqlite } = setup()
	sqlite.exec("UPDATE org_memberships SET role='admin' WHERE user_id='alex'")
	const start = () =>
		createChatRoom(as('alex'), {
			type: 'create',
			kind: 'direct',
			username: 'drew',
			name: 'Private',
		})
	const { room: dm } = await start()
	sqlite.exec(
		"UPDATE org_memberships SET role='member' WHERE user_id='alex'; DELETE FROM access_cache",
	)
	expect((await start()).room).toMatchObject({
		id: dm.id,
		canWrite: true,
		canManage: false,
	})
	sqlite
		.prepare(
			"UPDATE chat_grants SET deleted_at='2026-01-02' WHERE subject_id='alex' AND resource_id=?",
		)
		.run(dm.id)
	sqlite.exec('DELETE FROM access_cache')
	await expect(start()).rejects.toThrow(/chat:read/)
})

test('starting the same DM from both accounts commits exactly one pair and no orphan grants', async () => {
	const { as, sqlite } = setup()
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

test('a standalone action does not reveal the room or its other grants', async () => {
	const { as } = setup()
	for (const [subject_id, permission] of [
		['alex', 'chat:react'],
		['drew', 'chat:read'],
	] as const) {
		await accessGrantCapability.handler(
			{
				...target,
				subject_type: 'user',
				subject_id,
				permissions: [permission],
			},
			as('owner'),
		)
	}
	await authorize(as('alex'), 'chat:react', room)
	await expect(authorize(as('alex'), 'chat:read', room)).rejects.toMatchObject({
		code: 'missing_permission',
	})
	await expect(
		accessListCapability.handler(target, as('alex')),
	).resolves.toEqual({
		grants: [],
	})
	await expect(
		accessListCapability.handler(
			target,
			as('owner', { scopes: ['member:read', 'chat:react'] }),
		),
	).resolves.toEqual({ grants: [] })
	expect(
		(await accessListCapability.handler(target, as('drew'))).grants,
	).toHaveLength(2)
})

test('opting out hides room grants and Chat org permissions and rejects new grants', async () => {
	const { as, sqlite } = setup()
	const orgTarget = { resource_type: 'org', resource_id: org.id } as const
	const subject = { subject_type: 'user', subject_id: 'drew' } as const
	await accessGrantCapability.handler(
		{ ...orgTarget, ...subject, permissions: ['package:create', 'chat:dm'] },
		as('owner'),
	)
	await accessGrantCapability.handler(
		{ ...target, ...subject, preset: 'use' },
		as('owner'),
	)
	const created = await profileCreateCapability.handler(
		{
			name: 'assistant',
			grants: [
				{ ...orgTarget, permissions: ['org:read', 'chat:create'] },
				{ ...target, permissions: ['chat:read', 'chat:thread'] },
			],
		},
		as('owner'),
	)
	const profile = {
		subject_type: 'profile',
		subject_id: z.object({ id: z.string() }).parse(created).id,
	} as const
	sqlite.exec("UPDATE users SET experiments_opt_in=0 WHERE username='owner'")
	await expect(
		accessListCapability.handler({}, as('owner')),
	).resolves.toMatchObject({
		grants: [{ ...orgTarget, permissions: ['package:create'] }],
	})
	await expect(
		profileListCapability.handler({}, as('owner')),
	).resolves.toMatchObject({
		profiles: [
			{ grants: [{ resourceType: 'org', permissions: ['org:read'] }] },
		],
	})
	await expect(
		accessListCapability.handler(profile, as('owner')),
	).resolves.toMatchObject({
		grants: [{ ...orgTarget, permissions: ['org:read'] }],
	})
	for (const grant of [
		{ ...orgTarget, ...subject, permissions: ['chat:create'] },
		{ ...target, ...subject, permissions: ['chat:thread'] },
		{ ...target, ...profile, permissions: ['chat:read'] },
	]) {
		await expect(
			accessGrantCapability.handler(grant, as('owner')),
		).rejects.toMatchObject({
			code: 'feature_disabled',
		})
	}
	await expect(
		accessGrantCapability.handler(
			{ ...orgTarget, ...profile, permissions: ['chat:dm'] },
			as('owner'),
		),
	).rejects.toMatchObject({ code: 'not_allowed' })
	await expect(
		profileCreateCapability.handler(
			{ name: 'new', grants: [{ ...orgTarget, permissions: ['chat:dm'] }] },
			as('owner'),
		),
	).rejects.toMatchObject({ code: 'not_allowed' })
	const changed = await accessGrantCapability.handler(
		{ ...orgTarget, ...profile, permissions: ['team:read'] },
		as('owner'),
	)
	expect(changed.grant.permissions).toEqual(['team:read'])
	const edit = await accessGrantCapability.handler(
		{ ...orgTarget, ...subject, permissions: ['package:create', 'team:read'] },
		as('owner'),
	)
	expect(edit.grant.permissions).toEqual(['package:create', 'team:read'])
	sqlite.exec("UPDATE users SET experiments_opt_in=1 WHERE username='owner'")
	const orgGrants = await accessListCapability.handler(
		{ ...orgTarget, ...subject },
		as('owner'),
	)
	expect(orgGrants.grants[0]?.permissions).toEqual([
		'chat:dm',
		'package:create',
		'team:read',
	])
	const listed = await accessListCapability.handler(profile, as('owner'))
	expect(listed.grants).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				...target,
				permissions: ['chat:read', 'chat:thread'],
			}),
			expect.objectContaining({
				...orgTarget,
				permissions: ['chat:create', 'team:read'],
			}),
		]),
	)
})

test('an edit with Chat hidden cannot extend or revive a temporary Chat grant', async () => {
	const { as, sqlite } = setup()
	const target = {
		resource_type: 'org',
		resource_id: org.id,
		subject_type: 'user',
		subject_id: 'visitor',
	} as const
	const expires_at = '2099-01-01T00:00:00.000Z'
	const { grant } = await accessGrantCapability.handler(
		{ ...target, permissions: ['chat:create', 'team:read'], expires_at },
		as('owner'),
	)
	sqlite.exec("UPDATE users SET experiments_opt_in=0 WHERE username='owner'")
	const edit = { ...target, permissions: ['package:create'] }
	await expect(
		accessGrantCapability.handler({ ...edit, expires_at: null }, as('owner')),
	).rejects.toThrow(/expiry/)
	expect(
		(await accessGrantCapability.handler(edit, as('owner'))).grant,
	).toMatchObject({ permissions: ['package:create'], expires_at })
	sqlite
		.prepare("UPDATE grants SET expires_at='2020-01-01' WHERE id=?")
		.run(grant.id)
	await accessGrantCapability.handler(edit, as('owner'))
	sqlite.exec("UPDATE users SET experiments_opt_in=1 WHERE username='owner'")
	expect(
		(await accessListCapability.handler(target, as('owner'))).grants,
	).toMatchObject([{ permissions: ['package:create'], expires_at: null }])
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
	expect(grant.permissions).toEqual(
		[...permissionsForGrantPreset('chat', 'contribute')].sort(),
	)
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

test('a custom room invite checks both accounts at acceptance and grants exactly the requested actions', async () => {
	const { as, sqlite } = setup()
	const { token } = await inviteCreateCapability.handler(
		{
			...target,
			kind: 'grant',
			username: 'visitor',
			permissions: ['chat:read', 'chat:thread'],
		},
		as('owner'),
	)
	const accept = () =>
		inviteAcceptCapability.handler({ token }, as('visitor', { home: true }))
	sqlite.exec("UPDATE users SET experiments_opt_in=0 WHERE username='visitor'")
	await expect(accept()).rejects.toThrow(/experiment that is off/)
	sqlite.exec("UPDATE users SET experiments_opt_in=(username <> 'owner')")
	await expect(accept()).rejects.toThrow(/can no longer grant/)
	await expect(
		authorize(as('visitor'), 'chat:read', room),
	).rejects.toMatchObject({
		code: 'missing_permission',
	})
	sqlite.exec('UPDATE users SET experiments_opt_in=1')
	await accept()
	await authorize(as('visitor'), 'chat:read', room)
	await authorize(as('visitor'), 'chat:thread', room)
	await expect(
		authorize(as('visitor'), 'chat:write', room),
	).rejects.toMatchObject({
		code: 'missing_permission',
	})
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
	const before = '0496-chat.sql'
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
