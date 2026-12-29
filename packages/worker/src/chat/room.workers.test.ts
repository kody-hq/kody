import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	applyD1Migrations,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import { changeChatSettings, readChatPermissions } from './settings.ts'
import {
	chatSettingsChange,
	type ChatSettingsChange,
} from '#universal/chat-sections.ts'
import { readMessagePreview } from './message-preview.ts'
import { createMcpCallerContext, toMcpCallerContextWire } from '#mcp/context.ts'
import {
	createAuthCookie,
	createAuthSessionId,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import {
	endBrowserAccountActivation,
	revokeAuthSessions,
} from '#app/auth-session-revocation.ts'
import { accessRevokeCapability } from '#mcp/capabilities/access/access-grants.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { chatTranscriptType } from '#universal/chat-protocol.ts'
import {
	type ChatAction,
	type ChatEvent,
	type ChatReadInput,
	chatMediaSchema,
	chatStreamInput,
} from '#universal/kody-chat.ts'
import { mintApiToken, revokeApiToken } from '#worker/api-tokens/service.ts'
import {
	runWithCurrentSecretAuthority,
	runWithSecretAuthorityScope,
} from '#worker/secrets/secret-authority.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import type { ChatRoomPermission } from '@kody-internal/shared/org-permissions.ts'
import { bumpAccessEpochStatement } from '#worker/authorization/access-compile.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { canReceiveChat, chatAccess, chatActor } from './access.ts'
import { chatBrowserSession } from './browser-session.ts'
import { ChatOutbox, chatTopics } from './outbox.ts'
import { loadChatInbox } from './person-inbox.ts'
import { chatRoomRpc } from './room-client.ts'
import {
	downloadChat,
	listChat,
	loadChatWorkspace,
	readChat,
	readChatStream,
	writeChat,
} from './service.ts'

async function person(prefix: string) {
	const username = prefix + '-' + crypto.randomUUID().slice(0, 8)
	const email = username + '@example.com'
	const stableUserId = testStableUserIdFromEmail(email)
	await seedAccount({
		db: env.APP_DB,
		email,
		username,
		stableUserId,
		plan: 'free',
	})
	await env.APP_DB.prepare(
		'UPDATE users SET experiments_opt_in=1 WHERE stable_user_id=?',
	)
		.bind(stableUserId)
		.run()
	return {
		username,
		email,
		userId: personIdFromStored(stableUserId),
		personalOrgId: ownerIdFromStored(stableUserId),
		displayName: username,
	}
}

type Actor = 'host' | 'partner' | 'bot' | 'visitor'
type WithoutRoom<T> = T extends { room_id: string } ? Omit<T, 'room_id'> : never
type Command = WithoutRoom<ChatAction>

async function setup(direct = false, workspace = false) {
	const migrations = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, migrations.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, migrations.TEST_AUDIT_MIGRATIONS)
	const host = await person('host')
	const partner = await person('partner')
	const visitor = await person('visitor')
	const org = workspace
		? {
				id: ownerIdFromStored(crypto.randomUUID()),
				slug: 'test-' + host.username,
			}
		: { id: host.personalOrgId, slug: host.username }
	if (workspace) {
		const now = new Date().toISOString()
		await env.APP_DB.batch([
			env.APP_DB.prepare(
				"INSERT INTO orgs(id,slug,plan,created_at,updated_at) VALUES (?,?,'free',?,?)",
			).bind(org.id, org.slug, now, now),
			env.APP_DB.prepare(
				"INSERT INTO org_memberships(org_id,user_id,role,created_at) VALUES (?,?,'owner',?),(?,?,'member',?)",
			).bind(org.id, host.userId, now, org.id, partner.userId, now),
		])
	}
	function as(
		actor: Actor,
		scopes?: Array<ChatRoomPermission>,
	): CapabilityContext {
		const user =
			actor === 'partner' ? partner : actor === 'visitor' ? visitor : host
		return {
			env,
			callerContext: createMcpCallerContext({
				baseUrl: 'https://kody.test',
				user,
				scopes,
				source:
					actor === 'bot'
						? { kind: 'api-token', tokenId: 'test-chat-agent' }
						: { kind: 'session' },
				orgBinding: {
					org,
					role:
						user === host
							? 'owner'
							: workspace && user === partner
								? 'member'
								: null,
				},
			}),
		}
	}
	const botWith = (...scopes: Array<ChatRoomPermission>) =>
		as('bot', ['chat:read', ...scopes])
	const result = await writeChat(as('host'), {
		type: 'create',
		name: 'Lighthouse',
		...(direct ? { kind: 'direct', username: partner.username } : {}),
	})
	if (!('room' in result)) throw Error('Expected a new room')
	const room_id = result.room.id
	const room = chatRoomRpc(env, org.id, room_id)
	const read = (actor: Actor, params: Omit<ChatReadInput, 'room_id'> = {}) =>
		readChat(as(actor), { room_id, ...params })
	const command = (actor: Actor, action: Command) =>
		writeChat(as(actor), { room_id, ...action })
	async function event(actor: Actor, action: Command): Promise<ChatEvent> {
		const response = await command(actor, action)
		if (!('event' in response)) throw Error('Expected a room event')
		return response.event
	}
	const invite = () =>
		command('host', { type: 'invite', username: partner.username })
	return {
		host,
		partner,
		visitor,
		org,
		as,
		botWith,
		room,
		room_id,
		read,
		command,
		event,
		invite,
	}
}

test('opting out closes an existing session and blocks reads, writes and creation without deleting the room', async () => {
	const { host, as, room_id, org } = await setup()
	const ctx = as('host')
	const session = {
		sessionId: crypto.randomUUID(),
		request: requireMcpRequest(ctx.callerContext),
		issuedAt: Date.now(),
		expiresAt: Date.now() + 60_000,
	}
	const toggle = (enabled: number) =>
		env.APP_DB.prepare(
			'UPDATE users SET experiments_opt_in=? WHERE stable_user_id=?',
		)
			.bind(enabled, host.userId)
			.run()
	const count = () =>
		env.APP_DB.prepare(
			'SELECT count(*) AS n FROM chat_rooms WHERE org_id=? AND deleted_at IS NULL',
		)
			.bind(org.id)
			.first('n')
	const before = await readChat(ctx, { room_id })
	expect(await canReceiveChat(env, session, room_id)).toBe(true)
	await toggle(0)
	expect(await canReceiveChat(env, session, room_id)).toBe(false)
	expect(await loadChatWorkspace(ctx, room_id)).toEqual({
		enabled: false,
		rooms: [],
		canCreate: false,
		canDirect: false,
		snapshot: null,
	})
	const off = /experiment.*off/i
	await expect(listChat(ctx)).rejects.toThrow(off)
	await expect(readChat(ctx, { room_id })).rejects.toThrow(off)
	await expect(
		writeChat(ctx, { type: 'create', name: 'No side effects' }),
	).rejects.toThrow(off)
	await expect(
		writeChat(ctx, { type: 'send', room_id, text: 'Skip' }),
	).rejects.toThrow(off)
	expect(await count()).toBe(1)
	await toggle(1)
	expect((await readChat(ctx, { room_id })).cursor).toBe(before.cursor)
})

test('an invitation grants one shared room, without a join, a trusted sender or access to other rooms', async () => {
	const { partner, visitor, as, read, command, event, invite, room_id } =
		await setup()
	await expect(read('partner')).rejects.toThrow(/chat:read|access/i)
	await invite()
	expect((await loadChatWorkspace(as('partner'), room_id)).canCreate).toBe(
		false,
	)
	expect((await loadChatWorkspace(as('host'), room_id)).canCreate).toBe(true)
	await expect(loadChatWorkspace(as('visitor'), room_id)).rejects.toThrow(
		/unavailable/i,
	)
	const snapshot = await read('partner', {
		notifications_only: true,
		presence: true,
	})
	expect(snapshot).toMatchObject({
		room: { id: room_id, canWrite: true, canManage: false },
		participants: [{ actor: { kind: 'human' } }],
		trustedActorIds: [],
		notificationMode: 'mentions',
		unreadCount: 1,
		events: [{ type: 'control', action: 'invite', username: partner.username }],
	})
	await expect(
		command('partner', { type: 'invite', username: visitor.username }),
	).rejects.toThrow(/chat:manage_access|access/i)
	await writeChat(as('host'), { type: 'create', name: 'Private' })
	expect((await listChat(as('partner'), true)).rooms.map((r) => r.id)).toEqual([
		room_id,
	])
	expect((await listChat(as('visitor'))).rooms).toEqual([])
	const first = await event('bot', {
		type: 'send',
		text: 'Here is the first pass.',
	})
	expect(first).toMatchObject({
		type: 'message',
		actor: { kind: 'agent', source: 'api-token' },
		trust: 'untrusted',
	})
	expect(first.actor.id).not.toBe(snapshot.self.id)
	await expect(
		command('bot', {
			type: 'control',
			action: 'trust',
			participant_id: snapshot.self.id,
		}),
	).rejects.toThrow(/trust preference/i)
	await command('partner', {
		type: 'control',
		action: 'trust',
		participant_id: first.actor.id,
	})
	expect((await read('host')).trustedActorIds).toEqual([])
	expect((await read('partner')).trustedActorIds).toEqual([first.actor.id])
	await expect(read('visitor')).rejects.toThrow(/chat:read|access/i)
})

test('stop and an in-flight grant are ordered, and a stopped manager cannot invite', async () => {
	const { as, room_id, room, partner, visitor, command, read } = await setup()
	await command('bot', { type: 'join' })
	const manager = await chatAccess(as('bot'), room_id)
	const owner = await chatAccess(as('host'), room_id)
	const started = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	const pending = room.command(
		manager,
		{ type: 'invite', room_id, username: partner.username },
		async () => {
			started.resolve()
			await release.promise
			return { invitee: partner.userId }
		},
	)
	await started.promise
	const stop = room.command(owner, {
		type: 'control',
		action: 'stop',
		room_id,
		participant_id: manager.actor.id,
	})
	// A read can complete while the grant is pending, but a stop cannot
	// commit between that grant and the corresponding room event.
	try {
		const snapshot = await room.read(owner, { room_id })
		expect(
			snapshot.participants.find((p) => p.actor.id === manager.actor.id)
				?.stopped,
		).toBe(false)
	} finally {
		release.resolve()
	}
	await Promise.all([pending, stop])
	const events = (await read('host')).events
	expect(events.slice(-2)).toMatchObject([
		{ action: 'invite' },
		{ action: 'stop' },
	])
	await expect(
		command('bot', { type: 'invite', username: visitor.username }),
	).rejects.toThrow(/stopped/i)
	await expect(read('visitor')).rejects.toThrow(/chat:read|access/i)
	await command('host', {
		type: 'control',
		action: 'allow',
		participant_id: manager.actor.id,
	})
	await command('host', { type: 'invite', username: visitor.username })
	expect((await read('visitor')).room.canWrite).toBe(true)
})

test('package senders have separate trust, stop and subscription identities on a shared profile', async () => {
	const { as, room_id } = await setup()
	const request = requireMcpRequest(as('bot').callerContext)
	const access = await computeEffectivePermissions({ env, request })
	const sender = (packageId?: string, token = 'one', profileId = 'artist') =>
		chatActor(
			{
				...request,
				credential: { ...request.credential, id: token, profileId },
			},
			access,
			room_id,
			packageId,
		)
	const a = await sender('audio')
	const b = await sender('inbox')
	const solo = await sender()
	const other = await sender('audio', 'one', 'engineer')
	expect(a).toMatchObject({ kind: 'agent', source: 'package' })
	expect(new Set([a.id, b.id, solo.id, other.id]).size).toBe(4)
	expect((await sender('audio', 'rotated')).id).toBe(a.id)
	expect((await sender(undefined, 'rotated')).id).toBe(solo.id)
})

test('activity is explicit, scoped to a thread and cleared by posting without moving the cursor', async () => {
	const { as, host, command, event, read, room_id } = await setup()
	const { sequence } = await event('host', {
		type: 'send',
		text: 'Is this approved?',
	})
	const bot = (await chatAccess(as('bot'), room_id)).actor
	const status = async () =>
		(await read('host')).participants.find((p) => p.actor.id === bot.id)
			?.activity
	const signal = { type: 'activity', state: 'acknowledged', sequence } as const
	await expect(command('bot', signal)).rejects.toThrow(/Join/)
	await command('bot', { type: 'join' })
	const before = await read('bot', { presence: true })
	expect(await status()).toBeUndefined()
	await expect(
		command('bot', { type: 'activity', state: 'typing' }),
	).rejects.toThrow(/Typing/)
	await expect(command('host', signal)).rejects.toThrow(/Typing/)
	await expect(
		command('bot', { type: 'activity', state: 'acknowledged' }),
	).rejects.toThrow(/sequence/)
	await expect(command('bot', { ...signal, sequence: 1 })).rejects.toThrow(
		/message/,
	)
	const now = Date.now()
	await command('bot', signal)
	const acknowledged = await status()
	expect(acknowledged).toMatchObject({ state: 'acknowledged', sequence })
	expect(Date.parse(acknowledged!.expiresAt)).toBeGreaterThanOrEqual(
		now + 30_000,
	)
	await command('bot', { ...signal, state: 'responding', thread_id: sequence })
	await command('bot', { type: 'activity', state: 'idle' })
	expect(await status()).toMatchObject({
		state: 'responding',
		threadId: sequence,
		sequence,
	})
	expect((await read('host')).cursor).toBe(before.cursor)
	const client_id = crypto.randomUUID()
	const send = {
		type: 'send',
		text: 'Yes.',
		thread_id: sequence,
		client_id,
	} as const
	const reply = await event('bot', send)
	expect(await status()).toBeUndefined()
	await expect(
		command('bot', { ...signal, sequence: reply.sequence }),
	).rejects.toThrow(/thread/)
	await command('bot', {
		...signal,
		sequence: reply.sequence,
		thread_id: sequence,
	})
	await event('bot', send)
	expect((await status())?.sequence).toBe(reply.sequence)
	await command('bot', { type: 'activity', state: 'idle', thread_id: sequence })
	expect(await status()).toBeUndefined()
	await command('bot', signal)
	const stub = env.CHAT_ROOM.get(
		env.CHAT_ROOM.idFromName(`${host.personalOrgId}:chat:${room_id}:v1`),
	)
	await runInDurableObject(stub, async (_, { storage }) => {
		storage.sql.exec('UPDATE activity SET expires=0')
	})
	expect(await status()).toBeUndefined()
	await command('bot', signal)
	await command('host', { type: 'activity', state: 'typing' })
	await command('host', { type: 'control', action: 'pause' })
	expect((await read('host')).participants.every((p) => !p.activity)).toBe(true)
	await expect(command('bot', signal)).rejects.toThrow(/paused/)
	await command('host', { type: 'control', action: 'resume' })
	await command('bot', signal)
	await command('host', {
		type: 'control',
		action: 'stop',
		participant_id: bot.id,
	})
	expect(await status()).toBeUndefined()
	await expect(command('bot', signal)).rejects.toThrow(/stopped/)
})

test('room stop blocks subscription delivery until release, with no backlog on allow', async () => {
	const { room, as, command, event, read, room_id } = await setup()
	const viewer = await chatAccess(as('bot'), room_id)
	const subject = viewer.actor.id
	const ids = [subject, 'separate-subscription']
	const recipients = (sequence: number) =>
		room.noticeRecipients(ids, sequence, false)
	await command('bot', { type: 'join' })
	expect(await recipients(1)).toEqual(ids)
	await command('host', {
		type: 'control',
		action: 'stop',
		participant_id: subject,
	})
	const during = await event('host', {
		type: 'send',
		text: 'An update while the reader is stopped.',
	})
	expect(await recipients(during.sequence)).toEqual(['separate-subscription'])
	const presence = Date.now() - 1
	expect(await room.noticeRecipients(ids, presence, true)).toEqual([
		'separate-subscription',
	])
	const allowed = await event('host', {
		type: 'control',
		action: 'allow',
		participant_id: subject,
	})
	expect(await recipients(during.sequence)).toEqual(['separate-subscription'])
	expect(await room.noticeRecipients(ids, presence, true)).toEqual([
		'separate-subscription',
	])
	expect(await recipients(allowed.sequence)).toEqual(ids)
	expect(await room.noticeRecipients(ids, Date.now() + 1, true)).toEqual(ids)
	await command('bot', { type: 'join' })
	expect(
		(await read('bot')).events.some((e) => e.sequence === during.sequence),
	).toBe(true)
	await command('host', { type: 'delete' })
	expect(await recipients(allowed.sequence)).toEqual([])
})

