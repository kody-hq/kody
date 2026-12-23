import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	loadNotificationSettings,
	setNotificationCategory,
	setNotificationPreferences,
} from '#worker/notifications/preferences.ts'
import {
	saveBrowserPushSubscription,
	setBrowserPushDeviceEnabled,
} from '#worker/push/subscriptions.ts'
import { sendWebPush } from '#worker/push/web-push.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { doSqlFromSqlite } from '#worker/test-support/do-sql-from-sqlite.ts'
import { ChatOutbox } from './outbox.ts'
import {
	chatTeamSlugs,
	deliverChatAlerts,
	resolveChatMentions,
} from './mentions.ts'

vi.mock('#worker/push/web-push.ts', () => ({
	loadVapidKeys: async () => ({}),
	sendWebPush: vi.fn(async () => ({ ok: true })),
}))

const orgId = ownerIdFromStored('org')
const orgSlug = 'orbit'
const roomId = '2004f5d0-1bb9-45fc-a411-02861f8a7918'

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const queries: Array<string> = []
	const db = createD1FromSqlite(sqlite, { queries, maxBindings: 100 })
	const env = { APP_DB: db, VAPID_PRIVATE_KEY: 'mock' } as Env
	const request = deriveRequestContext({
		source: { kind: 'session' },
		user: { userId: personIdFromStored('author'), username: 'alex' },
		orgBinding: { org: { id: orgId, slug: orgSlug }, role: 'owner' },
	})
	sqlite.exec(`
		INSERT INTO orgs (id, slug, created_at, updated_at) VALUES
			('org', 'orbit', 'now', 'now'), ('elsewhere', 'other', 'now', 'now');
		INSERT INTO users (stable_user_id, username, email, password_hash) VALUES
			('author', 'alex', 'alex@example.com', 'x'),
			('guest', 'ada', 'ada@example.com', 'x'),
			('member', 'beck', 'beck@example.com', 'x'),
			('reader', 'cyra', 'cyra@example.com', 'x'),
			('admin', 'dana', 'dana@example.com', 'x');
		INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES
			('org', 'author', 'owner', 'now'), ('org', 'reader', 'member', 'now'),
			('org', 'member', 'member', 'now'), ('org', 'admin', 'admin', 'now');
		INSERT INTO teams (id, org_id, slug, name, created_at, updated_at) VALUES
			('web', 'org', 'web-dev', 'Web', 'now', 'now'),
			('old', 'org', 'old-team', 'Former', 'now', 'now'),
			('other', 'elsewhere', 'web-dev', 'Another', 'now', 'now');
		UPDATE teams SET deleted_at = 'now' WHERE id = 'old';
		INSERT INTO team_members (team_id, user_id, created_at) VALUES
			('web', 'reader', 'now'), ('other', 'admin', 'now'), ('old', 'admin', 'now');
		INSERT INTO chat_rooms (org_id, id, kind, name, created_by, created_at)
			VALUES ('org', '${roomId}', 'room', 'Internal launch', 'author', 'now'),
				('org', 'other-room', 'room', 'Other room', 'author', 'now');
		INSERT INTO chat_grants
			(id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at)
			VALUES
			('external', 'org', 'chat', '${roomId}', 'user', 'guest', 'author', 'now', 'now'),
			('team', 'org', 'chat', '${roomId}', 'team', 'web', 'author', 'now', 'now'),
			('unrelated', 'org', 'chat', 'other-room', 'user', 'member', 'author', 'now', 'now');
		INSERT INTO grant_permissions (grant_id, permission) VALUES
			('external', 'chat:subscribe'), ('team', 'chat:subscribe'),
			('external', 'chat:read'), ('team', 'chat:read'), ('unrelated', 'chat:read');
	`)
	sqlite.exec('UPDATE users SET experiments_opt_in=1')
	const mentions = { env, request, roomId }
	const alert = { env, orgId, orgSlug, roomId, sequence: 12 }
	const subscribe = (userId: string) =>
		saveBrowserPushSubscription(db, {
			userId,
			endpoint: `https://push.example.invalid/${userId}`,
			label: 'Laptop',
			p256dh: 'mock',
			auth: 'mock',
		})
	return {
		sqlite,
		db,
		env,
		queries,
		request,
		mentions,
		alert,
		subscribe,
		[Symbol.dispose]: () => sqlite.close(),
	}
}

