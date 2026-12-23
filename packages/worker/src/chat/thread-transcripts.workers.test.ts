import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import type { ChatAction, ChatCue } from '#universal/kody-chat.ts'
import type { ChatViewer } from './access.ts'
import { ChatCommands } from './commands.ts'
import { ChatHistory } from './history.ts'
import { ChatMembers } from './participants.ts'
import { chatRoomRpc } from './room-client.ts'
import { voiceMentions } from './voice-mentions.ts'
import type { ChatNoticeQueueMessage } from './notifications.ts'

function meeting() {
	const room_id = crypto.randomUUID()
	const orgId = ownerIdFromStored('acme')
	const viewer: ChatViewer = {
		orgId,
		userId: personIdFromStored('writer'),
		actor: {
			id: 'a'.repeat(32),
			username: 'writer',
			name: 'writer',
			source: 'website',
			kind: 'human',
			profile: null,
		},
		room: {
			id: room_id,
			orgSlug: 'acme',
			name: 'Meeting',
			kind: 'room',
			createdAt: new Date().toISOString(),
			href: '/chat',
			actions: [
				'read',
				'read_stream',
				'stream',
				'transcribe',
				'import',
				'write',
				'thread',
				'mention',
				'subscribe',
			],
			canWrite: true,
			canManage: false,
		},
	}
	const bot: ChatViewer = {
		...viewer,
		actor: {
			...viewer.actor,
			id: 'b'.repeat(32),
			kind: 'agent',
			name: 'Editor',
			source: 'api-token',
		},
	}
	const reader: ChatViewer = {
		...viewer,
		room: { ...viewer.room, actions: ['read'] },
	}
	const stub = env.CHAT_ROOM.get(
		env.CHAT_ROOM.idFromName(`${orgId}:chat:${room_id}:v1`),
	)
	return {
		room_id,
		viewer,
		bot,
		reader,
		stub,
		room: chatRoomRpc(env, orgId, room_id),
	}
}

function publisher(sql: SqlStorage, viewer: ChatViewer) {
	const history = new ChatHistory(sql)
	const archiveId = crypto.randomUUID()
	const commands = new ChatCommands(history, new ChatMembers(sql), {
		claim: (_, ids) =>
			ids.map((id) => ({
				id,
				name: 'Meeting',
				mediaType: id === archiveId ? 'text/plain' : 'audio/webm',
				bytes: 100,
			})),
	})
	function part(
		input: Partial<Extract<ChatAction, { type: 'stream' }>>,
		writer = viewer,
	) {
		const result = commands.apply(writer, {
			type: 'stream',
			room_id: viewer.room.id,
			stream_id: crypto.randomUUID(),
			index: 0,
			final: false,
			...input,
		})
		if (!('event' in result) || result.event?.type !== 'media')
			throw new Error('Expected a stream part')
		return result.event
	}
	return { history, commands, part, archiveId }
}

function cues(text: string): Array<ChatCue> {
	return [{ start_ms: 0, end_ms: 500, text, speaker: { kind: 'unknown' } }]
}

test('a restored room rearms spoken notices when an older publisher spent its alarm', async () => {
	const { viewer, bot, stub, room_id } = meeting()
	const request = await runInDurableObject(stub, async (_, { storage }) => {
		const { sql } = storage
		const { part, commands } = publisher(sql, viewer)
		sql.exec(
			'INSERT INTO room(singleton,org_id,room_id) VALUES (1,?,?)',
			viewer.orgId,
			room_id,
		)
		commands.join(bot)
		const request = part({
			cues: cues('Hey Editor, can you recap?'),
			voice_targets: [{ handle: 'editor', participant_id: bot.actor.id }],
		})
		expect(request.botMentions).toHaveLength(1)
		sql.exec('DELETE FROM outbox')
		await storage.deleteAlarm()
		return request
	})
	await evictDurableObject(stub)
	await runInDurableObject(stub, async (_, { storage }) => {
		expect(await storage.getAlarm()).not.toBeNull()
		const sent: Array<ChatNoticeQueueMessage> = []
		const { outbox } = new ChatHistory(storage.sql)
		await outbox.flush({
			PACKAGE_EVENTS_DISPATCH_QUEUE: {
				async send(message: ChatNoticeQueueMessage) {
					sent.push(message)
				},
			},
		} as unknown as Env)
		expect(sent).toMatchObject([
			{
				topic: 'chat.transcript',
				sequence: request.sequence,
				media: { has_callout: true },
			},
			{
				topic: 'chat.mention',
				sequence: request.sequence,
				recipientActors: [{ actorId: bot.actor.id }],
			},
		])
		expect(outbox.pending()).toBe(false)
		await storage.deleteAlarm()
	})
})