test('a host-bound publisher has its own identity, while a local package claim confers none', async () => {
	const { as, room_id } = await setup()
	const caller = as('bot')
	const agent = await chatAccess(caller, room_id)
	const from = (ctx: CapabilityContext, name: string) =>
		runWithSecretAuthorityScope(new Set(['publisher']), () =>
			runWithCurrentSecretAuthority(name, () => chatAccess(ctx, room_id)),
		)
	const publisher = await from(caller, 'publisher')
	expect(publisher.packageId).toBe('publisher')
	expect(publisher.actor.source).toBe('package')
	expect(publisher.actor.id).not.toBe(agent.actor.id)
	expect((await from(caller, 'unrelated')).actor).toEqual(agent.actor)
	expect(
		(
			await from(
				{
					...caller,
					localExecuteHop: true,
					localPackageStamp: { kind: 'claimed', packageId: 'publisher' },
				},
				'publisher',
			)
		).actor,
	).toEqual(agent.actor)
	const run = await from(
		{
			...caller,
			callerContext: {
				...caller.callerContext,
				resourceEventDepth: 1,
				storageContext: {
					sessionId: null,
					appId: null,
					storageId: null,
					packageId: 'subscriber',
				},
			},
		},
		'publisher',
	)
	expect(run.packageId).toBe('subscriber')
	expect(run.resourceEventDepth).toBe(1)
	expect(run.actor.id).not.toBe(publisher.actor.id)
})

test('MCP history fits whole UTF-8 events and resumes in both directions, including large thread roots', async () => {
	const { as, room_id, command, event, read } = await setup()
	const ctx: CapabilityContext = {
		...as('host'),
		openApiPrincipal: { kind: 'mcp' },
	}
	const page = async (options: Omit<ChatReadInput, 'room_id'>) => {
		const result = await readChat(ctx, { room_id, ...options })
		expect(
			new TextEncoder().encode(JSON.stringify(result)).length,
		).toBeLessThanOrEqual(102_400)
		return result
	}
	await command('bot', { type: 'join' })
	const text = '海'.repeat(16_000)
	const root = await event('host', { type: 'send', text })
	const next = await event('bot', { type: 'send', text })
	const last = await event('host', { type: 'send', text })
	const full = await read('host', { after: root.sequence - 1 })
	expect(full.events).toHaveLength(3)
	const first = await page({ after: root.sequence - 1 })
	expect(first.events).toEqual([root, next])
	expect(first.hasMore).toBe(true)
	expect(first.cursor).toBe(next.sequence)
	expect((await page({ after: first.cursor })).events).toEqual([last])
	const recent = await page({})
	expect(recent.events).toEqual([next, last])
	expect(recent.cursor).toBe(last.sequence)
	expect(recent.hasMore).toBe(true)
	expect(
		(await page({ before: recent.events[0]!.sequence })).events.at(-1),
	).toEqual(root)
	const reply = await event('bot', {
		type: 'send',
		thread_id: root.sequence,
		text: '\u0001'.repeat(12_000) + 'end',
	})
	const filtered = await page({
		after: root.sequence,
		thread_id: root.sequence,
	})
	expect(filtered.events).toEqual([reply])
	expect(filtered.cursor).toBe(reply.sequence)
	expect(filtered).toMatchObject({
		omitted: expect.arrayContaining(['threadRoot']),
	})
	expect(
		(await read('host', { thread_id: root.sequence })).threadRoot?.sequence,
	).toBe(root.sequence)
})

test('read, proactive delivery, seen state and human approvals are independent per identity', async () => {
	const { host, read, command, event, invite, room_id } = await setup()
	await invite()
	await command('bot', { type: 'subscribe', mode: 'all' })
	const note = await event('partner', { type: 'send', text: 'New draft' })
	expect((await read('host')).unreadCount).toBe(0)
	expect((await read('bot', { notifications_only: true })).events).toEqual([
		note,
	])
	expect((await read('bot')).unreadCount).toBe(1)
	const question = await event('partner', {
		type: 'send',
		text: 'Publish the draft?',
		question: {
			to: '@' + host.username,
			choices: ['Yes', 'No'],
			approval: true,
		},
	})
	expect((await read('host', { notifications_only: true })).events).toEqual([
		{ ...question, addressedToMe: true },
	])
	const answer = {
		type: 'answer',
		sequence: question.sequence,
		choice: 'Yes',
	} as const
	await expect(event('bot', answer)).rejects.toThrow(
		/only the addressed person/i,
	)
	await expect(event('partner', answer)).rejects.toThrow(/recipient/i)
	const response = await event('host', answer)
	expect(await event('host', answer)).toEqual(response)
	await expect(event('host', { ...answer, choice: 'No' })).rejects.toThrow(
		/already/i,
	)
	expect(
		(await read('partner', { after: question.sequence - 1 })).events[0],
	).toMatchObject({ answer: { choice: 'Yes', actor: { kind: 'human' } } })
	await command('host', { type: 'seen', sequence: response.sequence })
	await command('host', { type: 'seen', sequence: 1 })
	expect((await read('host')).unreadCount).toBe(0)
	expect((await read('bot')).unreadCount).toBe(2)
	await command('bot', { type: 'subscribe', mode: 'muted' })
	const mention = await event('partner', {
		type: 'send',
		text: 'Thanks @' + host.username,
	})
	expect(
		await read('bot', { after: note.sequence, notifications_only: true }),
	).toMatchObject({
		events: [],
		cursor: mention.sequence,
		unreadCount: 0,
		room: { id: room_id },
	})
	expect((await read('bot', { after: response.sequence })).events).toEqual([
		mention,
	])
	expect((await read('host')).unreadCount).toBe(1)
})

test.each(['mentions', 'all'] as const)(
	'choosing %s keeps targeted alerts and changes other traffic prospectively',
	async (mode) => {
		const { invite, event, host, command, read } = await setup()
		await invite()
		const subscribe = (mode: 'mentions' | 'all' | 'muted') =>
			command('host', { type: 'subscribe', mode })
		const alerts = async () =>
			(await read('host', { notifications_only: true, after: 0 })).events.map(
				(e) => e.sequence,
			)
		const note = () => event('partner', { type: 'send', text: 'Status update' })
		const ask = () =>
			event('partner', {
				type: 'send',
				text: 'Proceed?',
				question: { to: host.username, approval: true, choices: ['Yes', 'No'] },
			})
		await note()
		const approval = await ask()
		expect(await alerts()).toEqual([approval.sequence])
		const result = await subscribe(mode)
		expect(await alerts()).toEqual([approval.sequence])
		expect(result).toMatchObject({
			notificationMode: mode,
			unreadCount: 1,
			cursor: approval.sequence,
		})
		await subscribe('all')
		const update = await note()
		await subscribe('all')
		expect(await alerts()).toEqual([approval.sequence, update.sequence])
		await subscribe('mentions')
		expect(await alerts()).toEqual([approval.sequence])
		await subscribe('muted')
		await ask()
		expect(await alerts()).toEqual([])
		await subscribe('all')
		expect(await alerts()).toEqual([])
		const next = await ask()
		expect(await alerts()).toEqual([next.sequence])
		expect((await read('host')).unreadCount).toBe(1)
	},
)

test('concurrent retries get one durable receipt, pages preserve order, and reactions hydrate older messages', async () => {
	const { event, read } = await setup()
	const action = {
		type: 'send',
		text: 'Art is ready',
		client_id: crypto.randomUUID(),
	} as const
	const [first, retry] = await Promise.all([
		event('host', action),
		event('host', action),
	])
	expect(first).toEqual(retry)
	await expect(event('host', { ...action, text: 'Different' })).rejects.toThrow(
		/client_id/,
	)
	const reply = await event('bot', { ...action, reply_to: first.sequence })
	expect(reply.sequence).toBeGreaterThan(first.sequence)
	const reaction = {
		type: 'react',
		sequence: first.sequence,
		emoji: '👩🏽‍💻',
		active: true,
	} as const
	const receipt = await event('bot', reaction)
	expect(await event('bot', reaction)).toEqual(receipt)
	await expect(event('bot', { ...reaction, emoji: '😃😃' })).rejects.toThrow(
		/single emoji/,
	)
	const page = await read('host', { before: first.sequence + 1, limit: 1 })
	expect(page).toMatchObject({
		cursor: first.sequence,
		hasMore: true,
		events: [
			{
				sequence: first.sequence,
				reactions: [{ emoji: reaction.emoji, by: [reply.actor.id] }],
			},
		],
	})
	const next = await read('host', { after: page.cursor, limit: 2 })
	expect(next.events.map((e) => e.sequence)).toEqual([
		first.sequence + 1,
		reply.sequence,
	])
	expect(next.hasMore).toBe(true)
	expect((await read('host', { after: next.cursor })).events).toEqual([receipt])
	await event('bot', { ...reaction, active: false })
	expect(
		(await read('host', { before: first.sequence + 1, limit: 1 })).events[0],
	).toMatchObject({ reactions: [] })
	await expect(read('host', { after: 99999 })).rejects.toThrow(/cursor/i)
})

test('revoking a holder releases only their pause, without overriding the remaining participant', async () => {
	const { as, room_id, org, invite, command, event, read, partner } =
		await setup()
	await invite()
	const pause = { type: 'control', action: 'pause' } as const
	await command('partner', pause)
	await env.APP_DB.prepare(
		'UPDATE users SET experiments_opt_in=0 WHERE stable_user_id=?',
	)
		.bind(partner.userId)
		.run()
	expect((await read('host')).paused).toBe(true)
	await command('host', pause)
	const grant = await env.APP_DB.prepare(
		'SELECT id FROM chat_grants WHERE org_id=? AND resource_id=? AND subject_id=? AND deleted_at IS NULL',
	)
		.bind(org.id, room_id, partner.userId)
		.first<{ id: string }>()
	await accessRevokeCapability.handler({ grant_id: grant!.id }, as('host'))
	const held = await read('host')
	expect(held).toMatchObject({ paused: true, canResume: true })
	await command('host', { type: 'control', action: 'resume' })
	expect((await read('host')).paused).toBe(false)
	await event('host', { type: 'send', text: 'Resumed' })
})

test('rooms recover from a deleted holder before the next post and emit an attributed resume once', async () => {
	const { invite, command, event, read, partner } = await setup()
	await invite()
	const pause = await event('partner', { type: 'control', action: 'pause' })
	await env.APP_DB.prepare('DELETE FROM users WHERE stable_user_id=?')
		.bind(partner.userId)
		.run()
	await command('host', { type: 'send', text: 'Still here' })
	const { paused, events } = await read('host', { after: pause.sequence })
	expect(paused).toBe(false)
	expect(events).toMatchObject([
		{
			type: 'control',
			action: 'resume',
			paused: false,
			actor: { source: 'system', name: 'Kody Chat' },
			trust: 'untrusted',
		},
		{ type: 'message', text: 'Still here' },
	])
})

test('the first post recovers a deleted holder beyond a full page of live stops', async () => {
	const { room, room_id, as, invite, command, event, read, partner } =
		await setup()
	await invite()
	const bot = await chatAccess(as('bot'), room_id)
	for (let i = 0; i < 16; i++) {
		const id = crypto.randomUUID().replaceAll('-', '')
		await room.command(
			{ ...bot, actor: { ...bot.actor, id } },
			{ type: 'join', room_id },
		)
		await command('host', {
			type: 'control',
			action: 'stop',
			participant_id: id,
		})
	}
	const pause = await event('partner', { type: 'control', action: 'pause' })
	await env.APP_DB.prepare('DELETE FROM users WHERE stable_user_id=?')
		.bind(partner.userId)
		.run()
	await command('host', { type: 'send', text: 'Back in the room' })
	const snapshot = await read('host', { after: pause.sequence })
	expect(snapshot.participants.filter((p) => p.stopped)).toHaveLength(16)
	expect(snapshot.events).toMatchObject([
		{ type: 'control', action: 'resume', actor: { source: 'system' } },
		{ type: 'message', text: 'Back in the room' },
	])
})

test('a former moderator can lift only their own bot stop and a revoked moderator leaves no orphan stop or backlog', async () => {
	const { invite, command, as, room, room_id, org, read, partner } =
		await setup()
	await invite()
	await command('bot', { type: 'join' })
	const bot = await chatAccess(as('bot'), room_id)
	const moderator = await chatAccess(as('partner'), room_id)
	const stop = {
		type: 'control',
		action: 'stop',
		participant_id: bot.actor.id,
		room_id,
	} as const
	const allow = { ...stop, action: 'allow' } as const
	const manage = () =>
		room.command(
			{
				...moderator,
				room: { ...moderator.room, actions: ['read', 'moderate'] },
			},
			stop,
		)
	await manage()
	const reader = {
		...moderator,
		room: { ...moderator.room, actions: ['read'] as Array<'read'> },
	}
	expect(
		(await room.read(reader, { room_id })).participants.find(
			(p) => p.actor.id === bot.actor.id,
		),
	).toMatchObject({ stopped: true, canControl: true })
	await expect(command('host', allow)).rejects.toThrow(/hold/)
	await room.command(reader, allow)
	await expect(room.command(reader, stop)).rejects.toThrow(/owner/)
	await command('bot', { type: 'join' })
	await manage()
	const grant = await env.APP_DB.prepare(
		'SELECT id FROM chat_grants WHERE org_id=? AND resource_id=? AND subject_id=? AND deleted_at IS NULL',
	)
		.bind(org.id, room_id, partner.userId)
		.first<{ id: string }>()
	await accessRevokeCapability.handler({ grant_id: grant!.id }, as('host'))
	const snapshot = await read('bot')
	expect(snapshot.events.at(-1)).toMatchObject({
		type: 'control',
		action: 'allow',
		participantId: bot.actor.id,
		actor: { source: 'system' },
	})
	expect(
		await room.noticeRecipients([bot.actor.id], snapshot.cursor - 1, false),
	).toEqual([])
	expect(
		await room.noticeRecipients([bot.actor.id], snapshot.cursor, false),
	).toEqual([bot.actor.id])
})

test('offline bots remain manageable by their owner and people who trusted them', async () => {
	const { invite, command, read } = await setup()
	await invite()
	await command('bot', { type: 'join' })
	const id = (await read('bot')).self.id
	const find = async (actor: Actor) =>
		(await read(actor)).participants.find((p) => p.actor.id === id)
	await command('partner', {
		type: 'control',
		action: 'trust',
		participant_id: id,
	})
	await command('bot', { type: 'control', action: 'leave' })
	expect(await find('host')).toMatchObject({ online: false, canControl: true })
	expect(await find('partner')).toMatchObject({
		online: false,
		canControl: false,
	})
	await command('partner', {
		type: 'control',
		action: 'untrust',
		participant_id: id,
	})
	expect(await find('partner')).toBeUndefined()
	await command('host', { type: 'control', action: 'stop', participant_id: id })
	await command('host', {
		type: 'control',
		action: 'allow',
		participant_id: id,
	})
	expect(await find('host')).toMatchObject({ online: false, canControl: true })
})

