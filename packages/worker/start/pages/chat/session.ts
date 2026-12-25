import {
	isDeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { replaceEqualDeep } from '@tanstack/react-query'
import { chatAction } from '#start/server/chat'
import {
	ChatDrafts,
	type PendingText,
	type ChatOutbox,
	type TextDraft,
} from './drafts.ts'
import {
	chatEventSchema,
	chatParticipantSchema,
	type ChatAction,
	type ChatActionResult,
	type ChatEvent,
	type ChatFrame,
	type ChatMessage,
	type ChatParticipant,
	type ChatSnapshot,
} from '#universal/kody-chat.ts'
import { readChatPage } from './read.ts'

// Only a caller-correctable response confirms the server refused a write.
// A transport failure can arrive after the room committed it.
class ChatActionRejected extends Error {}

export async function performChatAction(orgSlug: string, action: ChatAction) {
	const result: ChatActionResult = await chatAction({
		data: { orgSlug, action },
	})
	if ('error' in result) throw new ChatActionRejected(result.error)
	return result
}

function updateMessage(
	message: ChatMessage,
	event: Extract<ChatEvent, { type: 'edit' | 'reaction' | 'answer' }>,
): ChatMessage {
	if (event.type === 'edit')
		return (message.revision ?? 0) >= event.sequence
			? message
			: {
					...message,
					text: event.text,
					botMentions: event.botMentions,
					...(event.deleted && {
						deleted: true as const,
						attachments: [],
						reactions: [],
					}),
					editedAt: event.deleted ? undefined : event.at,
					revision: event.sequence,
				}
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
			(event.type === 'edit' ||
				event.type === 'reaction' ||
				event.type === 'answer') &&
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
		if (
			event.type === 'edit' ||
			event.type === 'reaction' ||
			event.type === 'answer'
		) {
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
	connection: 'connecting' | 'live' | 'polling' | 'reconnecting' | 'ended'
}

// Presence carries the latest activity. Photos come from a website read,
// which can arrive on either side of that presence frame.
function mergePresence(
	participants: Array<ChatParticipant>,
	source: Array<ChatParticipant>,
	atReadStart?: Array<ChatParticipant>,
) {
	const known = new Map(source.map(({ actor }) => [actor.id, actor]))
	const before =
		atReadStart &&
		new Map(atReadStart.map(({ actor }) => [actor.id, actor.avatarUrl]))
	let joined = false
	const roster = participants.map((participant) => {
		const { actor } = participant
		const previous = known.get(actor.id)
		if (!previous && actor.kind === 'human') joined = true
		// An in-flight read may replace a photo carried through a heartbeat.
		// Preserve a newer socket value, including an explicit removal.
		if (
			previous?.avatarUrl === undefined ||
			(actor.avatarUrl !== undefined &&
				actor.avatarUrl !== before?.get(actor.id))
		)
			return participant
		return {
			...participant,
			actor: { ...actor, avatarUrl: previous.avatarUrl },
		}
	})
	return { participants: roster, joined }
}

// A memoized message compares by identity, and every read or heartbeat
// carries the whole roster again. Equal data keeps the object it already
// has, so only a real change reaches the rows. Participants match by actor
// because the room may list them in another order.
function keepKnown(
	previous: ChatSnapshot,
	patch: Partial<ChatSnapshot>,
): Partial<ChatSnapshot> {
	const { self, room, trustedActorIds, teamSlugs, participants } = patch
	const next = { ...patch }
	if (self) next.self = replaceEqualDeep(previous.self, self)
	if (room) next.room = replaceEqualDeep(previous.room, room)
	if (trustedActorIds)
		next.trustedActorIds = replaceEqualDeep(
			previous.trustedActorIds,
			trustedActorIds,
		)
	if (teamSlugs)
		next.teamSlugs = replaceEqualDeep(previous.teamSlugs, teamSlugs)
	if (participants) {
		const known = new Map(
			previous.participants.map((participant) => [
				participant.actor.id,
				participant,
			]),
		)
		const roster = participants.map((participant) =>
			replaceEqualDeep(known.get(participant.actor.id), participant),
		)
		next.participants =
			roster.length === previous.participants.length &&
			roster.every((item, index) => item === previous.participants[index])
				? previous.participants
				: roster
	}
	return next
}

const handshakeMs = 10_000
// ChatRoom.alarm broadcasts presence every minute, even in an idle room.
const silenceMs = 90_000
const replayMs = 15_000
const pollMs = 5_000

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
	private receiving = false
	private socketTimer?: ReturnType<typeof setTimeout>
	private readTimer?: ReturnType<typeof setTimeout>
	private failures = 0
	private active = false
	private following = true
	private reading?: AbortController
	private dirty = false
	private seenThrough: number
	private unreadRevision = 0
	// Equal data keeps its object, so identity cannot reveal that a heartbeat
	// or a trust change arrived while a read was in flight.
	private rosterRevision = 0
	private trustRevision = 0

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
		const previous = this.state.snapshot
		this.state = {
			snapshot: { ...previous, ...keepKnown(previous, patch) },
			connection,
		}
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
		for (const [index, event] of additions.entries()) {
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
			if (event.final) {
				activeStreams.delete(event.streamId)
				const last = stream?.cues?.at(-1)
				if (
					!event.cues &&
					last &&
					snapshot.room.actions.includes('read_stream')
				)
					additions[index] = {
						...event,
						captionPreview: [...last.text].slice(0, 180).join(''),
					}
			} else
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
					(event.type !== 'edit' &&
						event.type !== 'reaction' &&
						event.type !== 'answer'),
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
		if (action.type === 'edit') {
			try {
				return await withDeadline(
					{ label: 'chat.edit', timeoutMs: outboundTimeoutMs.http },
					() => this.perform(action),
				)
			} catch (error) {
				if (!isDeadlineExceededError(error)) throw error
				void this.refresh()
				throw new Error(
					'Couldn’t confirm the edit. Retry or cancel to check the message.',
				)
			}
		}
		if (action.type !== 'send' || !action.client_id) return this.perform(action)
		// The message may already be committed. Bound the composer's wait,
		// but let a late acknowledgement reconcile the same client receipt.
		const { client_id } = action
		const receipt = this.outbox.items.has(client_id)
			? new Promise<{ event: ChatMessage }>((resolve) => {
					this.outbox.receipts.set(client_id, (event) => resolve({ event }))
				})
			: undefined
		try {
			return await withDeadline(
				{ label: 'chat.send', timeoutMs: outboundTimeoutMs.http },
				() =>
					receipt
						? Promise.race([this.perform(action), receipt])
						: this.perform(action),
			)
		} catch (error) {
			if (!isDeadlineExceededError(error)) throw error
			const current = this.outbox.current ?? this
			void current.refresh()
			throw new Error('Message delivery is unconfirmed. You can retry safely.')
		} finally {
			if (receipt) this.outbox.receipts.delete(client_id)
		}
	}

	private async perform(action: ChatAction) {
		const before = this.state.snapshot.cursor
		const result = await performChatAction(this.orgSlug, action)
		if ('event' in result) {
			// A room can be reopened while its original request is in flight.
			const current =
				action.type === 'send' ? (this.outbox.current ?? this) : this
			current.event(result.event)
		}
		if ('trustedActorIds' in result) {
			this.trustRevision++
			this.publish({ trustedActorIds: result.trustedActorIds })
		}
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
			) {
				this.outbox.receipts.get(event.clientId)?.(event)
				this.outbox.items.delete(event.clientId)
			}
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
		draft: Pick<PendingText, 'id' | 'text' | 'replyTo' | 'botMentions'>,
		threadId?: number,
		original?: TextDraft,
	) {
		const { id, text, replyTo, botMentions } = draft
		const previous = this.outbox.items.get(id)
		if (
			previous &&
			(previous !== draft ||
				!previous.error ||
				previous.edit ||
				previous.threadId !== threadId)
		)
			return
		const pending = {
			id,
			text,
			replyTo,
			reply: previous?.reply ?? original?.reply ?? undefined,
			botMentions,
			threadId,
			at: previous?.at ?? Date.now(),
		}
		this.outbox.items.set(id, pending)
		const last = this.outbox.sending.get(threadId)
		const send = () => this.deliver(pending, previous ? undefined : original)
		const request = last ? last.then(send) : send()
		this.outbox.sending.set(threadId, request)
		this.publish({})
		await request
		if (this.outbox.sending.get(threadId) === request)
			this.outbox.sending.delete(threadId)
	}

	private async deliver(pending: PendingText, original?: TextDraft) {
		const { id, text, replyTo, threadId, botMentions } = pending
		if (this.outbox.items.get(id) !== pending) return
		try {
			const result = await this.submit({
				type: 'send',
				room_id: this.roomId,
				client_id: id,
				thread_id: threadId,
				text,
				reply_to: replyTo,
				...(botMentions && { bot_mentions: botMentions }),
			})
			const current = this.outbox.current ?? this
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
			// Only a definitive refusal of the first attempt is safe to edit.
			// An earlier, unconfirmed request may already have succeeded.
			const edit = error instanceof ChatActionRejected ? original : undefined
			if (edit && botMentions) {
				const current = this.outbox.current ?? this
				void current.refresh()
			}
			this.outbox.items.set(id, {
				...pending,
				...(edit && { edit }),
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

	private cancelRead() {
		clearTimeout(this.readTimer)
		this.readTimer = undefined
		this.reading?.abort()
		this.reading = undefined
	}

	private poll() {
		if (!this.active || document.hidden) return
		this.readTimer = setTimeout(() => void this.refresh(), pollMs)
	}

	// A network change can strand a fetch as well as a socket. Bound each
	// page independently so a long, progressing replay can still finish.
	private async refresh() {
		if (!this.active || document.hidden) return
		if (this.reading) {
			this.dirty = true
			return
		}
		clearTimeout(this.readTimer)
		this.reading = new AbortController()
		const { signal } = this.reading
		const failed = () => {
			if (signal.aborted) return
			this.cancelRead()
			this.publish({}, 'reconnecting')
			this.poll()
		}
		try {
			do {
				this.dirty = false
				const previous = this.state.snapshot
				const unreadRevision = this.unreadRevision
				const rosterRevision = this.rosterRevision
				const trustRevision = this.trustRevision
				const after = previous.cursor
				const target = this.target
				this.readTimer = setTimeout(failed, replayMs)
				const page = await readChatPage(
					{
						orgSlug: this.orgSlug,
						room_id: this.roomId,
						after,
						limit: 100,
					},
					signal,
				)
				if (signal.aborted) return
				clearTimeout(this.readTimer)
				this.readTimer = undefined
				this.receive(page.events)
				const current = this.state.snapshot
				this.target = Math.max(this.target, page.cursor)
				// A newer send or sync can reveal a gap after this request
				// started. Only a gap already known then implies a missing page.
				if (current.cursor < target && current.cursor === after) {
					throw new Error('Chat history is missing an update.')
				}
				// A chat event can overtake the read without invalidating its
				// photos. Keep the newer roster and sequence-dependent metadata.
				const fresh = page.cursor >= current.cursor
				this.publish({
					self: page.self,
					participants:
						fresh && this.rosterRevision === rosterRevision
							? page.participants
							: mergePresence(
									current.participants,
									page.participants,
									previous.participants,
								).participants,
					...(fresh && {
						room: page.room,
						paused: page.paused,
						canResume: page.canResume,
						teamSlugs: page.teamSlugs,
						// The room reports streams active at the head, which can be
						// pages ahead of this cursor. Let replay carry the last cue
						// across page boundaries until we catch up.
						...((!page.hasMore ||
							!page.room.actions.includes('read_stream')) && {
							activeStreams: page.activeStreams,
						}),
						...(this.unreadRevision === unreadRevision && {
							unreadCount: page.unreadCount,
							notificationMode: page.notificationMode,
						}),
						trustedActorIds:
							this.trustRevision === trustRevision
								? page.trustedActorIds
								: current.trustedActorIds,
					}),
				})
				if (page.hasMore && current.cursor > after) this.dirty = true
			} while (this.dirty || this.state.snapshot.cursor < this.target)
			this.reading = undefined
			if (this.receiving && this.socket?.readyState === WebSocket.OPEN)
				this.live()
			else {
				this.publish({}, 'polling')
				this.poll()
			}
		} catch {
			failed()
		}
	}

	private live() {
		clearTimeout(this.readTimer)
		this.readTimer = undefined
		this.failures = 0
		this.publish({}, 'live')
	}

	private closeSocket() {
		clearTimeout(this.socketTimer)
		this.receiving = false
		const socket = this.socket
		this.socket = undefined
		socket?.close()
	}

	private scheduleRetry = () => {
		if (!this.active) return
		this.closeSocket()
		if (this.state.connection !== 'polling') this.publish({}, 'reconnecting')
		if (document.hidden) return
		// HTTP keeps up with the room independently of upgrade backoff. An
		// unsuccessful upgrade must not interrupt a working poll.
		if (this.readTimer === undefined && !this.reading) void this.refresh()
		this.socketTimer = setTimeout(
			this.connect,
			Math.min(15_000, 750 * 2 ** this.failures++),
		)
	}

	private watchSocket(ms: number) {
		clearTimeout(this.socketTimer)
		this.socketTimer = setTimeout(this.scheduleRetry, ms)
	}

	private connect = () => {
		if (!this.active || document.hidden) return
		const url = new URL(
			`/chat-session/${encodeURIComponent(this.orgSlug)}/${encodeURIComponent(this.roomId)}`,
			location.origin,
		)
		url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
		url.searchParams.set('after', String(this.state.snapshot.cursor))
		try {
			const socket = new WebSocket(url)
			this.socket = socket
			this.watchSocket(handshakeMs)
			socket.onopen = () => {
				if (socket !== this.socket) return
				// The room sends sync immediately. An accepted upgrade alone
				// doesn't prove this network can deliver frames.
				this.watchSocket(handshakeMs)
				void this.refresh()
			}
			socket.onmessage = (message) => {
				if (socket !== this.socket) return
				try {
					const frame = JSON.parse(message.data) as ChatFrame
					if (frame.type === 'event')
						this.event(chatEventSchema.parse(frame.event))
					else if (frame.type === 'presence') {
						const { participants, joined } = mergePresence(
							chatParticipantSchema.array().parse(frame.participants),
							this.state.snapshot.participants,
						)
						this.rosterRevision++
						this.publish({ participants })
						if (joined) void this.refresh()
					} else if (
						frame.type === 'sync' &&
						Number.isSafeInteger(frame.cursor) &&
						frame.cursor >= 0
					) {
						this.target = Math.max(frame.cursor, this.target)
						if (this.target > this.state.snapshot.cursor) void this.refresh()
					} else return
					this.watchSocket(silenceMs)
					if (!this.receiving) {
						this.receiving = true
						if (this.state.connection === 'polling' && !this.reading)
							this.live()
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
					this.closeSocket()
					this.cancelRead()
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

	reconnect = () => {
		if (!this.active) return
		this.closeSocket()
		this.cancelRead()
		if (this.state.connection === 'live') this.publish({}, 'connecting')
		void this.refresh()
		this.connect()
	}

	start = () => {
		this.active = true
		this.outbox.current = this
		if (this.outbox.items.size) {
			this.acknowledge(this.state.snapshot.events)
			this.publish({})
		}
		this.connect()
		const offline = () => {
			if (!this.active) return
			this.closeSocket()
			this.cancelRead()
			this.publish({}, 'reconnecting')
			// The browser may miss the matching online event during sleep.
			this.socketTimer = setTimeout(this.reconnect, pollMs)
		}
		const resume = () => {
			// Mobile browsers can retain OPEN across a network switch or sleep.
			if (!document.hidden) this.reconnect()
		}
		const restore = (event: PageTransitionEvent) => {
			if (event.persisted) resume()
		}
		window.addEventListener('offline', offline)
		window.addEventListener('online', resume)
		window.addEventListener('pageshow', restore)
		document.addEventListener('visibilitychange', resume)
		return () => {
			this.active = false
			window.removeEventListener('offline', offline)
			if (this.outbox.current === this) this.outbox.current = undefined
			window.removeEventListener('online', resume)
			window.removeEventListener('pageshow', restore)
			document.removeEventListener('visibilitychange', resume)
			this.closeSocket()
			this.cancelRead()
		}
	}
}
