import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
export type PlatformFeedbackDispatchQueueMessage = {
	feedbackId: string
}

export async function enqueuePlatformFeedbackDispatch(input: {
	queue: Pick<Queue<PlatformFeedbackDispatchQueueMessage>, 'send'>
	feedbackId: string
}) {
	await withDeadline(
		{ label: 'queue.send', timeoutMs: outboundTimeoutMs.queue },
		() => input.queue.send({ feedbackId: input.feedbackId }),
	)
}
