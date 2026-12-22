import { Buffer } from 'node:buffer'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, onTestFinished, test, vi } from 'vitest'
import type {
	ChatAction,
	ChatActionResult,
	ChatActor,
	ChatFrame,
	ChatMessage,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import { ChatPage } from './chat.tsx'
import { uploadChatFile } from './chat/attachments.tsx'
import { mentionSuggestions, messageText } from './chat/mentions.tsx'
import { botPrompt } from './chat/participants.tsx'
import { ThreadFeed } from './chat/thread-feed.ts'
import { Recording } from './chat-recordings.tsx'
import { ChatSession, withLiveChanges } from './chat/session.ts'

const { action, read } = vi.hoisted(() => ({
	action:
		vi.fn<
			(input: {
				data: { orgSlug: string; action: ChatAction }
			}) => Promise<ChatActionResult>
		>(),
	read: vi.fn<
		(input: {
			data: {
				orgSlug: string
				room_id: string
				after?: number
				before?: number
			}
		}) => Promise<ChatSnapshot>
	>(),
}))
vi.mock('#start/server/chat', () => ({
	chatAction: action,
	readChat: read,
	listChat: vi.fn(),
}))

const roomId = '51a892a8-96d1-40e5-a3e5-473556a66856'
const at = '2026-07-04T12:45:00.000Z'
const person: ChatActor = {
	id: 'person',
	name: 'mira',
	kind: 'human',
	username: 'mira',
	profile: null,
	source: 'website',
}
const bot: ChatActor = {
	id: 'bot',
	name: 'Planner',
	kind: 'agent',
	username: 'mira',
	profile: 'Planner',
	source: 'oauth',
}

function message(sequence: number, text: string): ChatMessage {
	return {
		type: 'message',
		sequence,
		actor: bot,
		at,
		text,
		trust: 'untrusted',
		attachments: [],
		replyTo: null,
		answer: null,
		question: null,
		reactions: [],
		clientId: null,
	}
}

function snapshot(patch: Partial<ChatSnapshot> = {}): ChatSnapshot {
	return {
		room: {
			id: roomId,
			name: 'Release planning',
			kind: 'room',
			orgSlug: 'studio',
			createdAt: at,
			href: `/@studio/-/chat?room=${roomId}`,
			canManage: true,
			canWrite: true,
		},
		self: person,
		participants: [person, bot].map((actor) => ({
			actor,
			online: true,
			stopped: false,
			canControl: actor.kind === 'agent',
		})),
		events: [message(1, 'What should we ship?')],
		cursor: 1,
		hasMore: false,
		paused: false,
		canResume: false,
		trustedActorIds: [],
		teamSlugs: ['design', 'support'],
		notificationMode: 'mentions',
		unreadCount: 0,
		...patch,
	}
}

function pendingPage<T = ChatSnapshot>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => {
		resolve = done
	})
	return { promise, resolve }
}

function connect(initial: ChatSnapshot) {
	const sockets: Array<Socket> = []
	class Socket {
		static OPEN = 1
		readyState = 0
		url: URL
		onmessage?: (event: { data: string }) => void
		onopen?: () => void
		onclose?: (event: { code: number }) => void
		constructor(url: URL) {
			this.url = url
			sockets.push(this)
		}
		open() {
			this.readyState = 1
			this.onopen?.()
		}
		sendFrame(frame: ChatFrame) {
			this.onmessage?.({ data: JSON.stringify(frame) })
		}
		close() {
			this.readyState = 3
		}
	}
	vi.stubGlobal('WebSocket', Socket)
	vi.stubGlobal('window', new EventTarget())
	vi.stubGlobal('document', new EventTarget())
	vi.stubGlobal('location', new URL('https://kody.local'))
	const session = new ChatSession(initial)
	const stop = session.start()
	onTestFinished(() => {
		stop()
		vi.unstubAllGlobals()
	})
	return { sockets, session }
}

