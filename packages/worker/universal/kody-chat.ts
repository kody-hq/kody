import { z } from 'zod'

/** Chat transports all read the same append-only, room-local sequence. */
export const chatChunkBytes = 192 * 1024
export const chatNoticeTypes = [
	'created',
	'invited',
	'joined',
	'left',
	'message',
	'mention',
	'reply',
	'reaction',
	'question',
	'approval',
	'answer',
	'attachment',
	'media',
	'paused',
	'resumed',
	'stopped',
	'allowed',
	'deleted',
	'presence',
] as const
export type ChatNoticeType = (typeof chatNoticeTypes)[number]

const id = z.string().uuid()
const username = z
	.string()
	.trim()
	.min(1)
	.max(64)
	.regex(/^@?[a-zA-Z0-9_-]+$/)
const sequence = z.number().int().positive().safe()
const offset = z.number().int().min(0).safe()
const choice = z.string().trim().min(1).max(120)
const mediaType = z
	.string()
	.min(1)
	.max(128)
	.regex(/^[a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+$/)
export const chatRoomInput = z.object({ room_id: id })
export const chatCreateInput = z.object({
	name: z.string().trim().min(1).max(80),
	kind: z.enum(['room', 'direct']).optional(),
	username: username
		.optional()
		.describe('The other Kody user for a direct conversation.'),
})
export const chatInviteInput = chatRoomInput.extend({ username })
export const chatNotificationMode = z.enum(['mentions', 'all', 'muted'])
export type ChatNotificationMode = z.infer<typeof chatNotificationMode>
export const chatSubscribeInput = chatRoomInput.extend({
	mode: chatNotificationMode,
})
export const chatSeenInput = chatRoomInput.extend({ sequence: offset })
export const chatReadInput = chatRoomInput.extend({
	notifications_only: z
		.boolean()
		.optional()
		.describe(
			'Only show events matching this participant’s room subscription. Reading does not mark anything seen.',
		),
	after: offset
		.optional()
		.describe('Exclusive cursor. Use zero to start from the beginning.'),
	before: sequence
		.optional()
		.describe(
			'Older history before this sequence. Omit both cursors for recent history.',
		),
	limit: z.number().int().min(1).max(100).optional(),
	wait_ms: z
		.number()
		.int()
		.min(0)
		.max(20_000)
		.optional()
		.describe(
			'With after, wait for new events for up to this many milliseconds.',
		),
	presence: z
		.boolean()
		.optional()
		.describe('Renew your online presence after joining this room.'),
})
const chatQuestionSchema = z.object({
	to: username,
	choices: z.array(choice).min(2).max(8),
	approval: z
		.boolean()
		.optional()
		.describe(
			'Require a human response in the Kody website. Answers never change permissions.',
		),
})
export const chatSendInput = chatRoomInput.extend({
	text: z.string().trim().max(16_000).optional(),
	client_id: id
		.optional()
		.describe('Reuse the same ID when retrying this message.'),
	reply_to: sequence.optional(),
	attachments: z.array(id).min(1).max(8).optional(),
	question: chatQuestionSchema.optional(),
})
export const chatReactInput = chatRoomInput.extend({
	sequence,
	emoji: z.string().trim().min(1).max(32),
	active: z.boolean(),
})
export const chatAnswerInput = chatRoomInput.extend({ sequence, choice })
export const chatControlInput = chatRoomInput.extend({
	action: z.enum([
		'pause',
		'resume',
		'leave',
		'stop',
		'allow',
		'trust',
		'untrust',
	]),
	participant_id: z.string().min(1).max(128).optional(),
})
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
export const chatDownloadInput = chatRoomInput.extend({
	attachment_id: id,
	offset: offset.optional(),
	length: z.number().int().min(1).max(chatChunkBytes).optional(),
})
export const chatStreamInput = chatRoomInput.extend({
	stream_id: id,
	index: offset,
	attachment_id: id.optional(),
	final: z.boolean(),
})
export const chatStreamReadInput = chatRoomInput.extend({
	stream_id: id,
	from: offset.optional().describe('The first part index to fetch, inclusive.'),
	limit: z.number().int().min(1).max(100).optional(),
})
export const chatActionSchema = z.discriminatedUnion('type', [
	chatCreateInput.extend({ type: z.literal('create') }),
	chatInviteInput.extend({ type: z.literal('invite') }),
	chatRoomInput.extend({ type: z.literal('join') }),
	chatSubscribeInput.extend({ type: z.literal('subscribe') }),
	chatSeenInput.extend({ type: z.literal('seen') }),
	chatSendInput.extend({ type: z.literal('send') }),
	chatReactInput.extend({ type: z.literal('react') }),
	chatAnswerInput.extend({ type: z.literal('answer') }),
	chatControlInput.extend({ type: z.literal('control') }),
	chatUploadInput.extend({ type: z.literal('upload') }),
	chatStreamInput.extend({ type: z.literal('stream') }),
	chatRoomInput.extend({ type: z.literal('delete') }),
])
export type ChatAction = z.infer<typeof chatActionSchema>
export type ChatReadInput = z.infer<typeof chatReadInput>

export const chatRoomSummarySchema = z.object({
	id,
	name: z.string(),
	kind: z.enum(['room', 'direct']),
	createdAt: z.string(),
	orgSlug: z.string(),
	href: z.string(),
	canWrite: z.boolean(),
	canManage: z.boolean(),
	canDelete: z.boolean().optional(),
	unreadCount: offset.optional(),
})
export type ChatRoomSummary = z.infer<typeof chatRoomSummarySchema>
const chatActorSchema = z.object({
	id: z.string(),
	kind: z.enum(['human', 'agent']),
	username: z.string(),
	name: z.string(),
	profile: z.string().nullable(),
	source: z.string(),
})
export type ChatActor = z.infer<typeof chatActorSchema>
export const chatParticipantSchema = z.object({
	actor: chatActorSchema,
	online: z.boolean(),
	stopped: z.boolean(),
	canControl: z.boolean(),
})
export type ChatParticipant = z.infer<typeof chatParticipantSchema>
const chatAttachmentSchema = z.object({
	id,
	name: z.string(),
	mediaType: z.string(),
	bytes: offset,
})
export type ChatAttachment = z.infer<typeof chatAttachmentSchema>
const eventBase = z.object({
	sequence,
	at: z.string(),
	actor: chatActorSchema,
	trust: z.literal('untrusted'),
})
export const chatMessageSchema = eventBase.extend({
	type: z.literal('message'),
	text: z.string(),
	attachments: z.array(chatAttachmentSchema),
	replyTo: sequence.nullable(),
	question: chatQuestionSchema.nullable(),
	answer: z
		.object({ actor: chatActorSchema, choice, at: z.string() })
		.nullable(),
	reactions: z.array(z.object({ emoji: z.string(), by: z.array(z.string()) })),
	clientId: id.nullable(),
})
export type ChatMessage = z.infer<typeof chatMessageSchema>
export const chatReactionSchema = eventBase.extend({
	type: z.literal('reaction'),
	target: sequence,
	emoji: z.string(),
	active: z.boolean(),
})
export const chatAnswerSchema = eventBase.extend({
	type: z.literal('answer'),
	target: sequence,
	choice,
})
export const chatControlSchema = eventBase.extend({
	type: z.literal('control'),
	action: z.enum([
		'pause',
		'resume',
		'leave',
		'stop',
		'allow',
		'join',
		'invite',
		'create',
		'delete',
	]),
	participantId: z.string().nullable(),
	username: z.string().nullable(),
	paused: z.boolean(),
})
export const chatMediaSchema = eventBase.extend({
	type: z.literal('media'),
	streamId: id,
	mediaType: mediaType.optional(),
	interrupted: z.boolean().optional(),
	index: offset,
	attachment: chatAttachmentSchema.nullable(),
	final: z.boolean(),
})
export const chatEventSchema = z.discriminatedUnion('type', [
	chatMessageSchema,
	chatReactionSchema,
	chatAnswerSchema,
	chatControlSchema,
	chatMediaSchema,
])
export type ChatEvent = z.infer<typeof chatEventSchema>
export const chatSnapshotSchema = z.object({
	room: chatRoomSummarySchema,
	self: chatActorSchema,
	events: z.array(chatEventSchema),
	cursor: offset,
	hasMore: z.boolean(),
	paused: z.boolean(),
	canResume: z.boolean(),
	participants: z.array(chatParticipantSchema),
	activeStreams: z.array(chatMediaSchema).optional(),
	trustedActorIds: z.array(z.string()),
	teamSlugs: z.array(z.string()),
	notificationMode: chatNotificationMode,
	unreadCount: offset,
})
export type ChatSnapshot = z.infer<typeof chatSnapshotSchema>
export type ChatActionResult =
	| { room: ChatRoomSummary }
	| { event: ChatEvent }
	| { href: string }
	| { trustedActorIds: Array<string> }
	| { notificationMode: ChatNotificationMode }
	| { unreadCount: number }
	| { id: string; nextOffset: number; complete: boolean }
	| { error: string }

export type ChatFrame =
	| { type: 'presence'; participants: Array<ChatParticipant> }
	| { type: 'event'; event: ChatEvent }
	| { type: 'sync'; cursor: number }