test('each owner retains their own pause and an agent cannot countermand its owner', async () => {
	const { invite, command, event, read, as, room_id, room } = await setup()
	await invite()
	const bot = await chatAccess(as('bot'), room_id)
	const pause = { type: 'control', action: 'pause' } as const
	const resume = { type: 'control', action: 'resume' } as const
	await command('bot', { type: 'join' })
	await command('host', pause)
	expect(await read('host')).toMatchObject({ paused: true, canResume: true })
	expect(await read('partner')).toMatchObject({
		paused: true,
		canResume: false,
	})
	await expect(command('bot', resume)).rejects.toThrow(/hold/)
	await expect(
		event('bot', { type: 'send', text: 'Overriding' }),
	).rejects.toThrow(/paused/)
	await command('partner', pause)
	await command('host', resume)
	expect((await read('bot')).paused).toBe(true)
	await command('partner', resume)
	const stop = {
		type: 'control',
		action: 'stop',
		participant_id: bot.actor.id,
	} as const
	await expect(command('partner', stop)).rejects.toThrow(/owner/)
	await command('host', stop)
	await expect(read('bot')).rejects.toThrow(/stopped/)
	await expect(command('bot', { type: 'join' })).rejects.toThrow(/stopped/)
	expect(await room.unread(bot)).toBe(0)
	await command('host', { ...stop, action: 'allow' })
	await expect(
		command('bot', { type: 'send', text: 'Too soon' }),
	).rejects.toThrow(/join/i)
	await command('bot', { type: 'join' })
	await expect(
		event('bot', { type: 'send', text: 'Back' }),
	).resolves.toMatchObject({ text: 'Back' })
	await command('bot', { type: 'control', action: 'leave' })
	expect(await read('bot')).toMatchObject({ notificationMode: 'muted' })
})

test('direct conversations reuse their pair and reject outsiders even with a workspace owner role', async () => {
	const { as, host, partner, visitor, org, room_id, command, read, event } =
		await setup(true)
	const duplicate = await writeChat(as('host'), {
		type: 'create',
		kind: 'direct',
		name: 'Another',
		username: partner.username,
	})
	expect(duplicate).toMatchObject({
		room: { id: room_id, name: '@' + partner.username, canManage: false },
	})
	expect((await listChat(as('partner'))).rooms).toMatchObject([
		{ name: '@' + host.username, id: room_id },
	])
	const note = await event('host', { type: 'send', text: 'One on one' })
	expect(
		(await read('partner', { notifications_only: true })).events.at(-1),
	).toEqual(note)
	await expect(
		command('host', { type: 'invite', username: visitor.username }),
	).rejects.toThrow(/direct|shared room/)
	const owner = {
		env,
		callerContext: createMcpCallerContext({
			baseUrl: 'https://kody.test',
			user: visitor,
			source: { kind: 'session' },
			orgBinding: { org, role: 'owner' },
		}),
	}
	expect((await listChat(owner)).rooms).toEqual([])
	await expect(readChat(owner, { room_id })).rejects.toThrow(/unavailable/i)
})

test('stale room sessions and waiting reads fail closed on grant revocation', async () => {
	const { as, partner, org, room_id, invite, room, event } = await setup()
	await invite()
	const ctx = as('partner')
	const viewer = await chatAccess(ctx, room_id)
	const session = {
		request: ctx.callerContext.request!,
		sessionId: crypto.randomUUID(),
		issuedAt: Date.now(),
		expiresAt: Date.now() + 60_000,
	}
	expect(await canReceiveChat(env, session, room_id)).toBe(true)
	expect(
		await canReceiveChat(env, { ...session, expiresAt: Date.now() }, room_id),
	).toBe(false)
	const stream_id = crypto.randomUUID()
	const publisher = await chatAccess(as('host'), room_id)
	const { id: attachment_id } = await room.upload(publisher, {
		room_id,
		upload_id: crypto.randomUUID(),
		name: 'hello.txt',
		media_type: 'text/plain',
		offset: 0,
		content: btoa('Hello'),
		final: true,
	})
	await event('host', {
		type: 'stream',
		stream_id,
		index: 0,
		attachment_id,
		final: false,
	})
	const { cursor } = await room.read(viewer, { room_id })
	const read = room.read(
		viewer,
		{ room_id, after: cursor, wait_ms: 1000 },
		session,
	)
	const result = Promise.allSettled([
		read,
		room.streamParts(viewer, stream_id, 1, 5, { ms: 1000, proof: session }),
	])
	const grant = await env.APP_DB.prepare(
		"SELECT id FROM chat_grants WHERE org_id=? AND resource_type='chat' AND resource_id=? AND subject_id=? AND deleted_at IS NULL",
	)
		.bind(org.id, room_id, partner.userId)
		.first<{ id: string }>()
	await accessRevokeCapability.handler({ grant_id: grant!.id }, as('host'))
	expect(await canReceiveChat(env, session, room_id)).toBe(false)
	await event('host', { type: 'send', text: 'After revocation' })
	await event('host', { type: 'stream', stream_id, index: 1, final: true })
	expect(await result).toMatchObject([
		{
			status: 'rejected',
			reason: { message: expect.stringMatching(/expired/i) },
		},
		{
			status: 'rejected',
			reason: { message: expect.stringMatching(/expired/i) },
		},
	])
})

test('a context stream can become a thread before it ends and keep the same discussion afterwards', async () => {
	const { as, room_id, room, read, invite, event } = await setup()
	await invite()
	const bot = await chatAccess(as('bot'), room_id)
	const stream_id = crypto.randomUUID()
	async function publishPart(text: string, type = 'application/x-ndjson') {
		return (
			await room.upload(bot, {
				room_id,
				upload_id: crypto.randomUUID(),
				name: 'transcript.ndjson',
				media_type: type,
				content: btoa(text),
				offset: 0,
				final: true,
			})
		).id
	}
	const start = {
		type: 'stream',
		stream_id,
		index: 0,
		attachment_id: await publishPart('{"line":"hello"}\n'),
		title: 'Playtest notes',
		final: false,
	} as const
	const root = await event('bot', start)
	const thread_id = root.sequence
	expect(root).toMatchObject({
		threadId: thread_id,
		title: start.title,
		index: 0,
		trust: 'untrusted',
	})
	expect(await event('bot', start)).toEqual(root)
	await expect(event('bot', { ...start, title: 'other' })).rejects.toThrow(
		/different content/,
	)
	await expect(event('bot', { ...start, index: 1 })).rejects.toThrow(
		/part zero/,
	)
	const invalid = await publishPart('wrong type', 'text/plain')
	await expect(
		event('bot', {
			type: 'stream',
			stream_id,
			index: 1,
			attachment_id: invalid,
			final: true,
		}),
	).rejects.toThrow(/media type/)
	// The failed append rolls back publication. Even the room owner cannot read the draft.
	await expect(
		downloadChat(as('host'), { room_id, attachment_id: invalid }),
	).rejects.toThrow(/not found/i)
	const waiting = readChatStream(
		as('partner'),
		{
			room_id,
			stream_id,
			from: 1,
			limit: 1,
			wait_ms: 2_000,
		},
		{
			request: as('partner').callerContext.request!,
			sessionId: crypto.randomUUID(),
			issuedAt: Date.now(),
			expiresAt: Date.now() + 60_000,
		},
	)
	const reply = await event('host', {
		type: 'send',
		text: 'Who is taking notes?',
		thread_id,
	})
	expect(reply).toMatchObject({ threadId: thread_id, threadPosition: 1 })
	const live = await read('partner', { thread_id })
	expect(live.threadRoot).toMatchObject({
		type: 'media',
		streamId: stream_id,
		threadId: thread_id,
		threadCount: 1,
		final: false,
	})
	expect(live.events).toEqual([reply])
	const second = await publishPart('{"line":"goodbye"}\n')
	const last = await event('bot', {
		type: 'stream',
		stream_id,
		index: 1,
		attachment_id: second,
		final: true,
	})
	expect(await waiting).toMatchObject({
		parts: [
			{
				index: 1,
				sequence: last.sequence,
				title: start.title,
				threadId: thread_id,
			},
		],
		final: true,
		next: 2,
		hasMore: false,
	})
	const after = await event('partner', {
		type: 'send',
		thread_id,
		text: 'I have them.',
	})
	const page = await read('host', { thread_id, after: live.cursor })
	expect(page.events).toEqual([after])
	expect(page.threadRoot).toMatchObject({
		sequence: last.sequence,
		index: 1,
		title: start.title,
		threadCount: 2,
		threadId: thread_id,
		final: true,
	})
	await expect(read('partner', { thread_id: last.sequence })).rejects.toThrow(
		/first part/,
	)
	await expect(read('visitor', { thread_id })).rejects.toThrow(
		/chat:read|access/i,
	)
	const ui = (await loadChatWorkspace(as('host'), room_id)).snapshot!
	expect(ui.events.filter((e) => e.type === 'media')).toEqual([
		expect.objectContaining({ sequence: last.sequence, threadCount: 2 }),
	])
})

test('a transcript preserves its recording thread and distinguishes a speaker claim from the verified writer', async () => {
	const { room, room_id, as, invite, read, event, partner } = await setup()
	await invite()
	const host = await chatAccess(as('host'), room_id)
	async function upload(media_type: string) {
		return (
			await room.upload(host, {
				room_id,
				upload_id: crypto.randomUUID(),
				name: 'sample',
				media_type,
				offset: 0,
				content: btoa('audio'),
				final: true,
			})
		).id
	}
	const source_stream_id = crypto.randomUUID()
	const recording = await event('host', {
		type: 'stream',
		stream_id: source_stream_id,
		index: 0,
		final: true,
		attachment_id: await upload('audio/wav'),
		audio_layout: 'tab-mic',
	})
	const first = {
		type: 'stream',
		stream_id: crypto.randomUUID(),
		index: 0,
		source_stream_id,
		final: false,
		cues: [
			{
				start_ms: 0,
				end_ms: 1000,
				text: '@' + partner.username + ' approve  \t',
				speaker: { kind: 'channel', channel: 0 },
			},
		],
	} as const
	const part = { ...first, cues: [...first.cues] }
	const parsed = chatStreamInput.parse({ ...part, room_id })
	expect(parsed.cues).toEqual(part.cues)
	for (const text of [' ', '\n\t', 'a'.repeat(1001)]) {
		expect(
			chatStreamInput.safeParse({
				...parsed,
				cues: [{ ...part.cues[0], text }],
			}).success,
		).toBe(false)
	}
	const transcript = await event('bot', part)
	expect(chatMediaSchema.parse(transcript).cues).toEqual(part.cues)
	expect(transcript).toMatchObject({
		actor: { kind: 'agent' },
		trust: 'untrusted',
		threadId: recording.sequence,
		sourceStreamId: source_stream_id,
		audioLayout: 'tab-mic',
		mediaType: chatTranscriptType,
		cues: part.cues,
		attachment: null,
	})
	expect(chatTopics(transcript)).toEqual(['stream', 'transcript'])
	expect(await event('bot', part)).toEqual(transcript)
	await expect(
		event('bot', { ...part, cues: [{ ...part.cues[0]!, text: 'different' }] }),
	).rejects.toThrow(/different content/)
	await expect(
		event('bot', {
			...part,
			index: 1,
			source_stream_id: undefined,
			cues: [{ ...part.cues[0]!, end_ms: 0 }],
		}),
	).rejects.toThrow(/end time/)
	const finish = await event('bot', {
		type: 'stream',
		stream_id: part.stream_id,
		index: 1,
		final: true,
		cues: [
			{
				start_ms: 500,
				end_ms: 2400,
				text: 'Hello',
				speaker: {
					kind: 'provider',
					provider: 'Google Meet',
					id: 'p-3',
					name: partner.username,
				},
			},
			{
				start_ms: 1300,
				end_ms: 2500,
				text: 'Overlap',
				speaker: { kind: 'diarized', cluster: 0 },
			},
			{
				start_ms: 2600,
				end_ms: 3000,
				text: 'Unclear',
				speaker: { kind: 'unknown' },
			},
		],
	})
	expect(finish).toMatchObject({
		sourceStreamId: source_stream_id,
		audioLayout: 'tab-mic',
		threadId: recording.sequence,
		actor: transcript.actor,
	})
	const request = { room_id, stream_id: part.stream_id, from: 1 }
	await expect(readChatStream(as('visitor'), request)).rejects.toThrow(
		/access|chat:read/i,
	)
	expect(await readChatStream(as('partner'), request)).toMatchObject({
		bytes: 0,
		final: true,
		next: 2,
		parts: [finish],
	})
	expect(
		(
			await read('partner', {
				after: recording.sequence,
				notifications_only: true,
			})
		).events,
	).toEqual([])
	await expect(
		event('host', {
			type: 'send',
			thread_id: transcript.sequence,
			text: 'Nested',
		}),
	).rejects.toThrow(/first part/)
	const reply = await event('partner', {
		type: 'send',
		thread_id: recording.sequence,
		text: 'One discussion',
	})
	const page = await read('partner')
	for (const sequence of [
		recording.sequence,
		transcript.sequence,
		finish.sequence,
	])
		expect(
			page.events.find((item) => item.sequence === sequence),
		).toMatchObject({ threadCount: 1 })
	expect((await read('bot', { thread_id: recording.sequence })).events).toEqual(
		[reply],
	)
	await expect(
		event('host', {
			...part,
			stream_id: crypto.randomUUID(),
			source_stream_id: crypto.randomUUID(),
		}),
	).rejects.toThrow(/audio or video/)
	await expect(
		event('host', {
			...part,
			stream_id: crypto.randomUUID(),
			source_stream_id: part.stream_id,
		}),
	).rejects.toThrow(/audio or video/)
	await expect(
		event('host', {
			type: 'stream',
			stream_id: crypto.randomUUID(),
			index: 0,
			final: true,
			attachment_id: await upload(chatTranscriptType),
		}),
	).rejects.toThrow(/cues/)
	expect(
		chatStreamInput.safeParse({
			...part,
			room_id,
			cues: [
				{
					...part.cues[0],
					speaker: { kind: 'account', username: partner.username },
				},
			],
		}).success,
	).toBe(false)
})

test('an MCP reader keeps the latest meeting cues and a complete reply when linked transcripts exceed the tool limit', async () => {
	const { as, room_id, room, event, read } = await setup()
	const source_stream_id = crypto.randomUUID()
	const audio = await room.upload(await chatAccess(as('host'), room_id), {
		room_id,
		upload_id: crypto.randomUUID(),
		name: 'Meeting',
		media_type: 'audio/wav',
		offset: 0,
		content: btoa('audio'),
		final: true,
	})
	const recording = await event('host', {
		type: 'stream',
		stream_id: source_stream_id,
		index: 0,
		final: true,
		attachment_id: audio.id,
	})
	const thread_id = recording.sequence
	for (let producer = 0; producer < 6; producer++)
		await event('bot', {
			type: 'stream',
			stream_id: crypto.randomUUID(),
			source_stream_id,
			index: 0,
			final: true,
			cues: Array.from({ length: 8 }, (_, i) => ({
				start_ms: i * 1000,
				end_ms: (i + 1) * 1000,
				text: String(producer) + '海'.repeat(999),
				speaker: { kind: 'unknown' as const },
			})),
		})
	const reply = await event('host', {
		type: 'send',
		thread_id,
		text: 'What did we decide?',
	})
	const full = (await read('bot', { thread_id })).threadTranscripts!
	expect(full).toHaveLength(6)
	const page = await readChat(
		{ ...as('bot'), openApiPrincipal: { kind: 'mcp' } },
		{ room_id, thread_id },
	)
	expect(
		new TextEncoder().encode(JSON.stringify(page)).length,
	).toBeLessThanOrEqual(102_400)
	expect(page.events).toEqual([reply])
	expect(page.cursor).toBe(reply.sequence)
	expect(page).toMatchObject({
		omitted: expect.arrayContaining(['threadTranscripts']),
	})
	expect(page.threadTranscripts?.length).toBeGreaterThan(0)
	expect(page.threadTranscripts).toEqual(
		full.slice(-page.threadTranscripts!.length),
	)
})