test('only fresh, deliberate requests mark the transcript cursor for a router, once per bot', async () => {
	const { viewer, bot, stub } = meeting()
	await runInDurableObject(stub, async (_, { storage: { sql } }) => {
		const { part, commands, history } = publisher(sql, viewer)
		commands.join(bot)
		const targets = [{ handle: 'editor', participant_id: bot.actor.id }]
		const first = part({
			cues: cues('The editor reviewed the plan.'),
			voice_targets: targets,
		})
		const stream = first.streamId
		const request = cues('Hey Editor, please summarize.')
		const next = part({ stream_id: stream, index: 1, cues: request })
		expect(next.botMentions).toEqual(targets)
		// Readers from before spoken requests only remove cues and attachments.
		// Even their raw event JSON must never contain a spoken recipient.
		const row = sql
			.exec<{ event: string }>(
				'SELECT event FROM events WHERE sequence=?',
				next.sequence,
			)
			.one()
		expect(JSON.parse(row.event)).not.toHaveProperty('botMentions')
		expect(row.event).not.toContain(bot.actor.id)
		expect(history.event(next.sequence)).toEqual(next)
		expect(history.page({ after: first.sequence }).events).toEqual([next])
		expect(part({ stream_id: stream, index: 1, cues: request })).toEqual(next)
		const sent: Array<ChatNoticeQueueMessage> = []
		await history.outbox.flush({
			PACKAGE_EVENTS_DISPATCH_QUEUE: {
				async send(message: ChatNoticeQueueMessage) {
					sent.push(message)
				},
			},
		} as unknown as Env)
		const marked = sent.filter((item) => item.media?.has_callout)
		expect(marked).toMatchObject([
			{
				topic: 'chat.transcript',
				threadId: first.sequence,
				sequence: next.sequence,
				media: { stream_id: stream, part_index: 1 },
			},
		])
		expect(JSON.stringify(marked)).not.toContain(bot.actor.id)
		expect(JSON.stringify(sent)).not.toContain('summarize')
		expect(sent.filter((item) => item.topic === 'chat.mention')).toMatchObject([
			{ recipientActors: [{ actorId: bot.actor.id }] },
		])
		const call = (elapsed: number, canMention = true) =>
			voiceMentions({
				members: commands.members,
				stream,
				cues: request,
				canMention,
				publisher: viewer.actor.id,
				now: Date.parse(next.at) + elapsed,
			})
		expect(call(29_999)).toBeUndefined()
		expect(call(30_000, false)).toBeUndefined()
		expect(call(30_000)).toEqual(targets)
		expect(call(100_000)).toBeUndefined()
		bot.room = { ...bot.room, actions: [...bot.room.actions, 'presence'] }
		commands.join(bot, 'Review helper')
		const other = { ...bot, actor: { ...bot.actor, id: 'c'.repeat(32) } }
		commands.join(other, 'Editor')
		expect(call(65_000)).toBeUndefined()
	})
})

test('a late caption can still be saved after its recording closes without reviving spoken requests', async () => {
	const { viewer, bot, stub } = meeting()
	await runInDurableObject(stub, (_, { storage: { sql } }) => {
		const { part, commands } = publisher(sql, viewer)
		commands.join(bot)
		const source = part({ attachment_id: crypto.randomUUID() })
		const targets = [{ handle: 'editor', participant_id: bot.actor.id }]
		const first = part({
			source_stream_id: source.streamId,
			cues: cues('Welcome'),
			voice_targets: targets,
		})
		const end = part({ stream_id: source.streamId, index: 1, final: true })
		const send = (stream: string, firstPart = false) =>
			voiceMentions({
				members: commands.members,
				stream,
				source: source.streamId,
				targets: firstPart ? targets : undefined,
				cues: cues('Editor, please summarize.'),
				canMention: true,
				publisher: viewer.actor.id,
				now: Date.parse(end.at) + 31_000,
			})
		expect(send(first.streamId)).toBeUndefined()
		expect(() => send(crypto.randomUUID(), true)).toThrow(
			/only available during a live meeting/,
		)
	})
})

