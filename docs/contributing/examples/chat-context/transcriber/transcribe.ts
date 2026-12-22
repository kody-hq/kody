import type { kody, packageStorage } from 'kody:runtime'
import {
	inspectRecording,
	readBytes,
	type Notice,
	type Source,
} from './recording.ts'

type Cue = {
	start_ms: number
	end_ms: number
	text: string
	speaker: { kind: 'channel'; channel: 0 | 1 } | { kind: 'unknown' }
}
type Recognize = (input: {
	key: string
	bytes: Uint8Array<ArrayBuffer>
	mediaType: string
	layout: 'tab-mic' | 'mixed'
}) => Promise<unknown>

// Keep overlapping speakers, but never infer a name or Kody account from audio.
// A recognizer may supply a channel only after verifying independent tracks.
function lines(value: unknown, layout: 'tab-mic' | 'mixed'): Array<Cue> {
	if (!Array.isArray(value) || !value.length || value.length > 80)
		throw new Error('Expected 1–80 recognized lines.')
	let previous = 0
	return value.map((line) => {
		if (
			!line ||
			!Number.isSafeInteger(line.start_ms) ||
			line.start_ms < previous ||
			!Number.isSafeInteger(line.end_ms) ||
			line.end_ms <= line.start_ms ||
			typeof line.text !== 'string' ||
			!line.text.trim() ||
			line.text.length > 1000
		)
			throw new Error('Invalid speech timing or text.')
		previous = line.start_ms
		const channel = line.channel
		return {
			start_ms: line.start_ms,
			end_ms: line.end_ms,
			text: line.text.trim(),
			speaker:
				layout === 'tab-mic' && (channel === 0 || channel === 1)
					? { kind: 'channel', channel }
					: { kind: 'unknown' },
		}
	})
}

// A stable UUID per source lets a retry safely replay already committed parts.
async function transcriptId(key: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(key),
	)
	const bytes = new Uint8Array(digest, 0, 16)
	bytes[6] = (bytes[6]! & 15) | 128
	bytes[8] = (bytes[8]! & 63) | 128
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
	return [
		hex.slice(0, 8),
		hex.slice(8, 12),
		hex.slice(12, 16),
		hex.slice(16, 20),
		hex.slice(20),
	].join('-')
}

export async function transcribe(
	api: Pick<typeof kody, 'chatStreamRead' | 'chatDownload' | 'chatStream'>,
	store: Pick<ReturnType<typeof packageStorage>, 'get' | 'set'>,
	source: Source,
	notice: Notice,
	recognize: Recognize,
) {
	if (notice.synthetic) return { synthetic: true, submitted: false }
	const recording = await inspectRecording(api, source, notice)
	const key = [
		'chat-transcript-v1',
		source.roomId,
		source.participantId,
		notice.stream_id,
	].join('-')
	const stream_id = await transcriptId(key)
	const receipt = 'finished:' + stream_id
	if ((await store.get(receipt)) === true)
		return { submitted: false, stream_id }
	const bytes = await readBytes(api, notice, recording)
	const cues = lines(
		await recognize({
			key,
			bytes,
			mediaType: notice.media_type,
			layout: recording.layout,
		}),
		recording.layout,
	)
	for (let i = 0; i < cues.length; i += 8) {
		const { event } = await api.chatStream({
			room_id: source.roomId,
			stream_id,
			index: i / 8,
			final: i + 8 >= cues.length,
			cues: cues.slice(i, i + 8),
			...(i === 0 && {
				source_stream_id: notice.stream_id,
				title: 'Meeting transcript',
			}),
		})
		if (
			event.type !== 'media' ||
			event.streamId !== stream_id ||
			event.index !== i / 8 ||
			event.sourceStreamId !== notice.stream_id ||
			event.threadId !== notice.thread_id
		)
			throw new Error('Missing transcript receipt. Retry the same notice.')
	}
	await store.set(receipt, true)
	return { submitted: true, stream_id, lines: cues.length }
}