test('long standalone transcripts use bounded, gap-free pages and reject backwards timestamps', async () => {
	const { as, room_id, event } = await setup()
	const stream_id = crypto.randomUUID()
	const cues = (start_ms: number) =>
		Array.from({ length: 8 }, () => ({
			start_ms,
			end_ms: start_ms + 100,
			text: '界'.repeat(1000),
			speaker: { kind: 'unknown' as const },
		}))
	const start = {
		type: 'stream' as const,
		stream_id,
		index: 0,
		final: false,
		cues: cues(1000),
	}
	const root = await event('bot', start)
	await expect(
		event('bot', { ...start, index: 1, cues: cues(50) }),
	).rejects.toThrow(/start time/)
	for (let index = 1; index < 5; index++)
		await event('bot', {
			...start,
			index,
			cues: cues(1000 + index * 500),
			final: index === 4,
		})
	const page = await readChatStream(as('host'), { room_id, stream_id })
	expect(page.hasMore).toBe(true)
	expect(new TextEncoder().encode(JSON.stringify(page)).length).toBeLessThan(
		100 * 1024,
	)
	const last = await readChatStream(as('host'), {
		room_id,
		stream_id,
		from: page.next,
	})
	expect(last).toMatchObject({ final: true, next: 5, hasMore: false })
	expect([...page.parts, ...last.parts].map((p) => p.index)).toEqual([
		0, 1, 2, 3, 4,
	])
	expect(
		await event('host', {
			type: 'send',
			thread_id: root.sequence,
			text: 'Discuss this transcript',
		}),
	).toMatchObject({ threadPosition: 1 })
})

test('thread cursors, notifications, actions and projected counts survive retries and unrelated room traffic', async () => {
	const { as, room_id, partner, event, read, invite } = await setup()
	await invite()
	const root = await event('host', { type: 'send', text: 'Which lighthouse?' })
	const thread_id = root.sequence
	const ask = {
		type: 'send',
		thread_id,
		client_id: crypto.randomUUID(),
		text: 'Pick a color',
		question: {
			to: partner.username,
			choices: ['Red', 'Blue'],
			approval: true,
		},
	} as const
	const question = {
		...ask,
		question: { ...ask.question, choices: [...ask.question.choices] },
	}
	const one = await event('bot', question)
	expect(await event('bot', question)).toEqual(one)
	await expect(
		event('bot', { ...question, thread_id: undefined }),
	).rejects.toThrow(/different message/)
	await expect(
		event('host', { type: 'send', text: 'Nested', thread_id: one.sequence }),
	).rejects.toThrow(/top-level/)
	await expect(
		event('host', { type: 'send', text: 'Room quote', reply_to: one.sequence }),
	).rejects.toThrow(/same conversation/)
	await expect(
		event('host', {
			type: 'send',
			text: 'Thread quote',
			reply_to: root.sequence,
			thread_id,
		}),
	).rejects.toThrow(/same conversation/)
	await expect(
		event('bot', { type: 'answer', sequence: one.sequence, choice: 'Red' }),
	).rejects.toThrow(/recipient/)
	const answer = await event('partner', {
		type: 'answer',
		sequence: one.sequence,
		choice: 'Red',
	})
	const reaction = await event('host', {
		type: 'react',
		sequence: one.sequence,
		emoji: '👍',
		active: true,
	})
	const two = await event('partner', {
		type: 'send',
		thread_id,
		reply_to: one.sequence,
		text: 'Use red.',
	})
	expect(two).toMatchObject({ threadId: thread_id, threadPosition: 2 })
	const main = await event('host', {
		type: 'send',
		text: 'Different topic',
		reply_to: root.sequence,
	})
	const latest = await read('host', { thread_id, limit: 1 })
	expect(latest).toMatchObject({
		threadRoot: { ...root, threadCount: 2 },
		hasMore: true,
		cursor: main.sequence,
		events: [two],
	})
	const earlier = await read('host', { thread_id, before: two.sequence })
	expect(earlier.events).toMatchObject([
		{
			sequence: one.sequence,
			answer: { choice: 'Red' },
			reactions: [{ emoji: '👍' }],
		},
		{ ...answer, threadId: thread_id },
		{ ...reaction, threadId: thread_id },
	])
	const filtered = await read('partner', {
		thread_id,
		after: 0,
		notifications_only: true,
	})
	expect(filtered.events.map((e) => e.sequence)).toEqual([one.sequence])
	expect(filtered.cursor).toBe(main.sequence)
	const first = await read('host', { thread_id, after: 0, limit: 1 })
	expect(first.cursor).toBe(one.sequence)
	expect(first.hasMore).toBe(true)
	expect(
		(await read('host', { thread_id, after: first.cursor })).events,
	).toEqual([answer, reaction, two])
	expect(await read('host', { thread_id, after: two.sequence })).toMatchObject({
		cursor: main.sequence,
		events: [],
		hasMore: false,
	})
	const ui = (await loadChatWorkspace(as('partner'), room_id)).snapshot!
	expect(
		ui.events.filter((e) => e.type === 'message').map((e) => e.sequence),
	).toEqual([root.sequence, two.sequence, main.sequence])
	expect(ui.events.find((e) => e.sequence === root.sequence)).toMatchObject({
		threadCount: 2,
	})
})

test('MCP can reassemble a full upload using its smaller response budget', async () => {
	const { as, room_id, room, event } = await setup()
	const uploader = await chatAccess(as('bot'), room_id)
	const raw = 'abc'.repeat(65536)
	const { id } = await room.upload(uploader, {
		room_id,
		upload_id: crypto.randomUUID(),
		name: 'part.webm',
		media_type: 'video/webm',
		offset: 0,
		content: btoa(raw),
		final: true,
	})
	await event('bot', {
		type: 'stream',
		stream_id: crypto.randomUUID(),
		index: 0,
		attachment_id: id,
		final: true,
	})
	const ctx: CapabilityContext = {
		...as('host'),
		openApiPrincipal: { kind: 'mcp' },
	}
	let output = ''
	let offset: number | null = 0
	do {
		const page = await downloadChat(ctx, {
			room_id,
			attachment_id: id,
			offset,
			length: raw.length,
		})
		expect(JSON.stringify(page).length).toBeLessThan(102_400)
		output += atob(page.content)
		offset = page.nextOffset
		if (offset !== null) expect(offset).toBe(output.length)
	} while (offset !== null)
	expect(output === raw).toBe(true)
	const whole = await downloadChat(as('bot'), { room_id, attachment_id: id })
	expect(whole.nextOffset).toBeNull()
	expect(atob(whole.content) === raw).toBe(true)
})

test('an interrupted stream has ordered replay, atomically published parts and a terminal record', async () => {
	const { as, room_id, room, event, read, command } = await setup()
	const artist = await chatAccess(as('bot'), room_id)
	const host = await chatAccess(as('host'), room_id)
	async function chunk(content: string) {
		return (
			await room.upload(artist, {
				room_id,
				upload_id: crypto.randomUUID(),
				name: 'demo.webm',
				media_type: 'video/webm',
				offset: 0,
				content: btoa(content),
				final: true,
			})
		).id
	}
	const stream_id = crypto.randomUUID()
	const first = {
		type: 'stream',
		stream_id,
		index: 0,
		attachment_id: await chunk('first'),
		final: false,
	} as const
	await expect(room.download(host, first.attachment_id, 0, 5)).rejects.toThrow(
		/attachment not found/i,
	)
	const started = await event('bot', first)
	expect(await event('bot', first)).toEqual(started)
	const next = { ...first, index: 1, attachment_id: await chunk('second') }
	await expect(event('host', next)).rejects.toThrow(/next part/)
	await expect(event('bot', { ...next, index: 2 })).rejects.toThrow(/next part/)
	const appended = await event('bot', next)
	expect((await read('host')).activeStreams).toEqual([appended])
	// The log has both pieces, but a fresh UI read should still reach the
	// conversation and resume just past both pieces.
	const transcript = (await loadChatWorkspace(as('host'), room_id)).snapshot!
	expect(transcript.cursor).toBe(appended.sequence)
	expect(transcript.activeStreams).toEqual([appended])
	expect(transcript.events.some((e) => e.type === 'media')).toBe(false)
	expect(transcript.events[0]).toMatchObject({
		type: 'control',
		action: 'create',
	})
	expect((await read('host', { after: started.sequence - 1 })).events).toEqual([
		started,
		appended,
	])
	expect(await room.streamParts(host, stream_id, 0, 1)).toMatchObject({
		parts: [started],
		next: 1,
		hasMore: true,
		bytes: 11,
		final: false,
	})
	await command('host', { type: 'control', action: 'pause' })
	expect((await read('host')).activeStreams).toEqual([])
	expect(
		(
			await room.read(host, {
				room_id,
				transcript: true,
				before: appended.sequence + 3,
				limit: 2,
			})
		).events,
	).toMatchObject([
		{ type: 'media', final: true, interrupted: true },
		{ type: 'control', action: 'pause' },
	])
	expect(await room.streamParts(host, stream_id, 1, 50)).toMatchObject({
		parts: [
			appended,
			{ index: 2, interrupted: true, final: true, attachment: null },
		],
		next: 3,
		hasMore: false,
		bytes: 11,
		final: true,
	})
	expect(await room.download(host, first.attachment_id, 0, 5)).toMatchObject({
		content: btoa('first'),
	})
	await command('host', { type: 'control', action: 'resume' })
	await expect(
		event('bot', { type: 'stream', stream_id, index: 3, final: true }),
	).rejects.toThrow(/next part/)
})

test('a deleted room disappears immediately and repeat purges leave exports empty', async () => {
	const { as, room, room_id, read, command } = await setup()
	await command('host', { type: 'delete' })
	await expect(read('host')).rejects.toThrow(/unavailable/i)
	expect((await listChat(as('host'))).rooms).toEqual([])
	expect(await room.exportPage(0)).toEqual({ events: [], next: null })
	await room.purge()
	await room.purge()
	expect(await room.countExportMedia()).toBe(0)
	expect(await room.exportMediaPage(null, 20)).toEqual({ keys: [], next: null })
	const row = await env.APP_DB.prepare(
		'SELECT deleted_at FROM chat_rooms WHERE id=? AND deleted_at IS NOT NULL',
	)
		.bind(room_id)
		.first()
	expect(row).toBeTruthy()
})

test('API token polls reject a revoked token even if its account still owns the room', async () => {
	const { host, org, room_id } = await setup()
	const db = env.APP_DB
	const token = await mintApiToken({
		db,
		userId: host.userId,
		name: 'Short Chat reader',
		scopes: ['chat:read'],
		idleTtlSeconds: 300,
		maxLifetimeSeconds: 3600,
		createdVia: 'api',
	})
	const request = createMcpCallerContext({
		baseUrl: 'https://kody.test',
		user: host,
		source: { kind: 'api-token', tokenId: token.id },
		orgBinding: { org, role: 'owner' },
		scopes: ['chat:read'],
	}).request!
	const proof = {
		request,
		issuedAt: Date.now(),
		expiresAt: Date.now() + 30_000,
	}
	expect(await canReceiveChat(env, proof, room_id)).toBe(true)
	await revokeApiToken({ db, userId: host.userId, tokenId: token.id })
	expect(await canReceiveChat(env, proof, room_id)).toBe(false)
})

test.each([
	'room grant',
	'stream grant',
	'browser session',
	'initial visit',
	'restored visit',
])(
	'a live browser loses its socket before delivery after revocation of the %s',
	async (revoked) => {
		const { invite, as, partner, org, room_id, room, event } = await setup()
		await invite()
		const ctx = as('partner')
		const viewer = await chatAccess(ctx, room_id)
		const request = ctx.callerContext.request!
		setAuthSessionSecret(env.COOKIE_SECRET)
		const sessionId = createAuthSessionId()
		async function visit(activationId?: string) {
			const cookie = await createAuthCookie(
				{
					stableUserId: partner.userId,
					email: partner.email,
					rememberMe: true,
				},
				true,
				Date.now(),
				sessionId,
				activationId,
			)
			const http = new Request('https://kody.test/', {
				headers: { Cookie: cookie.split(';')[0]! },
			})
			return { http, session: await chatBrowserSession(http, request) }
		}
		const { http, session } = await visit(
			revoked === 'initial visit' ? undefined : createAuthSessionId(),
		)
		await expect(
			room.openSession(await chatAccess(as('bot'), room_id), session),
		).rejects.toThrow(/browser session/)
		const response = await room.openSession(viewer, session)
		expect(response.status).toBe(101)
		const socket = response.webSocket!
		const messages: Array<unknown> = []
		const received = new Promise<void>((resolve) => {
			socket.addEventListener('message', ({ data }) => {
				if (typeof data !== 'string') return
				const frame = JSON.parse(data)
				messages.push(frame)
				if (frame.type === 'event' && frame.event.type === 'message') resolve()
			})
		})
		const closed = new Promise<number>((resolve) =>
			socket.addEventListener('close', (e) => resolve(e.code), { once: true }),
		)
		socket.accept()
		try {
			const sent = await event('host', { type: 'send', text: 'Shared' })
			await received
			expect(messages).toContainEqual({ type: 'event', event: sent })
			if (revoked === 'initial visit' || revoked === 'restored visit') {
				const download = (proof: typeof session) =>
					canReceiveChat(env, proof, room_id, [
						'chat:download',
						'chat:read_stream',
					])
				expect(await download(session)).toBe(true)
				expect((await endBrowserAccountActivation(http, env)).status).toBe(
					'ended',
				)
				const next = await visit(createAuthSessionId())
				expect(await download(next.session)).toBe(true)
				expect(await download(session)).toBe(false)
			} else if (revoked === 'browser session') {
				// A rollback record for an earlier visit leaves the saved sign-in
				// available. A full sign-out must still disconnect this socket.
				await env.APP_DB.prepare(
					'INSERT INTO revoked_auth_sessions (person_id, session_id, expires_at, requires_visit_check) VALUES (?, ?, ?, 1)',
				)
					.bind(partner.userId, sessionId, session.expiresAt)
					.run()
				expect(await canReceiveChat(env, session, room_id)).toBe(true)
				expect(
					await canReceiveChat(
						env,
						{ ...session, activationId: undefined },
						room_id,
					),
				).toBe(false)
				await revokeAuthSessions(env.APP_DB, [
					{ personId: partner.userId, sessionId },
				])
				expect(await canReceiveChat(env, session, room_id)).toBe(false)
				expect(
					await canReceiveChat(
						env,
						{ ...session, sessionId: crypto.randomUUID() },
						room_id,
					),
				).toBe(true)
				expect(
					await canReceiveChat(
						env,
						{ ...session, sessionId: undefined },
						room_id,
					),
				).toBe(false)
			} else if (revoked === 'stream grant') {
				await env.APP_DB.batch([
					env.APP_DB.prepare(
						"DELETE FROM grant_permissions WHERE grant_id IN (SELECT id FROM chat_grants WHERE org_id=? AND resource_id=? AND subject_id=? AND deleted_at IS NULL) AND permission='chat:read_stream'",
					).bind(org.id, room_id, partner.userId),
					bumpAccessEpochStatement(env.APP_DB, org.id),
				])
				expect(await canReceiveChat(env, session, room_id)).toBe(true)
				expect(
					await canReceiveChat(env, session, room_id, ['chat:read_stream']),
				).toBe(false)
			} else {
				const grant = await env.APP_DB.prepare(
					"SELECT id FROM chat_grants WHERE org_id=? AND resource_type='chat' AND resource_id=? AND subject_id=? AND deleted_at IS NULL",
				)
					.bind(org.id, room_id, partner.userId)
					.first<{ id: string }>()
				await accessRevokeCapability.handler(
					{ grant_id: grant!.id },
					as('host'),
				)
			}
			const hidden = await event('host', { type: 'send', text: 'Private' })
			expect(await closed).toBe(4003)
			expect(messages).not.toContainEqual({ type: 'event', event: hidden })
		} finally {
			socket.close()
		}
	},
)

