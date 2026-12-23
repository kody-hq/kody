import type {
	ChatActor,
	ChatEvent,
	ChatMessage,
	ChatReadInput,
} from '#universal/kody-chat.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { chatTranscriptType } from '#universal/chat-protocol.ts'
import type { ChatPublisher, ChatViewer } from './access.ts'
import { ChatInbox } from './inbox.ts'
import { ChatOutbox } from './outbox.ts'
import {
	finishedCaptions,
	initializeChatLedger,
	transcriptFilter,
	threadFilter,
} from './ledger-schema.ts'

/** Project the browser's backward pages into transcript entries. Other reads
 * page through events in sequence order, subject to filters and permissions. */
export type RoomRead = ChatReadInput & { transcript?: boolean }

type Answer = Extract<ChatEvent, { type: 'answer' }>
type Media = Extract<ChatEvent, { type: 'media' }>
type Stored = { event: string }
const maxPageBytes = 512 * 1024
const encoder = new TextEncoder()

// Send retries compare the original payload. History projects the latest
// text before measuring the page, preserving the original sequence and author.
const originalEvent = `CASE WHEN e.kind='media' THEN coalesce(
 (SELECT json_set(e.event,'$.botMentions',json(targets)) FROM voice_callouts WHERE sequence=e.sequence),
 e.event) ELSE e.event END`
export const recordedEvent = `CASE WHEN e.kind='message' THEN coalesce(
 (SELECT json_patch(e.event,patch) FROM message_edits WHERE target=e.sequence), e.event)
 ELSE ${originalEvent} END AS event`

/** Readers without stream access get meeting metadata, not captions, spoken
 * callout targets or attachment references. */
export function visibleChatEvent(
	viewer: ChatViewer,
	event: ChatEvent,
): ChatEvent {
	if (event.type !== 'media' || viewer.room.actions?.includes('read_stream'))
		return event
	const summary = { ...event, attachment: null }
	delete summary.cues
	delete summary.captionPreview
	delete summary.botMentions
	if (event.archive)
		summary.archive = { date: event.archive.date, source: event.archive.source }
	return summary
}

/** One SQLite transaction commits the event, its projections and the delivery intent. */
export class ChatHistory {
	readonly sql: SqlStorage
	readonly inbox: ChatInbox
	readonly outbox: ChatOutbox

	constructor(sql: SqlStorage) {
		initializeChatLedger(sql)
		this.sql = sql
		this.inbox = new ChatInbox(sql)
		this.outbox = new ChatOutbox(sql, this.inbox)
	}

	get head() {
		return this.sql
			.exec<{ n: number }>('SELECT coalesce(max(sequence),0) n FROM events')
			.one().n
	}

	private hydrate(events: Array<ChatEvent>, viewer?: ChatViewer) {
		const roots = new Map<number, Array<ChatMessage | Media>>()
		for (const item of events) {
			if (item.type === 'message' && !item.threadId)
				roots.set(item.sequence, [item])
			if (item.type === 'media') {
				// Older streams predate threadId. Recover it from the indexed first part.
				item.threadId ??= this.sql
					.exec<{ sequence: number }>(
						'SELECT sequence FROM stream_parts WHERE stream=? AND part=0',
						item.streamId,
					)
					.one().sequence
				const group = roots.get(item.threadId)
				if (group) group.push(item)
				else roots.set(item.threadId, [item])
			}
		}
		if (roots.size) {
			for (const row of this.sql.exec<{ root: number; replies: number }>(
				'SELECT root,replies FROM threads WHERE root IN (SELECT value FROM json_each(?))',
				JSON.stringify([...roots.keys()]),
			))
				for (const item of roots.get(row.root)!) item.threadCount = row.replies
		}

		const messages = new Map(
			events
				.filter((e): e is ChatMessage => e.type === 'message')
				.map((e) => [e.sequence, e]),
		)
		if (!messages.size) return
		const targets = JSON.stringify([...messages.keys()])
		for (const row of this.sql.exec<{
			target: number
			person: string
			event: string | null
		}>(
			`SELECT q.target,q.person,e.event FROM questions q LEFT JOIN events e ON e.sequence=q.answer
			 WHERE q.target IN (SELECT value FROM json_each(?))`,
			targets,
		)) {
			if (viewer)
				messages.get(row.target)!.addressedToMe = row.person === viewer.userId
			if (!row.event) continue
			const { target, actor, at, choice } = JSON.parse(row.event) as Answer
			messages.get(target)!.answer = { actor, at, choice }
		}
		for (const { target, emoji, actor } of this.sql.exec<{
			target: number
			emoji: string
			actor: string
		}>(
			`SELECT target,emoji,actor FROM reactions
			 WHERE target IN (SELECT value FROM json_each(?)) AND active=1 ORDER BY sequence`,
			targets,
		)) {
			const reactions = messages.get(target)!.reactions
			const current = reactions.find((item) => item.emoji === emoji)
			if (current) current.by.push(actor)
			else reactions.push({ emoji, by: [actor] })
		}
	}

