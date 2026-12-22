import { z } from 'zod'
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
	chatRoomInput,
	type ChatNoticeType,
} from '#universal/kody-chat.ts'
import { maxResourceEventDepth } from '#worker/resource-events/projection.ts'

export const chatNoticeTopics = chatNoticeTypes.map(
	(type) => `chat.${type}` as const,
)

const storedId = z.string().trim().min(1)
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
		recipientUserIds: z.array(storedId).min(1).max(100).optional(),
		emittedAt: z.iso.datetime(),
		deferrals: z.number().int().nonnegative().optional(),
		priorAttempts: z.number().int().nonnegative().optional(),
	})
	.refine((message) =>
		message.topic === 'chat.mention'
			? message.recipientUserIds !== undefined
			: message.recipientUserIds === undefined,
	)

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
	type: ChatNoticeType
	actorId: string
	packageId?: string | null
	resourceEventDepth?: number | null
	directUserIds?: Array<string>
	recipientUserIds?: Array<string>
}): Promise<unknown> {
	const depth = (input.resourceEventDepth ?? 0) + 1
	if (depth > maxResourceEventDepth) return
	if (input.type === 'mention' && !input.recipientUserIds?.length) return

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
		recipientUserIds:
			input.type === 'mention' ? input.recipientUserIds : undefined,
		emittedAt: new Date().toISOString(),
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
