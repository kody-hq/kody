import { chatAction } from '#start/server/chat'
import { ChatDrafts, type PendingText, type ChatOutbox } from './drafts.ts'
import {
	chatEventSchema,
	chatParticipantSchema,
	type ChatAction,
	type ChatActionResult,
	type ChatEvent,
	type ChatFrame,
	type ChatMessage,
	type ChatSnapshot,
} from '#universal/kody-chat.ts'
import { readChatPage } from './read.ts'

export async function performChatAction(orgSlug: string, action: ChatAction) {
	const result: ChatActionResult = await chatAction({
		data: { orgSlug, action },
	})
	if ('error' in result) throw new Error(result.error)
	return result
}

function updateMessage(
	message: ChatMessage,
	event: Extract<ChatEvent, { type: 'reaction' | 'answer' }>,
): ChatMessage {
	if (event.type === 'answer') {
		const { actor, choice, at } = event
		return { ...message, answer: { actor, choice, at } }
	}
	return { ...message, reactions: withReaction(message, event) }
}

export function withReaction(
	message: ChatMessage,
	{
		emoji,
		actor,
		active,
	}: Pick<
		Extract<ChatEvent, { type: 'reaction' }>,
		'emoji' | 'actor' | 'active'
	>,
) {
	const reactions = message.reactions.slice()
	const index = reactions.findIndex((reaction) => reaction.emoji === emoji)
	const by = new Set(reactions[index]?.by)
	if (active) by.add(actor.id)
	else by.delete(actor.id)
	if (by.size)
		reactions[index < 0 ? reactions.length : index] = { emoji, by: [...by] }
	else if (index >= 0) reactions.splice(index, 1)
	return reactions
}

export function withLiveChanges(
	message: ChatMessage,
	events: Array<ChatEvent>,
) {
	for (const event of events) {
		if (
			(event.type === 'reaction' || event.type === 'answer') &&
			event.target === message.sequence
		)
			message = updateMessage(message, event)
		if (
			event.type === 'message' &&
			event.threadId === message.sequence &&
			(event.threadPosition ?? 0) > (message.threadCount ?? 0)
		)
			message = { ...message, threadCount: event.threadPosition }
	}
	return message
}

// Reads include hydrated messages. Reapply only changes that arrived after
// those messages, including changes received while older history was loading.
function appendEvents(events: Array<ChatEvent>, additions: Array<ChatEvent>) {
	if (!additions.length) return events
	const result = events.slice()
	for (const event of additions) {
		// A live stream is already represented by activeStreams. Only its
		// terminal record belongs in the scrollback, even after reconnect.
		if (event.type === 'media' && !event.final) continue
		if (event.type === 'reaction' || event.type === 'answer') {
			const index = result.findIndex((entry) => entry.sequence === event.target)
			const message = result[index]
			if (message?.type === 'message')
				result[index] = updateMessage(message, event)
		}
		if (event.type === 'message' && event.threadId && event.threadPosition) {
			// A recording and its transcript point to the same discussion.
			for (const [index, root] of result.entries()) {
				if (
					((root.type === 'message' && root.sequence === event.threadId) ||
						(root.type === 'media' && root.threadId === event.threadId)) &&
					(root.threadCount ?? 0) < event.threadPosition
				)
					result[index] = { ...root, threadCount: event.threadPosition }
			}
		}
		// A stream may have accumulated replies before its terminal record.
		if (event.type === 'media' && event.threadId) {
			const last = result.findLast(
				(e) => e.type === 'message' && e.threadId === event.threadId,
			)
			if (
				last?.type === 'message' &&
				(last.threadPosition ?? 0) > (event.threadCount ?? 0)
			) {
				result.push({ ...event, threadCount: last.threadPosition })
				continue
			}
		}
		result.push(event)
	}
	return result
}

type RoomState = {
	snapshot: ChatSnapshot
	connection: 'connecting' | 'live' | 'reconnecting' | 'ended'
}

