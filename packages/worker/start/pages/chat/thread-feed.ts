import type {
	ChatEvent,
	ChatMessage,
	ChatSnapshot,
} from '#universal/kody-chat.ts'
import { withLiveChanges, type ChatSession } from './session.ts'

type ThreadState = {
	root?: ChatSnapshot['threadRoot']
	messages: Array<ChatMessage>
	hasMore: boolean
	pending: boolean
	failed: boolean
}

function touches(event: ChatEvent, id: number) {
	return (
		event.type !== 'control' &&
		(event.threadId === id ||
			((event.type === 'reaction' || event.type === 'answer') &&
				event.target === id))
	)
}

function merge(state: ThreadState, events: Array<ChatEvent>): ThreadState {
	let { root, messages } = state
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
		} else if (
			event.type === 'media' &&
			root.type === 'media' &&
			event.streamId === root.streamId &&
			event.sequence > root.sequence
		) {
			root = { ...event, threadCount: root.threadCount }
		} else if (event.type === 'reaction' || event.type === 'answer') {
			if (root.type === 'message' && event.target === root.sequence)
				root = withLiveChanges(root, [event])
			const index = messages.findIndex((item) => item.sequence === event.target)
			if (index !== -1)
				messages = messages.with(
					index,
					withLiveChanges(messages[index]!, [event]),
				)
		}
	}
	return { ...state, root, messages }
}

/** Read a filtered window independently of the room scrollback. Keep events
 * from the room socket while a page is in flight, including edits to older
 * messages outside that window. No second socket or long poll is needed. */
export class ThreadFeed {
	private readonly session: Pick<ChatSession, 'readThread' | 'onEvents'>
	readonly id: number
	private state: ThreadState = {
		messages: [],
		hasMore: false,
		pending: true,
		failed: false,
	}
	private listeners = new Set<() => void>()
	private pending?: Array<ChatEvent>
	private through = 0
	constructor(
		session: Pick<ChatSession, 'readThread' | 'onEvents'>,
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

	start = () => {
		const unsubscribe = this.session.onEvents((events) => {
			const additions = events.filter(
				(event) => event.sequence > this.through && touches(event, this.id),
			)
			if (!additions.length) return
			if (this.pending) this.pending.push(...additions)
			if (this.state.root) {
				this.through = additions.at(-1)!.sequence
				this.set(merge(this.state, additions))
			}
		})
		void this.load()
		return () => {
			unsubscribe()
			this.pending = undefined
		}
	}

	load = async () => {
		if (this.pending) return
		const before = this.state.messages[0]?.sequence
		const pending: Array<ChatEvent> = []
		this.pending = pending
		this.set({ ...this.state, pending: true, failed: false })
		try {
			const page = await this.session.readThread(this.id, before)
			if (this.pending !== pending) return
			if (!page.threadRoot) throw new Error('Missing thread root.')
			const messages = page.events.filter(
				(e): e is ChatMessage => e.type === 'message' && e.threadId === this.id,
			)
			let next: ThreadState = {
				root: page.threadRoot,
				messages,
				hasMore: page.hasMore,
				pending: false,
				failed: false,
			}
			if (!before) {
				this.through = Math.max(page.cursor, pending.at(-1)?.sequence ?? 0)
				next = merge(
					next,
					pending.filter((event) => event.sequence > page.cursor),
				)
			} else {
				// Edits received during pagination may target the newly loaded page.
				next.messages = messages.map((message) =>
					withLiveChanges(message, pending),
				)
				next.messages.push(...this.state.messages)
				next.root = this.state.root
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
