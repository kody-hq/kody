import { expect, onTestFinished, test, vi } from 'vitest'
import {
	legacyChatEvent,
	chatMessageSchema,
	type ChatAction,
	type ChatActionResult,
	type ChatActor,
	type ChatFrame,
	type ChatMessage,
	type ChatSnapshot,
} from '#universal/kody-chat.ts'
import { ChatSession, withLiveChanges } from './session.ts'

const { readChat, chatAction } = vi.hoisted(() => ({
	readChat:
		vi.fn<
			(input: {
				data: { after: number }
				signal?: AbortSignal
			}) => Promise<ChatSnapshot>
		>(),
	chatAction:
		vi.fn<
			(input: {
				data: { orgSlug: string; action: ChatAction }
			}) => Promise<ChatActionResult>
		>(),
}))
vi.mock('#start/server/chat', () => ({ readChat, chatAction }))

const self: ChatActor = {
	id: 'one',
	kind: 'human',
	name: 'Alex',
	username: 'alex',
	source: 'website',
	profile: null,
}
const peer = { ...self, id: 'two', name: 'Sam', username: 'sam' }
const at = '2026-07-01T12:00:00.000Z'

function message(sequence: number, text: string): ChatMessage {
	return {
		type: 'message',
		sequence,
		actor: peer,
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

function participant(actor: ChatActor) {
	return { actor, online: true, stopped: false, canControl: false }
}

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (reason: Error) => void
	const promise = new Promise<T>((done, fail) => {
		resolve = done
		reject = fail
	})
	return { promise, resolve, reject }
}

function page(...events: Array<ChatMessage>): ChatSnapshot {
	return {
		room: {
			id: 'ad23dbb7-3e6f-4650-9af0-65d74b235c52',
			name: 'Local',
			kind: 'room',
			orgSlug: 'studio',
			createdAt: at,
			href: '/chat',
			actions: ['read', 'presence', 'write'],
			canManage: false,
			canWrite: true,
		},
		self,
		participants: [participant(self)],
		events,
		cursor: events.at(-1)?.sequence ?? 0,
		hasMore: false,
		paused: false,
		canResume: false,
		trustedActorIds: [],
		teamSlugs: [],
		notificationMode: 'mentions',
		unreadCount: 0,
	}
}

function connect(initial = page()) {
	vi.useFakeTimers()
	const sockets: Array<Socket> = []
	class Socket {
		static OPEN = 1
		readyState = 0
		onopen?: () => void
		onclose?: (event: { code: number }) => void
		onmessage?: (event: { data: string }) => void
		constructor(readonly url: URL) {
			sockets.push(this)
		}
		open(sync = true) {
			this.readyState = 1
			this.onopen?.()
			if (sync)
				this.frame({
					type: 'sync',
					cursor: Number(this.url.searchParams.get('after')),
				})
		}
		frame(frame: ChatFrame) {
			this.onmessage?.({ data: JSON.stringify(frame) })
		}
		close() {
			this.readyState = 3
		}
		drop(code = 1006) {
			this.close()
			this.onclose?.({ code })
		}
	}
	const tab = Object.assign(new EventTarget(), { hidden: false })
	vi.stubGlobal('WebSocket', Socket)
	vi.stubGlobal('window', new EventTarget())
	vi.stubGlobal('document', tab)
	vi.stubGlobal('location', new URL('https://kody.local'))
	const session = new ChatSession(initial)
	const stop = session.start()
	onTestFinished(() => {
		stop()
		vi.unstubAllGlobals()
		vi.useRealTimers()
	})
	return { session, sockets, tab, stop }
}

test('after posting, a stalled replacement socket keeps polling from the contiguous cursor until live delivery returns', async () => {
	const { session, sockets } = connect()
	const first = sockets[0]!
	const history: Array<ChatMessage> = []
	readChat.mockImplementation(async ({ data }) => ({
		...page(...history.slice(data.after)),
		cursor: history.length,
	}))
	first.open()
	await vi.advanceTimersByTimeAsync(0)
	const draft = { id: crypto.randomUUID(), text: 'Posted' }
	const sent = { ...message(1, draft.text), actor: self, clientId: draft.id }
	history.push(sent)
	chatAction.mockResolvedValueOnce({ event: sent })
	await session.sendText(draft)
	first.drop()
	await vi.advanceTimersByTimeAsync(1_000)
	expect(session.read().connection).toBe('polling')
	const stalled = sockets[1]!
	history.push(message(2, 'During outage'))
	await vi.advanceTimersByTimeAsync(6_000)
	expect(session.read().snapshot.events).toEqual(history)
	await vi.advanceTimersByTimeAsync(6_000)
	expect(stalled.readyState).toBe(3)
	const replacement = sockets.at(-1)!
	expect(replacement.url.searchParams.get('after')).toBe('2')
	replacement.open()
	await vi.advanceTimersByTimeAsync(0)
	stalled.drop(4003)
	replacement.frame({ type: 'event', event: sent })
	const current = message(3, 'Back online')
	replacement.frame({ type: 'event', event: current })
	const reads = readChat.mock.calls.length
	await vi.advanceTimersByTimeAsync(10_000)
	expect(readChat).toHaveBeenCalledTimes(reads)
	expect(session.read().connection).toBe('live')
	expect(session.read().snapshot.events).toEqual([...history, current])
	expect(chatAction).toHaveBeenCalledOnce()
})

test('a socket receipt advances the queued mentions while the first POST is stalled', async () => {
	const { session, sockets } = connect()
	const socket = sockets[0]!
	const first = {
		id: crypto.randomUUID(),
		text: '@finch maps',
		botMentions: [{ handle: 'finch', participant_id: 'a'.repeat(32) }],
	}
	const next = {
		id: crypto.randomUUID(),
		text: '@finch notes',
		botMentions: [{ handle: 'finch', participant_id: 'b'.repeat(32) }],
	}
	const slow = deferred<ChatActionResult>()
	const sent = {
		...message(1, first.text),
		actor: self,
		clientId: first.id,
		botMentions: first.botMentions,
	}
	const later = {
		...message(2, next.text),
		actor: self,
		clientId: next.id,
		botMentions: next.botMentions,
	}
	chatAction
		.mockReturnValueOnce(slow.promise)
		.mockResolvedValueOnce({ event: later })
	const a = session.sendText(first)
	const b = session.sendText(next)
	expect(session.outgoing()).toMatchObject([first, next])
	expect(chatAction).toHaveBeenCalledOnce()
	socket.frame({ type: 'event', event: sent })
	await vi.advanceTimersByTimeAsync(0)
	expect(chatAction).toHaveBeenCalledTimes(2)
	expect(chatAction.mock.calls.map(([{ data }]) => data.action)).toMatchObject([
		{ client_id: first.id, bot_mentions: first.botMentions },
		{ client_id: next.id, bot_mentions: next.botMentions },
	])
	await Promise.all([a, b])
	expect(session.outgoing()).toEqual([])
	expect(session.read().snapshot.events).toMatchObject([sent, later])
	slow.reject(new Error('Response lost'))
	await vi.advanceTimersByTimeAsync(0)
	expect(session.outgoing()).toEqual([])
	expect(session.read().snapshot.events).toHaveLength(2)
})

test('a reopened room accepts queued replies and their original bot selections through the current session', async () => {
	const root = message(10, 'Discuss the new map')
	const { session, stop } = connect(page(root))
	const first = { id: crypto.randomUUID(), text: 'Ready?' }
	const second = {
		id: crypto.randomUUID(),
		text: '@finch please reply',
		botMentions: [{ handle: 'finch', participant_id: 'c'.repeat(32) }],
	}
	const post = deferred<ChatActionResult>()
	const reply = deferred<ChatActionResult>()
	chatAction
		.mockReturnValueOnce(post.promise)
		.mockReturnValueOnce(reply.promise)
	const a = session.sendText(first, 10)
	const b = session.sendText(second, 10)
	stop()
	const sent = {
		...message(11, first.text),
		actor: self,
		clientId: first.id,
		threadId: 10,
	}
	const delivered = {
		...message(12, second.text),
		actor: self,
		clientId: second.id,
		threadId: 10,
		botMentions: second.botMentions,
	}
	const reopened = new ChatSession(page(root, sent), session.drafts)
	const close = reopened.start()
	try {
		await vi.advanceTimersByTimeAsync(0)
		expect(reopened.outgoing(10)).toMatchObject([second])
		expect(chatAction.mock.calls[1]?.[0].data.action).toMatchObject({
			thread_id: 10,
			client_id: second.id,
			bot_mentions: second.botMentions,
		})
		reply.resolve({ event: delivered })
		await Promise.all([a, b])
		expect(reopened.outgoing(10)).toEqual([])
		expect(reopened.read().snapshot.events).toEqual([root, sent, delivered])
		post.resolve({ event: sent })
		await vi.advanceTimersByTimeAsync(0)
		expect(reopened.read().snapshot.events).toEqual([root, sent, delivered])
	} finally {
		close()
	}
})

test('a hung history request times out without dropping a responsive socket or losing a pending draft', async () => {
	const { session, sockets } = connect()
	const first = sockets[0]!
	const stale = deferred<ChatSnapshot>()
	const lost = deferred<ChatActionResult>()
	const draft = { id: crypto.randomUUID(), text: 'I have a question' }
	const incoming = message(1, 'While we were away')
	const own = { ...message(2, draft.text), actor: self, clientId: draft.id }
	readChat
		.mockReturnValueOnce(stale.promise)
		.mockResolvedValue(page(incoming, own))
	chatAction.mockReturnValueOnce(lost.promise)
	first.open()
	const send = session.sendText(draft)
	first.frame({ type: 'event', event: own })
	expect(session.outgoing()[0]).toMatchObject(draft)
	const signal = readChat.mock.calls[0]![0].signal
	await vi.advanceTimersByTimeAsync(25_000)
	expect(signal?.aborted).toBe(true)
	expect(session.read().connection).toBe('live')
	expect(session.outgoing()[0]).toBeUndefined()
	stale.resolve({ ...page(), paused: true })
	lost.reject(new Error('Network failed'))
	await send
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().snapshot).toMatchObject({
		events: [incoming, own],
		paused: false,
	})
	expect(session.outgoing()[0]).toBeUndefined()
	expect(sockets).toHaveLength(1)
	expect(chatAction).toHaveBeenCalledOnce()
})