test('plain text, addresses, links and incomplete handles do no database work', async () => {
	using data = setup()
	for (const text of [
		'What should we do?',
		'ada@cyra.com a+test@ada.org x@ada @ada.com mailto:address@ada',
		'https://orbit.test/@ada /@cyra https://example.org?q=@dana [@ada](https://example.org)',
		'@ada/part @team/web-dev/docs @cyra_legacy @@ada @ada--test @ada-',
	]) {
		expect(await resolveChatMentions({ ...data.mentions, text })).toEqual([])
	}
	expect(data.queries).toEqual([])
	expect(
		await resolveChatMentions({ ...data.mentions, text: '(@ADA), @Cyra!' }),
	).toEqual(['guest', 'reader'])
})

test('direct names, live team members and question targets need read access to this exact room', async () => {
	using data = setup()
	const { mentions, sqlite } = data
	const text = '@ada, @ADA @TEAM/web-dev. “@cyra” @beck @nobody'
	expect(
		await resolveChatMentions({ ...mentions, text, questionTo: '@DANA' }),
	).toEqual(['admin', 'guest', 'reader'])
	expect(
		await resolveChatMentions({ ...mentions, text: '', questionTo: 'ada' }),
	).toEqual(['guest'])
	expect(
		await resolveChatMentions({ ...mentions, text: '', questionTo: 'beck' }),
	).toEqual([])
	sqlite.exec(`UPDATE chat_grants SET expires_at = '2000-01-01' WHERE id = 'external';
		UPDATE chat_grants SET deleted_at = 'now' WHERE id = 'team'`)
	expect(await resolveChatMentions({ ...mentions, text })).toEqual([])
	expect(sendWebPush).not.toHaveBeenCalled()
})

test('team autocomplete and expansion respect the sender’s credential scopes and profile', async () => {
	using data = setup()
	const { env, request, mentions, sqlite } = data
	sqlite.exec(`
		INSERT INTO profiles (id, org_id, name, acting_user_id, created_by_user_id, depth, created_at, updated_at)
			VALUES ('bot', 'org', 'Bot', 'author', 'author', 1, 'now', 'now');
		INSERT INTO chat_grants (id, org_id, resource_type, resource_id, subject_type, subject_id, created_by_user_id, created_at, updated_at)
			VALUES ('restricted', 'org', 'chat', '${roomId}', 'profile', 'bot', 'author', 'now', 'now');
		INSERT INTO grant_permissions VALUES ('restricted', 'chat:read');
	`)
	const text = '@ada @team/web-dev @team/old-team'
	expect(await chatTeamSlugs(env, request)).toEqual(['web-dev'])
	expect(await resolveChatMentions({ ...mentions, text })).toEqual([
		'guest',
		'reader',
	])
	for (const credential of [
		{ ...request.credential, scopes: ['chat:read'] as const },
		{ ...request.credential, profileId: 'bot' },
	]) {
		const narrowed = { ...request, credential }
		expect(await chatTeamSlugs(env, narrowed)).toEqual([])
		expect(
			await resolveChatMentions({ ...mentions, request: narrowed, text }),
		).toEqual(['guest'])
	}
})

test('a team mention follows current seats and current org membership even for an admin or a direct grantee', async () => {
	using data = setup()
	const { sqlite, mentions } = data
	const text = '@team/web-dev'
	sqlite.exec(`INSERT INTO team_members (team_id, user_id, created_at)
		VALUES ('web', 'admin', 'now'), ('web', 'guest', 'now')`)
	expect(await resolveChatMentions({ ...mentions, text })).toEqual([
		'admin',
		'reader',
	])
	sqlite.exec(`UPDATE team_members SET deleted_at = 'now' WHERE user_id = 'admin';
		UPDATE org_memberships SET deleted_at = 'now' WHERE user_id = 'reader'`)
	expect(await resolveChatMentions({ ...mentions, text })).toEqual([])
	expect(
		await resolveChatMentions({ ...mentions, text: '@dana @ada' }),
	).toEqual(['admin', 'guest'])
})

test('a room-only collaborator can address a reader without discovering the team directory', async () => {
	using data = setup()
	const { env, mentions, request } = data
	const collaborator = deriveRequestContext({
		source: { kind: 'session' },
		user: { userId: personIdFromStored('guest'), username: 'ada' },
		orgBinding: { org: request.org, role: null },
	})
	expect(await chatTeamSlugs(env, collaborator)).toEqual([])
	expect(
		await resolveChatMentions({
			...mentions,
			text: '@dana',
			roomId: 'other-room',
		}),
	).toEqual(['admin'])
	expect(
		await resolveChatMentions({
			...mentions,
			request: collaborator,
			text: '@team/web-dev, @dana',
		}),
	).toEqual(['admin'])
	expect(
		await resolveChatMentions({
			...mentions,
			request: collaborator,
			text: '@dana',
			roomId: 'other-room',
		}),
	).toEqual([])
})