	root(sequence: number) {
		const event = this.event(sequence)
		if (event.type === 'message' && !event.threadId) return event
		if (event.type === 'media' && !event.sourceStreamId && event.index === 0)
			return event
		throw new McpCallerError(
			'Start a thread on a top-level message or the first part of a stream.',
		)
	}

	addReply(root: number, sequence: number) {
		this.root(root)
		return this.sql
			.exec<{ replies: number }>(
				`INSERT INTO threads(root,replies,latest) VALUES (?,1,?)
 ON CONFLICT(root) DO UPDATE SET replies=threads.replies+1, latest=excluded.latest RETURNING replies`,
				root,
				sequence,
			)
			.one().replies
	}

	/** A recording may outlive multiple producers. Merge one indexed final
	 * per linked stream with the room's at most 16 open stream tails. */
	private linkedCaptions(streamId: string) {
		return this.sql
			.exec<Stored>(
				`SELECT sequence,${recordedEvent} FROM events e WHERE ${finishedCaptions}
				 AND json_extract(event,'$.sourceStreamId')=?
				 UNION ALL
				 SELECT e.sequence,${recordedEvent} FROM streams s
				 CROSS JOIN stream_parts p ON p.stream=s.id AND p.part=s.last_index
				 CROSS JOIN events e ON e.sequence=p.sequence
				 WHERE s.ended=0 AND json_extract(e.event,'$.sourceStreamId')=?
				 ORDER BY sequence DESC LIMIT 8`,
				streamId,
				streamId,
			)
			.toArray()
			.reverse()
			.map(({ event }) => JSON.parse(event) as Media)
	}

	// Only the terminal part may be empty. Keep its ordering, but return
	// the preceding cue's real sequence and index for chatStreamRead.
	private lastCuePart(tail: Media) {
		if (tail.cues?.length || !tail.final || !tail.index) return tail
		const { event } = this.sql
			.exec<Stored>(
				`SELECT ${recordedEvent} FROM stream_parts p JOIN events e ON e.sequence=p.sequence
				 WHERE p.stream=? AND p.part=?`,
				tail.streamId,
				tail.index - 1,
			)
			.one()
		// Preserve the real cue coordinates and expose the stream's end
		// state only on this thread projection. Raw history stays unchanged.
		return {
			...(JSON.parse(event) as Media),
			final: true,
			interrupted: tail.interrupted,
		}
	}

	private readRoot(sequence: number, viewer?: ChatViewer) {
		const root = this.root(sequence)
		let event = root
		const threadTranscripts: Array<Media> = []
		if (root.type === 'media') {
			const row = this.sql
				.exec<Stored>(
					`SELECT ${recordedEvent} FROM streams s JOIN stream_parts p ON p.stream=s.id AND p.part=s.last_index
 JOIN events e ON e.sequence=p.sequence WHERE s.id=?`,
					root.streamId,
				)
				.one()
			event = JSON.parse(row.event) as typeof root
			event.threadId = sequence
			if (!root.archive && viewer?.room.actions?.includes('read_stream')) {
				const tails = root.cues ? [event] : this.linkedCaptions(root.streamId)
				for (const tail of tails) {
					const part = this.lastCuePart(tail)
					if (!part.cues?.length || part.archive) continue
					part.threadId ??= sequence
					if (part.threadId === sequence) threadTranscripts.push(part)
				}
			}
		}
		this.hydrate([event, ...threadTranscripts], viewer)
		return {
			threadRoot: event,
			...(threadTranscripts.length > 0 && { threadTranscripts }),
		}
	}

