import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { setFeatureFlagOrgOverride } from '#worker/feature-flags/service.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import type { ChatViewer } from './access.ts'
import { loadChatInbox } from './person-inbox.ts'

const createdAt = '2026-12-26T00:00:00.000Z'

function countMatchingQueries(
	queries: ReadonlyArray<string>,
	predicate: (sql: string) => boolean,
) {
	return queries.filter(predicate).length
}

const isFlagQuery = (sql: string) =>
	sql.includes('feature_flag_user_overrides') &&
	sql.includes('feature_flag_org_overrides')

const isChatRoomsQuery = (sql: string) =>
	/chat_rooms r\b/.test(sql) && sql.includes('deleted_at IS NULL')

const isSectionAccessQuery = (sql: string) => sql.includes('FROM chat_sections')

const isOrgBindingQuery = (sql: string) =>
	sql.includes('FROM orgs o LEFT JOIN org_memberships m')

async function setupInboxFixture() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries, maxBindings: 100 })

	async function insertUser(username: string, experimentsOptIn = false) {
		const stableUserId = testStableUserIdFromEmail(`${username}@example.com`)
		const result = sqlite
			.prepare(
				`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id, experiments_opt_in, created_at, updated_at)
				 VALUES (?, ?, 'hash', ?, ?, ?, ?, ?)`,
			)
			.run(
				username,
				`${username}@example.com`,
				stableUserId,
				stableUserId,
				experimentsOptIn ? 1 : 0,
				createdAt,
				createdAt,
			)
		await provisionPersonalOrg(db, {
			stableUserId,
			orgId: stableUserId,
			username,
			createdAt,
		})
		return {
			id: Number(result.lastInsertRowid),
			userId: stableUserId,
			personalOrgId: stableUserId,
			username,
			email: `${username}@example.com`,
		}
	}

	function insertTeamOrg(id: string, slug: string) {
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, display_name, plan, created_at, updated_at)
				 VALUES (?, ?, ?, 'free', ?, ?)`,
			)
			.run(id, slug, `Team ${slug}`, createdAt, createdAt)
		return id
	}

	function addMember(
		orgId: string,
		userId: string,
		role: 'owner' | 'admin' | 'member',
	) {
		sqlite
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, ?, ?)`,
			)
			.run(orgId, userId, role, createdAt)
	}

	function insertRoom(input: {
		orgId: string
		id: string
		name: string
		kind?: 'room' | 'direct'
		createdBy: string
		directUserId?: string | null
		roomCreatedAt: string
	}) {
		sqlite
			.prepare(
				`INSERT INTO chat_rooms (org_id, id, name, kind, created_by, direct_user_id, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				input.orgId,
				input.id,
				input.name,
				input.kind ?? 'room',
				input.createdBy,
				input.directUserId ?? null,
				input.roomCreatedAt,
			)
	}

	function grantRoomRead(orgId: string, roomId: string, granteeUserId: string) {
		const grantId = `grant-${orgId}-${roomId}-${granteeUserId}`
		sqlite
			.prepare(
				`INSERT INTO chat_grants (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at)
				 VALUES (?, ?, 'chat', ?, 'user', ?, ?, ?, ?)`,
			)
			.run(
				grantId,
				orgId,
				roomId,
				granteeUserId,
				granteeUserId,
				createdAt,
				createdAt,
			)
		sqlite
			.prepare(
				`INSERT INTO grant_permissions (grant_id, permission)
				 VALUES (?, 'chat:read')`,
			)
			.run(grantId)
	}

	const chatRoomStub = {
		idFromName: (name: string) => name as unknown as DurableObjectId,
		get: (id: DurableObjectId) => ({
			glance: async (viewer: ChatViewer) => ({
				unreadCount: 0,
				latest: {
					sequence: 1,
					text: `Latest in ${viewer.room.name} (${String(id)})`,
					author: viewer.actor.name,
					createdAt: viewer.room.createdAt,
					mine: false,
				},
			}),
		}),
	}

	const env = {
		APP_DB: db,
		APP_BASE_URL: 'https://kody.test',
		CHAT_ROOM: chatRoomStub,
	} as unknown as Env

	function runInbox(
		user: Awaited<ReturnType<typeof insertUser>>,
		order: Array<string> = [],
	) {
		const request = new Request('https://kody.test/account/chat')
		return runWithRequestContext(request, () =>
			loadChatInbox(
				{
					env,
					request,
					user: {
						mcpUser: {
							userId: user.userId,
							personalOrgId: user.personalOrgId,
							username: user.username,
							email: user.email,
							displayName: user.username,
						},
					} as unknown as Parameters<typeof loadChatInbox>[0]['user'],
				},
				order,
			),
		)
	}

	return {
		db,
		sqlite,
		queries,
		insertUser,
		insertTeamOrg,
		addMember,
		insertRoom,
		grantRoomRead,
		runInbox,
	}
}

test('loadChatInbox batches feature-flag, org-binding, and chat-room queries across multiple workspaces', async () => {
	const fixture = await setupInboxFixture()
	const alice = await fixture.insertUser('alice', true)
	const bob = await fixture.insertUser('bob', true)

	// Personal org (owner): 1 room + 1 DM
	fixture.insertRoom({
		orgId: alice.personalOrgId,
		id: 'room-personal',
		name: 'Personal Notes',
		createdBy: alice.userId,
		roomCreatedAt: '2026-12-26T01:00:00.000Z',
	})
	fixture.insertRoom({
		orgId: alice.personalOrgId,
		id: 'room-dm',
		name: '',
		kind: 'direct',
		createdBy: alice.userId,
		directUserId: bob.userId,
		roomCreatedAt: '2026-12-26T02:00:00.000Z',
	})

	// Team A (owner)
	const teamA = fixture.insertTeamOrg('org-team-a', 'team-a')
	fixture.addMember(teamA, alice.userId, 'owner')
	fixture.insertRoom({
		orgId: teamA,
		id: 'room-a',
		name: 'Team A General',
		createdBy: alice.userId,
		roomCreatedAt: '2026-12-26T03:00:00.000Z',
	})

	// Team B (member with chat:read on one room via grant)
	const teamB = fixture.insertTeamOrg('org-team-b', 'team-b')
	fixture.addMember(teamB, alice.userId, 'member')
	fixture.insertRoom({
		orgId: teamB,
		id: 'room-b-shared',
		name: 'Team B Shared',
		createdBy: bob.userId,
		roomCreatedAt: '2026-12-26T04:00:00.000Z',
	})
	fixture.insertRoom({
		orgId: teamB,
		id: 'room-b-hidden',
		name: 'Team B Hidden',
		createdBy: bob.userId,
		roomCreatedAt: '2026-12-26T04:30:00.000Z',
	})
	fixture.grantRoomRead(teamB, 'room-b-shared', alice.userId)

	// Team C (outside collaborator, grant-only)
	const teamC = fixture.insertTeamOrg('org-team-c', 'team-c')
	fixture.insertRoom({
		orgId: teamC,
		id: 'room-c-guest',
		name: 'Team C Guest',
		createdBy: bob.userId,
		roomCreatedAt: '2026-12-26T05:00:00.000Z',
	})
	fixture.insertRoom({
		orgId: teamC,
		id: 'room-c-private',
		name: 'Team C Private',
		createdBy: bob.userId,
		roomCreatedAt: '2026-12-26T05:30:00.000Z',
	})
	fixture.grantRoomRead(teamC, 'room-c-guest', alice.userId)

	// Team D (member, chat explicitly disabled via org override)
	const teamD = fixture.insertTeamOrg('org-team-d', 'team-d')
	fixture.addMember(teamD, alice.userId, 'member')
	await setFeatureFlagOrgOverride(fixture.db, {
		key: 'kody-chat',
		orgId: teamD,
		enabled: false,
		updatedByStableUserId: null,
	})
	fixture.insertRoom({
		orgId: teamD,
		id: 'room-d-disabled',
		name: 'Team D Disabled',
		createdBy: alice.userId,
		roomCreatedAt: '2026-12-26T06:00:00.000Z',
	})

	fixture.queries.length = 0
	const result = await fixture.runInbox(alice)

	expect(result.enabled).toBe(true)
	expect(result.workspaces.map((w) => w.slug)).toEqual([
		'alice',
		'team-a',
		'team-b',
		'team-c',
	])
	expect(result.rooms.map((r) => [r.orgSlug, r.name])).toEqual([
		['team-c', 'Team C Guest'],
		['team-b', 'Team B Shared'],
		['team-a', 'Team A General'],
		['alice', '@bob'],
		['alice', 'Personal Notes'],
	])

	expect(countMatchingQueries(fixture.queries, isOrgBindingQuery)).toBe(1)
	expect(countMatchingQueries(fixture.queries, isFlagQuery)).toBe(1)
	expect(countMatchingQueries(fixture.queries, isChatRoomsQuery)).toBe(1)
	expect(countMatchingQueries(fixture.queries, isSectionAccessQuery)).toBe(1)
})

test('loadChatInbox keeps D1 query counts constant when workspace count grows', async () => {
	const fixture = await setupInboxFixture()
	const owner = await fixture.insertUser('owner', true)
	fixture.insertRoom({
		orgId: owner.personalOrgId,
		id: 'room-0',
		name: 'Room 0',
		createdBy: owner.userId,
		roomCreatedAt: '2026-12-26T01:00:00.000Z',
	})

	fixture.queries.length = 0
	await fixture.runInbox(owner)
	const oneOrgCounts = {
		total: fixture.queries.length,
		bindings: countMatchingQueries(fixture.queries, isOrgBindingQuery),
		flags: countMatchingQueries(fixture.queries, isFlagQuery),
		rooms: countMatchingQueries(fixture.queries, isChatRoomsQuery),
	}

	for (const index of [1, 2, 3]) {
		const orgId = fixture.insertTeamOrg(`org-extra-${index}`, `extra-${index}`)
		fixture.addMember(orgId, owner.userId, 'owner')
		fixture.insertRoom({
			orgId,
			id: `room-${index}`,
			name: `Room ${index}`,
			createdBy: owner.userId,
			roomCreatedAt: `2026-12-26T0${index + 1}:00:00.000Z`,
		})
	}

	fixture.queries.length = 0
	const multi = await fixture.runInbox(owner)
	const fourOrgCounts = {
		total: fixture.queries.length,
		bindings: countMatchingQueries(fixture.queries, isOrgBindingQuery),
		flags: countMatchingQueries(fixture.queries, isFlagQuery),
		rooms: countMatchingQueries(fixture.queries, isChatRoomsQuery),
	}

	expect(multi.rooms).toHaveLength(4)
	expect(fourOrgCounts).toEqual(oneOrgCounts)
	expect(fourOrgCounts.flags).toBe(1)
	expect(fourOrgCounts.rooms).toBe(1)
	expect(fourOrgCounts.bindings).toBe(1)
})

test('loadChatInbox skips room queries when chat is disabled in every workspace', async () => {
	const fixture = await setupInboxFixture()
	const user = await fixture.insertUser('quiet', false)

	fixture.queries.length = 0
	const result = await fixture.runInbox(user)

	expect(result).toEqual({ enabled: false, rooms: [], workspaces: [] })
	expect(countMatchingQueries(fixture.queries, isFlagQuery)).toBe(1)
	expect(countMatchingQueries(fixture.queries, isChatRoomsQuery)).toBe(0)
})

test('the preview budget follows manual order over authorized rooms', async () => {
	const fixture = await setupInboxFixture()
	const alice = await fixture.insertUser('alice', true)
	for (let i = 0; i < 61; i++)
		fixture.insertRoom({
			orgId: alice.personalOrgId,
			id: 'room-' + i,
			name: 'Room ' + i,
			createdBy: alice.userId,
			roomCreatedAt: new Date(Date.UTC(2026, 1, 1, 0, i)).toISOString(),
		})
	const first = await fixture.runInbox(alice)
	expect(first.rooms.filter((room) => room.latest)).toHaveLength(60)
	expect(first.rooms.find((room) => room.id === 'room-60')).toMatchObject({
		latest: null,
		previewIncomplete: true,
	})
	const moved = await fixture.runInbox(alice, ['missing', 'room-60'])
	expect(moved.rooms.find((room) => room.id === 'room-60')?.latest).toBeTruthy()
	expect(moved.rooms.find((room) => room.id === 'room-59')?.latest).toBeNull()
})

test('the inbox batches section access without mixing grants across workspaces', async () => {
	const f = await setupInboxFixture()
	const alice = await f.insertUser('alice', true)
	const bob = await f.insertUser('bob', true)
	for (const slug of ['one', 'two', 'three']) {
		const orgId = f.insertTeamOrg('org-' + slug, slug)
		f.addMember(orgId, alice.userId, 'member')
		f.insertRoom({
			orgId,
			id: 'room-' + slug,
			name: slug,
			createdBy: bob.userId,
			roomCreatedAt: createdAt,
		})
		f.sqlite
			.prepare(
				'INSERT INTO chat_sections(org_id,id,name,position,defaults_json) VALUES (?, ?, ?, 0, ?)',
			)
			.run(
				orgId,
				'same-id',
				slug,
				JSON.stringify(
					slug === 'two' ? [] : [{ teamId: null, access: 'read' }],
				),
			)
		f.sqlite
			.prepare(
				'UPDATE chat_rooms SET section_id=?,inherit_permissions=1,settings_revision=1 WHERE org_id=?',
			)
			.run('same-id', orgId)
	}
	f.queries.length = 0
	const { rooms } = await f.runInbox(alice)
	expect(rooms.map((room) => room.name).sort()).toEqual(['one', 'three'])
	expect(rooms.every((room) => !room.canWrite)).toBe(true)
	expect(countMatchingQueries(f.queries, isChatRoomsQuery)).toBe(1)
	expect(countMatchingQueries(f.queries, isSectionAccessQuery)).toBe(1)
})