test('a recording keeps separate live, expired and restarted caption streams in last-part order', async () => {
	const { room_id, viewer, bot, reader, stub, room } = meeting()
	const source = await runInDurableObject(stub, (_, { storage: { sql } }) =>
		publisher(sql, viewer).part({ attachment_id: crypto.randomUUID() }),
	)
	const input = { room_id, thread_id: source.sequence }
	const before = await room.read(viewer, input)
	expect(before.threadRoot).toEqual(source)
	expect(before).not.toHaveProperty('threadTranscripts')

	const { latest, parallel, restart, recording } = await runInDurableObject(
		stub,
		(_, { storage: { sql } }) => {
			const { part, commands } = publisher(sql, viewer)
			const source_stream_id = source.streamId
			const first = part({ source_stream_id, cues: cues('First') }, bot)
			const latest = part(
				{ stream_id: first.streamId, index: 1, cues: cues('Before expiry') },
				bot,
			)
			const parallel = part({ source_stream_id, cues: cues('Parallel') })
			commands.interrupt(bot.actor.id)
			const restart = part({ source_stream_id, cues: cues('Reconnected') }, bot)
			const recording = part({
				stream_id: source_stream_id,
				index: 1,
				final: true,
			})
			return { latest, parallel, restart, recording }
		},
	)
	const after = await room.read(viewer, { ...input, after: before.cursor })
	expect(after).toMatchObject({
		threadRoot: recording,
		events: [],
		hasMore: false,
		cursor: recording.sequence,
	})
	expect(after.threadTranscripts).toEqual([
		parallel,
		{ ...latest, final: true, interrupted: true },
		restart,
	])
	expect(
		await room.streamParts(viewer, latest.streamId, latest.index, 5),
	).toMatchObject({
		parts: [latest, { index: 2, interrupted: true, final: true }],
		final: true,
	})
	const limited = await room.read(reader, input)
	expect(limited.threadRoot).toMatchObject({ streamId: source.streamId })
	expect(limited).not.toHaveProperty('threadTranscripts')
	expect(limited.activeStreams).toEqual([])
	expect(JSON.stringify(limited)).not.toContain('Before expiry')
	const shown = await room.read(viewer, { room_id, transcript: true })
	expect(
		shown.events.find(
			(e) => e.type === 'media' && e.streamId === latest.streamId,
		),
	).toMatchObject({ captionPreview: latest.cues!.at(-1)!.text })
	expect(
		JSON.stringify(await room.read(reader, { room_id, transcript: true })),
	).not.toContain('captionPreview')
	const log = await room.read(viewer, { room_id, after: 0 })
	expect(JSON.stringify(log.events)).not.toContain('captionPreview')
	expect(log).not.toHaveProperty('threadTranscripts')
	expect(log.events.map((event) => event.sequence)).toEqual([
		1, 2, 3, 4, 5, 6, 7,
	])
})

test('a room reader cannot see spoken bot targets in the log or the standalone thread', async () => {
	const { room_id, viewer, bot, reader, stub, room } = meeting()
	const targets = [{ handle: 'editor', participant_id: bot.actor.id }]
	const spoken = await runInDurableObject(stub, (_, { storage: { sql } }) => {
		const { commands, part } = publisher(sql, viewer)
		commands.join(bot)
		return part({
			cues: cues('Editor, please take notes.'),
			voice_targets: targets,
		})
	})
	expect(spoken.botMentions).toEqual(targets)
	const input = { room_id, thread_id: spoken.sequence }
	const granted = await room.read(viewer, input)
	expect(granted.threadRoot).toEqual(spoken)
	expect(granted.activeStreams).toEqual([spoken])
	expect((await room.streamParts(viewer, spoken.streamId, 0, 5)).parts).toEqual(
		[spoken],
	)
	expect(
		(await room.read(bot, { room_id, after: 0, notifications_only: true }))
			.events,
	).toEqual([spoken])
	expect(granted.threadTranscripts).toEqual([spoken])
	const thread = await room.read(reader, input)
	expect(thread).not.toHaveProperty('threadTranscripts')
	const log = await room.read(reader, { room_id, after: 0 })
	for (const summary of [thread.threadRoot, log.events[0]]) {
		expect(summary).toMatchObject({ type: 'media', streamId: spoken.streamId })
		expect(summary).not.toHaveProperty('cues')
		expect(summary).not.toHaveProperty('botMentions')
	}
})

test('linked captions restore only actual calls after a terminal marker and a room restart', async () => {
	const { viewer, bot, reader, stub, room, room_id } = meeting()
	const targets = [{ handle: 'editor', participant_id: bot.actor.id }]
	const { root, spoken } = await runInDurableObject(
		stub,
		(_, { storage: { sql } }) => {
			const { commands, part } = publisher(sql, viewer)
			commands.join(bot)
			commands.join({
				...bot,
				actor: { ...bot.actor, id: 'c'.repeat(32), name: 'Scout' },
			})
			const root = part({ attachment_id: crypto.randomUUID() })
			const spoken = part({
				source_stream_id: root.streamId,
				cues: cues('Hey Editor, please summarize.'),
				voice_targets: [
					...targets,
					{ handle: 'scout', participant_id: 'c'.repeat(32) },
				],
			})
			part({ stream_id: spoken.streamId, index: 1, final: true })
			const reopened = new ChatHistory(sql)
			expect(reopened.event(spoken.sequence)).toEqual(spoken)
			expect(reopened.page({ after: 0 }).events).toEqual([
				root,
				spoken,
				expect.objectContaining({ final: true }),
			])
			expect(sql.exec('SELECT sequence FROM voice_callouts').toArray()).toEqual(
				[{ sequence: spoken.sequence }],
			)
			return { root, spoken }
		},
	)
	expect(spoken.botMentions).toEqual(targets)
	const input = { room_id, thread_id: root.sequence }
	expect((await room.read(viewer, input)).threadTranscripts).toEqual([
		{ ...spoken, final: true },
	])
	expect((await room.read(reader, input)).threadTranscripts).toBeUndefined()
})