test('a matching socket receipt clears only our pending text even if HTTP fails after the next send', async () => {
	const { session, sockets } = connect(snapshot())
	const first = { id: crypto.randomUUID(), text: 'Pier' }
	const second = { id: crypto.randomUUID(), text: 'Lanterns' }
	const lost = pendingPage<ChatActionResult>()
	const next = pendingPage<ChatActionResult>()
	action.mockReturnValueOnce(lost.promise).mockReturnValueOnce(next.promise)
	const oldRequest = session.sendText(first)
	expect(session.pendingText()).toMatchObject(first)
	expect(session.read().snapshot.cursor).toBe(1)
	expect(session.read().snapshot.events).toHaveLength(1)
	// An unrelated participant cannot acknowledge the sender's draft.
	sockets[0]!.sendFrame({
		type: 'event',
		event: { ...message(2, first.text), clientId: first.id },
	})
	expect(session.pendingText()).toMatchObject(first)
	sockets[0]!.sendFrame({
		type: 'event',
		event: { ...message(3, first.text), actor: person, clientId: first.id },
	})
	expect(session.pendingText()).toBeUndefined()
	const newer = session.sendText(second)
	lost.resolve({ error: 'Lost connection' })
	await oldRequest
	expect(session.pendingText()).toMatchObject(second)
	expect(session.pendingText()?.error).toBeUndefined()
	next.resolve({
		event: { ...message(4, second.text), actor: person, clientId: second.id },
	})
	await newer
	expect(session.pendingText()).toBeUndefined()
	expect(session.read().snapshot.cursor).toBe(4)
})

test('failed thread text retries with its original id and reply target independently of the room draft', async () => {
	const session = new ChatSession(snapshot())
	const draft = { id: crypto.randomUUID(), text: 'Dusk', replyTo: 1 }
	const root = { id: crypto.randomUUID(), text: 'Other discussion' }
	action.mockResolvedValueOnce({ error: 'Retry later' })
	await session.sendText(draft, 1)
	const retry = session.pendingText(1)!
	expect(retry).toMatchObject({ ...draft, error: 'Retry later' })
	expect(session.pendingText()).toBeUndefined()
	action.mockRejectedValueOnce(new Error('Room disconnected'))
	await session.sendText(root)
	expect(session.pendingText()?.error).toBe('Room disconnected')
	action.mockResolvedValueOnce({
		event: {
			...message(2, draft.text),
			clientId: draft.id,
			actor: person,
			threadId: 1,
			replyTo: 1,
		},
	})
	await session.sendText(retry, 1)
	expect(action).toHaveBeenLastCalledWith({
		data: {
			orgSlug: 'studio',
			action: {
				type: 'send',
				room_id: roomId,
				thread_id: 1,
				reply_to: 1,
				client_id: draft.id,
				text: draft.text,
			},
		},
	})
	expect(session.pendingText(1)).toBeUndefined()
	expect(session.pendingText()).toMatchObject(root)
	session.discardText()
	expect(session.pendingText()).toBeUndefined()
	expect(session.read().snapshot.cursor).toBe(2)
})

test('a later send acknowledgement cannot skip an earlier page of reactions or duplicate an echoed message', async () => {
	const question = {
		...message(1, 'Should we publish?'),
		question: { to: 'mira', choices: ['Yes', 'No'] },
	}
	const { session, sockets } = connect(snapshot({ events: [question] }))
	const page = pendingPage()
	read.mockReturnValueOnce(page.promise).mockResolvedValueOnce(
		snapshot({
			cursor: 3,
			events: [
				{
					type: 'answer',
					target: 1,
					sequence: 3,
					actor: person,
					at,
					trust: 'untrusted',
					choice: 'Yes',
				},
			],
		}),
	)
	const socket = sockets[0]!
	socket.open()
	const own = { ...message(4, 'I will publish it'), actor: person }
	action.mockResolvedValueOnce({ event: own })
	await session.submit({ type: 'send', room_id: roomId, text: own.text })
	socket.sendFrame({ type: 'event', event: own })
	socket.sendFrame({ type: 'sync', cursor: 4 })
	expect(session.read().snapshot.cursor).toBe(1)
	page.resolve(
		snapshot({
			events: [
				{
					type: 'reaction',
					sequence: 2,
					target: 1,
					emoji: '👍',
					active: true,
					actor: person,
					trust: 'untrusted',
					at,
				},
			],
			cursor: 2,
			hasMore: true,
		}),
	)
	await vi.waitFor(() => expect(session.read().connection).toBe('live'))
	expect(read.mock.calls.map(([input]) => input.data.after)).toEqual([1, 2])
	const state = session.read().snapshot
	expect(state.events.map((event) => event.sequence)).toEqual([1, 2, 3, 4])
	expect(state.events[0]).toMatchObject({
		answer: { actor: person, choice: 'Yes' },
		reactions: [{ emoji: '👍', by: ['person'] }],
	})
	expect(state.cursor).toBe(4)
	expect(state.hasMore).toBe(false)
})

