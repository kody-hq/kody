import { expect, test, vi } from 'vitest'
import {
	apiTokenLifetimeAliases,
	mintApiToken,
} from '#worker/api-tokens/service.ts'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'

test('a room-scoped token batches its identity and membership and still checks grants on every request', async () => {
	const { userId, db, sqlite, call } = await createOpenApiTestHarness()
	const room = crypto.randomUUID()
	const hidden = crypto.randomUUID()
	const profile = 'prf_playtest'
	sqlite
		.prepare(`INSERT INTO profiles
		(id,org_id,owner_kind,acting_user_id,name,depth,created_by_user_id,created_at,updated_at)
		VALUES (?,?,'person',?,'Playtest',1,?,datetime('now'),datetime('now'))`)
		.run(profile, userId, userId, userId)
	for (const id of [room, hidden])
		sqlite
			.prepare(`INSERT INTO chat_rooms
		(org_id,id,name,kind,created_by,created_at)
		VALUES (?,?,'Studio','room',?,datetime('now'))`)
			.run(userId, id, userId)
	sqlite
		.prepare(`INSERT INTO chat_grants
		(id,org_id,resource_type,resource_id,subject_type,subject_id,created_by_user_id,created_at,updated_at)
		VALUES ('grant-profile',?,'chat',?,'profile',?,?,datetime('now'),datetime('now'))`)
		.run(userId, room, profile, userId)
	sqlite.exec(
		"INSERT INTO grant_permissions VALUES('grant-profile','chat:read')",
	)
	const { token } = await mintApiToken({
		db,
		userId,
		profileId: profile,
		name: 'Playtest',
		scopes: ['chat:read'],
		idleTtlSeconds: apiTokenLifetimeAliases.short.idleTtlSeconds,
		maxLifetimeSeconds: apiTokenLifetimeAliases.short.maxLifetimeSeconds,
		createdVia: 'api',
	})
	const list = () => call('GET', '/v1/chat/rooms?org=unrelated', { token })
	const snapshot = vi.spyOn(db, 'batch')
	const first = await list()
	expect(first.status).toBe(200)
	expect(first.body).toMatchObject({ rooms: [{ id: room }] })
	expect(snapshot).toHaveBeenCalledWith([
		expect.objectContaining({ query: expect.stringContaining('FROM users') }),
		expect.objectContaining({
			query: expect.stringContaining('FROM org_memberships'),
		}),
		expect.objectContaining({ query: expect.stringContaining('EXISTS (') }),
	])
	snapshot.mockRestore()
	sqlite.exec(
		"UPDATE chat_grants SET deleted_at = datetime('now') WHERE id='grant-profile'",
	)
	const next = await list()
	expect(next.status).toBe(403)
	expect(next.body).not.toHaveProperty('rooms')
	// A direct grant still admits an outside collaborator. The profile and
	// its owner must each retain permission, even after a successful request.
	sqlite.exec("UPDATE chat_grants SET deleted_at=NULL WHERE id='grant-profile'")
	sqlite
		.prepare(`INSERT INTO chat_grants
		(id,org_id,resource_type,resource_id,subject_type,subject_id,created_by_user_id,created_at,updated_at)
		VALUES ('grant-person',?,'chat',?,'user',?,?,datetime('now'),datetime('now'))`)
		.run(userId, room, userId, userId)
	sqlite.exec(
		"INSERT INTO grant_permissions VALUES('grant-person','chat:read')",
	)
	sqlite
		.prepare(
			"UPDATE org_memberships SET deleted_at=datetime('now') WHERE org_id=?",
		)
		.run(userId)
	expect((await list()).body).toMatchObject({ rooms: [{ id: room }] })
	sqlite
		.prepare("UPDATE profiles SET revoked_at=datetime('now') WHERE id=?")
		.run(profile)
	expect((await list()).status).toBe(403)
	sqlite.exec(
		"UPDATE chat_grants SET deleted_at=datetime('now') WHERE id='grant-person'",
	)
	expect((await list()).status).toBe(401)
})