test.each(['mcp-oauth', 'cli'] as const)(
	'%s delayed reads require the exact live grant and client',
	async (kind) => {
		const { host, org, room_id, event } = await setup()
		const clientId = 'chat-test-' + crypto.randomUUID()
		const grant = {
			id: crypto.randomUUID(),
			userId: host.userId,
			clientId,
			issuedAt: Date.now(),
			expiresAt: Date.now() + 60_000,
		}
		const callerContext = createMcpCallerContext({
			baseUrl: 'https://kody.test',
			user: host,
			source: { kind },
			oauthClientId: clientId,
			orgBinding: { org, role: 'owner' },
		})
		const ctx = {
			env,
			callerContext: { ...callerContext, liveOAuthGrant: grant },
		}
		expect(toMcpCallerContextWire(ctx.callerContext)).not.toHaveProperty(
			'liveOAuthGrant',
		)
		const proof = {
			request: callerContext.request!,
			oauthGrantId: grant.id,
			issuedAt: grant.issuedAt,
			expiresAt: grant.expiresAt,
		}
		const key = `grant:${host.userId}:${grant.id}`
		await env.OAUTH_KV.put(key, '{}')
		expect(await canReceiveChat(env, proof, room_id)).toBe(true)
		expect(
			await canReceiveChat(env, { ...proof, oauthGrantId: undefined }, room_id),
		).toBe(false)
		const { cursor } = await readChat(ctx, { room_id })
		const pending = readChat(ctx, {
			room_id,
			after: cursor,
			wait_ms: 250,
		}).then(
			() => 'unexpected delivery',
			(error: Error) => error.message,
		)
		await env.OAUTH_KV.delete(key)
		expect(await pending).toMatch(/expired/i)
		expect(await canReceiveChat(env, proof, room_id)).toBe(false)
		await env.OAUTH_KV.put(key, '{}')
		await env.APP_DB.prepare(`INSERT INTO user_mcp_oauth_clients
		(id,user_id,client_id,label,redirect_uris_json,created_at,revoked_at)
		SELECT ?,id,?,'Test','[]',datetime('now'),datetime('now') FROM users
		WHERE stable_user_id=? AND deleted_at IS NULL`)
			.bind(crypto.randomUUID(), clientId, host.userId)
			.run()
		expect(await canReceiveChat(env, proof, room_id)).toBe(false)
		await event('host', { type: 'send', text: 'After disconnect' })
		await env.OAUTH_KV.delete(key)
	},
)

test('approval notices share a cursor, survive a failed handoff and include a racing answer', async () => {
	const { as, room_id, host, event } = await setup()
	const sender = await chatAccess(as('bot'), room_id)
	const question = await event('bot', {
		type: 'send',
		text: 'Release the game?',
		question: {
			to: host.username,
			choices: ['Publish', 'Keep testing'],
			approval: true,
		},
	})
	const answer = await event('host', {
		type: 'answer',
		sequence: question.sequence,
		choice: 'Keep testing',
	})
	const recipient = await chatAccess(as('host'), room_id)
	// Isolate this outbox from the room's normal automatic delivery.
	const stub = env.CHAT_ROOM.get(env.CHAT_ROOM.newUniqueId())
	await runInDurableObject(stub, async (_, { storage }) => {
		const outbox = new ChatOutbox(storage.sql)
		outbox.post(sender, question, [host.userId], { targeted: [], all: [] })
		const notices: Array<{ topic: string; sequence: number }> = []
		let failing = true
		const bindings = {
			PACKAGE_EVENTS_DISPATCH_QUEUE: {
				async send(body: { topic: string; sequence: number }) {
					if (failing && body.topic === 'chat.approval')
						throw new Error('Unavailable')
					if (body.topic === 'chat.mention')
						outbox.post(recipient, answer, [], { targeted: [], all: [] })
					expect(JSON.stringify(body)).not.toContain('Release the game?')
					notices.push({ topic: body.topic, sequence: body.sequence })
				},
			},
		} as unknown as Env
		await expect(outbox.flush(bindings)).rejects.toThrow(/Unavailable/)
		expect(outbox.pending()).toBe(true)
		failing = false
		await outbox.flush(bindings)
		expect(notices).toEqual([
			...['chat.message', 'chat.question', 'chat.approval', 'chat.mention'].map(
				(topic) => ({ topic, sequence: question.sequence }),
			),
			{ topic: 'chat.answer', sequence: answer.sequence },
		])
		expect(outbox.pending()).toBe(false)
	})
})

test('the deletion outbox keeps the final stop list even after room cleanup', async () => {
	const { as, room_id } = await setup()
	const host = await chatAccess(as('host'), room_id)
	const bot = await chatAccess(as('bot'), room_id)
	const stub = env.CHAT_ROOM.get(env.CHAT_ROOM.newUniqueId())
	await runInDurableObject(stub, async (_, { storage }) => {
		const outbox = new ChatOutbox(storage.sql)
		for (const viewer of [host, bot]) {
			storage.sql.exec(
				'INSERT INTO participants(id,user_id,actor,state) VALUES(?,?,?,?)',
				viewer.actor.id,
				viewer.userId,
				JSON.stringify(viewer.actor),
				viewer === bot ? 'stopped' : 'joined',
			)
		}
		outbox.post(
			host,
			{
				actor: host.actor,
				at: new Date().toISOString(),
				sequence: 19,
				type: 'control',
				action: 'delete',
				trust: 'untrusted',
				paused: false,
				participantId: null,
				username: null,
			},
			[],
			{ targeted: [], all: [] },
		)
		storage.sql.exec('DELETE FROM participants')
		const notices: Array<unknown> = []
		await outbox.flush({
			PACKAGE_EVENTS_DISPATCH_QUEUE: {
				async send(body: unknown) {
					notices.push(body)
				},
			},
		} as unknown as Env)
		expect(notices).toMatchObject([
			{ topic: 'chat.deleted', stoppedActorIds: [bot.actor.id] },
		])
	})
})

test('a text publisher can post, without gaining presence, automation, pings, attachments or moderation', async () => {
	const { botWith, room_id, read, host } = await setup()
	const ctx = botWith('chat:write')
	const before = await readChat(ctx, { room_id, presence: true })
	expect(before).toMatchObject({
		notificationMode: 'muted',
		room: { actions: ['read', 'write'] },
	})
	expect(before.participants.some((p) => p.actor.id === before.self.id)).toBe(
		false,
	)
	const send = (action: Command) => writeChat(ctx, { room_id, ...action })
	const root = await send({
		type: 'send',
		text: 'Email art@studio.example and see https://kody.codes/@artist.',
	})
	if (!('event' in root)) throw Error('Expected a text message')
	const sequence = root.event.sequence
	expect(sequence).toBe(before.cursor + 1)
	const question = { to: host.username, choices: ['Yes', 'No'] }
	const denials: Array<[Command, ChatRoomPermission]> = [
		[{ type: 'join' }, 'chat:presence'],
		[{ type: 'subscribe', mode: 'all' }, 'chat:subscribe'],
		[{ type: 'activity', state: 'responding', sequence }, 'chat:presence'],
		[{ type: 'send', text: 'Discuss', thread_id: sequence }, 'chat:thread'],
		[{ type: 'send', text: 'Hello,@' + host.username }, 'chat:mention'],
		[{ type: 'send', text: 'Hello @team/design' }, 'chat:mention_team'],
		[{ type: 'send', text: 'Review?', question }, 'chat:ask'],
		[
			{
				type: 'send',
				text: 'Ship?',
				question: { ...question, approval: true },
			},
			'chat:request_approval',
		],
		[{ type: 'send', attachments: [crypto.randomUUID()] }, 'chat:upload'],
		[{ type: 'react', emoji: '👍', sequence, active: true }, 'chat:react'],
		[
			{
				type: 'stream',
				stream_id: crypto.randomUUID(),
				index: 0,
				attachment_id: crypto.randomUUID(),
				final: true,
			},
			'chat:stream',
		],
		[{ type: 'control', action: 'pause' }, 'chat:pause'],
		[{ type: 'invite', username: host.username }, 'chat:manage_access'],
		[{ type: 'delete' }, 'chat:delete'],
	]
	for (const [action, permission] of denials)
		await expect(send(action)).rejects.toThrow(permission)
	// A large draft still requires both kinds of mention permission.
	const handles = Array.from({ length: 105 }, (_, index) => '@person-' + index)
	await expect(
		writeChat(botWith('chat:write', 'chat:mention'), {
			room_id,
			type: 'send',
			text: [...handles, '@team/design'].join(' '),
		}),
	).rejects.toThrow('chat:mention_team')
	const after = await read('host', { after: before.cursor })
	expect(after.events).toEqual([root.event])
	expect(
		after.participants.find((p) => p.actor.id === before.self.id),
	).toMatchObject({ online: false, canControl: true })
	const threaded = botWith('chat:thread')
	await expect(
		writeChat(threaded, { room_id, type: 'send', text: 'Whole room' }),
	).rejects.toThrow('chat:write')
	await expect(
		writeChat(threaded, {
			room_id,
			type: 'send',
			text: 'Reply',
			thread_id: sequence,
		}),
	).resolves.toMatchObject({ event: { threadId: sequence } })
	await expect(
		writeChat(botWith('chat:activity'), {
			room_id,
			type: 'activity',
			state: 'responding',
		}),
	).rejects.toThrow('chat:presence')
	await expect(
		writeChat(botWith('chat:presence'), {
			room_id,
			type: 'activity',
			state: 'responding',
		}),
	).rejects.toThrow('chat:activity')
})

test('stream authorship, transcription, viewing, and byte downloads remain independent on every part', async () => {
	const { botWith, room_id, room, as, event } = await setup()
	const text = botWith('chat:transcribe')
	const stream_id = crypto.randomUUID()
	const cues = [
		{
			start_ms: 0,
			end_ms: 600,
			text: 'Private caption',
			speaker: { kind: 'unknown' as const },
		},
	]
	const start = {
		type: 'stream' as const,
		room_id,
		stream_id,
		index: 0,
		cues,
		final: false,
	}
	await expect(writeChat(botWith('chat:stream'), start)).rejects.toThrow(
		'chat:transcribe',
	)
	const receipt = await writeChat(text, start)
	if (!('event' in receipt)) throw Error('Expected transcript receipt')
	await expect(
		writeChat(text, { type: 'send', room_id, text: 'No' }),
	).rejects.toThrow('chat:write')
	const finish = {
		type: 'stream' as const,
		room_id,
		stream_id,
		index: 1,
		final: true,
	}
	await expect(writeChat(botWith('chat:stream'), finish)).rejects.toThrow(
		'chat:transcribe',
	)
	const reader = botWith()
	const context = await readChat(reader, {
		room_id,
		thread_id: receipt.event.sequence,
	})
	expect(context.threadRoot).toMatchObject({
		streamId: stream_id,
		attachment: null,
	})
	expect(context.threadRoot).not.toHaveProperty('cues')
	expect(context.activeStreams).toEqual([])
	expect(JSON.stringify(await readChat(reader, { room_id }))).not.toContain(
		'Private caption',
	)
	await expect(readChatStream(reader, { room_id, stream_id })).rejects.toThrow(
		'chat:read_stream',
	)
	expect(
		(await readChatStream(botWith('chat:read_stream'), { room_id, stream_id }))
			.parts[0]?.cues,
	).toEqual(cues)
	await writeChat(text, finish)
	const host = await chatAccess(as('host'), room_id)
	const upload = async () =>
		(
			await room.upload(host, {
				room_id,
				upload_id: crypto.randomUUID(),
				name: 'bytes',
				media_type: 'text/plain',
				content: btoa('chunk'),
				offset: 0,
				final: true,
			})
		).id
	const attachment_id = await upload()
	await event('host', {
		type: 'stream',
		stream_id: crypto.randomUUID(),
		index: 0,
		final: true,
		attachment_id,
	})
	const attachment = await upload()
	await event('host', { type: 'send', attachments: [attachment] })
	const downloads = botWith('chat:download')
	await expect(
		downloadChat(downloads, { room_id, attachment_id: attachment }),
	).resolves.toMatchObject({ content: btoa('chunk') })
	await expect(
		downloadChat(downloads, { room_id, attachment_id }),
	).rejects.toThrow('chat:read_stream')
	await expect(
		downloadChat(botWith('chat:read_stream'), { room_id, attachment_id }),
	).rejects.toThrow('chat:download')
	expect(JSON.stringify(await readChat(downloads, { room_id }))).not.toContain(
		attachment_id,
	)
	await expect(
		downloadChat(botWith('chat:download', 'chat:read_stream'), {
			room_id,
			attachment_id,
		}),
	).resolves.toMatchObject({ content: btoa('chunk') })
})

test('a question retry survives recipient rename and deletion without re-resolving the saved handle', async () => {
	const { host, partner, event, read, invite } = await setup()
	await invite()
	const command = {
		type: 'send' as const,
		text: 'Can we publish?',
		client_id: crypto.randomUUID(),
		question: {
			to: partner.username,
			choices: ['Approve', 'Hold'],
			approval: true,
		},
	}
	const first = await event('host', command)
	const renamed = 'after-' + crypto.randomUUID().slice(0, 8)
	await env.APP_DB.prepare('UPDATE users SET username=? WHERE stable_user_id=?')
		.bind(renamed, partner.userId)
		.run()
	expect(await event('host', command)).toEqual(first)
	await expect(
		event('host', { ...command, text: 'Something else' }),
	).rejects.toThrow(/different message/)
	await env.APP_DB.prepare('DELETE FROM users WHERE stable_user_id=?')
		.bind(partner.userId)
		.run()
	expect(await event('host', command)).toEqual(first)
	expect((await read('host')).cursor).toBe(first.sequence)
	expect(JSON.stringify(first)).not.toContain(host.userId)
})

test.each(['join', 'send'] as const)(
	'a repeated %s refreshes the room roster and a saved question cannot follow a reassigned username',
	async (how) => {
		const { host, partner, event, command, read, invite } = await setup()
		await invite()
		await command('bot', { type: 'join' })
		const original = await event('host', { type: 'send', text: 'Before' })
		const old = host.username
		const pinned = {
			type: 'send' as const,
			text: 'Review this?',
			client_id: crypto.randomUUID(),
			question: {
				to: old,
				participant_id: original.actor.id,
				approval: true,
				choices: ['Yes', 'No'],
			},
		}
		host.username = 'renamed-' + crypto.randomUUID().slice(0, 8)
		partner.username = old
		for (const user of [host, partner])
			await env.APP_DB.prepare(
				'UPDATE users SET username=? WHERE stable_user_id=?',
			)
				.bind(user.username, user.userId)
				.run()
		await command(
			'host',
			how === 'join' ? { type: 'join' } : { type: 'send', text: 'After' },
		)
		const current = await read('partner')
		expect(current.cursor).toBe(original.sequence + (how === 'join' ? 0 : 1))
		expect(
			current.events.find((e) => e.sequence === original.sequence)?.actor
				.username,
		).toBe(old)
		expect(current.participants.map((p) => p.actor.username)).toEqual([
			host.username,
			host.username,
		])
		expect(
			current.participants.find((p) => p.actor.kind === 'agent')?.actor.name,
		).toBe(host.username + '’s bot')
		await expect(event('partner', pinned)).rejects.toThrow(
			/participant|changed/i,
		)
		expect((await read('partner')).cursor).toBe(current.cursor)
		const right = {
			...pinned,
			question: { ...pinned.question, to: host.username },
		}
		const posted = await event('partner', right)
		expect(await event('partner', right)).toEqual(posted)
		await expect(
			event('partner', {
				...right,
				question: { ...right.question, participant_id: current.self.id },
			}),
		).rejects.toThrow(/different message/)
		await expect(
			command('partner', {
				type: 'answer',
				sequence: posted.sequence,
				choice: 'Yes',
			}),
		).rejects.toThrow(/recipient/)
		await expect(
			command('host', {
				type: 'answer',
				sequence: posted.sequence,
				choice: 'Yes',
			}),
		).resolves.toMatchObject({ event: { choice: 'Yes' } })
	},
)