test('presence renews a quiet socket until the room heartbeat goes silent', async () => {
	const { session, sockets } = connect()
	const first = sockets[0]!
	readChat.mockResolvedValue(page())
	first.open()
	for (let minute = 1; minute <= 3; minute++) {
		await vi.advanceTimersByTimeAsync(60_000)
		first.frame({ type: 'presence', participants: [participant(self)] })
	}
	expect(sockets).toHaveLength(1)
	expect(readChat).toHaveBeenCalledOnce()
	readChat.mockResolvedValue(page(message(1, 'Missed silently')))
	await vi.advanceTimersByTimeAsync(95_000)
	expect(first.readyState).toBe(3)
	expect(session.read().snapshot.events).toEqual([
		message(1, 'Missed silently'),
	])
	expect(sockets).toHaveLength(2)
})

test('an accepted upgrade without the room’s initial sync keeps reading history and retries the socket', async () => {
	const { session, sockets } = connect()
	const first = sockets[0]!
	readChat
		.mockResolvedValueOnce(page())
		.mockResolvedValue(page(message(1, 'Over HTTP')))
	first.open(false)
	await vi.advanceTimersByTimeAsync(6_000)
	expect(session.read().connection).toBe('polling')
	expect(session.read().snapshot.events).toEqual([message(1, 'Over HTTP')])
	await vi.advanceTimersByTimeAsync(6_000)
	expect(first.readyState).toBe(3)
	sockets[1]!.open()
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().connection).toBe('live')
})

