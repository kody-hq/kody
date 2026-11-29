import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

export type QueueDisposition =
	| { readonly kind: 'ack'; readonly afterAck?: Effect.Effect<void, unknown> }
	| { readonly kind: 'retry'; readonly delaySeconds: number }

export type SettleableQueueMessage = {
	readonly id: string
	ack(): void
	retry(options?: { delaySeconds?: number }): void
}

const maxRetryDelaySeconds = 12 * 60 * 60

function retryDelaySeconds(delaySeconds: number) {
	if (!Number.isFinite(delaySeconds) || delaySeconds < 0) return 0
	return Math.min(Math.ceil(delaySeconds), maxRetryDelaySeconds)
}

export const settleQueueBatch = <
	Message extends SettleableQueueMessage,
	E,
>(input: {
	readonly consumer: string
	readonly messages: ReadonlyArray<Message>
	readonly decide: (message: Message) => Effect.Effect<QueueDisposition, E>
	readonly onDecideFailure: (
		message: Message,
		error: unknown,
	) => Effect.Effect<QueueDisposition, unknown>
	readonly failureRetryDelaySeconds: number
	readonly concurrency?: number
}): Effect.Effect<void> => {
	const fallbackRetry: QueueDisposition = {
		kind: 'retry',
		delaySeconds: input.failureRetryDelaySeconds,
	}
	const settle = (message: Message) =>
		Effect.suspend(() => input.decide(message)).pipe(
			Effect.catchCause((cause) =>
				Effect.suspend(() =>
					input.onDecideFailure(message, Cause.squash(cause)),
				),
			),
			Effect.catchCause((cause) =>
				Effect.logError(`${input.consumer}-failure-handling-failed`, {
					queueMessageId: message.id,
					error: Cause.squash(cause),
				}).pipe(
					Effect.as(fallbackRetry),
					Effect.catchCause(() => Effect.succeed(fallbackRetry)),
				),
			),
			Effect.flatMap((disposition) => {
				if (disposition.kind === 'retry') {
					return Effect.sync(() =>
						message.retry({
							delaySeconds: retryDelaySeconds(disposition.delaySeconds),
						}),
					).pipe(
						Effect.catchCause((cause) =>
							Effect.logError(`${input.consumer}-settle-failed`, {
								queueMessageId: message.id,
								disposition: disposition.kind,
								error: Cause.squash(cause),
							}).pipe(Effect.catchCause(() => Effect.void)),
						),
					)
				}
				return Effect.sync(() => message.ack()).pipe(
					Effect.exit,
					Effect.flatMap((exit) => {
						if (Exit.isFailure(exit)) {
							return Effect.logError(`${input.consumer}-settle-failed`, {
								queueMessageId: message.id,
								disposition: disposition.kind,
								error: Cause.squash(exit.cause),
							}).pipe(Effect.catchCause(() => Effect.void))
						}
						if (disposition.afterAck == null) return Effect.void
						return disposition.afterAck.pipe(
							Effect.catchCause((cause) =>
								Effect.logError(`${input.consumer}-after-ack-failed`, {
									queueMessageId: message.id,
									error: Cause.squash(cause),
								}).pipe(Effect.catchCause(() => Effect.void)),
							),
						)
					}),
				)
			}),
			Effect.withSpan(`${input.consumer}.message`, {
				attributes: { 'kody.queue_message_id': message.id },
			}),
		)
	const requested = input.concurrency ?? 1
	const concurrency = Number.isFinite(requested)
		? Math.max(1, Math.floor(requested))
		: 1
	return Effect.forEach(input.messages, settle, {
		concurrency: Math.max(1, Math.min(concurrency, input.messages.length)),
		discard: true,
	}).pipe(Effect.withSpan(`${input.consumer}.batch`))
}
