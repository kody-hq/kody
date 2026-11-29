// effect-edge: Cloudflare Email delivery queue consumer
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	deliverabilityEffectsClaimMs,
	DeliverabilityEffectsClaimHeldError,
} from './deliverability-side-effects.ts'
import { processCloudflareEmailDeliveryEvent } from './delivery-events.ts'
import { applyOutboundEmailAbusePause } from './outbound-abuse.ts'
import { applyOutboundConsecutiveFailureTracking } from './outbound-consecutive-failures.ts'
import { dispatchEmailDeliverySubscriptionEvents } from './package-subscriptions.ts'
import type { EmailReportingEnv } from './reporting-events.ts'
import { notifyAdminsOfVerificationDeliveryFailure } from './verification-delivery-notify.ts'
import { transactionalEmailVerificationKind } from './verification-delivery.ts'

export { emailDeliveryQueueName } from './delivery-queue-names.ts'

const unmatchedRetryDelaySeconds = 30
// Matches `max_retries` on the kody-email-delivery consumer (wrangler.jsonc).
export const emailDeliveryMaxRetries = 3
// The consumer allows 3 retries; together they must outlast a crashed
// delivery's ledger claim, or the event lands in the DLQ unapplied.
const claimHeldRetryDelaySeconds = Math.ceil(
	deliverabilityEffectsClaimMs / 2000,
)

export function handleEmailDeliveryQueue(
	batch: MessageBatch<unknown>,
	env: Env,
	ctx: ExecutionContext,
) {
	return runEdge(
		Effect.gen(function* () {
			const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise)
			for (const queueMessage of batch.messages) {
				yield* Effect.gen(function* () {
					const result = yield* processCloudflareEmailDeliveryEvent({
						env,
						reportingEnv: env as Env & EmailReportingEnv,
						body: queueMessage.body,
					})
					switch (result.outcome) {
						case 'invalid':
							queueMessage.ack()
							break
						case 'stale_system':
						case 'recorded_system':
							queueMessage.ack()
							break
						case 'stale_transactional':
							// Older than the status already on the user row — ack so
							// the queue does not retry as unmatched.
							queueMessage.ack()
							break
						case 'recorded_transactional': {
							const status = result.event.status
							const isTerminalFailure =
								!result.event.alreadyTerminal &&
								(status === 'bounced' ||
									status === 'failed' ||
									status === 'rejected' ||
									status === 'complained')
							if (isTerminalFailure) {
								if (result.event.kind === transactionalEmailVerificationKind) {
									console.warn('email-verification-delivery-failed', {
										status,
										class: result.event.class,
									})
									yield* legacy(
										'notifyAdminsOfVerificationDeliveryFailure',
										() =>
											notifyAdminsOfVerificationDeliveryFailure({
												env,
												event: result.event,
												waitUntil,
											}),
									)
								} else {
									console.warn('email-destination-verification-delivery', {
										status,
										class: result.event.class,
										kind: result.event.kind,
									})
								}
							}
							queueMessage.ack()
							break
						}
						case 'unmatched':
							// Retries cover the send-vs-index race. A status report still
							// unmatched on its last attempt is for mail this deployment never
							// indexed; parking it in the DLQ cannot help (KODY-CK).
							if (queueMessage.attempts > emailDeliveryMaxRetries) {
								console.warn('email-delivery-event-unmatched-dropped', {
									queueMessageId: queueMessage.id,
									attempts: queueMessage.attempts,
									providerMessageId:
										result.providerEvent?.payload.messageId ?? null,
								})
								queueMessage.ack()
								break
							}
							console.warn('email-delivery-event-unmatched', {
								queueMessageId: queueMessage.id,
								providerMessageId:
									result.providerEvent?.payload.messageId ?? null,
							})
							queueMessage.retry({ delaySeconds: unmatchedRetryDelaySeconds })
							break
						case 'stale':
							// Out-of-order events still count toward the abuse
							// thresholds when they persisted: the bounce/complaint
							// happened even when a newer status already superseded
							// it. Conflicting duplicates that were not inserted only
							// pause when persisted events back them.
							yield* legacy('applyOutboundEmailAbusePause', () =>
								applyOutboundEmailAbusePause({
									env,
									userId: result.message.userId,
									deliveryStatus: result.providerEvent.payload.delivery.status,
									eventRecorded: false,
									waitUntil,
								}),
							)
							queueMessage.ack()
							break
						case 'duplicate':
						case 'recorded': {
							// Abuse evaluation runs before subscription dispatch (and
							// also for replayed duplicates) so a crash or dispatch
							// failure can never skip the pause; the pause write itself
							// is idempotent.
							yield* legacy('applyOutboundEmailAbusePause', () =>
								applyOutboundEmailAbusePause({
									env,
									userId: result.message.userId,
									deliveryStatus: result.providerEvent.payload.delivery.status,
									eventRecorded: result.outcome === 'recorded',
									waitUntil,
								}),
							)
							// Consecutive-failure counting uses a durable per-provider-
							// event ledger separate from provider-event insert
							// idempotency. Run on recorded and duplicate so a retry
							// after a mid-flight crash still applies a pending count
							// exactly once.
							yield* legacy('applyOutboundConsecutiveFailureTracking', () =>
								applyOutboundConsecutiveFailureTracking({
									db: env.APP_DB,
									ownerId: result.message.userId,
									deliveryStatus: result.providerEvent.payload.delivery.status,
									providerEventId: result.providerEvent.payload.eventId,
									eventTimestamp: result.providerEvent.metadata.eventTimestamp,
									messageDeliveryStatusAt: result.message.deliveryStatusAt,
								}),
							)
							yield* legacy('dispatchEmailDeliverySubscriptionEvents', () =>
								dispatchEmailDeliverySubscriptionEvents({
									env,
									message: result.message,
									providerEvent: result.providerEvent,
									waitUntil,
								}),
							)
							queueMessage.ack()
							break
						}
						default: {
							const exhaustive: never = result
							return yield* Effect.fail(
								new Error(
									`Unsupported email delivery queue outcome: ${JSON.stringify(exhaustive)}`,
								),
							)
						}
					}
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							console.error('email-delivery-event-processing-failed', error)
							queueMessage.retry({
								delaySeconds:
									error instanceof DeliverabilityEffectsClaimHeldError
										? claimHeldRetryDelaySeconds
										: unmatchedRetryDelaySeconds,
							})
						}),
					),
				)
			}
		}),
	)
}
