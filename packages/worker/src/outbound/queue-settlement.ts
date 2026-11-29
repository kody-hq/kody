import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { reportConsumerError } from './consumer-errors.ts'

/**
 * What a queue consumer decided for one message. `settleQueueBatch` applies
 * it exactly once. `afterAck` is cleanup that must only run once the message
 * is acked (for example deleting a spilled payload); its failure is reported,
 * never thrown.
 */
export type QueueDisposition =
	| { kind: 'ack'; afterAck?: () => Promise<void> }
	| { kind: 'retry'; delaySeconds: number }

export type SettleableQueueMessage = {
	readonly id: string
	ack(): void
	retry(options?: { delaySeconds?: number }): void
}

function assertNever(value: never): never {
	throw new Error(`Unhandled queue disposition: ${JSON.stringify(value)}`)
}

/** Cloudflare Queues rejects a retry delay above 12 hours. */
const maxRetryDelaySeconds = 12 * 60 * 60

function retryDelaySeconds(delaySeconds: number) {
	if (!Number.isFinite(delaySeconds) || delaySeconds < 0) return 0
	return Math.min(Math.ceil(delaySeconds), maxRetryDelaySeconds)
}

function applyDisposition(
	message: SettleableQueueMessage,
	disposition: QueueDisposition,
) {
	switch (disposition.kind) {
		case 'ack':
			message.ack()
			return
		case 'retry':
			message.retry({
				delaySeconds: retryDelaySeconds(disposition.delaySeconds),
			})
			return
		default:
			assertNever(disposition)
	}
}

/**
 * Decides and settles every message in a batch, acking or retrying each once.
 *
 * - Failure fallback: a thrown `decide` calls `onDecideFailure`; if that also
 *   throws, the message retries after `failureRetryDelaySeconds`.
 * - Concurrency: `concurrency` caps in-flight messages (default `1`, in batch
 *   order; non-finite values fall back to `1`) for downstream backpressure.
 * - Resilience: retry delays clamp to `0..12h`, and a throwing `ack()` or
 *   `retry()` is reported without stopping the rest of the batch.
 */
export const settleQueueBatch = Effect.fn('outbound.settleQueueBatch')(
	function* <Message extends SettleableQueueMessage>(input: {
		consumer: string
		messages: ReadonlyArray<Message>
		decide: (message: Message) => Promise<QueueDisposition>
		onDecideFailure: (
			message: Message,
			error: unknown,
		) => Promise<QueueDisposition>
		failureRetryDelaySeconds: number
		concurrency?: number
	}) {
		const decideOrFallBack = Effect.fn('outbound.decideQueueDisposition')(
			function* (message: Message): Effect.fn.Return<QueueDisposition> {
				const decision = yield* Effect.result(
					withDeadline(
						{
							label: 'settleQueueBatch.decide',
							timeoutMs: Number.POSITIVE_INFINITY,
						},
						() => input.decide(message),
					),
				)
				if (Result.isSuccess(decision)) return decision.success
				const fallback = yield* Effect.result(
					withDeadline(
						{
							label: 'settleQueueBatch.onDecideFailure',
							timeoutMs: Number.POSITIVE_INFINITY,
						},
						() => input.onDecideFailure(message, decision.failure),
					),
				)
				if (Result.isSuccess(fallback)) return fallback.success
				reportConsumerError(`${input.consumer}-failure-handling-failed`, {
					queueMessageId: message.id,
					error: fallback.failure,
				})
				return { kind: 'retry', delaySeconds: input.failureRetryDelaySeconds }
			},
		)
		const settle = Effect.fn('outbound.settleQueueMessage')(function* (
			message: Message,
		) {
			const disposition = yield* decideOrFallBack(message)
			yield* Effect.sync(() => applyDisposition(message, disposition)).pipe(
				Effect.matchCauseEffect({
					onFailure: (cause) =>
						Effect.sync(() => {
							// The runtime redelivers the message; the batch continues.
							reportConsumerError(`${input.consumer}-settle-failed`, {
								queueMessageId: message.id,
								disposition: disposition.kind,
								error: Cause.squash(cause),
							})
						}),
					onSuccess: () => {
						if (disposition.kind !== 'ack' || !disposition.afterAck)
							return Effect.void
						return withDeadline(
							{
								label: 'settleQueueBatch.afterAck',
								timeoutMs: Number.POSITIVE_INFINITY,
							},
							disposition.afterAck.bind(disposition),
						).pipe(
							Effect.match({
								onSuccess: () => {},
								onFailure: (error) => {
									reportConsumerError(`${input.consumer}-after-ack-failed`, {
										queueMessageId: message.id,
										error,
									})
								},
							}),
						)
					},
				}),
			)
		})
		const requested = input.concurrency ?? 1
		yield* Effect.forEach(input.messages, settle, {
			concurrency: Number.isFinite(requested)
				? Math.max(1, Math.floor(requested))
				: 1,
			discard: true,
		})
	},
)
