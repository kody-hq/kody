import * as Effect from 'effect/Effect'
import {
	queueSend,
	outboundCause,
	durableObject,
} from '@kody-internal/shared/effect/outbound.ts'

import { jobsService } from '#worker/jobs/jobs-data.ts'
import type { DeadLetterQueueDefinition } from './queues.ts'

export type DeadLetterReplayEnv = Pick<
	Env,
	| 'JOBS'
	| 'APP_DB'
	| 'PLATFORM_FEEDBACK_DISPATCH_QUEUE'
	| 'COMMUNITY_ACTIVITY_DISPATCH_QUEUE'
	| 'COMMUNITY_LISTING_PUBLISHED_DISPATCH_QUEUE'
	| 'PACKAGE_EVENTS_DISPATCH_QUEUE'
	| 'WEBHOOK_DISPATCH_QUEUE'
>

/** Sends a parked body back to the DLQ's source queue. */
export const sendDeadLetterBodyToSourceQueue = Effect.fn(
	'replay.sendDeadLetterBodyToSourceQueue',
)(function* (input: {
	env: DeadLetterReplayEnv
	queue: DeadLetterQueueDefinition
	body: unknown
}) {
	const { replay } = input.queue
	switch (replay.kind) {
		case 'producer': {
			const producer = input.env[replay.binding] as Queue | undefined
			if (!producer) {
				return yield* Effect.fail(
					new Error(
						`Queue producer binding ${replay.binding} is not bound in this environment.`,
					),
				)
			}
			yield* queueSend('replay.sendDeadLetterBodyToSourceQueue.send', () =>
				producer.send(withoutConsumerBookkeeping(input.body), {
					contentType: 'json',
				}),
			).pipe(Effect.mapError(outboundCause))
			return
		}
		case 'scheduled-dispatch': {
			const jobs = jobsService(input.env)
			if (!jobs) {
				return yield* Effect.fail(
					new Error(
						'The JOBS service binding is not bound in this environment.',
					),
				)
			}
			yield* durableObject(
				'replay.sendDeadLetterBodyToSourceQueue.replayScheduledDispatchMessage',
				() => jobs.replayScheduledDispatchMessage({ body: input.body }),
			).pipe(Effect.mapError(outboundCause))
			return
		}
		case 'unsupported':
			return yield* Effect.fail(new Error(replay.reason))
		default: {
			const unhandled: never = replay
			return yield* Effect.fail(
				new Error(`Unhandled replay target: ${String(unhandled)}`),
			)
		}
	}
})

/**
 * Drops the counts a consumer adds when it puts a message back behind its
 * owner's cap (package events, webhooks). A replay starts with fresh retries,
 * so a count left over from before the dead-letter must not come with it.
 */
function withoutConsumerBookkeeping(body: unknown) {
	if (typeof body !== 'object' || body === null || Array.isArray(body)) {
		return body
	}
	const {
		priorAttempts: _priorAttempts,
		deferrals: _deferrals,
		...rest
	} = body as Record<string, unknown>
	return rest
}
