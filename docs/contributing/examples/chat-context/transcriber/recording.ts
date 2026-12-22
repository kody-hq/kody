import type { kody } from 'kody:runtime'
export type Source = { roomId: string; participantId: string }
export type Notice = {
	event: 'chat.media'
	participant_id: string
	room_id: string
	sequence: number
	thread_id: number
	stream_id: string
	part_index: number
	media_type: string
	final: boolean
	interrupted: boolean
	trust: 'untrusted'
	synthetic?: boolean
}
type FilePart = { id: string; bytes: number }
type Recording = {
	files: Array<FilePart>
	bytes: number
	layout: 'tab-mic' | 'mixed'
}
type Reader = Pick<typeof kody, 'chatStreamRead' | 'chatDownload'>

// This example handles short recordings. For long meetings, pull the same
// cursors from a durable worker with its own read-only room grant.
const maxBytes = 3 * 1024 * 1024
const maxParts = 100
export async function inspectRecording(
	api: Reader,
	source: Source,
	notice: Notice,
): Promise<Recording> {
	const { roomId: room_id, participantId } = source
	if (
		notice.event !== 'chat.media' ||
		notice.trust !== 'untrusted' ||
		notice.participant_id !== participantId ||
		notice.room_id !== room_id ||
		notice.final !== true ||
		notice.interrupted !== false ||
		!Number.isSafeInteger(notice.part_index) ||
		notice.part_index < 0 ||
		notice.part_index >= maxParts ||
		!Number.isSafeInteger(notice.sequence) ||
		!Number.isSafeInteger(notice.thread_id) ||
		!/^(audio|video)\//i.test(notice.media_type)
	)
		throw new Error(
			'Expected a completed recording from the configured sender and room.',
		)
	const recording: Recording = { files: [], bytes: 0, layout: 'mixed' }
	let from = 0
	for (;;) {
		const page = await api.chatStreamRead({
			room_id,
			stream_id: notice.stream_id,
			from,
			limit: 50,
		})
		if (
			!page.final ||
			page.mediaType !== notice.media_type ||
			!page.bytes ||
			page.bytes > maxBytes ||
			!page.parts.length
		)
			throw new Error('Expected a finished, nonempty recording up to 3 MiB.')
		for (const part of page.parts) {
			if (
				part.type !== 'media' ||
				part.streamId !== notice.stream_id ||
				part.actor.id !== participantId ||
				part.trust !== 'untrusted' ||
				part.index !== from ||
				part.index > notice.part_index ||
				part.interrupted ||
				part.threadId !== notice.thread_id ||
				part.mediaType !== notice.media_type ||
				part.final !== (from === notice.part_index) ||
				(part.final && part.sequence !== notice.sequence)
			)
				throw new Error('The room does not match the recording notice.')
			if (from === 0 && part.audioLayout === 'tab-mic')
				recording.layout = 'tab-mic'
			if (part.attachment) {
				recording.files.push({
					id: part.attachment.id,
					bytes: part.attachment.bytes,
				})
				recording.bytes += part.attachment.bytes
			}
			from++
		}
		if (page.hasMore && page.next === from && from <= notice.part_index)
			continue
		if (
			page.hasMore ||
			from !== notice.part_index + 1 ||
			recording.bytes !== page.bytes
		)
			throw new Error('Incomplete recording.')
		return recording
	}
}

export async function readBytes(
	api: Reader,
	notice: Notice,
	recording: Recording,
) {
	const bytes = new Uint8Array(recording.bytes)
	let position = 0,
		reads = 0
	for (const file of recording.files) {
		let offset = 0
		while (offset < file.bytes) {
			if (++reads > 128)
				throw new Error('This recording needs a longer running transcriber.')
			const chunk = await api.chatDownload({
				room_id: notice.room_id,
				attachment_id: file.id,
				offset,
				length: 65536,
			})
			const end = chunk.nextOffset ?? file.bytes
			const data = globalThis.atob(chunk.content)
			if (
				chunk.bytes !== file.bytes ||
				chunk.mediaType !== notice.media_type ||
				end <= offset ||
				end > file.bytes ||
				end - offset !== data.length
			)
				throw new Error('Invalid recording range.')
			for (let i = 0; i < data.length; i++)
				bytes[position++] = data.charCodeAt(i)
			offset = end
		}
	}
	if (position !== bytes.length) throw new Error('Missing recording bytes.')
	return bytes
}