// Only the server knows each team's membership. A team mention can therefore
// require a receipt even when the current viewer cannot list that team.
function mayNotify(event: ChatEvent, snapshot: ChatSnapshot) {
	const { self, room, notificationMode } = snapshot
	if (event.actor.id === self.id || notificationMode === 'muted') return false
	const username = self.username.replace(/^@/, '').toLowerCase()
	if (event.type === 'control')
		return (
			(event.action === 'create' && room.kind === 'direct') ||
			(event.action === 'invite' && event.username?.toLowerCase() === username)
		)
	if (event.type !== 'message') return false
	if (notificationMode === 'all' || room.kind === 'direct') return true
	const text = event.text.toLowerCase()
	return (
		text.includes('@team/') ||
		text.includes(`@${username}`) ||
		(event.addressedToMe ??
			event.question?.to.replace(/^@/, '').toLowerCase() === username)
	)
}

export class ChatSession {
	readonly orgSlug: string
	readonly roomId: string
	private state: RoomState
	private listeners = new Set<() => void>()
	private threadListeners = new Set<(additions: Array<ChatEvent>) => void>()
	private queued = new Map<number, ChatEvent>()
	private readonly outbox: ChatOutbox
	private target: number
	private socket?: WebSocket
	private retry?: ReturnType<typeof setTimeout>
	private failures = 0
	private active = false
	private following = true
	private reading = false
	private dirty = false
	private seenThrough: number
	private unreadRevision = 0

	readonly drafts: ChatDrafts

	constructor(snapshot: ChatSnapshot, drafts = new ChatDrafts()) {
		this.drafts = drafts
		this.outbox = drafts.outbox(snapshot)
		this.orgSlug = snapshot.room.orgSlug
		this.roomId = snapshot.room.id
		this.state = { snapshot, connection: 'connecting' }
		this.target = snapshot.cursor
		this.seenThrough = snapshot.unreadCount ? 0 : snapshot.cursor
	}

	read = () => this.state

	setFollowing(following: boolean) {
		this.following = following
	}

	subscribe = (listener: () => void) => {
		this.listeners.add(listener)
		return () => this.listeners.delete(listener)
	}

	// Only open threads require a separate history window. Live delivery and
	// reconnect replay both flow through the room's contiguous sequence below.
	onEvents(listener: (additions: Array<ChatEvent>) => void) {
		this.threadListeners.add(listener)
		return () => {
			this.threadListeners.delete(listener)
		}
	}

	async readThread(thread_id: number, before?: number): Promise<ChatSnapshot> {
		return readChatPage({
			orgSlug: this.orgSlug,
			room_id: this.roomId,
			thread_id,
			before,
		})
	}

	private publish(
		patch: Partial<ChatSnapshot>,
		connection = this.state.connection,
	) {
		this.state = { snapshot: { ...this.state.snapshot, ...patch }, connection }
		for (const listener of this.listeners) listener()
	}