test('the live DM pair constrains both resolution and queued delivery, even with a broader grant', async () => {
	using data = setup()
	const { sqlite, mentions, alert, subscribe, db } = data
	const text = '@ada @team/web-dev @dana'
	expect(await resolveChatMentions({ ...mentions, text })).toEqual([
		'admin',
		'guest',
		'reader',
	])
	sqlite
		.prepare(
			"UPDATE chat_rooms SET kind = 'direct', direct_user_id = 'guest' WHERE id = ?",
		)
		.run(roomId)
	expect(await resolveChatMentions({ ...mentions, text })).toEqual(['guest'])
	expect(
		await resolveChatMentions({
			...mentions,
			text,
			directUserIds: ['author', 'admin'],
		}),
	).toEqual([])
	const recipientUserIds = ['admin', 'reader', 'guest', 'guest']
	for (const userId of new Set(recipientUserIds)) {
		await subscribe(userId)
		await setNotificationCategory(db, {
			userId,
			categoryId: 'chat',
			enabled: true,
		})
	}
	await deliverChatAlerts({ ...alert, recipientUserIds, reason: 'mention' })
	expect(
		vi
			.mocked(sendWebPush)
			.mock.calls.map(([call]) => call.subscription.endpoint),
	).toEqual(['https://push.example.invalid/guest'])
	sqlite.exec('UPDATE chat_rooms SET direct_user_id = NULL')
	await deliverChatAlerts({ ...alert, recipientUserIds, reason: 'invite' })
	expect(sendWebPush).toHaveBeenCalledTimes(1)
})

test('browser preferences and devices gate each reason and only generic copy reaches the lock screen', async () => {
	using data = setup()
	const { alert, db, subscribe } = data
	const userId = 'guest'
	const device = await subscribe(userId)
	const notify = (reason: 'message' | 'mention' | 'invite') =>
		deliverChatAlerts({ ...alert, reason, recipientUserIds: [userId] })
	const settings = await loadNotificationSettings(db, userId)
	expect(settings['chat_mention']).toEqual({
		email: 'na',
		app: 'on',
		browser: 'off',
		agent: 'na',
	})
	await notify('mention')
	await setNotificationPreferences(db, {
		userId,
		source: 'settings',
		changes: [{ channel: 'browser', kind: 'chat_mention', enabled: true }],
	})
	await deliverChatAlerts({
		...alert,
		env: { ...alert.env, VAPID_PRIVATE_KEY: undefined },
		reason: 'mention',
		recipientUserIds: [userId],
	})
	await notify('mention')
	await notify('message')
	await notify('invite')
	const calls = vi.mocked(sendWebPush).mock.calls
	expect(calls.map(([call]) => call.payload)).toEqual([
		{
			title: 'Kody Chat',
			body: 'There’s a new message for you.',
			tag: expect.stringMatching(/^chat_mention:.+/),
			action: 'reply',
			url: `/@orbit/-/chat?room=${roomId}&focus=message-12`,
		},
	])
	await setNotificationCategory(db, {
		userId,
		categoryId: 'chat',
		enabled: true,
	})
	await notify('invite')
	await notify('message')
	await setBrowserPushDeviceEnabled(db, {
		id: device.id,
		userId,
		enabled: false,
	})
	await notify('message')
	expect(calls.map(([call]) => call.payload)).toEqual([
		expect.objectContaining({ action: 'reply' }),
		expect.objectContaining({
			tag: expect.stringMatching(/^chat_invite:.+/),
			action: 'invite',
			body: 'You’ve been invited to a conversation.',
			url: `/@orbit/-/chat?room=${roomId}`,
		}),
		expect.objectContaining({
			tag: expect.stringMatching(/^chat_message:.+/),
			action: 'open',
			body: 'There’s a new message in a room you follow.',
			url: `/@orbit/-/chat?room=${roomId}&focus=message-12`,
		}),
	])
})

