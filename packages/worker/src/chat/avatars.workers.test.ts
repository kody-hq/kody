import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { loadChatWorkspace, readChat, writeChat } from './service.ts'

test('website reads resolve current photos for old messages by room identity, preserving private profiles and the log', async () => {
	const migrations = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	const db = env.APP_DB
	await applyD1Migrations(db, migrations.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, migrations.TEST_AUDIT_MIGRATIONS)
	async function person(username: string) {
		const email = username + '@example.com'
		const stableUserId = testStableUserIdFromEmail(email)
		await seedAccount({ db, username, email, stableUserId })
		await db
			.prepare(
				'UPDATE users SET experiments_opt_in=1, avatar_key=? WHERE stable_user_id=?',
			)
			.bind(`user-avatars/${stableUserId}/${username}.png`, stableUserId)
			.run()
		return {
			username,
			email,
			userId: personIdFromStored(stableUserId),
			personalOrgId: ownerIdFromStored(stableUserId),
			displayName: username,
		}
	}
	const host = await person('room-host')
	const guest = await person('writer')
	const other = await person('other')
	const org = { id: host.personalOrgId, slug: host.username }
	const as = (user: typeof host, agent = false) => ({
		env,
		callerContext: createMcpCallerContext({
			baseUrl: 'https://kody.test',
			user,
			source: agent
				? { kind: 'api-token', tokenId: 'room-bot' }
				: { kind: 'session' },
			orgBinding: { org, role: user === host ? 'owner' : null },
		}),
	})
	const created = await writeChat(as(host), {
		type: 'create',
		name: 'Photos',
		kind: 'direct',
		username: guest.username,
	})
	if (!('room' in created)) throw new Error('Expected a direct conversation')
	const room_id = created.room.id
	await writeChat(as(guest, true), { type: 'send', room_id, text: 'Bot here' })
	const sent = await writeChat(as(guest), { type: 'send', room_id, text: 'Hi' })
	if (!('event' in sent)) throw new Error('Expected a message')
	const message = sent.event
	expect(message.actor).not.toHaveProperty('avatarUrl')

	await db
		.prepare(
			"UPDATE users SET profile_visibility='private' WHERE stable_user_id=?",
		)
		.bind(host.userId)
		.run()
	const { snapshot } = await loadChatWorkspace(as(host), room_id)
	expect(snapshot?.self.avatarUrl).toBe(
		'/profiles/room-host/avatar/room-host.png',
	)
	expect(snapshot?.events.at(-1)?.actor.avatarUrl).toBe(
		'/profiles/writer/avatar/writer.png',
	)
	const bot = snapshot?.participants.find((p) => p.actor.kind === 'agent')
	expect(bot?.actor.username).toBe(guest.username)
	expect(bot?.actor).not.toHaveProperty('avatarUrl')
	const website = (user: typeof host) =>
		readChat(as(user), { room_id, transcript: true })
	const peer = await website(guest)
	expect(
		peer.participants.find((p) => p.actor.id === snapshot?.self.id)?.actor
			.avatarUrl,
	).toBeNull()
	expect(JSON.stringify(peer)).not.toContain('room-host.png')

	await db.batch([
		db
			.prepare(
				"UPDATE users SET username='renamed', avatar_key=? WHERE stable_user_id=?",
			)
			.bind(`user-avatars/${guest.userId}/updated.webp`, guest.userId),
		db
			.prepare("UPDATE users SET username='writer' WHERE stable_user_id=?")
			.bind(other.userId),
	])
	const renamed = await website(host)
	const expected = '/profiles/renamed/avatar/updated.webp'
	expect(renamed.events.at(-1)?.actor).toMatchObject({
		username: 'writer',
		avatarUrl: expected,
	})
	expect(
		renamed.participants.find((p) => p.actor.id === message.actor.id)?.actor
			.avatarUrl,
	).toBe(expected)
	expect((await readChat(as(host), { room_id })).events.at(-1)).toEqual(message)

	await writeChat(as(guest), { type: 'control', room_id, action: 'leave' })
	const thread = () =>
		readChat(as(host), {
			room_id,
			transcript: true,
			thread_id: message.sequence,
		})
	expect((await thread()).threadRoot?.actor.avatarUrl).toBe(expected)
	await db
		.prepare('UPDATE users SET avatar_key=NULL WHERE stable_user_id=?')
		.bind(guest.userId)
		.run()
	expect((await thread()).threadRoot?.actor.avatarUrl).toBeNull()
})
