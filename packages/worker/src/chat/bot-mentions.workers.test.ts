import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { ChatViewer } from './access.ts'
import { ChatCommands } from './commands.ts'
import { ChatHistory } from './history.ts'
import type { ChatNoticeQueueMessage } from './notifications.ts'
import { ChatMembers } from './participants.ts'

function participants(sql: SqlStorage) {
	const members = new ChatMembers(sql)
	const room: ChatViewer['room'] = {
		id: crypto.randomUUID(),
		orgSlug: 'acme',
		name: 'Planning',
		kind: 'room',
		createdAt: new Date().toISOString(),
		href: '/chat',
		actions: ['read', 'write', 'mention', 'subscribe'],
		canManage: false,
		canWrite: true,
	}
	function join(username: string, id: string, profile?: string): ChatViewer {
		const viewer: ChatViewer = {
			orgId: ownerIdFromStored('acme'),
			room,
			userId: personIdFromStored(username),
			actor: {
				id: id.repeat(32),
				username,
				name: profile ?? username,
				kind: profile ? 'agent' : 'human',
				source: profile ? 'mcp-oauth' : 'website',
				profile: profile ?? null,
			},
		}
		members.join(viewer)
		return viewer
	}
	return {
		sender: join('alice', 'a'),
		owner: join('bob', 'b'),
		editor: join('bob', 'c', 'editor'),
		reviewer: join('bob', 'd', 'reviewer'),
		planner: join('casey', 'e', 'planner'),
	}
}

function post(
	history: ChatHistory,
	sender: ChatViewer,
	bots: Array<ChatViewer>,
	people: Array<string> = [],
	clientId?: string,
) {
	const commands = new ChatCommands(history, new ChatMembers(history.sql), {
		claim: () => [],
	})
	const handles = [...bots.map(({ actor }) => actor.name), ...people]
	const result = commands.apply(
		sender,
		{
			type: 'send',
			room_id: sender.room.id,
			client_id: clientId,
			text: handles.map((name) => '@' + name).join(' '),
			...(bots.length && {
				bot_mentions: bots.map(({ actor }) => ({
					handle: actor.name,
					participant_id: actor.id,
				})),
			}),
		},
		{ mentions: people },
	)
	if (!('event' in result) || result.event?.type !== 'message')
		throw new Error('Expected a message')
	return result.event.sequence
}

test('reopening a room keeps account alerts and applies seen, mute and all independently to each bot', async () => {
	const stub = env.CHAT_ROOM.get(env.CHAT_ROOM.newUniqueId())
	await runInDurableObject(stub, (_, { storage: { sql } }) => {
		const prior = new ChatHistory(sql)
		const { sender, owner, editor, reviewer } = participants(sql)
		const legacy = post(prior, sender, [], [owner.userId])
		prior.inbox.markSeen(editor, legacy, prior.head)
		// Existing rooms have only the account projection and subscriptions.
		sql.exec('DROP TABLE actor_alerts')
		const history = new ChatHistory(sql)
		const { inbox } = history
		const feed = (viewer: ChatViewer) =>
			history
				.page({ notifications_only: true, after: 0 }, viewer)
				.events.map((event) => event.sequence)
		const first = post(history, sender, [editor])
		expect(feed(owner)).toEqual([legacy])
		expect(feed(reviewer)).toEqual([legacy])
		expect(feed(editor)).toEqual([legacy, first])
		expect(inbox.unread(editor)).toBe(1)
		expect(inbox.unread(owner)).toBe(1)
		const both = post(history, sender, [editor, reviewer], [owner.userId])
		expect(feed(editor)).toEqual([legacy, first, both])
		expect(inbox.unread(editor)).toBe(2)
		expect(feed(owner)).toEqual([legacy, both])
		expect(feed(reviewer)).toEqual([legacy, both])
		inbox.subscribe(reviewer, 'all', history.head)
		inbox.subscribe(editor, 'muted', history.head)
		const muted = post(history, sender, [editor])
		expect(feed(editor)).toEqual([])
		expect(feed(reviewer)).toEqual([legacy, both, muted])
		inbox.subscribe(reviewer, 'mentions', history.head)
		inbox.subscribe(editor, 'mentions', history.head)
		expect(inbox.unread(editor)).toBe(0)
		const next = post(history, sender, [editor, reviewer])
		expect(feed(editor)).toEqual([next])
		expect(feed(reviewer)).toEqual([legacy, both, next])
		expect(feed(owner)).toEqual([legacy, both])
		expect(
			feed({ ...editor, room: { ...editor.room, actions: ['read'] } }),
		).toEqual([])
	})
})

test('outbox keeps bot routes off the browser channel and deduplicates mixed audiences across batches', async () => {
	const stub = env.CHAT_ROOM.get(env.CHAT_ROOM.newUniqueId())
	await runInDurableObject(stub, async (_, { storage: { sql } }) => {
		const history = new ChatHistory(sql)
		const { sender, owner, editor, reviewer, planner } = participants(sql)
		const clientId = crypto.randomUUID()
		const exact = post(history, sender, [editor, reviewer], [], clientId)
		expect(post(history, sender, [editor, reviewer], [], clientId)).toBe(exact)
		const mixed = post(history, sender, [editor, planner], [owner.userId])
		const people = Array.from({ length: 99 }, (_, i) => `person-${i}`)
		const full = post(
			history,
			sender,
			[editor, planner],
			[...people, owner.userId, owner.userId],
		)
		history.inbox.subscribe(owner, 'all', history.head)
		const broadcast = post(history, sender, [reviewer])
		const browser = sql
			.exec<{ notice: string }>(
				"SELECT notice FROM outbox WHERE json_extract(notice,'$.channel')='browser' ORDER BY id",
			)
			.toArray()
			.map(({ notice }) => JSON.parse(notice).data)
		expect(browser).toMatchObject([
			{ sequence: mixed, recipientUserIds: ['bob'], reason: 'mention' },
			{
				sequence: full,
				recipientUserIds: [...people, 'bob'],
				reason: 'mention',
			},
			{ sequence: broadcast, recipientUserIds: ['bob'], reason: 'message' },
		])
		const mentions: Array<ChatNoticeQueueMessage> = []
		await history.outbox.flush({
			PACKAGE_EVENTS_DISPATCH_QUEUE: {
				async send(body: ChatNoticeQueueMessage) {
					if (body.topic === 'chat.mention') mentions.push(body)
				},
			},
		} as unknown as Env)
		const edit = { userId: 'bob', actorId: editor.actor.id }
		const review = { userId: 'bob', actorId: reviewer.actor.id }
		const plan = { userId: 'casey', actorId: planner.actor.id }
		expect(mentions[0]!.recipientActors).toHaveLength(2)
		expect(
			mentions.map(({ sequence, recipientUserIds, recipientActors }) => ({
				sequence,
				recipientUserIds,
				recipientActors,
			})),
		).toEqual([
			{
				sequence: exact,
				recipientActors: expect.arrayContaining([edit, review]),
			},
			{ sequence: mixed, recipientUserIds: ['bob'], recipientActors: [plan] },
			{ sequence: full, recipientUserIds: [...people, 'bob'] },
			{ sequence: full, recipientActors: [plan] },
			{ sequence: broadcast, recipientActors: [review] },
		])
	})
})
