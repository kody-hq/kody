import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Fiber from 'effect/Fiber'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Sentry from '@sentry/cloudflare'
import { sendPlatformFeedbackAcknowledgementEmail } from './acknowledgement-email.ts'
import type { PlatformFeedbackDispatchQueueMessage } from './dispatch-queue-producer.ts'
import { PlatformFeedbackDispatchCancelledError } from './errors.ts'
import { dispatchPlatformFeedbackSubmittedSubscriptionEvent } from './package-subscriptions.ts'
import { getPlatformFeedbackForAdmin } from './service.ts'

const platformFeedbackDispatchRetryDelaySeconds = 30

function parsePlatformFeedbackDispatchQueueMessage(
	body: unknown,
): PlatformFeedbackDispatchQueueMessage | null {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null
	const record = body as Record<string, unknown>
	const feedbackId = record['feedbackId']
	if (
		Object.keys(record).length !== 1 ||
		typeof feedbackId !== 'string' ||
		!feedbackId.trim()
	) {
		return null
	}
	return { feedbackId: feedbackId.trim() }
}

/**
 * Best-effort submit receipt. Runs on the shared dispatch queue so every submit
 * path gets it without blocking insert or admin enqueue. Failures never fail
 * the queue message (package fan-out owns retry).
 */
const sendPlatformFeedbackAcknowledgementBestEffort = Effect.fn(
	'platform-feedback.dispatch-queue.sendPlatformFeedbackAcknowledgementBestEffort',
)(function* (input: { env: Env; feedbackId: string }) {
	return yield* Effect.gen(function* () {
		const feedback = yield* getPlatformFeedbackForAdmin({
			db: input.env.APP_DB,
			feedbackId: input.feedbackId,
		})
		if (!feedback) return undefined
		yield* sendPlatformFeedbackAcknowledgementEmail({
			env: input.env,
			feedback,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				console.warn('platform-feedback-acknowledgement-email-failed', {
					feedbackId: input.feedbackId,
					error,
				})
				yield* Effect.sync(() => {
					Sentry.captureException(error, {
						tags: { scope: 'platform-feedback-acknowledgement-email' },
						extra: { feedbackId: input.feedbackId },
					})
				}).pipe(
					Effect.catchCause(() =>
						Effect.gen(function* () {
							// ignore Sentry bootstrap failures
						}),
					),
				)
			}),
		),
	)
})

export const handlePlatformFeedbackDispatchQueue = Effect.fn(
	'platform-feedback.dispatch-queue.handlePlatformFeedbackDispatchQueue',
)(function* (batch: MessageBatch<unknown>, env: Env, _ctx: ExecutionContext) {
	for (const queueMessage of batch.messages) {
		const parsed = parsePlatformFeedbackDispatchQueueMessage(queueMessage.body)
		if (!parsed) {
			queueMessage.ack()
			continue
		}
		// Start the receipt in parallel with admin fan-out so a slow email
		// provider cannot delay package subscription dispatch.
		const acknowledgement =
			yield* sendPlatformFeedbackAcknowledgementBestEffort({
				env,
				feedbackId: parsed.feedbackId,
			}).pipe(Effect.forkChild)
		yield* Effect.gen(function* () {
			yield* dispatchPlatformFeedbackSubmittedSubscriptionEvent({
				env,
				feedbackId: parsed.feedbackId,
			})
			queueMessage.ack()
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const failure = Cause.squash(cause)
					const error =
						failure instanceof OutboundCallError
							? outboundCause(failure)
							: failure
					if (error instanceof PlatformFeedbackDispatchCancelledError) {
						queueMessage.ack()
						return
					}
					console.error('platform-feedback-dispatch-queue-processing-failed', {
						queueMessageId: queueMessage.id,
						feedbackId: parsed.feedbackId,
						error,
					})
					queueMessage.retry({
						delaySeconds: platformFeedbackDispatchRetryDelaySeconds,
					})
				}),
			),
			Effect.ensuring(Fiber.await(acknowledgement).pipe(Effect.asVoid)),
		)
	}
})