	// One indexed lookup per visible closing marker, in a single query. Only
	// website history needs a short last line. No cues move between parts.
	private captionPreviews(events: Array<ChatEvent>) {
		const terminal = new Map<string, Media>()
		for (const item of events)
			if (
				item.type === 'media' &&
				item.mediaType === chatTranscriptType &&
				item.final &&
				item.index &&
				!item.cues
			)
				terminal.set(item.streamId, item)
		if (!terminal.size) return
		for (const { stream, line } of this.sql.exec<{
			stream: string
			line: string | null
		}>(
			"SELECT s.id AS stream, substr(json_extract(e.event,'$.cues[#-1].text'),1,180) AS line FROM json_each(?) ids " +
				'CROSS JOIN streams s ON s.id=ids.value CROSS JOIN stream_parts p ON p.stream=s.id AND p.part=s.last_index-1 ' +
				'CROSS JOIN events e ON e.sequence=p.sequence',
			JSON.stringify([...terminal.keys()]),
		))
			if (line) terminal.get(stream)!.captionPreview = line
	}

	page(
		input: Pick<
			RoomRead,
			| 'limit'
			| 'after'
			| 'before'
			| 'notifications_only'
			| 'transcript'
			| 'thread_id'
		>,
		viewer?: ChatViewer,
	) {
		const { after, before, limit = 50 } = input
		const forward = after !== undefined
		const filter =
			input.notifications_only && viewer ? this.inbox.filter(viewer) : null
		const root = input.thread_id
		const context = root ? this.readRoot(root, viewer) : undefined
		const transcript = input.transcript && !forward && !filter
		// A notice identifies the original message, even when an agent reads
		// it after an edit. Event consumers receive corrections at their own
		// sequences. Only website transcripts fold them into the original row.
		const projection = input.transcript
			? recordedEvent
			: originalEvent + ' AS event'
		const boundary = after ?? before ?? Number.MAX_SAFE_INTEGER
		// Keep the main feed indexed even if a meeting generates thousands of
		// fragments and replies. Fold each discussion into one activity entry.
		const main = transcript && !root
		const cursor = main
			? this.sql.exec<Stored>(
					`SELECT ${recordedEvent} FROM (
 SELECT sequence,kind,event FROM events WHERE sequence < ? AND (${transcriptFilter})
 UNION ALL
 SELECT t.latest AS sequence,e.kind,e.event FROM threads t CROSS JOIN events e ON e.sequence=t.latest WHERE t.latest < ?
 ORDER BY sequence DESC LIMIT ?
 ) e`,
					boundary,
					boundary,
					limit + 1,
				)
			: this.sql.exec<Stored>(
					`SELECT ${projection} FROM events e WHERE sequence ${forward ? '>' : '<'} ?
 ${filter ? 'AND ' + filter.sql : ''}
 ${root ? 'AND ' + threadFilter + " AND json_extract(event,'$.threadId')=?" : ''}
 ${transcript ? "AND kind='message'" : ''}
 ORDER BY sequence ${forward ? 'ASC' : 'DESC'} LIMIT ?`,
					boundary,
					...(filter?.args ?? []),
					...(root ? [root] : []),
					limit + 1,
				)
		const events: Array<ChatEvent> = []
		let size = 0,
			hasMore = false
		for (const { event } of cursor) {
			size += encoder.encode(event).byteLength
			if (
				events.length >= limit ||
				(size > maxPageBytes && events.length > 0)
			) {
				hasMore = true
				break
			}
			events.push(JSON.parse(event) as ChatEvent)
		}
		if (!forward) events.reverse()
		this.hydrate(events, viewer)
		if (main && viewer?.room.actions.includes('read_stream'))
			this.captionPreviews(events)
		const last = events.at(-1)?.sequence
		return {
			events,
			...context,
			hasMore,
			// A filtered reader must also make progress across an empty page of unrelated events.
			cursor:
				!before && (transcript || ((filter || root) && (!forward || !hasMore)))
					? this.head
					: (last ?? after ?? 0),
		}
	}