test('returning to a mobile tab replaces stale reads and an apparently open socket, and ignores obsolete callbacks', async () => {
	const { session, sockets, tab, stop } = connect()
	const stale = deferred<ChatSnapshot>()
	const current = message(1, 'Fresh')
	readChat.mockReturnValueOnce(stale.promise).mockResolvedValue(page(current))
	const old = sockets[0]!
	old.open()
	tab.hidden = true
	tab.dispatchEvent(new Event('visibilitychange'))
	window.dispatchEvent(new Event('online'))
	expect(sockets).toHaveLength(1)
	tab.hidden = false
	tab.dispatchEvent(new Event('visibilitychange'))
	expect(old.readyState).toBe(3)
	const fresh = sockets.at(-1)!
	fresh.open()
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().connection).toBe('live')
	stale.reject(new Error('Failed on the old network'))
	old.frame({ type: 'event', event: message(2, 'Stale') })
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().snapshot.events).toEqual([current])
	expect(fresh.readyState).toBe(1)
	stop()
	window.dispatchEvent(new Event('online'))
	await vi.advanceTimersByTimeAsync(120_000)
	expect(sockets).toHaveLength(2)
	expect(fresh.readyState).toBe(3)
})

test('presence keeps known photos, respects explicit removals and hydrates a newcomer once despite more heartbeats', async () => {
	const { session, sockets } = connect()
	const first = sockets[0]!
	const me = { ...self, avatarUrl: '/me.png' }
	const newcomer = { ...peer, avatarUrl: '/sam.png' }
	const other = { ...peer, id: 'three', username: 'jo', name: 'Jo' }
	const updated = { ...other, avatarUrl: '/new.png' }
	readChat.mockResolvedValueOnce({
		...page(),
		self: me,
		participants: [
			participant(me),
			participant({ ...other, avatarUrl: '/old.png' }),
		],
	})
	first.open()
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().snapshot.self).toEqual(me)
	const joining = deferred<ChatSnapshot>()
	readChat.mockReturnValueOnce(joining.promise)
	const presence = (actor: ChatActor) =>
		first.frame({
			type: 'presence',
			participants: [
				participant(peer),
				participant(actor),
				{ ...participant(other), online: false },
			],
		})
	presence(self)
	expect(session.read().snapshot.participants[1]?.actor).toEqual(me)
	presence({ ...self, avatarUrl: null })
	first.frame({ type: 'event', event: message(1, 'Hi') })
	joining.resolve({
		...page(),
		paused: true,
		self: me,
		participants: [
			participant(me),
			participant(newcomer),
			participant(updated),
		],
	})
	await vi.advanceTimersByTimeAsync(0)
	presence(self)
	expect(session.read().snapshot.paused).toBe(false)
	expect(session.read().snapshot.participants).toEqual([
		participant(newcomer),
		participant({ ...self, avatarUrl: null }),
		{ ...participant(updated), online: false },
	])
	expect(readChat).toHaveBeenCalledTimes(2)
})

