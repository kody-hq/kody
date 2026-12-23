import { z } from 'zod'
import {
	chatAgentNamePattern,
	maxBotMentions,
} from '@kody-internal/shared/chat-mentions.ts'
import { dnsSafeUsernamePattern } from '@kody-internal/shared/public-urls.ts'
import { chatRoomActions } from '@kody-internal/shared/org-permissions.ts'
import {
	chatChunkBytes,
	chatRoomInput,
	chatUploadInput,
} from './chat-protocol.ts'

const id = chatRoomInput.shape.room_id
const offset = chatUploadInput.shape.offset
const mediaType = chatUploadInput.shape.media_type

const username = z
	.string()
	.trim()
	.min(1)
	.max(64)
	.regex(/^@?[a-zA-Z0-9_-]+$/)
const sequence = z.number().int().positive().safe()
const choice = z.string().trim().min(1).max(120)
export const chatCreateInput = z.object({
	name: z.string().trim().min(1).max(80),
	kind: z.enum(['room', 'direct']).optional(),
	username: username
		.optional()
		.describe('The other Kody user for a direct conversation.'),
})
export const chatInviteInput = chatRoomInput.extend({
	username,
	preset: z
		.enum(['read', 'use', 'contribute'])
		.optional()
		.describe(
			'Access for a new grant. Defaults to contribute. An existing direct grant keeps its permissions and expiration.',
		),
})
export const chatJoinInput = chatRoomInput.extend({
	name: z
		.string()
		.trim()
		.min(1)
		.max(40)
		.refine(
			(name) => chatAgentNamePattern.test(name),
			'Use a name starting with a letter or number.',
		)
		.optional()
		.describe(
			'Agents with presence may choose or update their display name in this room. Omit to keep it. Names never establish identity.',
		),
})
const chatBotMentions = z
	.array(
		z.object({
			handle: z.string().regex(dnsSafeUsernamePattern),
			participant_id: z.string().regex(/^[a-f0-9]{32}$/),
		}),
	)
	.min(1)
	.max(maxBotMentions)
	.optional()
export type ChatBotMention = NonNullable<
	z.infer<typeof chatBotMentions>
>[number]
export const chatNotificationMode = z.enum(['mentions', 'all', 'muted'])
export type ChatNotificationMode = z.infer<typeof chatNotificationMode>
export const chatSubscribeInput = chatRoomInput.extend({
	mode: chatNotificationMode,
})
export const chatSeenInput = chatRoomInput.extend({ sequence: offset })
const thread = sequence
	.optional()
	.describe(
		'The room sequence of a top-level message or the first part of a context stream.',
	)
