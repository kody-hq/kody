import * as Effect from 'effect/Effect'
import { queueSend } from '@kody-internal/shared/effect/outbound.ts'
import type { CommunityActivityKind } from './types.ts'

export type CommunityActivityDispatchQueueMessage = {
	eventId: string
	kind: CommunityActivityKind
	activityId: string
}

export const enqueueCommunityActivityDispatch = Effect.fn(
	'community.activity-dispatch-queue-producer.enqueueCommunityActivityDispatch',
)(function* (input: {
	queue: Pick<Queue<CommunityActivityDispatchQueueMessage>, 'send'>
	kind: CommunityActivityKind
	activityId: string
}) {
	yield* queueSend(
		'community.activity-dispatch-queue-producer.enqueueCommunityActivityDispatch.send',
		() =>
			input.queue.send({
				eventId: crypto.randomUUID(),
				kind: input.kind,
				activityId: input.activityId,
			}),
	)
})