test('routine posts replace each other per discussion without bundling mentions', async () => {
	using data = setup()
	const { alert, db, subscribe } = data
	const userId = 'reader'
	await subscribe(userId)
	await setNotificationCategory(db, {
		userId,
		categoryId: 'chat',
		enabled: true,
	})
	async function send(
		sequence: number,
		threadId?: number,
		reason: 'message' | 'mention' = 'message',
	) {
		await deliverChatAlerts({
			...alert,
			recipientUserIds: [userId],
			sequence,
			threadId,
			reason,
		})
		return vi.mocked(sendWebPush).mock.calls.at(-1)![0].payload as {
			tag: string
			url: string
		}
	}
	const first = await send(2)
	const second = await send(3)
	expect(second.tag).toBe(first.tag)
	expect(second.url).toContain('focus=message-3')
	const reply = await send(4, 2)
	expect(reply.tag).not.toBe(first.tag)
	expect((await send(5, 2)).tag).toBe(reply.tag)
	expect((await send(6, 3)).tag).not.toBe(reply.tag)
	expect((await send(7, 2, 'mention')).tag).not.toBe(
		(await send(8, 2, 'mention')).tag,
	)
})

function pushLedger() {
	const ledger = new DatabaseSync(':memory:')
	ledger.exec(`
		CREATE TABLE outbox (id INTEGER PRIMARY KEY, notice TEXT);
		CREATE TABLE routed_outbox (id INTEGER PRIMARY KEY, after_id INTEGER, notice TEXT);
		CREATE TABLE questions (target INTEGER PRIMARY KEY, person TEXT);
		CREATE TABLE subscriptions (actor TEXT PRIMARY KEY,person TEXT,human INTEGER,mode TEXT,since INTEGER,seen INTEGER DEFAULT 0);
		CREATE TABLE all_messages_since (actor TEXT PRIMARY KEY,since INTEGER);
		INSERT INTO subscriptions VALUES('human-reader','reader',1,'all',0,0);
	`)
	return ledger
}

test.each(['muted', 'unmuted', 'mentions', 'refollowed', 'seen'] as const)(
	'queued browser pushes honor a later change to %s without dropping automation events',
	async (mode) => {
		using data = setup()
		using ledger = pushLedger()
		const { db, env, subscribe, alert } = data
		await subscribe('reader')
		await setNotificationCategory(db, {
			userId: 'reader',
			categoryId: 'chat',
			enabled: true,
		})
		const enqueue = vi.fn(async () => {})
		enqueue.mockRejectedValueOnce(new Error('Queue unavailable'))
		Object.assign(env, { PACKAGE_EVENTS_DISPATCH_QUEUE: { send: enqueue } })
		const outbox = new ChatOutbox(doSqlFromSqlite(ledger) as SqlStorage)
		const { sequence } = alert
		const coordinates = { orgId, roomId, sequence }
		const notice = (channel: string, payload: Record<string, unknown>) =>
			ledger
				.prepare('INSERT INTO outbox(notice) VALUES(?)')
				.run(JSON.stringify({ channel, data: { ...coordinates, ...payload } }))
		notice('automation', {
			actorId: 'author',
			type: 'message',
			emittedAt: new Date().toISOString(),
		})
		const targeted = mode === 'muted' || mode === 'unmuted' || mode === 'seen'
		notice('browser', {
			orgSlug,
			recipientUserIds: ['reader'],
			reason: targeted ? 'mention' : 'message',
			question: targeted ? { userId: 'reader', approval: true } : undefined,
		})
		await expect(outbox.flush(env)).rejects.toThrow('Queue unavailable')
		ledger
			.prepare('UPDATE subscriptions SET mode=?,since=?')
			.run(
				mode === 'refollowed' ? 'all' : mode === 'muted' ? 'muted' : 'mentions',
				mode === 'unmuted' ? sequence : 0,
			)
		if (mode === 'seen')
			ledger.prepare('UPDATE subscriptions SET seen=?').run(sequence)
		if (mode === 'refollowed')
			ledger
				.prepare("INSERT INTO all_messages_since VALUES ('human-reader',?)")
				.run(sequence)
		await outbox.flush(env)
		expect(enqueue).toHaveBeenCalledTimes(2)
		expect(sendWebPush).not.toHaveBeenCalled()
		expect(outbox.pending()).toBe(false)
	},
)