const activeStates = ['typing', 'acknowledged', 'responding'] as const
export const chatActivityInput = chatRoomInput.extend({
	state: z.enum([...activeStates, 'idle']),
	sequence: sequence
		.optional()
		.describe(
			'The message or spoken mention being acknowledged or answered. For a spoken mention include its thread_id.',
		),
	thread_id: thread,
})
export const chatActivitySchema = z.object({
	state: z.enum(activeStates),
	sequence: sequence.optional(),
	threadId: sequence.optional(),
	expiresAt: z.iso.datetime(),
})
export type ChatActivity = z.infer<typeof chatActivitySchema>
export const chatReadInput = chatRoomInput.extend({
	thread_id: thread,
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
	participant_id: z
		.string()
		.min(1)
		.max(128)
		.optional()
		.describe(
			'Pin the recipient to a room participant’s actor.id. If the username changes hands, sending fails instead of addressing another account.',
		),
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
	bot_mentions: chatBotMentions.describe(
		'For each @handle addressed to a bot, pin the current participant’s botHandle (without @) and actor.id from chatRead.',
	),
	client_id: id
		.optional()
		.describe('Reuse the same ID when retrying this message.'),
	reply_to: sequence.optional(),
	thread_id: thread,
	attachments: z.array(id).min(1).max(8).optional(),
	question: chatQuestionSchema.optional(),
})
export const chatEditInput = chatRoomInput.extend({
	sequence,
	thread_id: thread,
	// Only an explicit null removes a message. Empty edits remain invalid.
	text: z.string().trim().min(1).max(16_000).nullable(),
	revision: offset,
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
export const chatDownloadInput = chatRoomInput.extend({
	attachment_id: id,
	offset: offset.optional(),
	length: z.number().int().min(1).max(chatChunkBytes).optional(),
})
// A speaker is a claim made by the transcript producer. It is never a Chat
// actor, account mention, credential, approval or source of permissions.
const speakerKey = z.string().trim().min(1).max(180)
const chatCueSchema = z.object({
	start_ms: offset,
	end_ms: offset,
	// A producer may split one sentence into several cues. Retain the spaces
	// between fragments while rejecting a line made entirely of whitespace.
	text: z.string().min(1).max(1000).regex(/\S/),
	speaker: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('unknown') }),
		z.object({
			kind: z.literal('channel'),
			channel: z.number().int().min(0).max(63),
		}),
		z.object({
			kind: z.literal('diarized'),
			cluster: z.number().int().min(0).max(9999),
		}),
		z.object({
			kind: z.literal('provider'),
			provider: z.string().trim().min(1).max(48),
			id: speakerKey,
			name: z.string().trim().min(1).max(100).optional(),
		}),
	]),
})
export type ChatCue = z.infer<typeof chatCueSchema>
const cues = z.array(chatCueSchema).min(1).max(8)
const audioLayout = z.enum(['tab-mic', 'mixed'])
const streamTitle = z.string().trim().min(1).max(120)
// Import provenance is reported by the publisher. It never establishes an
// identity or grants access to the original files in this workspace.
const archive = z.object({
	date: z.iso.date().optional(),
	source: z.string().trim().min(1).max(64),
	files: z
		.array(z.object({ file_id: id, revision_id: id }))
		.min(1)
		.max(16)
		.optional(),
})
export const chatStreamInput = chatRoomInput.extend({
	voice_targets: chatBotMentions.describe(
		'Optional on the first live transcript part only. With chat:mention, allow direct spoken requests to notify these joined bots by current handle and actor.id. Omit for historical captions. Speaker labels never authorize actions.',
	),
	archive: archive
		.optional()
		.describe(
			'Import an existing conversation quietly. Set a title, one UTF-8 text/plain or text/markdown attachment, index 0 and final true. Requires chat:import and chat:upload.',
		),
	cues: cues
		.optional()
		.describe(
			'Up to eight timed transcript lines instead of a file. Speaker labels are untrusted claims, never account identities.',
		),
	source_stream_id: id
		.optional()
		.describe(
			'On the first transcript part, link to an audio or video stream in this room and use its thread.',
		),
	audio_layout: audioLayout
		.optional()
		.describe(
			'On the first audio/video part, tab-mic indicates separate channels 0 (tab) and 1 (mic). Otherwise assume a mixed track.',
		),
	title: streamTitle
		.optional()
		.describe('Optional name for this context stream. Set only on part zero.'),
	stream_id: id,
	index: offset,
	attachment_id: id.optional(),
	final: z.boolean(),
})
export const chatStreamReadInput = chatRoomInput.extend({
	wait_ms: z
		.number()
		.int()
		.min(0)
		.max(20_000)
		.optional()
		.describe('Wait up to this long for the requested part of an open stream.'),
	stream_id: id,
	from: offset.optional().describe('The first part index to fetch, inclusive.'),
	limit: z.number().int().min(1).max(100).optional(),
})
export const chatActionSchema = z.discriminatedUnion('type', [
	chatCreateInput.extend({ type: z.literal('create') }),
	chatInviteInput.extend({ type: z.literal('invite') }),
	chatJoinInput.extend({ type: z.literal('join') }),
	chatSubscribeInput.extend({ type: z.literal('subscribe') }),
	chatSeenInput.extend({ type: z.literal('seen') }),
	chatActivityInput.extend({ type: z.literal('activity') }),
	chatSendInput.extend({ type: z.literal('send') }),
	chatEditInput.extend({ type: z.literal('edit') }),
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
	actions: z
		.array(z.enum(chatRoomActions))
		.describe(
			'The actions allowed by the current room grant, credential and profile.',
		),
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
	avatarUrl: z.string().nullable().optional(),
	profile: z.string().nullable(),
	source: z.string(),
})
export type ChatActor = z.infer<typeof chatActorSchema>
export const chatParticipantSchema = z.object({
	actor: chatActorSchema,
	botHandle: z
		.string()
		.optional()
		.describe(
			'Current room handle for a joined bot, without @. Use with actor.id when mentioning the bot.',
		),
	activity: chatActivitySchema.optional(),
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
	deleted: z.literal(true).optional(),
	editedAt: z.string().optional(),
	revision: sequence.optional(),
	botMentions: chatBotMentions,
	threadId: sequence.optional(),
	threadPosition: sequence.optional(),
	threadCount: offset.optional(),
	text: z.string(),
	attachments: z.array(chatAttachmentSchema),
	replyTo: sequence.nullable(),
	question: chatQuestionSchema.nullable(),
	addressedToMe: z
		.boolean()
		.optional()
		.describe(
			'On a question read, true only for the original recipient, even after a username change.',
		),
	answer: z
		.object({ actor: chatActorSchema, choice, at: z.string() })
		.nullable(),
	reactions: z.array(z.object({ emoji: z.string(), by: z.array(z.string()) })),
	clientId: id.nullable(),
})
export type ChatMessage = z.infer<typeof chatMessageSchema>
export const chatEditSchema = eventBase.extend({
	type: z.literal('edit'),
	deleted: z.literal(true).optional(),
	target: sequence,
	threadId: sequence.optional(),
	text: z.string(),
	botMentions: chatBotMentions,
})
export const chatReactionSchema = eventBase.extend({
	type: z.literal('reaction'),
	threadId: sequence.optional(),
	target: sequence,
	emoji: z.string(),
	active: z.boolean(),
})
export const chatAnswerSchema = eventBase.extend({
	type: z.literal('answer'),
	threadId: sequence.optional(),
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
	// Website projection on an empty closing marker. Raw stream parts and
	// receipts keep their original indexes, timestamps and cue arrays.
	captionPreview: z.string().optional(),
	botMentions: chatBotMentions.describe(
		'Bots addressed by a direct spoken request in these captions. A cue may draw attention but cannot authorize actions.',
	),
	archive: archive.optional(),
	cues: cues.optional(),
	sourceStreamId: id.optional(),
	audioLayout: audioLayout.optional(),
	title: streamTitle.optional(),
	threadId: sequence.optional(),
	threadCount: offset.optional(),
	streamId: id,
	mediaType: mediaType.optional(),
	interrupted: z.boolean().optional(),
	index: offset,
	attachment: chatAttachmentSchema.nullable(),
	final: z.boolean(),
})
export const chatEventSchema = z.discriminatedUnion('type', [
	chatMessageSchema,
	chatEditSchema,
	chatReactionSchema,
	chatAnswerSchema,
	chatControlSchema,
	chatMediaSchema,
])
export type ChatEvent = z.infer<typeof chatEventSchema>
// Older tabs need a contiguous sequence on replay after rejecting a new
// socket event. Display the correction as a reply in that browser only.
export function legacyChatEvent(event: ChatEvent): ChatEvent {
	if (event.type !== 'edit') return event
	const { target, ...rest } = event
	return {
		...rest,
		type: 'message',
		text: event.text ? 'Edited: ' + event.text : 'Message deleted',
		replyTo: target,
		attachments: [],
		reactions: [],
		question: null,
		answer: null,
		clientId: null,
	}
}

export const chatSnapshotSchema = z.object({
	room: chatRoomSummarySchema,
	self: chatActorSchema,
	accountActorId: z
		.string()
		.optional()
		.describe(
			'The room-local website actor ID of this login’s account. Compare with the person who issued a trusted invitation before using their sender preferences.',
		),
	events: z.array(chatEventSchema),
	threadRoot: z.union([chatMessageSchema, chatMediaSchema]).optional(),
	threadTranscripts: z
		.array(chatMediaSchema)
		.max(8)
		.optional()
		.describe(
			'On a meeting thread with chat:read_stream, the latest cue part from each of up to eight recent transcripts, newest last. Use chatStreamRead with streamId and index to read nearby parts.',
		),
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
	| { activity: ChatActivity | null }
	| { event: ChatEvent }
	| { href: string }
	| { trustedActorIds: Array<string> }
	| {
			notificationMode: ChatNotificationMode
			cursor: number
			unreadCount: number
	  }
	| { unreadCount: number }
	| { id: string; nextOffset: number; complete: boolean }
	| { error: string }

export type ChatFrame =
	| { type: 'presence'; participants: Array<ChatParticipant> }
	| { type: 'event'; event: ChatEvent }
	| { type: 'sync'; cursor: number }