	// The WebSocket and action acknowledgements race. Only a contiguous prefix
	// may advance the reconnect cursor, even when our own send arrives first.
	private receive(events: Array<ChatEvent>) {
		const snapshot = this.state.snapshot
		let cursor = snapshot.cursor
		for (const event of events) {
			if (event.sequence <= cursor) continue
			// The durable log fills larger gaps a page at a time.
			if (event.sequence <= cursor + 100) this.queued.set(event.sequence, event)
			this.target = Math.max(this.target, event.sequence)
		}
		const additions: Array<ChatEvent> = []
		for (
			let next = this.queued.get(cursor + 1);
			next;
			next = this.queued.get(cursor + 1)
		) {
			additions.push(next)
			cursor = next.sequence
			this.queued.delete(cursor)
		}
		if (!additions.length) return
		this.acknowledge(additions)
		const activeStreams = new Map(
			snapshot.activeStreams?.map((stream) => [stream.streamId, stream]),
		)
		for (const event of additions) {
			if (event.type === 'message' && event.threadId && event.threadPosition) {
				for (const [key, stream] of activeStreams)
					if (
						stream.threadId === event.threadId &&
						event.threadPosition > (stream.threadCount ?? 0)
					)
						activeStreams.set(key, {
							...stream,
							threadCount: event.threadPosition,
						})
			}
			if (event.type !== 'media') continue
			const stream = activeStreams.get(event.streamId)
			if (event.final) activeStreams.delete(event.streamId)
			else
				activeStreams.set(
					event.streamId,
					stream?.threadCount
						? { ...event, threadCount: stream.threadCount }
						: event,
				)
		}
		for (const listener of this.threadListeners) listener(additions)
		let history = appendEvents(snapshot.events, additions)
		let hasMore = snapshot.hasMore
		if (this.following && history.length > 500) {
			// Preserve the reader's scroll anchor when inspecting older pages.
			// Reactions and answers are already projected onto their messages.
			const cutoff = history.length - 100
			const compact = history.filter(
				(event, index) =>
					index >= cutoff ||
					(event.type !== 'reaction' && event.type !== 'answer'),
			)
			if (compact.length > 400) {
				hasMore = true
				history = compact.slice(-400)
			} else history = compact
		}
		const control = additions.findLast((event) => event.type === 'control')
		this.publish({
			cursor,
			activeStreams: [...activeStreams.values()],
			events: history,
			hasMore,
			...(control && { paused: control.paused }),
		})
	}

	private event(event: ChatEvent) {
		if (event.sequence <= this.state.snapshot.cursor) return
		this.receive([event])
		if (event.type === 'control' || this.target > this.state.snapshot.cursor)
			void this.refresh()
	}

	submit = async (action: ChatAction) => {
		const before = this.state.snapshot.cursor
		const result = await performChatAction(this.orgSlug, action)
		if ('event' in result) this.event(result.event)
		if ('trustedActorIds' in result)
			this.publish({ trustedActorIds: result.trustedActorIds })
		if ('notificationMode' in result) {
			this.unreadRevision++
			// A socket can deliver a new alert before the response to unmute.
			// Never consume it by copying the newest local cursor here.
			this.seenThrough = result.unreadCount
				? 0
				: Math.min(result.cursor ?? before, this.state.snapshot.cursor)
			this.publish({
				notificationMode: result.notificationMode,
				unreadCount: result.unreadCount ?? 0,
			})
		}
		return result
	}

	private acknowledge(events: Array<ChatEvent>) {
		for (const event of events) {
			if (
				event.type === 'message' &&
				event.clientId &&
				event.actor.id === this.state.snapshot.self.id &&
				this.outbox.items.get(event.clientId)?.threadId === event.threadId
			)
				this.outbox.items.delete(event.clientId)
		}
	}

	outgoing(threadId?: number) {
		return Array.from(this.outbox.items.values()).filter(
			(item) => item.threadId === threadId,
		)
	}

	discardText(id: string) {
		if (!this.outbox.items.get(id)?.error) return
		this.outbox.items.delete(id)
		this.publish({})
	}

	async sendText(
		draft: Pick<PendingText, 'id' | 'text' | 'replyTo'>,
		threadId?: number,
	) {
		const { id, text, replyTo } = draft
		const previous = this.outbox.items.get(id)
		if (
			previous &&
			(previous !== draft || !previous.error || previous.threadId !== threadId)
		)
			return
		const pending = {
			id,
			text,
			replyTo,
			threadId,
			at: previous?.at ?? Date.now(),
		}
		this.outbox.items.set(id, pending)
		const last = this.outbox.sending.get(threadId)
		const send = () => this.deliver(pending)
		const request = last ? last.then(send) : send()
		this.outbox.sending.set(threadId, request)
		this.publish({})
		await request
		if (this.outbox.sending.get(threadId) === request)
			this.outbox.sending.delete(threadId)
	}