test('a deep link into an old room reads a bounded set of caption tails and preserves reply pages', async () => {
	const { room_id, viewer, stub } = meeting()
	await runInDurableObject(stub, (_, { storage: { sql } }) => {
		const { part, commands } = publisher(sql, viewer)
		sql.exec('DROP INDEX finished_captions')
		const source = part({ attachment_id: crypto.randomUUID(), final: true })
		const thread_id = source.sequence
		const source_stream_id = source.streamId
		const live = part({ source_stream_id, cues: cues('Initial') })
		const old = Array.from({ length: 160 }, (_, i) =>
			part({ source_stream_id, final: true, cues: cues(`Segment ${i}`) }),
		)
		const newest = part({
			stream_id: live.streamId,
			index: 1,
			cues: cues('Latest'),
		})
		const other = part({ attachment_id: crypto.randomUUID(), final: true })
		part({
			source_stream_id: other.streamId,
			final: true,
			cues: cues('Unrelated'),
		})
		part({
			source_stream_id: other.streamId,
			cues: cues('Another live stream'),
		})
		for (const text of ['First reply', 'Second reply'])
			commands.apply(viewer, { type: 'send', room_id, thread_id, text })
		for (let i = 0; i < 120; i++)
			commands.apply(viewer, {
				type: 'send',
				room_id,
				text: `Other topic ${i}`,
			})

		const reopened = new ChatHistory(sql)
		const page = { thread_id, transcript: true, limit: 1 }
		const head = reopened.head
		using query = vi.spyOn(sql, 'exec')
		const latest = reopened.page(page, viewer)
		const reads = query.mock.results.reduce(
			(total, result) =>
				total + (result.type === 'return' ? result.value.rowsRead : 0),
			0,
		)
		expect(reads).toBeGreaterThan(0)
		expect(reads).toBeLessThan(64)
		expect(latest).toMatchObject({
			threadRoot: { ...source, threadCount: 2 },
			threadTranscripts: [...old.slice(-7), newest],
			events: [{ text: 'Second reply' }],
			cursor: head,
			hasMore: true,
		})
		const earlier = reopened.page(
			{ ...page, before: latest.events[0]!.sequence },
			viewer,
		)
		expect(earlier.events).toMatchObject([{ text: 'First reply' }])
		expect(earlier.threadTranscripts).toEqual(latest.threadTranscripts)
		expect(
			reopened.page(
				{ thread_id, after: head, notifications_only: true },
				viewer,
			),
		).toMatchObject({
			events: [],
			cursor: head,
			hasMore: false,
		})
	})
})

test('standalone captions retain their real cue part across a legacy empty final, and archives do not add captions', async () => {
	const { viewer, stub } = meeting()
	await runInDurableObject(stub, (_, { storage: { sql } }) => {
		const { history, part, archiveId } = publisher(sql, viewer)
		const start = part({ cues: cues('Opening') })
		const thread_id = start.sequence
		expect(history.page({ thread_id }, viewer).threadTranscripts).toEqual([
			start,
		])
		const last = part({
			stream_id: start.streamId,
			index: 1,
			cues: cues('Closing'),
		})
		const end = part({ stream_id: start.streamId, index: 2, final: true })
		sql.exec(
			"UPDATE events SET event=json_remove(event,'$.threadId') WHERE kind='media'",
		)
		const page = history.page({ thread_id }, viewer)
		expect(page.threadRoot).toEqual(end)
		expect(page.threadTranscripts).toEqual([{ ...last, final: true }])
		expect(history.page({ thread_id })).not.toHaveProperty('threadTranscripts')
		const archive = part({
			attachment_id: archiveId,
			archive: { source: 'Notes' },
			title: 'Old notes',
			final: true,
		})
		const notes = history.page({ thread_id: archive.sequence }, viewer)
		expect(notes.threadRoot).toEqual(archive)
		expect(notes).not.toHaveProperty('threadTranscripts')
	})
})