test('an acknowledgement ahead of a stale empty replay catches up immediately without interrupting live delivery', async () => {
	const { session, sockets } = connect()
	const pending = deferred<ChatSnapshot>()
	const earlier = message(1, 'In transit')
	const sent = {
		...message(2, 'Posted'),
		actor: self,
		clientId: crypto.randomUUID(),
	}
	readChat
		.mockReturnValueOnce(pending.promise)
		.mockResolvedValueOnce(page(earlier, sent))
	sockets[0]!.open()
	chatAction.mockResolvedValueOnce({ event: sent })
	await session.sendText({ id: sent.clientId, text: sent.text })
	pending.resolve(page())
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().snapshot.events).toEqual([earlier, sent])
	expect(session.read().connection).toBe('live')
	expect(readChat).toHaveBeenCalledTimes(2)
	expect(sockets).toHaveLength(1)
	expect(chatAction).toHaveBeenCalledOnce()
})

test('a blocked WebSocket does not interrupt HTTP recovery, and a hidden tab pauses polling until it returns', async () => {
	const { session, sockets, tab } = connect()
	const original = WebSocket
	vi.stubGlobal('WebSocket', undefined)
	const incoming = message(1, 'Over HTTP')
	readChat
		.mockRejectedValueOnce(new Error('Offline'))
		.mockResolvedValue(page(incoming))
	sockets[0]!.drop()
	await vi.advanceTimersByTimeAsync(1_000)
	expect(session.read().connection).toBe('reconnecting')
	await vi.advanceTimersByTimeAsync(8_000)
	expect(session.read().connection).toBe('polling')
	expect(session.read().snapshot.events).toEqual([incoming])
	const reads = readChat.mock.calls.length
	tab.hidden = true
	tab.dispatchEvent(new Event('visibilitychange'))
	await vi.advanceTimersByTimeAsync(60_000)
	expect(readChat).toHaveBeenCalledTimes(reads)
	vi.stubGlobal('WebSocket', original)
	tab.hidden = false
	tab.dispatchEvent(new Event('visibilitychange'))
	sockets.at(-1)!.open()
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().connection).toBe('live')
	expect(sockets.at(-1)!.url.searchParams.get('after')).toBe('1')
})

