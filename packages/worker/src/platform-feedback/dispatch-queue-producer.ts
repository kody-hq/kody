import * as Effect from 'effect/Effect'
import { queueSend } from '@kody-internal/shared/effect/outbound.ts'
export type PlatformFeedbackDispatchQueueMessage = {
	feedbackId: string
}

export const enqueuePlatformFeedbackDispatch = Effect.fn(
	'platform-feedback.dispatch-queue-producer.enqueuePlatformFeedbackDispatch',
)(function* (input: {
	queue: Pick<Queue<PlatformFeedbackDispatchQueueMessage>, 'send'>
	feedbackId: string
}) {
	yield* queueSend(
		'platform-feedback.dispatch-queue-producer.enqueuePlatformFeedbackDispatch.send',
		() => input.queue.send({ feedbackId: input.feedbackId }),
	)
})