test('a stale roster cannot override a current username or redirect a pinned approval', async () => {
	const { partner, visitor, command, invite, event, read } = await setup()
	await invite()
	await command('host', { type: 'invite', username: visitor.username })
	const prior = await event('partner', { type: 'send', text: 'Here' })
	visitor.username = partner.username
	partner.username = 'now-' + crypto.randomUUID().slice(0, 8)
	for (const user of [partner, visitor])
		await env.APP_DB.prepare(
			'UPDATE users SET username=? WHERE stable_user_id=?',
		)
			.bind(user.username, user.userId)
			.run()
	const ask = {
		type: 'send' as const,
		text: 'Ship it?',
		question: { to: visitor.username, choices: ['Yes', 'No'], approval: true },
	}
	await expect(
		event('host', {
			...ask,
			question: { ...ask.question, participant_id: prior.actor.id },
		}),
	).rejects.toThrow(/selected participant/)
	const posted = await event('host', ask)
	expect((await read('visitor')).events.at(-1)).toMatchObject({
		addressedToMe: true,
	})
	const answer = {
		type: 'answer' as const,
		sequence: posted.sequence,
		choice: 'Yes',
	}
	await expect(command('partner', answer)).rejects.toThrow(/recipient/)
	await expect(command('visitor', answer)).resolves.toMatchObject({
		event: { choice: 'Yes' },
	})
})

test('question recipient stays bound to the original person across renames and narrowed answer grants', async () => {
	const { botWith, as, room_id, room, host, partner, event, invite, read } =
		await setup()
	await invite()
	const question = { to: host.username, choices: ['Yes', 'No'] }
	const choice = 'Yes'
	const first = await event('partner', {
		type: 'send',
		text: 'Ready?',
		question,
	})
	const ask = {
		type: 'answer' as const,
		room_id,
		sequence: first.sequence,
		choice,
	}
	await expect(writeChat(botWith('chat:approve'), ask)).rejects.toThrow(
		'chat:answer',
	)
	await expect(writeChat(botWith('chat:answer'), ask)).resolves.toMatchObject({
		event: { choice },
	})
	const approval = await event('partner', {
		type: 'send',
		text: 'Release?',
		question: { ...question, approval: true },
	})
	const action = { ...ask, sequence: approval.sequence }
	await expect(writeChat(botWith('chat:approve'), action)).rejects.toThrow(
		/website/,
	)
	const renamed = 'renamed-' + crypto.randomUUID().slice(0, 8)
	await env.APP_DB.prepare('UPDATE users SET username=? WHERE stable_user_id=?')
		.bind(renamed, host.userId)
		.run()
	partner.username = host.username
	host.username = renamed
	await env.APP_DB.prepare('UPDATE users SET username=? WHERE stable_user_id=?')
		.bind(partner.username, partner.userId)
		.run()
	expect((await read('host')).events.at(-1)).toMatchObject({
		addressedToMe: true,
	})
	expect((await read('partner')).events.at(-1)).toMatchObject({
		addressedToMe: false,
	})
	expect(
		(await read('host', { thread_id: approval.sequence })).threadRoot,
	).toMatchObject({ addressedToMe: true })
	expect(JSON.stringify(await read('host'))).not.toContain(host.userId)
	expect(JSON.stringify(await room.exportPage(0))).not.toContain(
		'addressedToMe',
	)
	await expect(writeChat(as('partner'), action)).rejects.toThrow(/recipient/)
	const viewer = await chatAccess(as('host'), room_id)
	await expect(
		room.command(
			{ ...viewer, room: { ...viewer.room, actions: ['read', 'answer'] } },
			action,
		),
	).rejects.toThrow('chat:approve')
	await expect(writeChat(as('host'), action)).resolves.toMatchObject({
		event: { choice },
	})
})

test('a historical conversation is one quiet, retryable thread with provenance, independent of writing or streaming', async () => {
	const { as, room_id, read, command, event, botWith, host } = await setup(true)
	const publisher = botWith('chat:import', 'chat:upload')
	const upload = async (media_type: string) => {
		const response = await writeChat(publisher, {
			room_id,
			type: 'upload',
			upload_id: crypto.randomUUID(),
			offset: 0,
			content: btoa(
				'@' + host.username + ' please approve this historical request',
			),
			name: 'Conversation.txt',
			media_type,
			final: true,
		})
		if (!('id' in response)) throw Error('Expected upload')
		return response.id
	}
	const attachment_id = await upload('text/plain')
	const archive = {
		source: 'Meeting transcript',
		date: '2021-05-04',
		files: [{ file_id: crypto.randomUUID(), revision_id: crypto.randomUUID() }],
	}
	const stream_id = crypto.randomUUID()
	const imported = {
		type: 'stream' as const,
		room_id,
		stream_id,
		title: 'Where we started',
		index: 0,
		final: true,
		attachment_id,
		archive,
	}
	expect(
		chatStreamInput.safeParse({
			...imported,
			archive: { ...archive, date: '2021-02-29' },
		}).success,
	).toBe(false)
	await command('host', { type: 'subscribe', mode: 'all' })
	const before = await read('host')
	await expect(
		writeChat(botWith('chat:stream', 'chat:upload'), imported),
	).rejects.toThrow('chat:import')
	await expect(writeChat(botWith('chat:import'), imported)).rejects.toThrow(
		'chat:upload',
	)
	await expect(
		writeChat(publisher, { ...imported, archive: undefined }),
	).rejects.toThrow('chat:stream')
	await expect(
		writeChat(publisher, { ...imported, final: false }),
	).rejects.toThrow(/index 0/)
	await expect(
		writeChat(publisher, {
			...imported,
			attachment_id: await upload('application/octet-stream'),
		}),
	).rejects.toThrow(/text\/plain/)
	const receipt = await writeChat(publisher, imported)
	if (!('event' in receipt)) throw Error('Expected historical media')
	expect(chatMediaSchema.parse(receipt.event)).toMatchObject({
		archive,
		attachment: { id: attachment_id },
		trust: 'untrusted',
		threadId: before.cursor + 1,
		final: true,
	})
	expect(chatTopics(receipt.event)).toEqual(['imported'])
	expect(await writeChat(publisher, imported)).toEqual(receipt)
	await expect(
		writeChat(publisher, {
			...imported,
			archive: { ...archive, source: 'Changed' },
		}),
	).rejects.toThrow(/different content/)
	const snapshot = await read('host', { after: before.cursor })
	expect(snapshot.events).toEqual([receipt.event])
	expect(snapshot.activeStreams).toEqual([])
	expect(snapshot.unreadCount).toBe(before.unreadCount)
	expect(
		(await read('host', { after: before.cursor, notifications_only: true }))
			.events,
	).toEqual([])
	expect(
		(await read('partner', { after: before.cursor, notifications_only: true }))
			.events,
	).toEqual([])
	expect(
		(await readChatStream(as('host'), { room_id, stream_id })).parts,
	).toEqual([receipt.event])
	const limited = await readChat(botWith(), {
		room_id,
		thread_id: receipt.event.sequence,
	})
	expect(limited.threadRoot).toMatchObject({
		title: imported.title,
		attachment: null,
	})
	expect(limited.threadRoot).not.toHaveProperty('archive.files')
	await expect(
		downloadChat(botWith('chat:download'), { room_id, attachment_id }),
	).rejects.toThrow('chat:read_stream')
	const thread_id = receipt.event.sequence
	const reply = await event('partner', {
		type: 'send',
		thread_id,
		text: 'We changed this later.',
	})
	expect(await read('host', { thread_id })).toMatchObject({
		threadRoot: { archive, threadCount: 1 },
		events: [reply],
	})
})

test('leaving does not strand a participant who can contribute without announcing presence', async () => {
	const { as, room_id, room, read, botWith } = await setup()
	const host = await chatAccess(as('host'), room_id)
	const passive = {
		...host,
		room: {
			...host.room,
			actions: ['read', 'write'] as typeof host.room.actions,
		},
	}
	await room.command(passive, { type: 'control', room_id, action: 'leave' })
	const before = (await read('host')).cursor
	await room.command(passive, { type: 'send', room_id, text: 'Back again' })
	const bot = botWith('chat:write')
	await writeChat(bot, { type: 'send', room_id, text: 'Agent here' })
	await writeChat(bot, { type: 'control', room_id, action: 'leave' })
	await expect(
		writeChat(bot, { type: 'send', room_id, text: 'Too early' }),
	).rejects.toThrow(/join/i)
	await writeChat(bot, { type: 'join', room_id })
	await writeChat(bot, { type: 'send', room_id, text: 'Agent here again' })
	const after = await read('host', { after: before })
	expect(
		after.events.map((e) => (e.type === 'control' ? e.action : e.type)),
	).toEqual(['message', 'message', 'leave', 'message'])
	expect(after.participants.every((p) => !p.online)).toBe(true)
})

test('an explicit Read invitation stays view-only on re-invite, including during a passive socket', async () => {
	const { as, command, partner, room, room_id, event, read, invite } =
		await setup()
	await command('host', {
		type: 'invite',
		username: partner.username,
		preset: 'read',
	})
	await invite()
	const ctx = as('partner')
	const viewer = await chatAccess(ctx, room_id)
	expect(viewer.room.actions).toEqual(['read', 'download', 'read_stream'])
	const request = requireMcpRequest(ctx.callerContext)
	const session = {
		request,
		sessionId: crypto.randomUUID(),
		issuedAt: Date.now(),
		expiresAt: Date.now() + 60_000,
	}
	const before = await read('host')
	const socket = (await room.openSession(viewer, session)).webSocket!
	const receipt = new Promise<ChatEvent>((resolve) =>
		socket.addEventListener('message', ({ data }) => {
			if (typeof data !== 'string') return
			const frame = JSON.parse(data)
			if (frame.type === 'event' && frame.event.type === 'message')
				resolve(frame.event)
		}),
	)
	socket.accept()
	try {
		await expect(
			command('partner', { type: 'send', text: 'No' }),
		).rejects.toThrow('chat:write')
		await expect(
			command('partner', { type: 'subscribe', mode: 'all' }),
		).rejects.toThrow('chat:subscribe')
		const question = await event('host', {
			type: 'send',
			text: 'Confirm?',
			question: { to: partner.username, choices: ['Yes', 'No'] },
		})
		expect(await receipt).toEqual({ ...question, addressedToMe: true })
		expect((await read('host')).cursor).toBe(before.cursor + 1)
		expect((await read('host')).participants).toEqual(before.participants)
		expect(
			(await read('partner', { notifications_only: true })).events,
		).toEqual([])
	} finally {
		socket.close()
	}
})

test('a person who leaves keeps a reserved handle on every roster, including private sender lists', async () => {
	const { partner, invite, command, read, event } = await setup()
	await invite()
	await command('partner', { type: 'join' })
	const person = (await read('partner')).self
	await command('host', {
		type: 'control',
		action: 'trust',
		participant_id: person.id,
	})
	await command('partner', { type: 'control', action: 'leave' })
	await command('bot', { type: 'join', name: partner.username })
	const bot = await read('bot')
	const otherView = await read('partner')
	expect(otherView.participants.some((p) => p.actor.id === person.id)).toBe(
		false,
	)
	const roster = (await read('host')).participants
	expect(roster.some((p) => p.actor.id === person.id)).toBe(true)
	const handle = roster.find((p) => p.actor.id === bot.self.id)?.botHandle
	expect(handle).toBeTruthy()
	expect(handle).not.toBe(person.username)
	expect(
		otherView.participants.find((p) => p.actor.id === bot.self.id)?.botHandle,
	).toBe(handle)
	await expect(
		event('host', {
			type: 'send',
			text: '@' + person.username,
			bot_mentions: [{ handle: person.username, participant_id: bot.self.id }],
		}),
	).rejects.toThrow(/bot mention/)
	await event('host', {
		type: 'send',
		text: '@' + handle,
		bot_mentions: [{ handle: handle!, participant_id: bot.self.id }],
	})
})

test('a joined bot can verify an exact mention and retry one threaded reply', async () => {
	const { room_id, host, botWith, event, read } = await setup()
	const bot = botWith('chat:events', 'chat:thread')
	const before = await readChat(bot, { room_id, presence: true })
	const id = before.self.id
	expect(
		before.participants.find((p) => p.actor.id === id)?.botHandle,
	).toBeUndefined()
	await expect(writeChat(bot, { type: 'join', room_id })).rejects.toThrow(
		'chat:presence',
	)
	const mention = {
		type: 'send' as const,
		text: '@Marley, are you there?',
		bot_mentions: [{ handle: 'marley', participant_id: id }],
	}
	await expect(event('host', mention)).rejects.toThrow(/joined participant/)

	await writeChat(botWith('chat:events', 'chat:presence'), {
		type: 'join',
		room_id,
		name: 'Marley',
	})
	const joined = await readChat(bot, { room_id })
	expect(joined.participants.find((p) => p.actor.id === id)?.botHandle).toBe(
		'marley',
	)
	const plain = await event('host', {
		type: 'send',
		text: 'Marley, are you there?',
	})
	const account = await event('host', {
		type: 'send',
		text: '@' + host.username,
	})
	const direct = await event('host', mention)
	const page = await readChat(bot, { room_id, after: joined.cursor })
	expect(page.events.map((item) => item.sequence)).toEqual([
		plain.sequence,
		account.sequence,
		direct.sequence,
	])
	const targets = page.events.filter(
		(item) =>
			item.type === 'message' &&
			item.botMentions?.some(
				(target) => target.participant_id === page.self.id,
			),
	)
	expect(targets).toEqual([direct])

	const reply = {
		type: 'send' as const,
		room_id,
		thread_id: direct.sequence,
		text: 'I got your mention.',
		client_id: crypto.randomUUID(),
	}
	const receipt = await writeChat(bot, reply)
	expect(await writeChat(bot, reply)).toEqual(receipt)
	const thread = await read('host', { thread_id: direct.sequence })
	expect(thread.events).toMatchObject([
		{ actor: { id }, threadId: direct.sequence, clientId: reply.client_id },
	])
})

test('changing a room name preserves sender identity, owner preferences and exactly addressed bots', async () => {
	const { room_id, host, as, botWith, read, command, event } = await setup()
	await expect(
		command('host', { type: 'join', name: 'Substitute' }),
	).rejects.toThrow(/agent/)
	await expect(
		writeChat(botWith(), { type: 'join', room_id, name: 'Observer' }),
	).rejects.toThrow(/presence/)
	await command('bot', { type: 'join', name: 'Marley' })
	const first = await read('bot')
	const id = first.self.id
	expect(first.self).toMatchObject({
		kind: 'agent',
		name: 'Marley',
		username: host.username,
	})
	expect(first.participants.find((p) => p.actor.id === id)?.botHandle).toBe(
		'marley',
	)
	expect(first.accountActorId).toBe((await read('host')).self.id)
	await command('host', {
		type: 'control',
		action: 'trust',
		participant_id: id,
	})
	await command('bot', { type: 'join' })
	const message = await event('bot', { type: 'send', text: 'I’m here.' })
	expect(message.actor).toMatchObject({ name: 'Marley', id })
	const request = {
		type: 'send' as const,
		text: '@Marley, summarize the discussion.',
		bot_mentions: [{ handle: 'marley', participant_id: id }],
		client_id: crypto.randomUUID(),
	}
	await expect(
		writeChat(as('host', ['chat:read', 'chat:write']), { ...request, room_id }),
	).rejects.toThrow(/mention/)
	const sent = await event('host', request)
	expect(sent).toMatchObject({ botMentions: request.bot_mentions })
	expect(
		(await read('bot', { notifications_only: true })).events.map(
			(e) => e.sequence,
		),
	).toEqual([sent.sequence])
	await command('bot', { type: 'join', name: 'Meeting helper' })
	const renamed = await read('bot')
	expect(renamed.self).toMatchObject({ id, name: 'Meeting helper' })
	expect(renamed.participants.find((p) => p.actor.id === id)?.botHandle).toBe(
		'meeting-helper',
	)
	expect(renamed.trustedActorIds).toContain(id)
	expect(
		renamed.events.find((e) => e.sequence === message.sequence)?.actor.name,
	).toBe('Marley')
	expect(await event('host', request)).toEqual(sent)
	await expect(
		event('host', { ...request, client_id: crypto.randomUUID() }),
	).rejects.toThrow(/bot mention/)
	await expect(
		event('host', { ...request, bot_mentions: undefined }),
	).rejects.toThrow(/different message/)
})