test('going offline releases an open socket, then returning online and restoring a cached page renew the connection', async () => {
	const { session, sockets } = connect()
	readChat.mockResolvedValue(page())
	const first = sockets[0]!
	first.open()
	await vi.advanceTimersByTimeAsync(0)
	window.dispatchEvent(new Event('offline'))
	expect(first.readyState).toBe(3)
	expect(session.read().connection).toBe('reconnecting')
	window.dispatchEvent(new Event('online'))
	sockets[1]!.open()
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().connection).toBe('live')
	window.dispatchEvent(
		Object.assign(new Event('pageshow'), { persisted: false }),
	)
	expect(sockets).toHaveLength(2)
	window.dispatchEvent(
		Object.assign(new Event('pageshow'), { persisted: true }),
	)
	expect(sockets[1]!.readyState).toBe(3)
	sockets[2]!.open()
	await vi.advanceTimersByTimeAsync(1_000)
	expect(sockets).toHaveLength(3)
	expect(session.read().connection).toBe('live')
})

test('a missed online event cannot strand the room after the network returns', async () => {
	const { session, sockets } = connect()
	readChat.mockResolvedValue(page())
	sockets[0]!.open()
	await vi.advanceTimersByTimeAsync(0)
	window.dispatchEvent(new Event('offline'))
	readChat.mockResolvedValue(page(message(1, 'Reconnected')))
	await vi.advanceTimersByTimeAsync(6_000)
	expect(sockets).toHaveLength(2)
	sockets[1]!.open()
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().connection).toBe('live')
	expect(session.read().snapshot.events).toEqual([message(1, 'Reconnected')])
})

test('only a definite refusal of the initial send can reopen an editable draft', async () => {
	const session = new ChatSession(page())
	const draft = {
		id: crypto.randomUUID(),
		text: '@finch check the map',
		replyTo: 2,
		botMentions: [{ handle: 'finch', participant_id: 'bot' }],
	}
	const original = {
		text: draft.text + ' ',
		bindings: new Map([
			['finch', 'bot'],
			['sam', null],
		]),
		reply: message(2, 'Updated map'),
	}
	chatAction.mockResolvedValueOnce({ error: 'Choose the bot again.' })
	await session.sendText(draft, 1, original)
	const rejected = session.outgoing(1)[0]!
	expect(rejected.edit).toEqual(original)
	await session.sendText(rejected, 1)
	expect(chatAction).toHaveBeenCalledOnce()
	session.discardText(rejected.id)

	// A response lost in transit can hide a successful write. A subsequent
	// refusal (e.g. permissions changed) cannot undo it.
	chatAction.mockRejectedValueOnce(new Error('Connection interrupted'))
	chatAction.mockResolvedValueOnce({ error: 'Posting is paused.' })
	await session.sendText(draft, 1, original)
	expect(session.outgoing(1)[0]?.edit).toBeUndefined()
	await session.sendText(session.outgoing(1)[0]!, 1)
	expect(session.outgoing(1)[0]?.edit).toBeUndefined()
	expect(chatAction.mock.calls[2]).toEqual(chatAction.mock.calls[1])
	expect(chatAction.mock.calls[2]![0].data.action).toMatchObject({
		client_id: draft.id,
		thread_id: 1,
		reply_to: 2,
		bot_mentions: draft.botMentions,
	})
})

test('a stalled edit releases the editor and accepts a late acknowledgement', async () => {
	const original = { ...message(1, 'draft'), actor: self }
	const { session } = connect(page(original))
	readChat.mockResolvedValue(page(original))
	const lost = deferred<ChatActionResult>()
	chatAction.mockReturnValueOnce(lost.promise)
	const edit = session.submit({
		type: 'edit',
		room_id: page().room.id,
		sequence: 1,
		revision: 0,
		text: 'updated',
	})
	await Promise.all([
		expect(edit).rejects.toThrow(/confirm the edit/),
		vi.advanceTimersByTimeAsync(35_000),
	])
	lost.resolve({
		event: {
			type: 'edit',
			target: 1,
			sequence: 2,
			at,
			actor: self,
			trust: 'untrusted',
			text: 'updated',
		},
	})
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().snapshot.events[0]).toMatchObject({
		text: 'updated',
		revision: 2,
	})
})