test('a threaded approval offers review only to its recorded recipient and keeps private content out of push', async () => {
	using data = setup()
	const { sqlite, db, env, subscribe } = data
	const recipient = 'a'.repeat(64)
	sqlite
		.prepare(
			`INSERT INTO users (stable_user_id, username, email, password_hash, experiments_opt_in)
			 VALUES (?, 'renamed', 'renamed@example.com', 'x', 1)`,
		)
		.run(recipient)
	sqlite
		.prepare(
			"INSERT INTO org_memberships (org_id,user_id,role,created_at) VALUES ('org',?,'admin','now')",
		)
		.run(recipient)
	for (const userId of [recipient, 'guest', 'reader']) {
		await subscribe(userId)
		await setNotificationCategory(db, {
			userId,
			categoryId: 'chat',
			enabled: true,
		})
	}
	using ledger = pushLedger()
	ledger.prepare('INSERT INTO questions VALUES (12, ?)').run(recipient)
	const outbox = new ChatOutbox(doSqlFromSqlite(ledger) as SqlStorage)
	const actor = {
		id: 'host',
		kind: 'human' as const,
		name: 'Alex',
		username: 'alex',
		profile: null,
		source: 'website',
	}
	const targeted = [recipient, 'guest']
	outbox.post(
		{
			orgId,
			userId: personIdFromStored('author'),
			actor,
			room: {
				id: roomId,
				orgSlug,
				kind: 'room',
				name: 'Internal launch',
				createdAt: 'now',
				href: '/chat',
				canWrite: true,
				actions: ['read', 'write', 'request_approval', 'mention'],
				canManage: true,
			},
		},
		{
			actor,
			type: 'message',
			trust: 'untrusted',
			at: new Date().toISOString(),
			sequence: 12,
			threadId: 4,
			text: 'Ready to ship, @ada?',
			question: { to: 'ada', approval: true, choices: ['Publish', 'Delay'] },
			answer: null,
			attachments: [],
			clientId: null,
			reactions: [],
			replyTo: null,
		},
		targeted,
		{ targeted, all: ['reader'] },
	)
	const enqueue = vi.fn(async () => {})
	Object.assign(env, { PACKAGE_EVENTS_DISPATCH_QUEUE: { send: enqueue } })
	const now = Date.now()
	await outbox.flush(env, now)
	expect(enqueue).toHaveBeenCalled()
	expect(sendWebPush).not.toHaveBeenCalled()
	const due = outbox.nextDelivery(now)!
	expect(due).toBeGreaterThan(now)
	await outbox.flush(env, due + 100)
	expect(outbox.nextDelivery(due + 100)).toBeNull()
	const calls = vi.mocked(sendWebPush).mock.calls
	const payload = (person: string) =>
		calls.find(
			([call]) =>
				call.subscription.endpoint === `https://push.example.invalid/${person}`,
		)?.[0].payload
	const url = `/@orbit/-/chat?room=${roomId}&focus=thread-4-message-12`
	expect(calls).toHaveLength(3)
	expect(payload(recipient)).toEqual({
		title: 'Kody Chat',
		body: 'An approval request is ready for your review.',
		action: 'review',
		tag: expect.stringMatching(/^chat_mention:[a-f0-9]+$/),
		url: `${url}&authuser=${recipient}`,
	})
	expect(payload('guest')).toMatchObject({ action: 'reply', url })
	expect(payload('reader')).toMatchObject({ action: 'open', url })
})

test('a retry replaces only the same alert, even when several approvals open the same thread', async () => {
	using data = setup()
	const { alert, db, subscribe } = data
	for (const userId of ['admin', 'author']) {
		await subscribe(userId)
		await setNotificationPreferences(db, {
			userId,
			source: 'settings',
			changes: [{ channel: 'browser', kind: 'chat_mention', enabled: true }],
		})
	}
	const send = (
		sequence: number,
		userId = 'admin',
		room = roomId,
		approval = true,
	) =>
		deliverChatAlerts({
			...alert,
			sequence,
			threadId: 4,
			roomId: room,
			reason: 'mention',
			recipientUserIds: [userId],
			question: { userId, approval },
		})
	await send(12)
	await send(12)
	await send(13)
	await send(12, 'admin', 'other-room')
	await send(12, 'author')
	await send(14, 'admin', roomId, false)
	const payloads = vi
		.mocked(sendWebPush)
		.mock.calls.map(([call]) => call.payload as { tag: string })
	expect(payloads).toHaveLength(6)
	expect(payloads[0]).toEqual(payloads[1])
	expect(new Set(payloads.map(({ tag }) => tag)).size).toBe(5)
	expect(payloads[2]).toMatchObject({
		action: 'review',
		url: `/@orbit/-/chat?room=${roomId}&focus=thread-4-message-13`,
	})
	expect(payloads.at(-1)).toMatchObject({
		action: 'answer',
		body: 'There’s a question for you to answer.',
		url: `/@orbit/-/chat?room=${roomId}&focus=thread-4-message-14`,
	})
})

