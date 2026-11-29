import * as Effect from 'effect/Effect'
import { queueSend } from '@kody-internal/shared/effect/outbound.ts'
export type CommunityListingPublishedDispatchQueueMessage = {
	eventId: string
	listingId: string
}

export const enqueueCommunityListingPublishedDispatch = Effect.fn(
	'community.listing-published-dispatch-queue-producer.enqueueCommunityListingPublishedDispatch',
)(function* (input: {
	queue: Pick<Queue<CommunityListingPublishedDispatchQueueMessage>, 'send'>
	listingId: string
}) {
	yield* queueSend(
		'community.listing-published-dispatch-queue-producer.enqueueCommunityListingPublishedDispatch.send',
		() =>
			input.queue.send({
				eventId: crypto.randomUUID(),
				listingId: input.listingId,
			}),
	)
})