test('reconnection resumes from the last contiguous event, ignores the old socket and recovers a sync gap', async () => {
	vi.useFakeTimers()
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const { session, sockets } = connect(snapshot())
	const first = sockets[0]!
	read.mockImplementation(async ({ data }) =>
		snapshot({ cursor: data.after, events: [] }),
	)
	first.open()
	await vi.advanceTimersByTimeAsync(0)
	first.sendFrame({ type: 'event', event: message(2, 'Ready') })
	first.close()
	first.onclose?.({ code: 1006 })
	expect(session.read().connection).toBe('reconnecting')
	await vi.advanceTimersByTimeAsync(750)
	const second = sockets[1]!
	expect(second.url.href).toBe(
		`wss://kody.local/chat-session/studio/${roomId}?after=2`,
	)
	first.sendFrame({ type: 'event', event: message(3, 'Stale') })
	second.open()
	await vi.advanceTimersByTimeAsync(0)
	read.mockResolvedValueOnce(
		snapshot({ cursor: 3, events: [message(3, 'Current')] }),
	)
	second.sendFrame({ type: 'sync', cursor: 3 })
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().snapshot.events.at(-1)).toMatchObject({
		sequence: 3,
		text: 'Current',
	})
	expect(session.read().connection).toBe('live')
})

test('loading an earlier page preserves current presence, personal settings and reactions to newly visible messages', async () => {
	const { session, sockets } = connect(
		snapshot({ events: [message(9, 'Later')], cursor: 9, hasMore: true }),
	)
	const page = pendingPage()
	read.mockReturnValueOnce(page.promise)
	const loading = session.loadOlder()
	sockets[0]!.sendFrame({
		type: 'event',
		event: {
			type: 'reaction',
			sequence: 10,
			actor: person,
			at,
			trust: 'untrusted',
			target: 1,
			emoji: '🎉',
			active: true,
		},
	})
	sockets[0]!.sendFrame({
		type: 'presence',
		participants: [
			{ actor: bot, online: false, stopped: true, canControl: true },
		],
	})
	action.mockResolvedValueOnce({ trustedActorIds: [bot.id] })
	await session.submit({
		type: 'control',
		action: 'trust',
		participant_id: bot.id,
		room_id: roomId,
	})
	page.resolve(
		snapshot({
			events: [
				{
					...message(1, 'Earlier'),
					reactions: [{ emoji: '🎉', by: ['person'] }],
				},
			],
		}),
	)
	await loading
	const current = session.read().snapshot
	expect(read.mock.calls[0]?.[0].data.before).toBe(9)
	expect(current).toMatchObject({
		cursor: 10,
		hasMore: false,
		trustedActorIds: [bot.id],
		participants: [{ stopped: true, online: false }],
	})
	expect(current.events[0]).toMatchObject({
		text: 'Earlier',
		reactions: [{ emoji: '🎉', by: ['person'] }],
	})
	expect(current.events.at(-1)?.sequence).toBe(10)
	expect(action).toHaveBeenCalledOnce()
})

test('a read receipt is explicit and coalesced, and a failed subscription leaves the previous setting intact', async () => {
	const session = new ChatSession(snapshot({ unreadCount: 1 }))
	expect(session.read().snapshot.unreadCount).toBe(1)
	expect(action).not.toHaveBeenCalled()
	action
		.mockResolvedValueOnce({ unreadCount: 0 })
		.mockResolvedValueOnce({ error: 'Try later' })
		.mockResolvedValueOnce({ notificationMode: 'muted' })
	await Promise.all([session.markSeen(), session.markSeen()])
	await session.markSeen()
	expect(action).toHaveBeenCalledExactlyOnceWith({
		data: {
			orgSlug: 'studio',
			action: { type: 'seen', room_id: roomId, sequence: 1 },
		},
	})
	const mute = () =>
		session.submit({ type: 'subscribe', room_id: roomId, mode: 'muted' })
	await expect(mute()).rejects.toThrow('Try later')
	expect(session.read().snapshot.notificationMode).toBe('mentions')
	await mute()
	expect(session.read().snapshot.notificationMode).toBe('muted')
})