test('a guest losing subscribe can still be mentioned on demand without a queued browser wake', async () => {
	using data = setup()
	const { sqlite, db, subscribe, mentions, alert } = data
	await subscribe('guest')
	await setNotificationCategory(db, {
		userId: 'guest',
		categoryId: 'chat',
		enabled: true,
	})
	const send = () =>
		deliverChatAlerts({
			...alert,
			recipientUserIds: ['guest'],
			reason: 'mention',
		})
	await send()
	expect(sendWebPush).toHaveBeenCalledTimes(1)
	sqlite.exec(
		"DELETE FROM grant_permissions WHERE grant_id = 'external' AND permission='chat:subscribe'",
	)
	expect(await resolveChatMentions({ ...mentions, text: '@ada' })).toEqual([
		'guest',
	])
	await send()
	expect(sendWebPush).toHaveBeenCalledTimes(1)
})

test('delivery rechecks queued people, grants, the organization and the room', async () => {
	using data = setup()
	const { sqlite, db, subscribe, mentions, alert } = data
	const resolve = () =>
		resolveChatMentions({ ...mentions, text: '@ada @dana @cyra @alex' })
	const recipientUserIds = await resolve()
	expect(recipientUserIds).toEqual(['admin', 'author', 'guest', 'reader'])
	for (const userId of recipientUserIds) {
		await subscribe(userId)
		await setNotificationCategory(db, {
			userId,
			categoryId: 'chat',
			enabled: true,
		})
	}
	const notify = () =>
		deliverChatAlerts({ ...alert, recipientUserIds, reason: 'mention' })
	await notify()
	expect(sendWebPush).toHaveBeenCalledTimes(4)
	sqlite.exec('UPDATE users SET experiments_opt_in=0')
	await notify()
	expect(sendWebPush).toHaveBeenCalledTimes(4)
	expect(await resolve()).toEqual([])
	sqlite.exec('UPDATE users SET experiments_opt_in=1')
	sqlite.exec(`
		UPDATE users SET suspended_at = 'now' WHERE stable_user_id = 'admin';
		UPDATE users SET deleting_at = 'now' WHERE stable_user_id = 'reader';
		UPDATE users SET deleted_at = 'now' WHERE stable_user_id = 'author';
		UPDATE chat_grants SET deleted_at = 'now' WHERE id = 'external';`)
	await notify()
	expect(await resolve()).toEqual([])
	sqlite.exec(
		"UPDATE users SET suspended_at = NULL, deleting_at = NULL, deleted_at = NULL; UPDATE orgs SET suspended_at = 'now'",
	)
	await notify()
	expect(await resolve()).toEqual([])
	sqlite.exec(
		"UPDATE orgs SET suspended_at = NULL; UPDATE chat_rooms SET deleted_at = 'now'",
	)
	await notify()
	expect(await resolve()).toEqual([])
	expect(sendWebPush).toHaveBeenCalledTimes(4)
})

test('large teams and directories stay bounded and retain directly addressed people', async () => {
	using data = setup()
	const { sqlite, mentions, env, request } = data
	for (let i = 0; i < 110; i++) {
		const id = `person-${i}`
		sqlite
			.prepare(
				"INSERT INTO users (stable_user_id, username, email, password_hash, experiments_opt_in) VALUES (?, ?, ?, 'x', 1)",
			)
			.run(id, id, `${id}@example.com`)
		sqlite
			.prepare(
				"INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES ('org', ?, 'admin', 'now')",
			)
			.run(id)
		sqlite
			.prepare(
				"INSERT INTO team_members (team_id, user_id, created_at) VALUES ('web', ?, 'now')",
			)
			.run(id)
		sqlite
			.prepare(
				"INSERT INTO teams (id, org_id, slug, name, created_at, updated_at) VALUES (?, 'org', ?, ?, 'now', 'now')",
			)
			.run(id, id, id)
	}
	const slugs = await chatTeamSlugs(env, request)
	expect(slugs).toHaveLength(100)
	expect(slugs).toEqual([...slugs].sort())
	const people = await resolveChatMentions({
		...mentions,
		text: '@team/web-dev @ada',
		questionTo: 'cyra',
	})
	expect(people).toHaveLength(100)
	expect(people).toContain('reader')
	expect(people).toContain('guest')
})