test('an unconfirmed POST unlocks an explicit retry with the same receipt and still accepts a late original acknowledgement', async () => {
	const { session, sockets } = connect()
	readChat.mockResolvedValue(page())
	const socket = sockets[0]!
	socket.open()
	socket.frame({ type: 'sync', cursor: 0 })
	await vi.advanceTimersByTimeAsync(0)
	const draft = { id: crypto.randomUUID(), text: 'Can you hear me?' }
	const sent = { ...message(1, draft.text), actor: self, clientId: draft.id }
	const lost = deferred<ChatActionResult>()
	const retry = deferred<ChatActionResult>()
	chatAction
		.mockReturnValueOnce(lost.promise)
		.mockReturnValueOnce(retry.promise)
	const posting = session.sendText(draft)
	await vi.advanceTimersByTimeAsync(35_000)
	expect(session.outgoing()[0]?.error).toBeTruthy()
	expect(session.outgoing()[0]).toMatchObject(draft)
	expect(chatAction).toHaveBeenCalledOnce()
	await posting
	const trying = session.sendText(session.outgoing()[0]!)
	expect(chatAction.mock.calls).toHaveLength(2)
	expect(chatAction.mock.calls[0]![0].data.action).toMatchObject({
		type: 'send',
		client_id: draft.id,
		text: draft.text,
	})
	expect(chatAction.mock.calls[1]).toEqual(chatAction.mock.calls[0])
	lost.resolve({ event: sent })
	await vi.advanceTimersByTimeAsync(0)
	expect(session.outgoing()[0]).toBeUndefined()
	retry.reject(new Error('Connection lost'))
	await trying
	expect(session.outgoing()[0]).toBeUndefined()
	expect(session.read().snapshot.events).toEqual([sent])
})

test('replaying a closing marker on the next page preserves the final spoken line', async () => {
	const initial = page()
	initial.room.actions.push('read_stream')
	const { session, sockets } = connect(initial)
	const part = {
		type: 'media' as const,
		sequence: 100,
		at,
		actor: peer,
		trust: 'untrusted' as const,
		streamId: crypto.randomUUID(),
		index: 0,
		threadId: 100,
		mediaType: 'application/vnd.kody.transcript+json',
		attachment: null,
		final: false,
		interrupted: false,
	}
	const prior = Array.from({ length: 99 }, (_, i) => message(i + 1, String(i)))
	readChat
		.mockResolvedValueOnce({
			...initial,
			activeStreams: [],
			cursor: 100,
			hasMore: true,
			events: [
				...prior,
				{
					...part,
					cues: [
						{
							text: 'We chose green.',
							start_ms: 0,
							end_ms: 10,
							speaker: { kind: 'unknown' },
						},
					],
				},
			],
		})
		.mockResolvedValueOnce({
			...initial,
			activeStreams: [],
			cursor: 101,
			events: [{ ...part, sequence: 101, index: 1, final: true }],
		})
	sockets[0]!.open()
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().snapshot.events.at(-1)).toMatchObject({
		sequence: 101,
		captionPreview: 'We chose green.',
	})
	expect(session.read().snapshot.activeStreams).toEqual([])
})

test('a multi-page outage catches up in order when the replacement socket and an acknowledgement jump ahead', async () => {
	const { session, sockets } = connect()
	const first = sockets[0]!
	const middle = deferred<ChatSnapshot>()
	const draft = { id: crypto.randomUUID(), text: 'All caught up?' }
	const sent = { ...message(251, draft.text), actor: self, clientId: draft.id }
	const history = Array.from({ length: 250 }, (_, i) =>
		message(i + 1, String(i + 1)),
	)
	history.push(sent)
	const delivered: Array<number> = []
	session.onEvents((events) =>
		delivered.push(...events.map(({ sequence }) => sequence)),
	)
	readChat
		.mockResolvedValueOnce(page())
		.mockResolvedValueOnce({ ...page(...history.slice(0, 100)), hasMore: true })
		.mockReturnValueOnce(middle.promise)
		.mockResolvedValueOnce(page(...history.slice(200)))
	first.open()
	await vi.advanceTimersByTimeAsync(0)
	first.drop()
	await vi.advanceTimersByTimeAsync(1_000)
	const next = sockets[1]!
	expect(next.url.searchParams.get('after')).toBe('100')
	next.open()
	next.frame({ type: 'sync', cursor: 251 })
	chatAction.mockResolvedValueOnce({ event: sent })
	await session.sendText(draft)
	next.frame({ type: 'event', event: sent })
	expect(session.read().snapshot.cursor).toBe(100)
	middle.resolve({ ...page(...history.slice(100, 200)), hasMore: true })
	await vi.advanceTimersByTimeAsync(0)
	expect(readChat.mock.calls.map(([request]) => request.data.after)).toEqual([
		0, 0, 100, 200,
	])
	expect(session.read().snapshot.events).toEqual(history)
	expect(delivered).toEqual(history.map(({ sequence }) => sequence))
	expect(session.read().connection).toBe('live')
	expect(chatAction).toHaveBeenCalledOnce()
})

