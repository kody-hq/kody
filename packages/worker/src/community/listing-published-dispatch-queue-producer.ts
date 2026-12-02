import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
export type CommunityListingPublishedDispatchQueueMessage = {
	eventId: string
	listingId: string
}

export async function enqueueCommunityListingPublishedDispatch(input: {
	queue: Pick<Queue<CommunityListingPublishedDispatchQueueMessage>, 'send'>
	listingId: string
}) {
	await withDeadline(
		{ label: 'queue.send', timeoutMs: outboundTimeoutMs.queue },
		() =>
			input.queue.send({
				eventId: crypto.randomUUID(),
				listingId: input.listingId,
			}),
	)
}