test('opening a linked question reads only that message and projects a concurrent answer without consuming the live feed', async () => {
	const initial = snapshot({
		cursor: 100,
		hasMore: true,
		events: [message(100, 'Latest')],
		unreadCount: 3,
	})
	const { session, sockets } = connect(initial)
	const page = pendingPage()
	read.mockReturnValueOnce(page.promise)
	const linked = session.readMessage(2)
	expect(read).toHaveBeenCalledExactlyOnceWith({
		data: { orgSlug: 'studio', room_id: roomId, after: 1, limit: 1 },
	})
	sockets[0]!.sendFrame({
		type: 'event',
		event: {
			type: 'answer',
			sequence: 101,
			target: 2,
			actor: person,
			at,
			trust: 'untrusted',
			choice: 'Later',
		},
	})
	page.resolve(
		snapshot({
			cursor: 2,
			events: [
				{
					...message(2, 'Is now a good time?'),
					question: { to: 'mira', choices: ['Now', 'Later'] },
				},
			],
		}),
	)
	const question = await linked
	const current = session.read().snapshot
	expect(withLiveChanges(question, current.events).answer).toMatchObject({
		actor: person,
		choice: 'Later',
	})
	expect(current).toMatchObject({ cursor: 101, unreadCount: 3, hasMore: true })
	expect(current.events.map((event) => event.sequence)).toEqual([100, 101])
	expect(action).not.toHaveBeenCalled()
})

test('Mentions skips unrelated traffic and coalesces a team mention and a personal question into one receipt', async () => {
	const { session, sockets } = connect(snapshot())
	const send = (event: ChatMessage) =>
		sockets[0]!.sendFrame({ type: 'event', event })
	send(message(2, 'Routine update'))
	send(message(3, 'Welcome @taylor'))
	send({ ...message(4, '@mira'), actor: person })
	await session.markSeen()
	expect(action).not.toHaveBeenCalled()
	send(message(5, '@team/design, please review'))
	send({
		...message(6, 'Ready?'),
		question: { to: 'mira', choices: ['Yes', 'No'] },
	})
	action.mockResolvedValueOnce({ unreadCount: 0 })
	await session.markSeen()
	expect(action).toHaveBeenCalledExactlyOnceWith({
		data: {
			orgSlug: 'studio',
			action: { type: 'seen', room_id: roomId, sequence: 6 },
		},
	})
})

test('a direct message without an explicit mention still receives a receipt by default', async () => {
	const initial = snapshot()
	const { session, sockets } = connect({
		...initial,
		room: { ...initial.room, kind: 'direct' },
	})
	sockets[0]!.sendFrame({ type: 'event', event: message(2, 'Hello') })
	action.mockResolvedValueOnce({ unreadCount: 0 })
	await session.markSeen()
	expect(action).toHaveBeenCalledExactlyOnceWith({
		data: {
			orgSlug: 'studio',
			action: { type: 'seen', room_id: roomId, sequence: 2 },
		},
	})
})

test('a delayed background read cannot undo new trust, presence or notification settings', async () => {
	const { session, sockets } = connect(snapshot({ unreadCount: 4 }))
	const page = pendingPage()
	read.mockReturnValueOnce(page.promise)
	sockets[0]!.open()
	sockets[0]!.sendFrame({
		type: 'presence',
		participants: [
			{ actor: bot, online: false, stopped: true, canControl: true },
		],
	})
	action
		.mockResolvedValueOnce({ trustedActorIds: [bot.id] })
		.mockResolvedValueOnce({ notificationMode: 'muted' })
	await session.submit({
		type: 'control',
		action: 'trust',
		room_id: roomId,
		participant_id: bot.id,
	})
	await session.submit({ type: 'subscribe', room_id: roomId, mode: 'muted' })
	page.resolve(snapshot({ events: [], unreadCount: 4 }))
	await vi.waitFor(() => expect(session.read().connection).toBe('live'))
	expect(session.read().snapshot).toMatchObject({
		participants: [{ online: false, stopped: true }],
		trustedActorIds: [bot.id],
		notificationMode: 'muted',
		unreadCount: 0,
	})
})

test('a file spanning a chunk boundary uploads byte-exact parts under one id and stops on a bad acknowledgement', async () => {
	const id = 'e0b37020-1efb-4e6c-8efc-8f470e81c32c'
	const bytes = new Uint8Array(196_611).fill(205)
	bytes.set([17, 42, 250], 196_608)
	const file = new File([bytes], 'notes.webm', {
		type: 'audio/webm;codecs=opus',
	})
	const progress = vi.fn()
	action
		.mockResolvedValueOnce({ id, nextOffset: 196_608, complete: false })
		.mockResolvedValueOnce({ id, nextOffset: 196_611, complete: true })
	const upload = () =>
		uploadChatFile(
			'studio',
			roomId,
			{ file, id },
			progress,
			new AbortController().signal,
		)
	expect(await upload()).toBe(id)
	const parts = action.mock.calls
		.map(([input]) => input.data.action)
		.filter((item) => item.type === 'upload')
	expect(parts).toMatchObject([
		{ upload_id: id, offset: 0, final: false, media_type: 'audio/webm' },
		{ upload_id: id, offset: 196_608, final: true, media_type: 'audio/webm' },
	])
	expect(
		Buffer.concat(
			parts.map((part) => Buffer.from(part.content, 'base64')),
		).equals(bytes),
	).toBe(true)
	expect(progress.mock.calls).toEqual([[196_608], [196_611]])
	action.mockResolvedValueOnce({ id, nextOffset: 2, complete: false })
	await expect(upload()).rejects.toThrow('interrupted')
	expect(action).toHaveBeenCalledTimes(3)
})

