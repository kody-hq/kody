import type { ChatMessage, ChatSnapshot } from '#universal/kody-chat.ts'
import type { ChatSession } from './session.ts'
import type { LocalFile } from './attachments.tsx'

export type TextDraft = Pick<DraftContents, 'text' | 'bindings' | 'reply'>

export type PendingText = {
	threadId?: number
	at: number
	id: string
	text: string
	replyTo?: number
	reply?: ChatMessage
	botMentions?: ChatMessage['botMentions']
	edit?: TextDraft
	error?: string
}

export type ChatOutbox = {
	actor: string
	items: Map<string, PendingText>
	// A socket receipt can advance the queue before the POST returns.
	receipts: Map<string, (event: ChatMessage) => void>
	sending: Map<number | undefined, Promise<void>>
	current?: ChatSession
}

type RoomDrafts = {
	actor: string
	entries: Map<number | undefined, ChatDraft>
}

export type ChatDraft = DraftContents & {
	// Keep the newer draft aside while fixing a rejected message.
	next?: ChatDraft
}

export type DraftContents = {
	text: string
	bindings: ReadonlyMap<string, string | null>
	reply: ChatMessage | null
	question: ChatMessage['question']
	files: Array<LocalFile>
	// Preserve idempotency and upload progress if a send was interrupted.
	retry: { clientId: string | null; offsets: Map<string, number> }
}

// Owned by one mounted workspace and account. Never write draft text or File
// handles to the server, local storage, or a shared module singleton.
export class ChatDrafts {
	private rooms = new Map<string, RoomDrafts>()
	private outboxes = new Map<string, ChatOutbox>()

	// In-flight sends and retryable failures follow the same account and room
	// lifetime as drafts, even when a different room owns the live socket.
	outbox({ room, self }: ChatSnapshot): ChatOutbox {
		const key = this.key(room)
		const previous = this.outboxes.get(key)
		if (previous?.actor === self.id) return previous
		previous?.items.clear()
		const next = {
			actor: self.id,
			items: new Map<string, PendingText>(),
			receipts: new Map<string, (event: ChatMessage) => void>(),
			sending: new Map<number | undefined, Promise<void>>(),
		}
		this.outboxes.set(key, next)
		return next
	}

	// Recordings and edits live in components until they are saved or canceled.
	private activeChanges = 0

	trackChange() {
		this.activeChanges++
		return () => {
			this.activeChanges--
		}
	}

	hasUnsentWork() {
		if (this.activeChanges || this.rooms.size) return true
		for (const box of this.outboxes.values()) {
			if (box.items.size) return true
		}
		return false
	}

	private key(room: ChatSnapshot['room']) {
		return JSON.stringify([room.orgSlug, room.id])
	}

	// The room directory doesn't have the participant ID. Only expose a
	// marker there. Restoring the content requires the room's own actor.
	hasDraft(room: ChatSnapshot['room']) {
		return this.rooms.get(this.key(room))?.entries.has(undefined) ?? false
	}

	read({ room, self }: ChatSnapshot, threadId?: number) {
		const drafts = this.rooms.get(this.key(room))
		return drafts?.actor === self.id ? drafts.entries.get(threadId) : undefined
	}

	save(
		{ room, self }: ChatSnapshot,
		threadId: number | undefined,
		draft: ChatDraft,
	) {
		const key = this.key(room)
		let drafts = this.rooms.get(key)
		if (
			draft.next ||
			draft.text ||
			draft.reply ||
			draft.question ||
			draft.files.length
		) {
			if (drafts?.actor !== self.id) {
				drafts = { actor: self.id, entries: new Map() }
				this.rooms.set(key, drafts)
			}
			drafts.entries.set(threadId, draft)
		} else if (drafts?.actor === self.id) {
			drafts.entries.delete(threadId)
			if (!drafts.entries.size) this.rooms.delete(key)
		}
	}

	clear({ room, self }: ChatSnapshot) {
		const key = this.key(room)
		if (this.rooms.get(key)?.actor === self.id) this.rooms.delete(key)
		const box = this.outboxes.get(key)
		if (box?.actor === self.id) {
			box.items.clear()
			this.outboxes.delete(key)
		}
	}
}

const appDrafts = new WeakMap<object, { person: string; drafts: ChatDrafts }>()

/**
 * The phone app leaves this page for its inbox between rooms, so its drafts
 * last as long as the open app page, for one person at a time.
 */
export function phoneAppDrafts(appPage: object, person: string) {
	const saved = appDrafts.get(appPage)
	if (saved?.person === person) return saved.drafts
	const drafts = new ChatDrafts()
	appDrafts.set(appPage, { person, drafts })
	return drafts
}