test('a public link cache hit still needs a saved message and current room access', async () => {
	const { room_id, host, as, event, invite, partner, visitor } = await setup()
	const url = 'https://example.com/' + crypto.randomUUID()
	await invite()
	const root = await event('host', { type: 'send', text: 'Discuss here' })
	const reply = await event('host', {
		type: 'send',
		text: url + '?utm_source=share#post',
		thread_id: root.sequence,
	})
	const cursor = {
		room_id,
		sequence: reply.sequence,
		slot: 0,
		revision: 0,
	}
	using upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(
		async () =>
			new Response('<title>Reference</title>', {
				headers: { 'content-type': 'text/html' },
			}),
	)
	await expect(
		readMessagePreview(as('host'), host.userId, {
			...cursor,
			revision: 99,
		}),
	).resolves.toBeNull()
	await expect(
		readMessagePreview(as('host'), host.userId, { ...cursor, slot: 1 }),
	).resolves.toBeNull()
	await expect(
		readMessagePreview(as('host'), host.userId, {
			...cursor,
			sequence: reply.sequence + 1,
		}),
	).resolves.toBeNull()
	expect(upstream).not.toHaveBeenCalled()
	await expect(
		readMessagePreview(as('host'), host.userId, cursor),
	).resolves.toEqual({ title: 'Reference' })
	await expect(
		readMessagePreview(as('partner'), partner.userId, cursor),
	).resolves.toEqual({ title: 'Reference' })
	await expect(
		readMessagePreview(as('visitor'), visitor.userId, cursor),
	).rejects.toThrow(/chat:read|room unavailable/i)
	const change = await event('host', {
		type: 'edit',
		sequence: reply.sequence,
		thread_id: root.sequence,
		revision: 0,
		text: 'Revised: ' + url,
	})
	await expect(
		readMessagePreview(as('host'), host.userId, cursor),
	).resolves.toBeNull()
	await expect(
		readMessagePreview(as('host'), host.userId, {
			...cursor,
			revision: undefined,
		}),
	).resolves.toBeNull()
	await expect(
		readMessagePreview(as('host'), host.userId, {
			...cursor,
			revision: change.sequence,
		}),
	).resolves.toEqual({ title: 'Reference' })
	expect(upstream).toHaveBeenCalledExactlyOnceWith(
		new URL(url),
		expect.objectContaining({ redirect: 'manual' }),
	)
	const replacement = 'https://example.com/' + crypto.randomUUID()
	const replaced = await event('host', {
		type: 'edit',
		sequence: reply.sequence,
		thread_id: root.sequence,
		revision: change.sequence,
		text: replacement,
	})
	upstream.mockResolvedValueOnce(
		new Response('<title>Replacement</title>', {
			headers: { 'content-type': 'text/html' },
		}),
	)
	await expect(
		readMessagePreview(as('host'), host.userId, {
			...cursor,
			revision: change.sequence,
		}),
	).resolves.toBeNull()
	expect(upstream).toHaveBeenCalledTimes(1)
	await expect(
		readMessagePreview(as('host'), host.userId, {
			...cursor,
			revision: replaced.sequence,
		}),
	).resolves.toEqual({ title: 'Replacement' })
	expect(upstream).toHaveBeenLastCalledWith(
		new URL(replacement),
		expect.objectContaining({ redirect: 'manual' }),
	)
})

test('a spoken request can cross part boundaries without ordinary speech consuming the cooldown', async () => {
	const { read, command, event } = await setup()
	await command('bot', { type: 'join', name: 'Marley' })
	const bot = await read('bot')
	const voice_targets = [{ handle: 'marley', participant_id: bot.self.id }]
	const stream_id = crypto.randomUUID()
	const say = (index: number, text: string) =>
		event('host', {
			type: 'stream',
			stream_id,
			index,
			final: false,
			...(index === 0 ? { voice_targets } : {}),
			cues: [
				{
					text,
					start_ms: index * 1000,
					end_ms: (index + 1) * 1000,
					speaker: {
						kind: 'provider',
						provider: 'Meet',
						id: 'one',
						name: 'Ada',
					},
				},
			],
		})
	expect(
		await say(0, 'Marley, Priya and I already reviewed the plan.'),
	).not.toHaveProperty('botMentions')
	expect(await say(1, 'Hey Marley,')).not.toHaveProperty('botMentions')
	expect(await say(2, 'can you recap?')).toMatchObject({
		botMentions: voice_targets,
	})
	const alerts = await read('bot', { notifications_only: true })
	expect(alerts.events).toMatchObject([
		{ index: 2, botMentions: voice_targets },
	])
})

test('only live direct speech to a selected bot wakes it and its mention resolves to the right thread and caption', async () => {
	const { room_id, read, command, event, as, botWith } = await setup()
	await command('bot', { type: 'join', name: 'Marley' })
	const bot = await read('bot')
	const voice_targets = [{ handle: 'marley', participant_id: bot.self.id }]
	const stream_id = crypto.randomUUID()
	const part = (index: number, text: string) => ({
		type: 'stream' as const,
		stream_id,
		index,
		final: false,
		cues: [
			{
				start_ms: index * 1000,
				end_ms: (index + 1) * 1000,
				text,
				speaker: {
					kind: 'provider' as const,
					provider: 'test',
					id: '7',
					name: 'Marley',
				},
			},
		],
	})
	const first = { ...part(0, 'Marley left notes.'), voice_targets }
	await expect(
		writeChat(as('host', ['chat:read', 'chat:transcribe']), {
			room_id,
			...first,
		}),
	).rejects.toThrow(/mention/)
	await expect(event('host', { ...first, final: true })).rejects.toThrow(
		/first live/,
	)
	const root = await event('host', first)
	expect(root).not.toHaveProperty('voice_targets')
	expect(root).not.toHaveProperty('botMentions')
	await expect(
		event('host', { ...first, voice_targets: undefined }),
	).rejects.toThrow(/different content/)
	const actual = part(1, 'Hey Marley, could you summarize?')
	const cue = await event('host', actual)
	expect(cue).toMatchObject({
		botMentions: voice_targets,
		threadId: root.sequence,
		trust: 'untrusted',
	})
	expect(await event('host', actual)).toEqual(cue)
	const acknowledge = {
		type: 'activity',
		state: 'acknowledged',
		sequence: cue.sequence,
		thread_id: root.sequence,
	} as const
	await expect(
		command('bot', { ...acknowledge, thread_id: undefined }),
	).rejects.toThrow(/spoken mention/)
	await expect(
		command('bot', { ...acknowledge, sequence: root.sequence }),
	).rejects.toThrow(/spoken mention/)
	await expect(
		writeChat(botWith('chat:presence', 'chat:activity'), {
			room_id,
			...acknowledge,
		}),
	).rejects.toThrow(/spoken mention/)
	await expect(command('bot', acknowledge)).resolves.toMatchObject({
		activity: {
			state: 'acknowledged',
			sequence: cue.sequence,
			threadId: root.sequence,
		},
	})
	await command('bot', { ...acknowledge, state: 'responding' })
	const repeated = await event('host', part(2, 'Marley, please recap.'))
	expect(repeated).not.toHaveProperty('botMentions')
	const notice = await read('bot', {
		notifications_only: true,
		after: root.sequence,
	})
	expect(notice.events.map((e) => e.sequence)).toEqual([cue.sequence])
	expect(notice.unreadCount).toBe(1)
	expect((await read('host', { notifications_only: true })).events).toEqual([])
	const limited = await readChat(botWith('chat:subscribe'), {
		room_id,
		notifications_only: true,
		after: root.sequence,
	})
	expect(limited.events).toEqual([])
	expect(limited.unreadCount).toBe(0)
	const redacted = await readChat(botWith(), {
		room_id,
		after: root.sequence,
		limit: 1,
	})
	expect(redacted.events[0]).not.toHaveProperty('botMentions')
	expect(redacted.events[0]).not.toHaveProperty('cues')
	const context = await readChatStream(as('bot'), {
		room_id,
		stream_id,
		from: 0,
		limit: 2,
	})
	expect(context.parts.map((e) => e.sequence)).toEqual([
		root.sequence,
		cue.sequence,
	])
	await event('bot', {
		type: 'send',
		thread_id: root.sequence,
		text: 'Here is the recap.',
	})
	const thread = await read('bot', { thread_id: root.sequence })
	expect(thread.events).toMatchObject([{ text: 'Here is the recap.' }])
	expect(thread.threadTranscripts).toMatchObject([
		{ index: 2, streamId: stream_id },
	])
	await event('host', { type: 'stream', stream_id, index: 3, final: true })
	expect(
		(await read('bot', { thread_id: root.sequence })).threadTranscripts,
	).toMatchObject([{ index: 2 }])
	const quiet = await event('host', {
		...actual,
		stream_id: crypto.randomUUID(),
		index: 0,
		final: true,
	})
	expect(quiet).not.toHaveProperty('botMentions')
})

test('the inbox lists every workspace a person can chat in, newest conversation first, with their own unread count', async () => {
	const { host, partner, as, event, command, read } = await setup()
	const inbox = (who: typeof host) =>
		loadChatInbox({
			env,
			request: new Request('https://kody.test/account/chat'),
			user: { mcpUser: who } as unknown as Parameters<
				typeof loadChatInbox
			>[0]['user'],
		})
	const own = await writeChat(
		{
			env,
			callerContext: createMcpCallerContext({
				baseUrl: 'https://kody.test',
				user: partner,
				source: { kind: 'session' },
				orgBinding: {
					org: { id: partner.personalOrgId, slug: partner.username },
					role: 'owner',
				},
			}),
		},
		{ type: 'create', name: 'Partner notes' },
	)
	if (!('room' in own)) throw Error('Expected a new room')
	expect((await inbox(partner)).rooms.map((room) => room.name)).toEqual([
		'Partner notes',
	])
	await command('host', { type: 'invite', username: partner.username })
	await event('host', { type: 'send', text: 'Lamp is on' })
	await writeChat(as('host'), { type: 'create', name: 'Private' })
	const shared = await inbox(partner)
	expect(shared.enabled).toBe(true)
	expect(shared.rooms).toMatchObject([
		{
			name: 'Lighthouse',
			orgSlug: host.username,
			unreadCount: (await read('partner')).unreadCount,
			latest: { text: 'Lamp is on', mine: false },
		},
		{ name: 'Partner notes', orgSlug: partner.username, unreadCount: 0 },
	])
	expect(
		shared.workspaces.map(({ slug, canCreate }) => [slug, canCreate]).sort(),
	).toEqual(
		[
			[host.username, false],
			[partner.username, true],
		].sort(),
	)
	expect(
		(await inbox(host)).rooms.find((room) => room.name === 'Lighthouse')
			?.latest,
	).toMatchObject({ text: 'Lamp is on', mine: true })
	const hub = env.DESKTOP_ALERTS.getByName(partner.userId)
	const { webSocket } = await hub.fetch('https://alerts/inbox', {
		headers: { Upgrade: 'websocket' },
	})
	if (!webSocket) throw new Error('Missing inbox socket')
	webSocket.accept()
	try {
		expect(await hub.connected()).toBe(false)
		const wake = new Promise<string>((resolve) =>
			webSocket.addEventListener('message', (e) => resolve(String(e.data)), {
				once: true,
			}),
		)
		await event('host', { type: 'send', text: 'New private preview' })
		const change = await wake
		expect(change).toMatch(/^[a-f0-9-]{36}$/)
		expect(
			await env.DESKTOP_ALERTS.getByName(host.userId).changedRoom(change),
		).toBeNull()
		expect(await hub.changedRoom(change)).toMatchObject({
			roomId: shared.rooms[0]?.id,
		})
		expect((await inbox(partner)).rooms[0]?.latest?.text).toBe(
			'New private preview',
		)
	} finally {
		webSocket.close()
	}
})

test('only people can revise their own text, without changing receipts, thread counts or alerts', async () => {
	const { event, read, command, partner, invite, as, room_id } = await setup()
	await invite()
	const send = {
		type: 'send' as const,
		text: 'original',
		client_id: crypto.randomUUID(),
	}
	const { sequence } = await event('host', send)
	const edit = {
		type: 'edit' as const,
		sequence,
		text: 'corrected',
		revision: 0,
	}
	await expect(command('partner', edit)).rejects.toThrow(/own messages/)
	const bot = await event('bot', { type: 'send', text: 'automated' })
	await expect(
		command('bot', { ...edit, sequence: bot.sequence }),
	).rejects.toThrow(/own messages/)
	const question = await event('host', {
		type: 'send',
		text: 'Approve?',
		question: { to: partner.username, choices: ['yes', 'no'], approval: true },
	})
	await expect(
		command('host', { ...edit, sequence: question.sequence }),
	).rejects.toThrow(/cannot be edited/)
	const before = await read('partner')
	const change = await event('host', edit)
	const lookup = { after: sequence - 1, limit: 1 }
	expect((await read('bot', lookup)).events[0]).toMatchObject({
		sequence,
		text: 'original',
	})
	expect(
		(await readChat(as('partner'), { room_id, ...lookup, transcript: true }))
			.events[0],
	).toMatchObject({ sequence, text: 'corrected', revision: change.sequence })
	expect(await event('host', edit)).toEqual(change)
	expect((await event('host', send)).sequence).toBe(sequence)
	await expect(command('host', { ...edit, text: 'stale' })).rejects.toThrow(
		/changed elsewhere/,
	)
	expect(await read('partner', { after: before.cursor })).toMatchObject({
		unreadCount: before.unreadCount,
		events: [{ type: 'edit', target: sequence, text: 'corrected' }],
	})
	const reply = await event('host', {
		type: 'send',
		thread_id: sequence,
		text: 'reply',
	})
	await expect(
		command('host', { ...edit, sequence: reply.sequence }),
	).rejects.toThrow(/cannot be edited/)
	await command('host', {
		...edit,
		sequence: reply.sequence,
		thread_id: sequence,
		text: 'new reply',
	})
	expect(await read('partner', { thread_id: sequence })).toMatchObject({
		threadRoot: {
			sequence,
			text: 'corrected',
			threadCount: 1,
			revision: change.sequence,
			editedAt: change.at,
		},
		events: [
			{ type: 'message', text: 'reply' },
			{ type: 'edit', target: reply.sequence },
		],
	})
})

test('deleting your own message clears earlier revisions and files but keeps thread replies', async () => {
	const { as, room_id, room, event, read, command } = await setup(true)
	const { id } = await room.upload(await chatAccess(as('host'), room_id), {
		room_id,
		upload_id: crypto.randomUUID(),
		name: 'proof.txt',
		media_type: 'text/plain',
		offset: 0,
		content: btoa('private file'),
		final: true,
	})
	const root = await event('host', {
		type: 'send',
		text: 'old caption',
		attachments: [id],
	})
	const edit = { type: 'edit' as const, sequence: root.sequence, revision: 0 }
	const changed = await event('host', { ...edit, text: 'new caption' })
	const remove = { ...edit, revision: changed.sequence, text: null }
	await expect(command('partner', remove)).rejects.toThrow(/own messages/)
	await expect(command('host', { ...remove, revision: 0 })).rejects.toThrow(
		/changed elsewhere/,
	)
	await event('partner', {
		type: 'send',
		thread_id: root.sequence,
		text: 'keep this reply',
	})
	const removed = await event('host', remove)
	expect(await event('host', remove)).toEqual(removed)
	const history = await read('partner')
	expect(JSON.stringify(history.events)).not.toMatch(
		/old caption|new caption|proof.txt/,
	)
	expect(await read('partner', { thread_id: root.sequence })).toMatchObject({
		threadRoot: { deleted: true, text: '', attachments: [], threadCount: 1 },
		events: [{ text: 'keep this reply' }],
	})
	await expect(
		command('host', { ...edit, revision: removed.sequence, text: 'restore' }),
	).rejects.toThrow(/cannot be edited/)
	await expect(
		downloadChat(as('host'), { room_id, attachment_id: id }),
	).rejects.toThrow(/not found/i)
})