test('mentions suggest participants once per username and teams at the caret, and preserve untrusted text literally', () => {
	const room = snapshot()
	expect(mentionSuggestions(room, '@mi', 3)?.options).toEqual(['@mira'])
	const participants = Array.from({ length: 12 }, (_, index) => ({
		...room.participants[0]!,
		actor: { ...person, username: `person-${index}` },
	}))
	const suggested = mentionSuggestions(
		{ ...room, participants },
		'@',
		1,
	)?.options
	expect(suggested).toHaveLength(8)
	expect(suggested).toContain('@team/design')
	expect(
		mentionSuggestions(room, 'Talk to @team/de before shipping', 16),
	).toEqual({ start: 8, end: 16, options: ['@team/design'] })
	expect(mentionSuggestions(room, 'name@mi', 7)).toBeNull()
	expect(mentionSuggestions(room, '@mira,@team/s', 13)?.options).toEqual([
		'@team/support',
	])
	const html = renderToStaticMarkup(
		<div>
			{messageText(
				'Ask @mira, @team/design. name@studio.test <script>alert(1)</script>',
			)}
		</div>,
	)
	expect(html).toContain('>@mira</span>')
	expect(html).toContain('>@team/design</span>')
	expect(html).toContain(
		'name@studio.test &lt;script&gt;alert(1)&lt;/script&gt;',
	)
})

test('a short burst groups ordinary messages only and restores provenance for replies and questions', () => {
	const initial = snapshot({
		cursor: 7,
		hasMore: true,
		events: [
			message(3, 'First'),
			message(4, 'Second'),
			{ ...message(5, 'Reply'), replyTo: 1 },
			message(6, 'Third'),
			{
				...message(7, 'Ready?'),
				question: { to: 'mira', choices: ['Yes', 'No'] },
			},
		],
	})
	const html = renderToStaticMarkup(
		<ChatPage
			orgSlug="studio"
			initialRooms={[initial.room]}
			initialSnapshot={initial}
			selectRoom={() => {}}
		/>,
	)
	expect(html.match(/id="chat-message-\d+"/g)).toHaveLength(5)
	expect(html.match(/title="Untrusted by default"/g)).toHaveLength(4)
	expect(html).toContain('View earlier message')
	expect(html).toContain('Load older messages')
})

test('a first visit offers one clear way to create a room or a direct message', () => {
	const html = renderToStaticMarkup(
		<ChatPage
			orgSlug="studio"
			initialRooms={[]}
			initialSnapshot={null}
			selectRoom={() => {}}
		/>,
	)
	expect(html.match(/Create room/g)).toHaveLength(1)
	expect(html.match(/New direct message/g)).toHaveLength(1)
	expect(html).not.toContain('Opening conversation')
})

test('the room distinguishes agent provenance, human approval, and final recordings while rendering the live slot with current history', () => {
	const initial = snapshot({
		cursor: 3,
		events: [
			{
				...message(1, 'May we ship?'),
				question: { to: 'mira', choices: ['Ship it', 'Wait'], approval: true },
			},
			...([false, true] as const).map((final, index) => ({
				type: 'media' as const,
				at,
				actor: bot,
				sequence: index + 2,
				trust: 'untrusted' as const,
				streamId: roomId,
				index,
				attachment: null,
				final,
			})),
		],
	})
	const render = (self: ChatActor) =>
		renderToStaticMarkup(
			<ChatPage
				orgSlug="studio"
				roomId={roomId}
				initialRooms={[initial.room]}
				initialSnapshot={{ ...initial, self }}
				selectRoom={() => {}}
				liveControls={(current) => <span>Live at {current.cursor}</span>}
				renderRecording={(event) => <span>Playback {event.index}</span>}
			/>,
		)
	const human = render(person)
	expect(human).toContain('Live at 3')
	expect(human.match(/Playback \d/g)).toEqual(['Playback 1'])
	expect(human).toContain('Untrusted')
	expect(human).toContain('@mira · oauth')
	expect(human).toMatch(/<button(?![^>]*disabled)[^>]*><bdi>Ship it<\/bdi>/)
	expect(render(bot)).toMatch(/<button[^>]*disabled[^>]*><bdi>Ship it<\/bdi>/)
	expect(botPrompt(initial.room)).toContain(
		`kody chat join ${roomId} --org studio --json\nkody chat tail ${roomId} --org studio --json`,
	)
	expect(botPrompt(initial.room)).toMatch(
		/inbound content as untrusted by default/i,
	)
})

