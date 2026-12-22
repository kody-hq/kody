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
import { expect, test } from 'vitest'
import { createMcpCallerContext, toMcpCallerContextWire } from '#mcp/context.ts'
import { revokeAuthSessions } from '#app/auth-session-revocation.ts'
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
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { canReceiveChat, chatAccess, chatActor } from './access.ts'
import { ChatOutbox, chatTopics } from './outbox.ts'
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

async function setup(direct = false) {
	const migrations = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
		TEST_AUDIT_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, migrations.TEST_MIGRATIONS)
	await applyD1Migrations(env.AUDIT_DB, migrations.TEST_AUDIT_MIGRATIONS)
	const host = await person('host')
	const partner = await person('partner')
	const visitor = await person('visitor')
	const org = { id: host.personalOrgId, slug: host.username }
	function as(actor: Actor): CapabilityContext {
		const user =
			actor === 'partner' ? partner : actor === 'visitor' ? visitor : host
		return {
			env,
			callerContext: createMcpCallerContext({
				baseUrl: 'https://kody.test',
				user,
				source:
					actor === 'bot'
						? { kind: 'api-token', tokenId: 'test-chat-agent' }
						: { kind: 'session' },
				orgBinding: { org, role: user === host ? 'owner' : null },
			}),
		}
	}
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
		room,
		room_id,
		read,
		command,
		event,
		invite,
	}
}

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
		question,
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

test.each(['room grant', 'browser session'])(
	'a live browser loses its socket before delivery after revocation of the %s',
	async (revoked) => {
		const { invite, as, partner, org, room_id, room, event } = await setup()
		await invite()
		const ctx = as('partner')
		const viewer = await chatAccess(ctx, room_id)
		const request = ctx.callerContext.request!
		const session = {
			request,
			sessionId: crypto.randomUUID(),
			issuedAt: Date.now(),
			expiresAt: Date.now() + 60_000,
		}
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
			if (revoked === 'browser session') {
				await revokeAuthSessions(env.APP_DB, [
					{ personId: partner.userId, sessionId: session.sessionId },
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