test('older live edits cannot replace a newer message revision on a history page', () => {
	const entry = message(1, 'original')
	const edit = {
		type: 'edit' as const,
		target: 1,
		sequence: 3,
		text: 'latest',
		at,
		actor: peer,
		trust: 'untrusted' as const,
	}
	expect(chatMessageSchema.parse(legacyChatEvent(edit))).toMatchObject({
		sequence: 3,
		replyTo: 1,
		text: 'Edited: latest',
	})
	const revised = withLiveChanges(entry, [edit])
	expect(revised).toMatchObject({
		sequence: 1,
		text: 'latest',
		editedAt: at,
		revision: 3,
	})
	expect(
		withLiveChanges(revised, [{ ...edit, sequence: 2, text: 'older' }]),
	).toBe(revised)
})

test('a read or heartbeat that repeats the room keeps its objects, and each change replaces only what it touched', async () => {
	const initial = {
		...page(message(1, 'Hi')),
		participants: [participant(self), participant(peer)],
		teamSlugs: ['design'],
	}
	const { session, sockets, tab } = connect(initial)
	let server = initial
	// Each response is parsed from the network, so none of its objects repeat.
	readChat.mockImplementation(async ({ data }) => ({
		...structuredClone(server),
		events: server.events.filter((event) => event.sequence > data.after),
	}))
	const reread = async () => {
		tab.dispatchEvent(new Event('visibilitychange'))
		sockets.at(-1)!.open()
		await vi.advanceTimersByTimeAsync(0)
		return session.read().snapshot
	}
	const first = await reread()
	expect(readChat).toHaveBeenCalled()
	for (const key of [
		'self',
		'room',
		'participants',
		'trustedActorIds',
		'teamSlugs',
	] as const)
		expect(first[key]).toBe(initial[key])

	// The room may list the same people in another order.
	sockets.at(-1)!.frame({
		type: 'presence',
		participants: [
			{
				...participant(peer),
				activity: { state: 'typing', expiresAt: at },
			},
			participant(self),
		],
	})
	const typing = session.read().snapshot
	expect(typing.participants.map(({ activity }) => activity?.state)).toEqual([
		'typing',
		undefined,
	])
	expect(typing.participants[0]?.actor).toBe(initial.participants[1]?.actor)
	expect(typing.participants[1]).toBe(initial.participants[0])

	chatAction.mockResolvedValueOnce({ trustedActorIds: [peer.id] })
	await session.submit({
		type: 'control',
		action: 'trust',
		room_id: initial.room.id,
		participant_id: peer.id,
	})
	expect(session.read().snapshot.trustedActorIds).toEqual([peer.id])

	server = {
		...server,
		self: { ...self, name: 'Alexis' },
		room: { ...server.room, actions: ['read'], canWrite: false },
		participants: [participant({ ...peer, name: 'Samira' })],
		trustedActorIds: [],
		teamSlugs: ['design', 'support'],
	}
	const changed = await reread()
	expect(changed).toMatchObject({
		self: { name: 'Alexis' },
		room: { actions: ['read'], canWrite: false },
		participants: [{ actor: { name: 'Samira' } }],
		trustedActorIds: [],
		teamSlugs: ['design', 'support'],
	})
	expect(changed.events[0]).toBe(initial.events[0])
})

test('a heartbeat that repeats the roster during a read still outranks that read', async () => {
	const roster = [participant(self), participant(peer)]
	const { session, sockets } = connect({ ...page(), participants: roster })
	const reading = deferred<ChatSnapshot>()
	readChat.mockReturnValueOnce(reading.promise)
	sockets[0]!.open()
	sockets[0]!.frame({ type: 'presence', participants: roster })
	// The page was assembled before the heartbeat was sent.
	reading.resolve({
		...page(),
		participants: [participant(self), { ...participant(peer), online: false }],
	})
	await vi.advanceTimersByTimeAsync(0)
	expect(session.read().snapshot.participants).toEqual(roster)
})