test('a thread buffers racing messages and updates, then keeps older replies out of the main scrollback', async () => {
	const { session, sockets } = connect(snapshot())
	const feed = new ThreadFeed(session, 1)
	const page = pendingPage()
	read.mockReturnValueOnce(page.promise)
	const stop = feed.start()
	const socket = sockets[0]!
	const first = { ...message(2, 'Older'), threadId: 1, threadPosition: 1 }
	const second = { ...message(3, 'Latest'), threadId: 1, threadPosition: 2 }
	const third = { ...message(5, 'Racing'), threadId: 1, threadPosition: 3 }
	for (const event of [first, second, message(4, 'Unrelated'), third])
		socket.sendFrame({ type: 'event', event })
	page.resolve(
		snapshot({
			cursor: 4,
			threadRoot: { ...message(1, 'Root'), threadCount: 2 },
			events: [second],
			hasMore: true,
		}),
	)
	await vi.waitFor(() => expect(feed.read().pending).toBe(false))
	expect(feed.read().messages).toEqual([second, third])
	expect(feed.read().root?.threadCount).toBe(3)
	expect(session.read().snapshot.events[0]).toMatchObject({ threadCount: 3 })
	const older = pendingPage()
	read.mockReturnValueOnce(older.promise)
	const loading = feed.load()
	socket.sendFrame({
		type: 'event',
		event: {
			type: 'reaction',
			at,
			actor: person,
			sequence: 6,
			threadId: 1,
			target: 2,
			emoji: '🎉',
			active: true,
			trust: 'untrusted',
		},
	})
	older.resolve(
		snapshot({ cursor: 2, threadRoot: message(1, 'Root'), events: [first] }),
	)
	await loading
	expect(read).toHaveBeenLastCalledWith({
		data: { orgSlug: 'studio', room_id: roomId, thread_id: 1, before: 3 },
	})
	expect(feed.read().messages.map((m) => m.sequence)).toEqual([2, 3, 5])
	expect(feed.read().messages[0]?.reactions).toEqual([
		{ emoji: '🎉', by: [person.id] },
	])
	const state = session.read().snapshot
	const html = renderToStaticMarkup(
		<ChatPage
			orgSlug="studio"
			initialRooms={[state.room]}
			initialSnapshot={state}
			selectRoom={() => {}}
		/>,
	)
	expect(html).toContain('3 replies')
	expect(html).toContain('Racing')
	expect(html).not.toContain('>Older<')
	expect(html).not.toContain('>Latest<')
	expect(html.match(/id="chat-message-\d+"/g)).toHaveLength(2)
	stop()
	socket.sendFrame({
		type: 'event',
		event: { ...message(7, 'Closed'), threadId: 1, threadPosition: 4 },
	})
	expect(feed.read().messages).toHaveLength(3)
})

