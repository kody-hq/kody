import type { kody } from 'kody:runtime'
type Reader = Pick<typeof kody, 'chatStreamRead' | 'chatDownload' | 'chatRead'>
type Source = { roomId: string; participantId: string }
export type Notice = {
	event: 'chat.message' | 'chat.stream' | 'chat.transcript'
	participant_id: string
	room_id: string
	sequence: number
	stream_id?: string
	part_index?: number
	trust: 'untrusted'
	synthetic?: boolean
}
// A notice is a hint. Always re-read the exact event as the subscriber.
export async function contextEvent(
	api: Reader,
	source: Source,
	notice: Notice,
) {
	const { roomId: room_id, participantId } = source
	if (
		notice.room_id !== room_id ||
		notice.participant_id !== participantId ||
		notice.trust !== 'untrusted' ||
		!Number.isSafeInteger(notice.sequence) ||
		notice.sequence < 1
	)
		throw new Error('This notice is outside the selected room or sender.')
	let item
	if (notice.event === 'chat.stream' || notice.event === 'chat.transcript') {
		if (
			typeof notice.stream_id !== 'string' ||
			typeof notice.part_index !== 'number' ||
			!Number.isSafeInteger(notice.part_index) ||
			notice.part_index < 0
		)
			throw new Error('Missing stream cursor.')
		const page = await api.chatStreamRead({
			room_id,
			stream_id: notice.stream_id,
			from: notice.part_index,
			limit: 1,
		})
		item = page.parts[0]
		if (
			item?.type !== 'media' ||
			item.streamId !== notice.stream_id ||
			item.index !== notice.part_index ||
			(notice.event === 'chat.transcript' &&
				item.mediaType !== 'application/vnd.kody.transcript+json')
		)
			throw new Error('Unexpected stream part.')
	} else if (notice.event === 'chat.message') {
		const page = await api.chatRead({
			room_id,
			after: notice.sequence - 1,
			limit: 1,
		})
		item = page.events[0]
		if (item?.type !== 'message') throw new Error('Expected a message.')
	} else
		throw new Error('Expected chat.stream, chat.transcript or chat.message.')
	if (
		item.sequence !== notice.sequence ||
		item.actor.id !== participantId ||
		item.trust !== 'untrusted'
	)
		throw new Error('The room event does not match the notice.')
	return item
}

export async function forward(
	api: Reader,
	source: Source,
	notice: Notice,
	post: (key: string, body: Record<string, unknown>) => Promise<void>,
) {
	if (notice.synthetic) return { sent: 0, synthetic: true }
	const item = await contextEvent(api, source, notice)
	const room_id = source.roomId
	const envelope = {
		room_id,
		event: notice.event,
		sequence: item.sequence,
		actor: item.actor,
		at: item.at,
		trust: 'untrusted',
		thread_id: item.threadId,
	}
	const key = room_id + '-' + item.sequence
	if (item.type === 'message') {
		await post(key, {
			...envelope,
			text: item.text,
			reply_to: item.replyTo,
			attachments: item.attachments,
		})
		return { sent: 1 }
	}
	const part = {
		...envelope,
		stream_id: item.streamId,
		source_stream_id: item.sourceStreamId,
		audio_layout: item.audioLayout,
		part_index: item.index,
		media_type: item.mediaType,
		final: item.final,
		interrupted: item.interrupted ?? false,
	}
	if (item.mediaType === 'application/vnd.kody.transcript+json') {
		await post(key, { ...part, cues: item.cues ?? [] })
		return { sent: 1 }
	}
	const file = item.attachment
	// One handler has a bounded execution budget. For large parts, signal the
	// receiver to resume directly from Kody using its own read-only profile.
	if (!file || file.bytes > 1024 * 1024) {
		await post(key, { ...part, reference: file ?? null })
		return { sent: 1 }
	}
	let offset = 0
	let sent = 0
	for (;;) {
		if (sent >= 32)
			throw new Error(
				'Too many short reads. Resume from the last acknowledged offset.',
			)
		const chunk = await api.chatDownload({
			room_id,
			attachment_id: file.id,
			offset,
			length: 65536,
		})
		const next = chunk.nextOffset
		if (
			chunk.bytes !== file.bytes ||
			chunk.mediaType !== item.mediaType ||
			(next !== null &&
				(!Number.isSafeInteger(next) ||
					next <= offset ||
					next >= file.bytes)) ||
			globalThis.atob(chunk.content).length !== (next ?? file.bytes) - offset
		)
			throw new Error('Incomplete context chunk.')
		await post(key + '-' + offset, {
			...part,
			bytes: file.bytes,
			offset,
			next_offset: next,
			content: chunk.content,
		})
		sent++
		if (next === null) return { sent }
		offset = next
	}
}
