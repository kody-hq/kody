import type { kody } from 'kody:runtime'

export type Part = {
	stream_id: string
	upload_id: string
	index: number
	title?: string
	audio_layout?: 'tab-mic' | 'mixed'
	media_type: string
	content: string
	final: boolean
}
const fields = [
	'stream_id',
	'upload_id',
	'index',
	'title',
	'audio_layout',
	'media_type',
	'content',
	'final',
]
const uuid =
	/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

// The room and actor come from installation and authentication, never the source.
export async function appendPart(
	api: Pick<typeof kody, 'chatUpload' | 'chatStream'>,
	room_id: string,
	input: Part,
) {
	if (!input || typeof input !== 'object' || Array.isArray(input))
		throw new Error('Expected a context part.')
	for (const key of Object.keys(input))
		if (!fields.includes(key))
			throw new Error(
				'Unknown key ' +
					key +
					'. Accepted fields are ' +
					fields.join(', ') +
					'.',
			)
	const {
		stream_id,
		upload_id,
		index,
		title,
		audio_layout,
		media_type,
		content,
		final,
	} = input
	if (
		typeof stream_id !== 'string' ||
		!uuid.test(stream_id) ||
		typeof upload_id !== 'string' ||
		!uuid.test(upload_id) ||
		!Number.isSafeInteger(index) ||
		index < 0 ||
		typeof final !== 'boolean' ||
		typeof media_type !== 'string' ||
		media_type.length > 128 ||
		!/^[\w.+-]+\/[\w.+-]+$/.test(media_type) ||
		typeof content !== 'string' ||
		!content.length ||
		content.length > 262144 ||
		(audio_layout !== undefined &&
			(index !== 0 ||
				!['tab-mic', 'mixed'].includes(audio_layout) ||
				!/^(audio|video)\//i.test(media_type))) ||
		(title !== undefined &&
			(index !== 0 ||
				typeof title !== 'string' ||
				!title.trim() ||
				title.length > 120))
	)
		throw new Error(
			'Expected two UUIDs, a nonnegative index, MIME type, 1–196608 bytes as base64 and a final boolean. Only part zero may have a title.',
		)
	const file = await api.chatUpload({
		room_id,
		upload_id,
		name: 'part-' + index + '.bin',
		media_type,
		content,
		offset: 0,
		final: true,
	})
	if (!file.complete || file.id !== upload_id)
		throw new Error('Upload incomplete. Retry the same part.')
	const { event } = await api.chatStream({
		room_id,
		stream_id,
		index,
		attachment_id: file.id,
		final,
		...(title && { title }),
		...(audio_layout && { audio_layout }),
	})
	if (
		event.type !== 'media' ||
		event.streamId !== stream_id ||
		event.index !== index ||
		event.attachment?.id !== upload_id
	)
		throw new Error('Missing stream receipt. Retry the same part.')
	return {
		room_id,
		sequence: event.sequence,
		thread_id: event.threadId,
		participant_id: event.actor.id,
	}
}
