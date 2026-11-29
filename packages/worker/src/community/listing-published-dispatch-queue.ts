import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { CommunityListingPublishedDispatchCancelledError } from './errors.ts'
import type { CommunityListingPublishedDispatchQueueMessage } from './listing-published-dispatch-queue-producer.ts'
import { dispatchCommunityListingPublishedSubscriptionEvent } from './listing-published-package-subscriptions.ts'

const communityListingPublishedDispatchRetryDelaySeconds = 30

type ParsedCommunityListingDispatchQueueMessage = {
	kind: 'published'
} & CommunityListingPublishedDispatchQueueMessage

function readNonEmptyString(value: unknown): string | null {
	if (typeof value !== 'string') return null
	const trimmed = value.trim()
	return trimmed ? trimmed : null
}

function parseCommunityListingPublishedDispatchQueueMessage(
	body: unknown,
): ParsedCommunityListingDispatchQueueMessage | null {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null
	const record = body as Record<string, unknown>
	const eventId = readNonEmptyString(record['eventId'])
	const listingId = readNonEmptyString(record['listingId'])
	if (!eventId || !listingId) return null
	if (Object.keys(record).length !== 2) return null
	return { kind: 'published', eventId, listingId }
}

const dispatchParsedMessage = Effect.fn(
	'community.listing-published-dispatch-queue.dispatchParsedMessage',
)(function* (env: Env, parsed: ParsedCommunityListingDispatchQueueMessage) {
	yield* dispatchCommunityListingPublishedSubscriptionEvent({
		env,
		eventId: parsed.eventId,
		listingId: parsed.listingId,
	})
})

export const handleCommunityListingPublishedDispatchQueue = Effect.fn(
	'community.listing-published-dispatch-queue.handleCommunityListingPublishedDispatchQueue',
)(function* (batch: MessageBatch<unknown>, env: Env, _ctx: ExecutionContext) {
	for (const queueMessage of batch.messages) {
		const parsed = parseCommunityListingPublishedDispatchQueueMessage(
			queueMessage.body,
		)
		if (!parsed) {
			queueMessage.ack()
			continue
		}
		yield* Effect.gen(function* () {
			yield* dispatchParsedMessage(env, parsed)
			queueMessage.ack()
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)
					if (
						error instanceof CommunityListingPublishedDispatchCancelledError
					) {
						queueMessage.ack()
						return
					}
					console.error(
						'community-listing-published-dispatch-queue-processing-failed',
						{
							queueMessageId: queueMessage.id,
							kind: parsed.kind,
							eventId: parsed.eventId,
							listingId: parsed.listingId,
							error,
						},
					)
					queueMessage.retry({
						delaySeconds: communityListingPublishedDispatchRetryDelaySeconds,
					})
				}),
			),
		)
	}
})