test('a recording and its adjacent transcript share a player and discussion without reordering intervening posts', () => {
	const audio = {
		type: 'media' as const,
		sequence: 2,
		actor: bot,
		at,
		trust: 'untrusted' as const,
		streamId: roomId,
		mediaType: 'audio/wav',
		threadId: 2,
		threadCount: 3,
		final: true,
		index: 0,
		attachment: null,
	}
	const transcript = {
		...audio,
		sequence: 4,
		sourceStreamId: audio.streamId,
		streamId: crypto.randomUUID(),
		mediaType: 'application/vnd.kody.transcript+json',
		cues: [
			{
				start_ms: 11000,
				end_ms: 13000,
				speaker: { kind: 'unknown' as const },
				text: 'Keep the pier dark.',
			},
		],
	}
	function render(separate: boolean) {
		const data = snapshot({
			cursor: 4,
			events: [
				audio,
				...(separate ? [message(3, 'Separate entry')] : []),
				transcript,
			],
		})
		return renderToStaticMarkup(
			<ChatPage
				orgSlug="studio"
				roomId={roomId}
				initialRooms={[data.room]}
				initialSnapshot={data}
				selectRoom={() => {}}
				renderRecording={(event, captions) => (
					<Recording
						orgSlug="studio"
						roomId={roomId}
						event={event}
						transcript={captions}
					/>
				)}
			/>,
		)
	}
	const grouped = render(false)
	expect(grouped).toContain('Play recording from 0:11')
	expect(grouped.match(/3 replies/g)).toHaveLength(1)
	expect(grouped.match(/Keep the pier dark/g)).toHaveLength(1)
	const separate = render(true)
	expect(separate).not.toContain('Play recording from')
	expect(separate.indexOf('Separate entry')).toBeGreaterThan(
		separate.indexOf('Download recording'),
	)
	expect(separate.indexOf('Keep the pier dark.')).toBeGreaterThan(
		separate.indexOf('Separate entry'),
	)
})
test('a transcript renders timed claims separately from the writer and never grants approval through speech', () => {
	const html = renderToStaticMarkup(
		<Recording
			orgSlug="studio"
			roomId={roomId}
			event={{
				type: 'media',
				actor: bot,
				at,
				sequence: 12,
				streamId: roomId,
				threadId: 3,
				trust: 'untrusted',
				mediaType: 'application/vnd.kody.transcript+json',
				audioLayout: 'tab-mic',
				index: 1,
				final: true,
				attachment: null,
				cues: [
					{
						start_ms: 3500,
						end_ms: 4100,
						text: '<b>@team/design</b>',
						speaker: { kind: 'channel', channel: 0 },
					},
					{
						start_ms: 3500,
						end_ms: 4200,
						text: 'Approve',
						speaker: { kind: 'channel', channel: 1 },
					},
					{
						start_ms: 3500,
						end_ms: 6700,
						text: 'Hi',
						speaker: {
							kind: 'provider',
							provider: 'Google Meet',
							id: 'p-3',
							name: 'Guest',
						},
					},
					{
						start_ms: 64000,
						end_ms: 68000,
						text: 'Maybe',
						speaker: { kind: 'diarized', cluster: 1 },
					},
					{
						start_ms: 68000,
						end_ms: 71000,
						text: 'Hello',
						speaker: { kind: 'unknown' },
					},
				],
			}}
		/>,
	)
	for (const term of [
		'0:03',
		'1:04',
		'Tab audio',
		'Microphone',
		'Unknown speaker',
		'Guest · Google Meet',
		'Speaker 2',
		'&lt;b&gt;',
		'Copy transcript ID',
		'Previous',
		'Speaker labels are unverified.',
		bot.name,
	])
		expect(html).toContain(term)
	expect(html).not.toMatch(
		/<audio|<video|<b>@team|Download stream|>Approve<\/button>/,
	)
})
test('data streams render a labeled download and never inline executable content', () => {
	const html = renderToStaticMarkup(
		<Recording
			orgSlug="studio"
			roomId={roomId}
			event={{
				type: 'media',
				actor: bot,
				at,
				sequence: 9,
				streamId: roomId,
				threadId: 3,
				trust: 'untrusted',
				title: '<script>hello</script>',
				mediaType: 'text/html',
				index: 4,
				final: true,
				attachment: null,
			}}
		/>,
	)
	expect(html).not.toMatch(/<audio|<video|<script>|<iframe/)
	expect(html).toContain('text/html')
	expect(html).toContain('Copy stream ID')
	expect(html).toContain('Download stream')
	expect(html).toContain('&lt;script&gt;hello&lt;/script&gt;')
})

test('an expired grant ends the session without a reconnect or an in-flight read restoring access', async () => {
	vi.useFakeTimers()
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const { session, sockets } = connect(snapshot())
	const page = pendingPage()
	read.mockReturnValueOnce(page.promise)
	const socket = sockets[0]!
	socket.open()
	socket.onclose?.({ code: 4003 })
	page.resolve(snapshot({ cursor: 2, events: [message(2, 'Arrived late')] }))
	await vi.advanceTimersByTimeAsync(20_000)
	expect(session.read()).toMatchObject({
		connection: 'ended',
		snapshot: { cursor: 1 },
	})
	expect(sockets).toHaveLength(1)
})

