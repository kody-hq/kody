import type { CommunityActivityKind } from './types.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export type CommunityActivityDispatchQueueMessage = {
	eventId: string
	kind: CommunityActivityKind
	activityId: string
}

export async function enqueueCommunityActivityDispatch(input: {
	queue: Pick<Queue<CommunityActivityDispatchQueueMessage>, 'send'>
	kind: CommunityActivityKind
	activityId: string
}) {
	await withDeadline(
		{ label: 'queue.send', timeoutMs: outboundTimeoutMs.queue },
		() =>
			input.queue.send({
				eventId: crypto.randomUUID(),
				kind: input.kind,
				activityId: input.activityId,
			}),
	)
}