	/** Resolve once per broadcast batch. Keep stable account IDs inside the room. */
	questionTargets(events: Array<ChatEvent>) {
		const targets = events
			.filter((e) => e.type === 'message' && e.question)
			.map((e) => e.sequence)
		const recipients = new Map<number, string>()
		if (targets.length)
			for (const row of this.sql.exec<{ target: number; person: string }>(
				'SELECT target,person FROM questions WHERE target IN (SELECT value FROM json_each(?))',
				JSON.stringify(targets),
			))
				recipients.set(row.target, row.person)
		return recipients
	}

	activeStreams() {
		const rows = this.sql
			.exec<Stored>(
				`SELECT ${recordedEvent} FROM streams s JOIN stream_parts p ON p.stream=s.id AND p.part=s.last_index JOIN events e ON e.sequence=p.sequence WHERE s.ended=0 ORDER BY e.sequence`,
			)
			.toArray()
		const streams = rows.map(({ event }) => JSON.parse(event) as Media)
		this.hydrate(streams)
		return streams
	}

	event(sequence: number) {
		const row = this.sql
			.exec<Stored>(
				`SELECT ${recordedEvent} FROM events e WHERE sequence=?`,
				sequence,
			)
			.toArray()[0]
		if (!row)
			throw new McpCallerError('That event does not exist in this room.')
		return JSON.parse(row.event) as ChatEvent
	}

	message(sequence: number) {
		const event = this.event(sequence)
		if (event.type !== 'message')
			throw new McpCallerError('Select a message from this room.')
		return event
	}

	receipt(actor: ChatActor, key: string) {
		const row = this.sql
			.exec<Stored>(
				`SELECT ${originalEvent} AS event FROM events e WHERE author=? AND receipt=?`,
				actor.id,
				key,
			)
			.toArray()[0]
		return row ? (JSON.parse(row.event) as ChatEvent) : undefined
	}

	// Keep the sequence so existing quotes, thread roots and links still resolve.
	// Erase all prior text, including receipts and replayable edit events.
	redact(message: ChatMessage) {
		const id = message.sequence
		this.sql.exec(
			'UPDATE events SET event=json_patch(event,?) WHERE sequence=?',
			JSON.stringify({
				deleted: true,
				text: '',
				attachments: [],
				botMentions: null,
			}),
			id,
		)
		this.sql.exec(
			"UPDATE events SET event=json_patch(event,?) WHERE kind='edit' AND json_extract(event,'$.target')=?",
			JSON.stringify({ deleted: true, text: '', botMentions: null }),
			id,
		)
		this.sql.exec('DELETE FROM reactions WHERE target=?', id)
		// Unpublish immediately. The existing room alarm reclaims the chunks and quota.
		for (const file of message.attachments)
			this.sql.exec(
				'UPDATE chat_media SET expires=0 WHERE id=? AND expires IS NULL',
				file.id,
			)
	}

	append(
		viewer: ChatPublisher,
		event: ChatEvent,
		receipt?: string,
		targets: Array<string> = [],
	) {
		const spoken = event.type === 'media' && event.botMentions
		this.sql.exec(
			'INSERT INTO events(sequence,author,kind,event,receipt) VALUES (?,?,?,?,?)',
			event.sequence,
			event.actor.id,
			event.type,
			JSON.stringify(spoken ? { ...event, botMentions: undefined } : event),
			receipt ?? null,
		)
		if (spoken)
			this.sql.exec(
				'INSERT INTO voice_callouts(sequence,targets) VALUES (?,?)',
				event.sequence,
				JSON.stringify(spoken),
			)
		// Edits update live readers without generating mentions, pushes or automation.
		if (event.type === 'edit') {
			this.sql.exec(
				'INSERT OR REPLACE INTO message_edits(target,patch) VALUES (?,?)',
				event.target,
				JSON.stringify({
					text: event.text,
					editedAt: event.deleted ? null : event.at,
					revision: event.sequence,
					botMentions: event.botMentions ?? null,
				}),
			)
			return event
		}
		const alerts =
			viewer.userId === null
				? { targeted: [], all: [] }
				: this.inbox.address(viewer, event, targets)
		this.outbox.post(viewer, event, targets, alerts)
		return event
	}
}