	private async deliver(pending: PendingText) {
		const { id, text, replyTo, threadId } = pending
		if (this.outbox.items.get(id) !== pending) return
		try {
			const result = await performChatAction(this.orgSlug, {
				type: 'send',
				room_id: this.roomId,
				client_id: id,
				thread_id: threadId,
				text,
				reply_to: replyTo,
			})
			// A different session may now own this room after a navigation.
			const current = this.outbox.current ?? this
			if ('event' in result) current.event(result.event)
			if (this.outbox.items.get(id) !== pending) return
			// A gap in the live log can delay the confirmed row. Keep its local
			// counterpart visible until the missing events arrive.
			if (
				'event' in result &&
				current.active &&
				result.event.sequence > current.state.snapshot.cursor
			)
				return
			this.outbox.items.delete(id)
		} catch (error) {
			// The socket can acknowledge a send before HTTP fails. An old
			// response must never replace a subsequent message or its draft.
			if (this.outbox.items.get(id) !== pending) return
			this.outbox.items.set(id, {
				...pending,
				error:
					error instanceof Error && error.message
						? error.message
						: 'Check your connection and try again.',
			})
		}
		;(this.outbox.current ?? this).publish({})
	}

	// Only the visible, bottom-pinned transcript calls this. Neither a background
	// sync nor loading history should consume another tab's unread messages.
	async markSeen() {
		const snapshot = this.state.snapshot
		const { cursor, events, unreadCount, notificationMode } = snapshot
		if (cursor <= this.seenThrough || notificationMode === 'muted') return
		const previous = this.seenThrough
		this.seenThrough = cursor
		if (
			!unreadCount &&
			!events.some(
				(event) => event.sequence > previous && mayNotify(event, snapshot),
			)
		)
			return
		const revision = ++this.unreadRevision
		try {
			const result = await performChatAction(this.orgSlug, {
				type: 'seen',
				room_id: this.roomId,
				sequence: cursor,
			})
			if ('unreadCount' in result && revision === this.unreadRevision)
				this.publish({ unreadCount: result.unreadCount })
		} catch (error) {
			if (revision === this.unreadRevision) this.seenThrough = previous
			throw error
		}
	}

	// A notification or reply can point far outside the loaded history. Fetch
	// just that message, without advancing either the live or the seen cursor.
	async readMessage(sequence: number) {
		const page = await readChatPage({
			orgSlug: this.orgSlug,
			room_id: this.roomId,
			after: sequence - 1,
			limit: 1,
		})
		const message = page.events[0]
		if (message?.type !== 'message' || message.sequence !== sequence)
			throw new Error(
				'This message is unavailable. Check the link and try again.',
			)
		return message
	}

	async loadOlder() {
		const before = this.state.snapshot.events[0]?.sequence
		if (!before || !this.state.snapshot.hasMore) return
		const page = await readChatPage({
			orgSlug: this.orgSlug,
			room_id: this.roomId,
			before,
		})
		const current = this.state.snapshot
		if (current.events[0]?.sequence !== before) return
		this.publish({
			events: appendEvents(
				page.events.filter((event) => event.sequence < before),
				current.events,
			),
			hasMore: page.hasMore,
		})
	}

