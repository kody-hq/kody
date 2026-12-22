import { chatTranscriptType } from '#universal/chat-protocol.ts'
import type {
	ChatEvent,
	ChatMessage,
	ChatSnapshot,
} from '#universal/kody-chat.ts'

export type MediaPart = Extract<ChatEvent, { type: 'media' }>

// History is paged by the real event sequence. Only the rendered room orders
// a live or finished meeting by its first part, even across reconnects. Never
// insert a new row for each caption, media fragment or secondary producer.
export function roomTimeline(
	events: ChatSnapshot['events'],
	active: ChatSnapshot['activeStreams'],
) {
	const messages = new Map<number, ChatMessage>()
	const latest = new Map<number, ChatMessage>()
	const sources = new Map<number, MediaPart>()
	const transcripts = new Map<number, MediaPart>()
	const visible: Array<ChatEvent> = []
	function media(event: MediaPart) {
		const id = event.threadId ?? event.sequence
		const target = event.sourceStreamId ? transcripts : sources
		const previous = target.get(id)
		if (!previous || event.sequence > previous.sequence) target.set(id, event)
	}
	for (const event of events) {
		if (event.type === 'message') {
			if (event.threadId) latest.set(event.threadId, event)
			else {
				messages.set(event.sequence, event)
				visible.push(event)
			}
		} else if (event.type === 'control' && event.action !== 'create')
			visible.push(event)
		else if (event.type === 'media' && event.final) media(event)
	}
	for (const part of active ?? []) media(part)
	// A recording can be outside this page. Its caption still opens the
	// correct thread and is replaced in place when the source is paged in.
	for (const [id, caption] of transcripts)
		if (!sources.has(id)) sources.set(id, caption)
	for (const [id, reply] of latest) if (!sources.has(id)) visible.push(reply)
	visible.push(...sources.values())
	const at = (e: ChatEvent) =>
		e.type === 'media' ? (e.threadId ?? e.sequence) : e.sequence
	visible.sort((a, b) => at(a) - at(b))
	return { messages, latest, visible, transcripts }
}

export function isCaption(event: MediaPart) {
	return event.mediaType === chatTranscriptType || !!event.cues
}

// An empty final marker closes a running transcript without erasing its
// last words. Presentation retains the real cue part number for paging.
export function updateCaptions(current: Array<MediaPart>, part: MediaPart) {
	if (!isCaption(part)) return current
	const prior = current.find((item) => item.streamId === part.streamId)
	if (
		prior &&
		(part.sequence < prior.sequence ||
			(part.sequence === prior.sequence && !part.final))
	)
		return current
	const next =
		!part.cues && part.final && prior?.cues
			? { ...prior, final: true, interrupted: part.interrupted }
			: part
	return [
		...current.filter((item) => item.streamId !== part.streamId).slice(-7),
		next,
	]
}
