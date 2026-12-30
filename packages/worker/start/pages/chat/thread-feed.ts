import type {
	ChatEvent,
	ChatMessage,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import { updateCaptions, type MediaPart } from './meetings.ts'
import { withLiveChanges, type ChatSession } from './session.ts'

type ThreadState = {
	transcripts: Array<MediaPart>
	root?: ChatSnapshot['threadRoot']
	messages: Array<ChatMessage>
	/** A linked reply outside the contiguous page of recent messages. */
	earlier?: ChatMessage
	hasMore: boolean
	pending: boolean
	failed: boolean
}

function touches(event: ChatEvent, id: number) {
	return (
		event.type !== 'control' &&
		(event.threadId === id ||
			((event.type === 'edit' ||
				event.type === 'reaction' ||
				event.type === 'answer') &&
				event.target === id))
	)
}

function merge(state: ThreadState, events: Array<ChatEvent>): ThreadState {
	let { root, messages, earlier, transcripts } = state
	if (!root) return state
	for (const event of events) {
		if (event.type === 'message') {
			if (event.sequence > (messages.at(-1)?.sequence ?? 0))
				messages = [...messages, event]
			if (
				event.threadPosition &&
				event.threadPosition > (root.threadCount ?? 0)
			)
				root = { ...root, threadCount: event.threadPosition }
		} else if (event.type === 'media' && root.type === 'media') {
			if (event.streamId === root.streamId && event.sequence > root.sequence)
				root = { ...event, threadCount: root.threadCount }
			if (
				event.streamId === root.streamId ||
				event.sourceStreamId === root.streamId
			)
				transcripts = updateCaptions(transcripts, event)
		} else if (
			event.type === 'edit' ||
			event.type === 'reaction' ||
			event.type === 'answer'
		) {
			if (root.type === 'message' && event.target === root.sequence)
				root = withLiveChanges(root, [event])
			if (earlier && event.target === earlier.sequence)
				earlier = withLiveChanges(earlier, [event])
			const index = messages.findIndex((item) => item.sequence === event.target)
			if (index !== -1)
				messages = messages.with(
					index,
					withLiveChanges(messages[index]!, [event]),
				)
		}
	}
	return { ...state, root, messages, earlier, transcripts }
}

/** Read a filtered window independently of the room scrollback. Keep events
 * from the room socket while a page is in flight, including edits to older
 * messages outside that window. No second socket or long poll is needed. */
export class ThreadFeed {
	private readonly session: Pick<
		ChatSession,
		'readThread' | 'readMessage' | 'onEvents'
	>
	readonly id: number
	private state: ThreadState = {
		transcripts: [],
		messages: [],
		hasMore: false,
		pending: true,
		failed: false,
	}
	private listeners = new Set<() => void>()
	private pending?: Array<ChatEvent>
	private pendingTarget?: number
	private through = 0
	constructor(
		session: Pick<ChatSession, 'readThread' | 'readMessage' | 'onEvents'>,
		id: number,
	) {
		this.id = id
		this.session = session
	}

	read = () => this.state
	subscribe = (listener: () => void) => {
		this.listeners.add(listener)
		return () => {
			this.listeners.delete(listener)
		}
	}

	private set(state: ThreadState) {
		this.state = state
		for (const listener of this.listeners) listener()
	}

	connect() {
		const unsubscribe = this.session.onEvents((events) => {
			const additions = events.filter(
				(event) => event.sequence > this.through && touches(event, this.id),
			)
			if (!additions.length) return
			if (this.pending) this.pending.push(...additions)
			if (this.state.root) {
				this.through = additions.at(-1)!.sequence
				const next = merge(this.state, additions)
				// A live reply can satisfy an alert before its refresh finishes.
				if (
					this.pendingTarget &&
					additions.some(
						(event) =>
							event.type === 'message' && event.sequence === this.pendingTarget,
					)
				) {
					this.pendingTarget = undefined
					this.pending = undefined
					next.pending = false
					next.failed = false
				}
				this.set(next)
			}
		})
		return () => {
			unsubscribe()
			this.pending = undefined
		}
	}

	open(target?: number) {
		this.pendingTarget = target
		// The first page belongs to the thread, regardless of which reply was linked.
		if (!this.state.root && this.pending) return
		this.pending = undefined
		if (
			this.state.root &&
			(!target || this.state.messages.some((m) => m.sequence === target))
		) {
			this.pendingTarget = undefined
			this.set({
				...this.state,
				earlier: undefined,
				pending: false,
				failed: false,
			})
		} else void this.load()
	}

	cancelTarget() {
		if (!this.pendingTarget) return
		this.pendingTarget = undefined
		if (!this.state.root) return
		// Invalidate the lookup now, before a queued response can publish.
		this.pending = undefined
		this.set({ ...this.state, pending: false, failed: false })
	}

	load = async () => {
		if (this.pending) return
		const requested = this.pendingTarget
		const before = requested ? undefined : this.state.messages[0]?.sequence
		const pending: Array<ChatEvent> = []
		this.pending = pending
		this.set({
			...this.state,
			earlier: requested ? undefined : this.state.earlier,
			pending: true,
			failed: false,
		})
		try {
			let cursor = this.through
			let next = { ...this.state, pending: false }
			// A second alert in the open thread can use the existing window.
			if (!requested || !next.root || requested > cursor) {
				const page = await this.session.readThread(this.id, before)
				if (this.pending !== pending) return
				if (!page.threadRoot) throw new Error('Missing thread root.')
				cursor = page.cursor
				next.root = page.threadRoot
				next.transcripts = (
					page.threadTranscripts ??
					page.activeStreams?.filter(
						(part) => part.threadId === this.id && part.cues,
					) ??
					[]
				).map((part) =>
					part.final ||
					page.activeStreams?.some((live) => live.streamId === part.streamId)
						? part
						: { ...part, final: true },
				)
				next.messages = page.events.filter(
					(e): e is ChatMessage =>
						e.type === 'message' && e.threadId === this.id,
				)
				next.hasMore = page.hasMore
				// A refresh can push replies off the front of the latest page.
				// Keep the loaded prefix only if there is no gap between pages.
				const first = next.messages[0]
				const previous = this.state.messages
				const last = previous.at(-1)
				if (
					!before &&
					page.hasMore &&
					first &&
					last &&
					(first.sequence <= last.sequence + 1 ||
						(last.threadPosition &&
							first.threadPosition === last.threadPosition + 1))
				) {
					next.messages = [
						...previous.filter((m) => m.sequence < first.sequence),
						...next.messages,
					]
					next.hasMore = this.state.hasMore
				}
			}
			if (!before) {
				// The reader may have changed or cancelled the target during readThread.
				const target = this.pendingTarget
				const live = () => pending.filter((event) => event.sequence > cursor)
				next = merge(next, live())
				const seek = target && !next.messages.some((m) => m.sequence === target)
				this.through = Math.max(cursor, pending.at(-1)?.sequence ?? 0)
				if (seek) {
					// Keep the page and live updates even if the separate lookup is cancelled.
					this.set({ ...next, pending: true })
					if (this.pending !== pending) return
					// A newer alert can overtake the first request. Refresh once
					// with that target unless the socket already delivered it.
					if (target !== requested && target > cursor) return this.open(target)
					if (!next.hasMore || target >= (next.messages[0]?.sequence ?? 0))
						throw new Error('Missing thread reply.')
					// Seek directly without using the distant reply as a page cursor.
					const earlier = await this.session.readMessage(target)
					if (this.pending !== pending) return
					if (earlier.threadId !== this.id) throw new Error('Wrong thread.')
					next = {
						...this.state,
						pending: false,
						earlier: withLiveChanges(earlier, live()),
					}
				}
				this.pendingTarget = undefined
			} else {
				// Edits received during pagination may target the newly loaded page.
				const { messages } = next
				next.messages = messages.map((message) =>
					withLiveChanges(message, pending),
				)
				next.messages.push(...this.state.messages)
				next.root = this.state.root
				next.transcripts = this.state.transcripts
				const { earlier } = this.state
				next.earlier = messages.some((m) => m.sequence === earlier?.sequence)
					? undefined
					: earlier
			}
			this.set(next)
		} catch {
			if (this.pending === pending)
				this.set({ ...this.state, pending: false, failed: true })
		} finally {
			if (this.pending === pending) this.pending = undefined
		}
	}
}
