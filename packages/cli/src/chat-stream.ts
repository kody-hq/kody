import timers from 'node:timers/promises'
import { chatRetrySeconds } from './chat-retry.js'
import {
	callOpenApiOperation,
	type OpenApiClientInput,
} from './open-api-client.js'

export type ChatRoom = {
	id: string
	name: string
	kind: 'room' | 'direct'
	href?: string
	unreadCount?: number
}

type Actor = {
	id: string
	source: string
	kind: 'human' | 'agent'
	username: string
	name: string
}

export type ChatAttachment = { id: string; name: string; bytes: number }
export type ChatCue = {
	start_ms: number
	end_ms: number
	text: string
	speaker:
		| { kind: 'provider'; provider: string; id: string; name?: string }
		| { kind: 'channel'; channel: number }
		| { kind: 'diarized'; cluster: number }
		| { kind: 'unknown' }
}
export type ChatEvent = {
	sequence: number
	threadId?: number
	threadCount?: number
	actor: Actor
	at: string
} & (
	| {
			type: 'message'
			text: string
			botMentions?: Array<{ handle: string; participant_id: string }>
			replyTo: number | null
			attachments: Array<ChatAttachment>
			question: {
				to: string
				choices: Array<string>
				approval?: boolean
			} | null
			answer: { actor: Actor; choice: string } | null
			reactions: Array<{ emoji: string; by: Array<string> }>
	  }
	| { type: 'reaction'; target: number; emoji: string; active: boolean }
	| { type: 'answer'; target: number; choice: string }
	| {
			type: 'control'
			action: string
			participantId: string | null
			username: string | null
	  }
	| {
			type: 'media'
			botMentions?: Array<{ handle: string; participant_id: string }>
			streamId: string
			archive?: {
				source: string
				date?: string
				files?: Array<{ file_id: string; revision_id: string }>
			}
			cues?: Array<ChatCue>
			sourceStreamId?: string
			audioLayout?: 'tab-mic' | 'mixed'
			title?: string
			index: number
			attachment: ChatAttachment | null
			final: boolean
			interrupted?: boolean
	  }
)

export type ChatActivity = {
	state: 'typing' | 'acknowledged' | 'responding'
	sequence?: number
	threadId?: number
	expiresAt: string
}

export type ChatPage = {
	room: ChatRoom
	threadRoot?: ChatEvent
	threadTranscripts?: Array<Extract<ChatEvent, { type: 'media' }>>
	events: Array<ChatEvent>
	cursor: number
	hasMore: boolean
	paused?: boolean
	notificationMode?: string
	unreadCount?: number
	participants?: Array<{
		actor: Actor
		botHandle?: string
		online: boolean
		stopped: boolean
		activity?: ChatActivity
	}>
}

export type ChatRead = {
	room_id: string
	after?: number
	before?: number
	limit?: number
	wait_ms?: number
	presence?: boolean
	notifications_only?: boolean
	thread_id?: number
}

export type ChatStreamRead = {
	room_id: string
	stream_id: string
	from?: number
	wait_ms?: number
	limit?: number
}

export async function readStreamParts(
	client: OpenApiClientInput,
	params: ChatStreamRead,
) {
	const page = (await callOpenApiOperation({
		...client,
		operationId: 'chatStreamRead',
		params,
	})) as { parts: Array<ChatEvent>; hasMore: boolean; next: number }
	const from = params.from ?? 0
	if (
		!Array.isArray(page?.parts) ||
		page.parts.length > (params.limit ?? 100) ||
		typeof page.hasMore !== 'boolean' ||
		!Number.isSafeInteger(page.next) ||
		page.next !== from + page.parts.length
	)
		throw new Error('Kody returned an invalid page of media parts.')
	for (const [i, part] of page.parts.entries()) {
		assertChatEvent(part)
		if (
			part.type !== 'media' ||
			part.streamId !== params.stream_id ||
			part.index !== from + i
		)
			throw new Error('Kody returned unexpected media parts for this stream.')
	}
	return page
}

export function assertChatEvent(event: ChatEvent) {
	if (
		!Number.isSafeInteger(event?.sequence) ||
		event.sequence <= 0 ||
		typeof event.actor?.id !== 'string' ||
		!event.actor.id ||
		typeof event.actor.username !== 'string' ||
		typeof event.actor.name !== 'string' ||
		!['human', 'agent'].includes(event.actor.kind) ||
		typeof event.at !== 'string' ||
		typeof event.type !== 'string'
	) {
		throw new Error(
			'Kody returned a chat event without a valid sequence or sender.',
		)
	}
}

