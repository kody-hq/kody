import { z } from 'zod'

// The room, event router and file transfers share this small protocol.
// Keep message, action and snapshot schemas in kody-chat.ts so the platform
// Worker can defer their construction until the first Chat capability call.
export const chatChunkBytes = 192 * 1024
export const chatTranscriptType = 'application/vnd.kody.transcript+json'
export const chatNoticeTypes = [
	'created',
	'invited',
	'joined',
	'left',
	'message',
	'mention',
	'reply',
	'thread',
	'reaction',
	'question',
	'approval',
	'answer',
	'attachment',
	'media',
	'stream',
	'transcript',
	'paused',
	'resumed',
	'stopped',
	'allowed',
	'deleted',
	'presence',
] as const
export type ChatNoticeType = (typeof chatNoticeTypes)[number]

const id = z.string().uuid()
const offset = z.number().int().min(0).safe()
const mediaType = z
	.string()
	.min(1)
	.max(128)
	.regex(/^[a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+$/)
export const chatRoomInput = z.object({ room_id: id })
/** Public link targets must survive sign-in, which only sees the path and query. */
export const chatFocus = z.string().regex(/^(thread|message)-[1-9]\d{0,15}$/)
export const chatUploadInput = chatRoomInput.extend({
	upload_id: id,
	name: z.string().trim().min(1).max(255),
	media_type: mediaType,
	offset,
	content: z
		.string()
		.max(4 * Math.ceil(chatChunkBytes / 3))
		.describe('Base64 for at most 192 KiB of bytes.'),
	final: z.boolean(),
})
export type ChatUploadInput = z.infer<typeof chatUploadInput>