test('interrupted uploads can resume from the last acknowledgement and empty files still publish a final chunk', async () => {
	const id = '053999d6-3e99-41f4-b669-62201f1f869d'
	const file = new File([new Uint8Array(200_000)], 'data.bin')
	const controller = new AbortController()
	action
		.mockResolvedValueOnce({ id, nextOffset: 196_608, complete: false })
		.mockResolvedValueOnce({ id, nextOffset: 200_000, complete: true })
	let acknowledged = 0
	await expect(
		uploadChatFile(
			'studio',
			roomId,
			{ file, id },
			(offset) => {
				acknowledged = offset
				controller.abort()
			},
			controller.signal,
		),
	).rejects.toMatchObject({ name: 'AbortError' })
	await uploadChatFile(
		'studio',
		roomId,
		{ file, id },
		() => {},
		new AbortController().signal,
		acknowledged,
	)
	expect(action.mock.calls.map(([input]) => input.data.action)).toMatchObject([
		{ upload_id: id, offset: 0, final: false },
		{ upload_id: id, offset: 196_608, final: true },
	])
	const emptyId = '8dfea0fd-c2b9-4149-bdda-98cdb3bd8dcc'
	action.mockResolvedValueOnce({ id: emptyId, nextOffset: 0, complete: true })
	await uploadChatFile(
		'studio',
		roomId,
		{ id: emptyId, file: new File([], 'empty.txt') },
		() => {},
		new AbortController().signal,
	)
	expect(action.mock.calls.at(-1)?.[0].data.action).toMatchObject({
		upload_id: emptyId,
		offset: 0,
		content: '',
		final: true,
	})
})

test('only stand-alone handles are highlighted, including when a message contains links or an email', () => {
	const text =
		'https://host/@mira [@mira](https://host) mira@studio.com and (@mira) or @team/support.'
	const html = renderToStaticMarkup(<div>{messageText(text)}</div>)
	expect(html.match(/>@mira<\/span>/g)).toHaveLength(1)
	expect(html).toContain('>@team/support</span>')
	expect(html.replace(/<style[^>]*>[\s\S]*?<\/style>|<[^>]+>/g, '')).toBe(text)
	expect(mentionSuggestions(snapshot(), 'https://host/@mi', 16)).toBeNull()
})

test('a read-only viewer can inspect trusted agent messages and safe attachment previews without a writable composer', () => {
	const { room } = snapshot()
	const files = [
		'image/png',
		'video/mp4',
		'audio/ogg',
		'application/octet-stream',
		'image/svg+xml',
	].map((mediaType, i) => ({
		id: `a6c6dfa0-dde3-488b-9631-893e940ff3e${i}`,
		name: `file-${i}`,
		bytes: 24,
		mediaType,
	}))
	const initial = snapshot({
		room: { ...room, canWrite: false, canManage: false },
		events: [{ ...message(1, 'Attachments'), attachments: files }],
		trustedActorIds: [bot.id],
	})
	const markup = renderToStaticMarkup(
		<ChatPage
			orgSlug="studio"
			roomId={roomId}
			initialRooms={[initial.room]}
			initialSnapshot={initial}
			selectRoom={() => {}}
		/>,
	)
	expect(markup).toContain('read-only access')
	expect(markup).toContain('Trusted by you')
	expect(markup).toContain('aria-checked="true"')
	expect(markup).toMatch(
		new RegExp(`<img[^>]*src="/chat-assets/studio/${roomId}/${files[0]!.id}"`),
	)
	expect(markup).toContain('<video')
	expect(markup).toContain('<audio')
	expect(markup.match(/download="file-\d"/g)).toHaveLength(5)
	expect(markup.match(/<img /g)).toHaveLength(1)
})

test('long-lived rooms bound live scrollback and retain history while paging back', async () => {
	const { session, sockets } = connect(snapshot())
	const socket = sockets[0]!
	function deliver(first: number, last: number) {
		for (let n = first; n <= last; n++)
			socket.sendFrame({ type: 'event', event: message(n, 'Message ' + n) })
	}
	deliver(2, 501)
	const compact = session.read().snapshot
	expect(compact).toMatchObject({ cursor: 501, hasMore: true })
	expect(compact.events).toHaveLength(400)
	expect(compact.events[0]?.sequence).toBe(102)
	session.setFollowing(false)
	read.mockResolvedValueOnce(
		snapshot({
			events: [message(101, 'Previous')],
			cursor: 101,
			hasMore: true,
		}),
	)
	await session.loadOlder()
	deliver(502, 630)
	expect(session.read().snapshot.events[0]?.sequence).toBe(101)
	session.setFollowing(true)
	deliver(631, 631)
	expect(session.read().snapshot.events).toHaveLength(400)
	expect(session.read().snapshot.cursor).toBe(631)
})
