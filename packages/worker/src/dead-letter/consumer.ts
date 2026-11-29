import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { describeDeadLetterBody } from './metadata.ts'
import type { DeadLetterQueueDefinition } from './queues.ts'
import { reportDeadLetterFailure } from './report.ts'
import { parkDeadLetterMessage } from './store.ts'

/** Matches max_retries on the DLQ consumers in packages/worker/wrangler.jsonc. */
export const deadLetterConsumerMaxRetries = 100
export const deadLetterConsumerRetryDelaySeconds = 60
/**
 * The DLQs use Cloudflare's default 4-day message retention, so the whole
 * retry schedule has to finish inside it or the queue expires the message
 * before the final (fatal) attempt can report.
 */
export const deadLetterConsumerMaxRetryDelaySeconds = 45 * 60

/**
 * Exponential backoff from 60s to a 45-minute cap: the 100 attempts span about
 * 71 hours of APP_DB outage (inside the 4-day retention) instead of ~100
 * minutes. A message that exhausts its retries is deleted (DLQ consumers have
 * no further DLQ).
 */
export function deadLetterParkRetryDelaySeconds(attempts: number) {
	const exponent = Math.min(Math.max(attempts - 1, 0), 20)
	return Math.min(
		deadLetterConsumerRetryDelaySeconds * 2 ** exponent,
		deadLetterConsumerMaxRetryDelaySeconds,
	)
}

/**
 * Parks every dead-letter message in APP_DB (`dead_letter_messages`) and
 * acks it. Admin capabilities read, replay, ack, and purge the parked rows
 * (docs/contributing/dead-letter-queues.md). A message that cannot be parked
 * is reported to Sentry and retried; it is never acked unparked.
 */
export const handleDeadLetterQueueBatch = Effect.fn(
	'consumer.handleDeadLetterQueueBatch',
)(function* (
	batch: MessageBatch<unknown>,
	env: Pick<Env, 'APP_DB'>,
	queue: DeadLetterQueueDefinition,
	now?: () => number,
) {
	for (const message of batch.messages) {
		{
			const attempt1 = yield* Effect.exit(
				Effect.gen(function* () {
					const { bodyJson, metadata } = describeDeadLetterBody(message.body)
					yield* parkDeadLetterMessage(env.APP_DB, {
						deadLetterQueue: queue.name,
						messageId: message.id,
						sourceQueue: queue.sourceQueue,
						bodyJson,
						metadata,
						attempts: message.attempts,
						enqueuedAtMs: message.timestamp.getTime(),
						parkedAtMs: now?.() ?? (yield* Clock.currentTimeMillis),
					})
					message.ack()
					console.info('dead-letter-message-parked', {
						queue: queue.name,
						messageId: message.id,
						attempts: message.attempts,
						kind: metadata.kind,
						payloadBytes: metadata.payloadBytes,
					})
				}),
			)
			if (Exit.isFailure(attempt1)) {
				const error = Cause.squash(attempt1.cause)

				reportDeadLetterFailure({
					stage: 'park',
					queue: queue.name,
					messageId: message.id,
					attempts: message.attempts,
					error,
					final: message.attempts > deadLetterConsumerMaxRetries,
				})
				message.retry({
					delaySeconds: deadLetterParkRetryDelaySeconds(message.attempts),
				})
			}
		}
	}
})