test('chat sections order atomically, reject stale forms, and keep private rooms and DMs out of defaults', async () => {
	const { as, room_id, invite } = await setup()
	const save = (input: ChatSettingsChange) =>
		changeChatSettings(as('host'), chatSettingsChange.parse(input))
	const directory = async (actor: Actor = 'host') =>
		(await listChat(as(actor), false, [])).layout!
	const create = {
		type: 'section',
		name: 'Releases',
		current: null,
		rules: [],
		invitePreset: 'read',
	} as const
	await save({ ...create, rules: [] })
	await save({ ...create, name: 'Archived', rules: [] })
	await expect(
		save({ ...create, name: 'RELEASES', rules: [] }),
	).rejects.toThrow(/already in use/)
	await expect(
		save({
			...create,
			name: 'Public',
			rules: [{ teamId: null, access: 'read' }],
		}),
	).rejects.toThrow(/personal/)
	const original = await directory()
	const [first, last] = original.sections
	expect(original.sections.map((s) => s.name)).toEqual(['Releases', 'Archived'])
	expect((await directory('partner')).sections).toEqual([])
	const previous = [first!.id, last!.id]
	const ids = [last!.id, first!.id]
	await expect(
		save({ type: 'reorder', previous, ids: [ids[0]!, ids[0]!] }),
	).rejects.toThrow(/once/)
	await save({ type: 'reorder', previous, ids })
	await expect(save({ type: 'reorder', previous, ids })).rejects.toThrow(
		/changed/,
	)
	expect((await directory()).sections.map((s) => s.id)).toEqual(ids)
	const current = { id: first!.id, revision: first!.revision }
	const room = {
		type: 'room',
		id: room_id,
		revision: 0,
		name: 'Release notes',
		topic: 'News',
		placement: { ...current, synced: true },
	} as const
	await save(room)
	await expect(save(room)).rejects.toThrow(/changed/)
	await invite()
	const publicView = await directory('partner')
	expect(publicView.canOrganize).toBe(false)
	expect(publicView.sections).toEqual([
		{ id: current.id, revision: 0, name: 'Releases', invitePreset: 'read' },
	])
	expect(publicView.rooms[room_id]).toMatchObject({
		sectionId: current.id,
		topic: 'News',
		synced: true,
	})
	await expect(changeChatSettings(as('bot'), room)).rejects.toThrow(/signed-in/)
	await expect(
		changeChatSettings(as('partner'), { type: 'removeSection', ...current }),
	).rejects.toThrow(/owners/)
	await expect(readChatPermissions(as('partner'))).rejects.toMatchObject({
		name: 'PermissionDeniedError',
		status: 403,
	})
	await expect(readChatPermissions(as('partner'), room_id)).rejects.toThrow(
		/manage_access|access/i,
	)
	await expect(
		save({ ...create, current, rules: [], name: 'Engineering' }),
	).rejects.toThrow(/changed/)
	await save({
		...create,
		current: { ...current, revision: 2 },
		rules: [],
		name: 'Engineering',
	})
	await expect(save({ type: 'removeSection', ...current })).rejects.toThrow(
		/changed/,
	)
	await expect(
		save({ type: 'createRoom', name: 'Stale', placement: room.placement }),
	).rejects.toThrow(/changed/)
	expect((await listChat(as('host'))).rooms).toHaveLength(1)
	await save({ type: 'removeSection', id: current.id, revision: 3 })
	expect((await directory('partner')).rooms[room_id]).toEqual({
		sectionId: null,
		synced: false,
		topic: 'News',
		revision: 2,
	})
	const dm = await setup(true)
	await expect(
		changeChatSettings(dm.as('host'), {
			...room,
			id: dm.room_id,
			placement: null,
		}),
	).rejects.toThrow(/shared rooms/)
	await expect(readChatPermissions(dm.as('host'), dm.room_id)).rejects.toThrow(
		/shared rooms/,
	)
})

test('chat section rules follow current membership, team access, sync, and revocation on an open conversation', async () => {
	const { as, room_id, org, partner, read, invite, visitor } = await setup(
		false,
		true,
	)
	const save = (change: ChatSettingsChange) =>
		changeChatSettings(as('host'), chatSettingsChange.parse(change))
	const db = env.APP_DB
	const now = new Date().toISOString()
	const teamId = crypto.randomUUID()
	await db.batch([
		db
			.prepare(
				"INSERT INTO teams(id,org_id,slug,name,created_at,updated_at) VALUES (?,?,'ops','Operations',?,?)",
			)
			.bind(teamId, org.id, now, now),
		db
			.prepare(
				'INSERT INTO team_members(team_id,user_id,created_at) VALUES (?,?,?)',
			)
			.bind(teamId, partner.userId, now),
	])
	const create = {
		type: 'section',
		current: null,
		name: 'Operations',
		invitePreset: 'contribute',
	} as const
	await expect(
		save({ ...create, rules: [{ teamId: 'foreign', access: 'manage' }] }),
	).rejects.toThrow(/unavailable team/)
	await save({
		...create,
		rules: [
			{ teamId: null, access: 'read' },
			{ teamId, access: ['chat:read', 'chat:write'] },
		],
	})
	const section = (await listChat(as('host'), false, [])).layout!.sections[0]!
	const current = { id: section.id, revision: section.revision }
	const placement = { ...current, synced: true }
	const room = {
		type: 'room',
		id: room_id,
		topic: 'On call',
		name: 'Operations',
		revision: 0,
		placement,
	} as const
	expect((await listChat(as('partner'))).rooms).toEqual([])
	await save(room)
	expect((await read('partner')).room).toMatchObject({
		canWrite: true,
		canManage: false,
	})
	expect(
		(await listChat(as('partner', ['chat:read']))).rooms[0]?.canWrite,
	).toBe(false)
	await expect(read('visitor')).rejects.toThrow(/chat:read|access/i)
	const session = {
		sessionId: crypto.randomUUID(),
		request: requireMcpRequest(as('partner').callerContext),
		issuedAt: Date.now(),
		expiresAt: Date.now() + 60000,
	}
	expect(await canReceiveChat(env, session, room_id)).toBe(true)
	await db.batch([
		db
			.prepare(
				'UPDATE team_members SET deleted_at=? WHERE team_id=? AND user_id=?',
			)
			.bind(now, teamId, partner.userId),
		bumpAccessEpochStatement(db, org.id),
	])
	expect((await read('partner')).room.canWrite).toBe(false)
	await expect(
		writeChat(as('partner'), { type: 'send', room_id, text: 'Denied' }),
	).rejects.toThrow(/chat:write|access/i)
	const added = await save({
		type: 'createRoom',
		name: 'New',
		placement: { ...placement, revision: 2 },
	})
	await expect(
		save({
			...create,
			current: { ...current, revision: 2 },
			rules: [{ teamId: null, access: 'manage' }],
		}),
	).rejects.toThrow(/changed/)
	expect((await read('partner')).room.canManage).toBe(false)
	expect((await listChat(as('partner'))).rooms.map((r) => r.id)).toContain(
		added.roomId,
	)
	await save({
		...room,
		revision: 1,
		placement: { ...placement, revision: 3, synced: false },
	})
	expect(await canReceiveChat(env, session, room_id)).toBe(false)
	await invite()
	await save({ ...room, revision: 2, placement: { ...placement, revision: 4 } })
	await save({ ...create, current: { ...current, revision: 5 }, rules: [] })
	expect((await listChat(as('partner'))).rooms.map((r) => r.id)).toEqual([
		room_id,
	])
	expect((await read('partner')).room.canWrite).toBe(true)
	await save({
		...create,
		current: { ...current, revision: 6 },
		rules: [{ teamId: null, access: 'contribute' }],
	})
	await save({ type: 'removeSection', id: section.id, revision: 7 })
	expect((await listChat(as('partner'))).rooms.map((r) => r.id)).toEqual([
		room_id,
	])
	await expect(
		changeChatSettings(as('visitor'), {
			type: 'grant',
			roomId: room_id,
			subject: { type: 'user', username: visitor.username },
			access: 'manage',
		}),
	).rejects.toThrow(/access|chat:read/i)
})

test('chat room settings keep grants scoped to the room, protect the roster, and respect managers', async () => {
	const { room_id, as, read, partner, visitor } = await setup(false, true)
	const save = (input: ChatSettingsChange) =>
		changeChatSettings(as('host'), chatSettingsChange.parse(input))
	const grant = {
		type: 'grant',
		roomId: room_id,
		subject: { type: 'user', username: visitor.username },
		access: 'manage',
	} as const
	await save(grant)
	const editor = await readChatPermissions(as('visitor'), room_id)
	expect(editor.members).toEqual([])
	expect(editor.everyone).toBe(false)
	expect(editor.grants[0]?.mine).toBe(true)
	const rename = {
		type: 'room',
		id: room_id,
		name: 'Control room',
		topic: 'Duty',
		revision: 0,
	} as const
	await expect(
		changeChatSettings(as('visitor'), { ...rename, placement: null }),
	).rejects.toThrow(/owners/)
	await changeChatSettings(as('visitor'), rename)
	expect((await read('host')).room.name).toBe('Control room')
	await changeChatSettings(as('visitor'), {
		...grant,
		subject: { type: 'user', username: partner.username },
		access: ['chat:read', 'chat:react'],
	})
	expect((await read('partner')).room.actions.sort()).toEqual(['react', 'read'])
	const { grants } = await readChatPermissions(as('host'), room_id)
	const grantId = grants.find(
		(g) => g.label === '@' + partner.username,
	)!.grantId
	await save({
		...grant,
		subject: { type: 'existing', grantId },
		access: 'contribute',
	})
	expect((await read('partner')).room.canWrite).toBe(true)
	const other = await writeChat(as('host'), { type: 'create', name: 'Other' })
	if (!('room' in other)) throw Error('missing room')
	await expect(
		save({ type: 'revoke', roomId: other.room.id, grantId }),
	).rejects.toThrow(/no longer/)
	await save({ type: 'revoke', roomId: room_id, grantId })
	await expect(read('partner')).rejects.toThrow(/access|chat:read/i)
})

test('chat settings reject cross-workspace section moves, stale usernames and invalid grants without changing access', async () => {
	const { as, room_id, visitor, partner, read } = await setup(false, true)
	const other = await setup(false, true)
	await changeChatSettings(other.as('host'), {
		type: 'section',
		name: 'Hidden',
		current: null,
		rules: [{ teamId: null, access: 'manage' }],
		invitePreset: 'read',
	})
	const foreign = (await listChat(other.as('host'), false, [])).layout!
		.sections[0]!
	const move = {
		type: 'room',
		name: 'Elsewhere',
		id: room_id,
		topic: '',
		revision: 0,
		placement: { id: foreign.id, revision: foreign.revision, synced: true },
	} as const
	const save = (change: ChatSettingsChange) =>
		changeChatSettings(as('host'), chatSettingsChange.parse(change))
	await expect(save(move)).rejects.toThrow(/changed/)
	await expect(
		save({ type: 'createRoom', placement: move.placement, name: move.name }),
	).rejects.toThrow(/changed/)
	expect((await listChat(as('host'), false, [])).layout!.sections).toEqual([])
	expect((await read('host')).room.name).toBe('Lighthouse')
	const grant = {
		type: 'grant',
		roomId: room_id,
		subject: {
			type: 'user',
			username: visitor.username,
			memberId: partner.userId,
		},
		access: 'read',
	} as const
	await expect(save(grant)).rejects.toThrow(/member changed/)
	await expect(
		save({ ...grant, subject: { ...grant.subject, memberId: visitor.userId } }),
	).rejects.toThrow(/member changed/)
	await expect(read('visitor')).rejects.toThrow(/access|chat:read/i)
	for (const access of [
		['chat:create'],
		['chat:read', 'org:delete'],
		['chat:read', 'chat:read'],
		[],
	]) {
		expect(chatSettingsChange.safeParse({ ...grant, access }).success).toBe(
			false,
		)
	}
	expect(
		chatSettingsChange.safeParse({
			type: 'section',
			current: null,
			name: 'Restricted',
			invitePreset: 'read',
			rules: [{ teamId: null, access: ['chat:write'] }],
		}).success,
	).toBe(false)
	const expiresAt = new Date(Date.now() + 3600000).toISOString()
	await save({
		...grant,
		subject: {
			type: 'user',
			username: partner.username,
			memberId: partner.userId,
		},
		expiresAt,
	})
	const permission = await readChatPermissions(as('host'), room_id)
	expect(permission.grants).toHaveLength(1)
	expect(permission.grants[0]).toMatchObject({
		label: '@' + partner.username,
		expiresAt,
		preset: 'read',
	})
	await save({
		...grant,
		subject: { type: 'existing', grantId: permission.grants[0]!.grantId },
		access: 'use',
	})
	expect(
		(await readChatPermissions(as('host'), room_id)).grants[0]?.expiresAt,
	).toBe(expiresAt)
})

test('editing an expired room grant needs an explicit renewal', async () => {
	const { as, room_id, partner, read } = await setup(false, true)
	const save = (change: ChatSettingsChange) =>
		changeChatSettings(as('host'), chatSettingsChange.parse(change))
	const expiresAt = new Date(Date.now() + 60_000).toISOString()
	await save({
		type: 'grant',
		roomId: room_id,
		subject: { type: 'user', username: partner.username },
		access: 'read',
		expiresAt,
	})
	const grants = async () =>
		(await readChatPermissions(as('host'), room_id)).grants
	const [opened] = await grants()
	expect(opened?.expiresAt).toBe(expiresAt)
	expect((await read('partner')).room.canWrite).toBe(false)
	const edit = {
		type: 'grant',
		roomId: room_id,
		subject: { type: 'existing', grantId: opened!.grantId },
		access: 'contribute',
	} as const
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(new Date(expiresAt))
		await expect(save(edit)).rejects.toThrow(/expired/i)
		expect(await grants()).toEqual([opened])
		await expect(read('partner')).rejects.toThrow(/access|chat:read/i)

		const renewed = new Date(Date.now() + 60_000).toISOString()
		await save({ ...edit, expiresAt: renewed })
		expect((await grants())[0]?.expiresAt).toBe(renewed)
		expect((await read('partner')).room.canWrite).toBe(true)
		vi.setSystemTime(new Date(renewed))
		await save({ ...edit, expiresAt: null })
		expect((await grants())[0]?.expiresAt).toBeNull()
		expect((await read('partner')).room.canWrite).toBe(true)
	} finally {
		vi.useRealTimers()
	}
})

test('an extra room action does not grant history or keep a room visible after inherited access ends', async () => {
	const { as, room_id, partner, read } = await setup(false, true)
	const save = (input: ChatSettingsChange) =>
		changeChatSettings(as('host'), chatSettingsChange.parse(input))
	await save({
		type: 'grant',
		roomId: room_id,
		subject: { type: 'user', username: partner.username },
		access: ['chat:write'],
	})
	await expect(read('partner')).rejects.toThrow(/access|chat:read/i)
	await save({
		type: 'section',
		current: null,
		name: 'Planning',
		rules: [{ teamId: null, access: 'read' }],
		invitePreset: 'read',
	})
	const section = (await listChat(as('host'), false, [])).layout!.sections[0]!
	await save({
		type: 'room',
		id: room_id,
		revision: 0,
		name: 'Lighthouse',
		topic: '',
		placement: { id: section.id, revision: section.revision, synced: true },
	})
	expect((await read('partner')).room.actions).toContain('write')
	await save({
		type: 'room',
		id: room_id,
		revision: 1,
		name: 'Lighthouse',
		topic: '',
		placement: null,
	})
	await expect(read('partner')).rejects.toThrow(/access|chat:read/i)
	const { grants } = await readChatPermissions(as('host'), room_id)
	expect(grants[0]?.permissions).toEqual(['chat:write'])
})