	private async refresh() {
		if (!this.active) return
		if (this.reading) {
			this.dirty = true
			return
		}
		this.reading = true
		try {
			do {
				this.dirty = false
				const previous = this.state.snapshot
				const unreadRevision = this.unreadRevision
				const after = previous.cursor
				const page = await readChatPage({
					orgSlug: this.orgSlug,
					room_id: this.roomId,
					after,
					limit: 100,
				})
				if (!this.active) return
				this.receive(page.events)
				const current = this.state.snapshot
				this.target = Math.max(this.target, page.cursor)
				if (current.cursor < this.target && current.cursor === after) {
					throw new Error('Chat history is missing an update.')
				}
				if (page.cursor >= current.cursor) {
					this.publish({
						room: page.room,
						paused: page.paused,
						canResume: page.canResume,
						teamSlugs: page.teamSlugs,
						activeStreams: page.activeStreams,
						...(this.unreadRevision === unreadRevision && {
							unreadCount: page.unreadCount,
							notificationMode: page.notificationMode,
						}),
						participants:
							current.participants === previous.participants
								? page.participants
								: current.participants,
						trustedActorIds:
							current.trustedActorIds === previous.trustedActorIds
								? page.trustedActorIds
								: current.trustedActorIds,
					})
				}
				if (page.hasMore && current.cursor > after) this.dirty = true
			} while (this.dirty || this.state.snapshot.cursor < this.target)
			if (this.socket?.readyState === WebSocket.OPEN) {
				this.failures = 0
				this.publish({}, 'live')
			}
		} catch {
			this.scheduleRetry()
		} finally {
			this.reading = false
		}
	}

	private scheduleRetry() {
		if (!this.active || this.retry) return
		this.socket?.close()
		this.socket = undefined
		this.publish({}, 'reconnecting')
		this.retry = setTimeout(
			this.reconnect,
			Math.min(15_000, 750 * 2 ** this.failures++),
		)
	}

	reconnect = () => {
		if (!this.active) return
		clearTimeout(this.retry)
		this.retry = undefined
		this.socket?.close()
		const url = new URL(
			`/chat-session/${encodeURIComponent(this.orgSlug)}/${encodeURIComponent(this.roomId)}`,
			location.origin,
		)
		url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
		url.searchParams.set('after', String(this.state.snapshot.cursor))
		// HTTP replay also keeps a conversation usable on networks blocking WS.
		if (this.failures) void this.refresh()
		try {
			const socket = new WebSocket(url)
			this.socket = socket
			socket.onopen = () => {
				if (socket === this.socket) void this.refresh()
			}
			socket.onmessage = (message) => {
				if (socket !== this.socket) return
				try {
					const frame = JSON.parse(message.data) as ChatFrame
					if (frame.type === 'event')
						this.event(chatEventSchema.parse(frame.event))
					else if (frame.type === 'presence') {
						this.publish({
							participants: chatParticipantSchema
								.array()
								.parse(frame.participants),
						})
					} else if (
						frame.type === 'sync' &&
						Number.isSafeInteger(frame.cursor)
					) {
						this.target = Math.max(frame.cursor, this.target)
						if (this.target > this.state.snapshot.cursor) void this.refresh()
					}
				} catch {
					this.scheduleRetry()
				}
			}
			socket.onclose = (event) => {
				if (socket !== this.socket) return
				// The server uses 4003 for expired access, room deletion and an
				// explicitly ended session. Retrying cannot refresh those grants.
				if (event.code === 4003) {
					this.active = false
					this.socket = undefined
					this.drafts.clear(this.state.snapshot)
					this.publish({}, 'ended')
				} else this.scheduleRetry()
			}
			socket.onerror = () => {
				if (socket === this.socket) this.scheduleRetry()
			}
		} catch {
			this.scheduleRetry()
		}
	}

	start = () => {
		this.active = true
		this.outbox.current = this
		if (this.outbox.items.size) {
			this.acknowledge(this.state.snapshot.events)
			this.publish({})
		}
		this.reconnect()
		const resume = () => {
			if (document.hidden) return
			if (this.socket?.readyState === WebSocket.OPEN) void this.refresh()
			else this.reconnect()
		}
		window.addEventListener('online', resume)
		document.addEventListener('visibilitychange', resume)
		return () => {
			this.active = false
			if (this.outbox.current === this) this.outbox.current = undefined
			window.removeEventListener('online', resume)
			document.removeEventListener('visibilitychange', resume)
			clearTimeout(this.retry)
			this.socket?.close()
			this.socket = undefined
		}
	}
}