export async function readChatPage(
	client: OpenApiClientInput,
	params: ChatRead,
) {
	const page = (await callOpenApiOperation({
		...client,
		operationId: 'chatRead',
		params,
	})) as ChatPage
	if (
		page?.room?.id !== params.room_id ||
		!Array.isArray(page.events) ||
		page.events.length > (params.limit ?? 100) ||
		!Number.isSafeInteger(page.cursor) ||
		page.cursor < 0 ||
		typeof page.hasMore !== 'boolean'
	) {
		throw new Error('Kody returned an invalid chat page for this room.')
	}
	if (params.thread_id !== undefined) {
		const root = page.threadRoot
		if (!root)
			throw new Error('Kody returned a chat page without the requested thread.')
		assertChatEvent(root)
		if (
			!(
				root.type === 'message' &&
				root.sequence === params.thread_id &&
				!root.threadId
			) &&
			!(root.type === 'media' && root.threadId === params.thread_id)
		)
			throw new Error('Kody returned an unexpected thread root.')
	}
	let previous = 0
	for (const event of page.events) {
		assertChatEvent(event)
		if (params.thread_id !== undefined && event.threadId !== params.thread_id)
			throw new Error('Kody returned an event outside the requested thread.')
		if (event.sequence < previous) {
			throw new Error('Kody returned chat events out of order.')
		}
		previous = event.sequence
	}
	if (
		page.cursor < previous ||
		(params.after !== undefined && page.cursor < params.after) ||
		(params.before !== undefined && previous >= params.before)
	)
		throw new Error(
			'Kody returned a chat page outside the requested cursor range.',
		)
	return page
}

export async function tailChat(input: {
	client: OpenApiClientInput
	roomId: string
	threadId?: number
	after?: number
	limit?: number
	once: boolean
	notifications: boolean
	signal: AbortSignal
	emit: (event: ChatEvent) => Promise<void>
	stderr: (text: string) => void
}) {
	const { signal, roomId, limit } = input
	let after = input.after
	let more = false
	let failures = 0
	for (;;) {
		signal.throwIfAborted()
		const wait = after === undefined || more ? 0 : 15_000
		const start = performance.now()
		// Leave room for route discovery and network latency around the long poll.
		const timeout = AbortSignal.timeout(30_000)
		let page: ChatPage
		try {
			page = await readChatPage(
				{ ...input.client, signal: AbortSignal.any([signal, timeout]) },
				{
					room_id: roomId,
					...(input.threadId && { thread_id: input.threadId }),
					...(after === undefined ? {} : { after }),
					...(limit === undefined ? {} : { limit }),
					wait_ms: wait,
					presence: true,
					...(input.notifications ? { notifications_only: true } : {}),
				},
			)
		} catch (error) {
			signal.throwIfAborted()
			if (input.once && timeout.aborted)
				throw new Error(
					'Chat read timed out after 30 seconds. Resume with --after and your last processed cursor.',
					{ cause: error },
				)
			const seconds = chatRetrySeconds(
				timeout.aborted ? timeout.reason : error,
				failures++,
			)
			if (input.once || seconds === null) throw error
			input.stderr(
				`kody chat tail: connection interrupted. Retrying in ${seconds}s.\n`,
			)
			await timers.setTimeout(seconds * 1000, undefined, { signal })
			continue
		}
		failures = 0
		const before = after
		for (const event of page.events) {
			signal.throwIfAborted()
			if (after !== undefined && event.sequence <= after) continue
			await input.emit(event)
			// The page cursor can be ahead of the event the consumer just saw.
			after = event.sequence
		}
		if (input.once) return
		const emitted = after !== before
		// Filtered pages can end with skipped events, or contain no matches.
		// Only advance over them after *all* visible events have been written.
		if (
			after === undefined ||
			((input.notifications || input.threadId !== undefined) &&
				page.cursor > after)
		)
			after = page.cursor
		// For the initial recent snapshot, hasMore points into the past.
		more = before !== undefined && page.hasMore && after !== before
		if (before !== undefined && !emitted && !more) {
			// A quick empty poll can still advance over unrelated messages in a
			// busy room. Bound the request rate even when that cursor changed.
			const remaining = 1000 - (performance.now() - start)
			if (remaining > 0)
				await timers.setTimeout(remaining, undefined, { signal })
		}
	}
}
