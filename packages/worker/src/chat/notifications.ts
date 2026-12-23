import { z } from 'zod'
import { maxBotMentions } from '@kody-internal/shared/chat-mentions.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	chatNoticeTypes,
	chatTranscriptType,
	chatRoomInput,
	chatUploadInput,
	type ChatNoticeType,
} from '#universal/chat-protocol.ts'
import { maxResourceEventDepth } from '#worker/resource-events/projection.ts'

export const chatNoticeTopics = chatNoticeTypes.map(
	(type) => `chat.${type}` as const,
)

const storedId = z.string().trim().min(1)
const recipientActor = z.object({
	actorId: z.string().regex(/^[a-f0-9]{32}$/),
	userId: storedId,
})
// Only a cursor crosses the queue. No media bytes, file names or transcript.
const mediaCursor = z.object({
	has_callout: z.literal(true).optional(),
	stream_id: z.uuid(),
	source_stream_id: z.uuid().optional(),
	media_type: chatUploadInput.shape.media_type.optional(),
	part_index: z.number().int().nonnegative().safe(),
	final: z.boolean(),
	interrupted: z.boolean(),
})
const queueMessage = z
	.object({
		kind: z.literal('chat-notice'),
		userId: storedId.transform((value) => ownerIdFromStored(value)),
		roomId: chatRoomInput.shape.room_id,
		topic: z.enum(chatNoticeTopics),
		sequence: z.number().int().positive().safe(),
		actorId: storedId,
		packageId: storedId.nullish(),
		resourceEventDepth: z.number().int().min(1).max(maxResourceEventDepth),
		directUserIds: z.array(storedId).max(2).optional(),
		stoppedActorIds: z.array(storedId).max(512).optional(),
		recipientUserIds: z.array(storedId).min(1).max(100).optional(),
		recipientActors: z
			.array(recipientActor)
			.min(1)
			.max(maxBotMentions)
			.optional(),
		media: mediaCursor.optional(),
		threadId: z.number().int().positive().safe().optional(),
		emittedAt: z.iso.datetime(),
		deferrals: z.number().int().nonnegative().optional(),
		priorAttempts: z.number().int().nonnegative().optional(),
	})
	.refine(
		({ media, topic }) =>
			!media?.has_callout ||
			(topic === 'chat.transcript' && media.media_type === chatTranscriptType),
	)
	.refine(
		(message) =>
			!message.media ||
			message.topic === 'chat.media' ||
			message.topic === 'chat.stream' ||
			message.topic === 'chat.imported' ||
			message.topic === 'chat.transcript' ||
			(message.topic === 'chat.mention' &&
				!!message.threadId &&
				!message.recipientUserIds &&
				!!message.recipientActors &&
				message.media.media_type === chatTranscriptType),
	)
	.refine(({ topic, recipientUserIds, recipientActors }) => {
		const count =
			(recipientUserIds?.length ?? 0) + (recipientActors?.length ?? 0)
		return topic === 'chat.mention' ? count > 0 && count <= 100 : count === 0
	})

export type ChatNoticeQueueMessage = z.infer<typeof queueMessage>

export function parseChatNoticeQueueMessage(body: unknown) {
	return queueMessage.safeParse(body).data ?? null
}

/**
 * The room outbox retains a committed notice until this handoff succeeds.
 * Production uses the package events queue, including its per-org run limit.
 * Local development and previews have no producer and deliver inline.
 */
export async function dispatchChatNotice(input: {
	env: Env
	orgId: OwnerId
	roomId: string
	sequence: number
	/** Time of the committed event, preserved across outbox and queue retries. */
	emittedAt?: string
	type: ChatNoticeType
	actorId: string
	packageId?: string | null
	resourceEventDepth?: number | null
	directUserIds?: Array<string>
	stoppedActorIds?: Array<string>
	recipientUserIds?: Array<string>
	recipientActors?: Array<z.infer<typeof recipientActor>>
	media?: z.infer<typeof mediaCursor>
	threadId?: number
}): Promise<unknown> {
	const depth = (input.resourceEventDepth ?? 0) + 1
	if (depth > maxResourceEventDepth) return
	if (
		input.type === 'mention' &&
		!input.recipientUserIds?.length &&
		!input.recipientActors?.length
	)
		return

	// Project explicitly. Never serialize a whole room event, request or env.
	const message = queueMessage.parse({
		kind: 'chat-notice',
		userId: input.orgId,
		roomId: input.roomId,
		topic: `chat.${input.type}`,
		sequence: input.sequence,
		actorId: input.actorId,
		packageId: input.packageId,
		resourceEventDepth: depth,
		directUserIds: input.directUserIds,
		stoppedActorIds:
			input.type === 'deleted' ? input.stoppedActorIds : undefined,
		recipientUserIds:
			input.type === 'mention' ? input.recipientUserIds : undefined,
		recipientActors:
			input.type === 'mention' ? input.recipientActors : undefined,
		media:
			input.type === 'media' ||
			input.type === 'stream' ||
			input.type === 'imported' ||
			input.type === 'transcript' ||
			input.type === 'mention'
				? input.media
				: undefined,
		threadId: input.threadId,
		emittedAt: input.emittedAt ?? new Date().toISOString(),
	})
	const queue = input.env.PACKAGE_EVENTS_DISPATCH_QUEUE
	if (queue) {
		return await withDeadline(
			{ label: 'queue.send', timeoutMs: outboundTimeoutMs.queue },
			() => queue.send(message),
		)
	}
	const { deliverChatNotice } = await import('./notification-delivery.ts')
	return await deliverChatNotice({ env: input.env, message })
}
