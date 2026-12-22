import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { backgroundExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import { deliverChatNotice } from '#worker/chat/notification-delivery.ts'
import {
	parseChatNoticeQueueMessage,
	type ChatNoticeQueueMessage,
} from '#worker/chat/notifications.ts'
import { deliverPackageEvent } from '#worker/package-invocations/service.ts'
import {
	continueDeferredPackageInvocation,
	deferPackageInvocationQueueMessage,
	readPackageInvocationContinuation,
} from '#worker/package-invocations/queue-deferral.ts'
import {
	packageEventsDispatchDeadLetterQueueName,
	packageEventsDispatchQueueName,
} from './dispatch-queue-names.ts'
import { processInboundDeliveryEffects } from '#worker/email/inbound-effects.ts'
import {
	isInboundDeliveryEffectsQueueBody,
	parseInboundDeliveryEffectsQueueMessage,
} from '#worker/email/inbound-effects-queue.ts'
import {
	deliverMarketingConsentOutboxRow,
	isMarketingConsentOutboxQueueBody,
	parseMarketingConsentOutboxQueueMessage,
} from '#worker/newsletter/consent-outbox.ts'
import {
	deliverSessionCategoryMerged,
	isSessionCategoryMergedQueueBody,
	parseSessionCategoryMergedQueueMessage,
} from '#worker/session-analytics/category-merged-delivery.ts'
import {
	claimPackageEventSlot,
	releasePackageEventSlot,
} from '#worker/run-records/service.ts'
import { ownerCapDeferralDelaySeconds } from '#worker/owner-cap-deferral.ts'
import {
	parsePackageEventsDispatchQueueMessage,
	type PackageEventsDispatchQueueMessage,
} from './dispatch-queue-producer.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const packageEventsDispatchRetryDelaySeconds = 30
/** Matches this consumer's `max_retries` in wrangler.jsonc. */
export const packageEventsDispatchMaxRetries = 3
/** Leave room for metadata under the Queue's 256 KB sendBatch limit. */
const packageEventsRequeueBatchBodyBytes = 240 * 1024

/**
 * How many of one owner's package events are delivered at once. The consumer
 * runs 16 at a time for everyone, so without this one owner's burst holds
 * every slot. Matches `webhookAckOwnerStartedLimit`.
 */
export const packageEventsOwnerInFlightLimit = 4
const packageEventsQueueInvocationTimeoutMs = 15 * 60_000
/** Reserve time for the slot claim and for delivery work outside the sandbox. */
const packageEventDeliveryStartWindowMs =
	outboundTimeoutMs.durableObject + backgroundExecutorTimeoutMs + 60_000

export async function handlePackageEventsDispatchQueue(
	batch: MessageBatch<unknown>,
	env: Env,
	ctx: ExecutionContext,
) {
	const deadlineMs = Date.now() + packageEventsQueueInvocationTimeoutMs
	const inboundEffects: Array<Message<unknown>> = []
	const consentOutbox: Array<Message<unknown>> = []
	const categoryMerges: Array<Message<unknown>> = []
	const packageEvents: Array<Message<unknown>> = []
	for (const queueMessage of batch.messages) {
		if (isInboundDeliveryEffectsQueueBody(queueMessage.body)) {
			inboundEffects.push(queueMessage)
		} else if (isMarketingConsentOutboxQueueBody(queueMessage.body)) {
			consentOutbox.push(queueMessage)
		} else if (isSessionCategoryMergedQueueBody(queueMessage.body)) {
			categoryMerges.push(queueMessage)
		} else {
			packageEvents.push(queueMessage)
		}
	}
	// Inbound deliveries are independent (each has its own effect lease and
	// per-subscriber idempotency keys), so run them concurrently instead of
	// letting one slow handler delay the rest of the batch.
	await Promise.all([
		Promise.all(
			inboundEffects.map(
				async (queueMessage) =>
					await handleInboundDeliveryEffectsQueueMessage(
						queueMessage,
						env,
						ctx,
					),
			),
		),
		handleMarketingConsentOutboxQueueMessages(consentOutbox, env, ctx),
		handleSessionCategoryMergedQueueMessages(categoryMerges, env, ctx),
		handlePackageEventsQueueMessages(packageEvents, env, ctx, deadlineMs),
	])
}

// One at a time and in order: two changes for one recipient must reach the
// subscriber in the order they happened.
async function handleMarketingConsentOutboxQueueMessages(
	messages: Array<Message<unknown>>,
	env: Env,
	ctx: ExecutionContext,
) {
	for (const queueMessage of messages) {
		const message = parseMarketingConsentOutboxQueueMessage(queueMessage.body)
		if (!message) {
			console.error('marketing-consent-outbox-message-invalid', {
				queueMessageId: queueMessage.id,
			})
			queueMessage.ack()
			continue
		}
		try {
			await deliverMarketingConsentOutboxRow({
				env,
				outboxId: message.outboxId,
				waitUntil: (promise) => ctx.waitUntil(promise),
			})
			queueMessage.ack()
		} catch (error) {
			console.error('marketing-consent-outbox-queue-processing-failed', {
				queueMessageId: queueMessage.id,
				outboxId: message.outboxId,
				error,
			})
			queueMessage.retry({
				delaySeconds: packageEventsDispatchRetryDelaySeconds,
			})
		}
	}
}

/**
 * A failed delivery is retried after `packageEventsDispatchRetryDelaySeconds`
 * until this consumer's `max_retries`, then the Queue dead-letters it.
 */
async function handleSessionCategoryMergedQueueMessages(
	messages: Array<Message<unknown>>,
	env: Env,
	ctx: ExecutionContext,
) {
	for (const queueMessage of messages) {
		const message = parseSessionCategoryMergedQueueMessage(queueMessage.body)
		if (!message) {
			console.error('session-category-merged-message-invalid', {
				queueMessageId: queueMessage.id,
			})
			queueMessage.ack()
			continue
		}
		try {
			await deliverSessionCategoryMerged({
				env,
				event: message.event,
				deferInProgressInvocations: true,
				waitUntil: (promise) => ctx.waitUntil(promise),
			})
			queueMessage.ack()
		} catch (error) {
			if (deferPackageInvocationQueueMessage(queueMessage, error)) continue
			console.error('session-category-merged-queue-processing-failed', {
				queueMessageId: queueMessage.id,
				categoryId: message.event.from.id,
				error,
			})
			queueMessage.retry({
				delaySeconds: packageEventsDispatchRetryDelaySeconds,
			})
		}
	}
}

async function handleInboundDeliveryEffectsQueueMessage(
	queueMessage: Message<unknown>,
	env: Env,
	ctx: ExecutionContext,
) {
	const message = parseInboundDeliveryEffectsQueueMessage(queueMessage.body)
	if (!message) {
		console.error('inbound-delivery-effects-message-invalid', {
			queueMessageId: queueMessage.id,
		})
		queueMessage.ack()
		return
	}
	try {
		// Subscription handler failures are recorded on the delivery's effect
		// ledger (retry or dead-letter) inside processInboundDeliveryEffects;
		// only failures before that bookkeeping throw here.
		await processInboundDeliveryEffects({
			env,
			userId: message.userId,
			deliveryId: message.deliveryId,
			expectedFinalizationToken: message.expectedFinalizationToken,
			durationMs: message.durationMs,
			waitUntil: (promise) => ctx.waitUntil(promise),
		})
		queueMessage.ack()
	} catch (error) {
		console.error('inbound-delivery-effects-queue-processing-failed', {
			queueMessageId: queueMessage.id,
			userId: message.userId,
			deliveryId: message.deliveryId,
			error,
		})
		queueMessage.retry({
			delaySeconds: packageEventsDispatchRetryDelaySeconds,
		})
	}
}

type DeferredPackageEvent = {
	original: Message<unknown>
	body: unknown
}

type DispatchMessage =
	| PackageEventsDispatchQueueMessage
	| ChatNoticeQueueMessage

function parseDispatchMessage(body: unknown): DispatchMessage | null {
	return body &&
		typeof body === 'object' &&
		'kind' in body &&
		body.kind === 'chat-notice'
		? parseChatNoticeQueueMessage(body)
		: parsePackageEventsDispatchQueueMessage(body)
}

async function handlePackageEventsQueueMessages(
	messages: Array<Message<unknown>>,
	env: Env,
	ctx: ExecutionContext,
	deadlineMs: number,
) {
	if (messages.length === 0) return
	const baseUrl = getAppBaseUrl({ env })
	const deferred: Array<DeferredPackageEvent> = []
	for (const queueMessage of messages) {
		const continuation = readPackageInvocationContinuation(queueMessage.body)
		const message = parseDispatchMessage(
			continuation ? continuation.body : queueMessage.body,
		)
		if (!message) {
			console.error('package-events-dispatch-message-invalid', {
				queueMessageId: queueMessage.id,
			})
			queueMessage.ack()
			continue
		}
		const priorAttempts = failedAttempts(queueMessage, message)
		if (priorAttempts > packageEventsDispatchMaxRetries) {
			// Out of retries, counting those before it was put back. Only the
			// Queue can dead-letter, so retry without delivering until it does.
			queueMessage.retry()
			continue
		}
		if (deadlineMs - Date.now() < packageEventDeliveryStartWindowMs) {
			const body = {
				...message,
				...(priorAttempts > 0 ? { priorAttempts } : {}),
			}
			deferred.push({
				original: queueMessage,
				body: continuation ? { ...continuation, body } : body,
			})
			continue
		}
		const { claimed } = await claimPackageEventSlot({
			env,
			userId: message.userId,
			id: queueMessage.id,
			limit: packageEventsOwnerInFlightLimit,
			expiresAt: new Date(
				Date.now() + packageEventsQueueInvocationTimeoutMs,
			).toISOString(),
		})
		if (!claimed) {
			await deferPackageEvent(queueMessage, message, env)
			continue
		}
		const sourcePackageId =
			'source' in message ? message.source.packageId : message.packageId
		try {
			const delivery = {
				env,
				deferInProgressInvocations: true,
				subscriptionOnly: continuation !== null,
				waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
			}
			const result = await (
				'kind' in message
					? deliverChatNotice({ ...delivery, message })
					: deliverPackageEvent({ ...delivery, baseUrl, message })
			).catch(async (error: unknown) => {
				if (
					await continueDeferredPackageInvocation({
						error,
						message: queueMessage,
						continuation,
						queue: env.PACKAGE_EVENTS_DISPATCH_QUEUE,
						db: env.APP_DB,
						sourceQueue: packageEventsDispatchQueueName,
						deadLetterQueue: packageEventsDispatchDeadLetterQueueName,
						body: {
							...message,
							...(priorAttempts > 0 ? { priorAttempts } : {}),
						},
					})
				)
					return null
				throw error
			})
			if (!result) continue
			// Terminal handler failures are final for this delivery: the
			// idempotency ledger would replay the stored failure on retry, so
			// redelivery cannot help. They stay visible in each subscriber's
			// run records.
			if (result.failed > 0) {
				console.error('package-events-dispatch-subscribers-failed', {
					queueMessageId: queueMessage.id,
					topic: message.topic,
					sourcePackageId,
					failed: result.failed,
					delivered: result.delivered,
				})
			}
			queueMessage.ack()
		} catch (error) {
			console.error('package-events-dispatch-queue-processing-failed', {
				queueMessageId: queueMessage.id,
				topic: message.topic,
				sourcePackageId,
				error,
			})
			queueMessage.retry({
				delaySeconds: packageEventsDispatchRetryDelaySeconds,
			})
		} finally {
			await releasePackageEventSlot({
				env,
				userId: message.userId,
				id: queueMessage.id,
			})
		}
	}
	await requeueDeferredPackageEvents(deferred, env)
}

async function requeueDeferredPackageEvents(
	deferred: Array<DeferredPackageEvent>,
	env: Env,
) {
	if (deferred.length === 0) return
	const encoder = new TextEncoder()
	let batch: Array<DeferredPackageEvent> = []
	let batchBytes = 0
	for (const event of deferred) {
		const bytes = encoder.encode(JSON.stringify(event.body)).byteLength
		if (
			batch.length > 0 &&
			batchBytes + bytes > packageEventsRequeueBatchBodyBytes
		) {
			await sendDeferredPackageEvents(batch, env)
			batch = []
			batchBytes = 0
		}
		batch.push(event)
		batchBytes += bytes
	}
	await sendDeferredPackageEvents(batch, env)
}

async function sendDeferredPackageEvents(
	batch: Array<DeferredPackageEvent>,
	env: Env,
) {
	try {
		await withDeadline(
			{
				label: 'package_events_dispatch_queue.sendBatch',
				timeoutMs: outboundTimeoutMs.queue,
			},
			() =>
				env.PACKAGE_EVENTS_DISPATCH_QUEUE.sendBatch(
					batch.map(({ body }) => ({ body, contentType: 'json' })),
					{ delaySeconds: packageEventsDispatchRetryDelaySeconds },
				),
		)
	} catch (error) {
		console.error('package-events-dispatch-deadline-requeue-failed', {
			queueMessageIds: batch.map(({ original }) => original.id),
			error,
		})
		for (const { original } of batch) {
			original.retry({ delaySeconds: packageEventsDispatchRetryDelaySeconds })
		}
		return
	}
	for (const { original } of batch) original.ack()
}

/**
 * Put an event back because its owner is at the cap. It is re-sent, because
 * retry() counts toward max_retries and a long wait behind the owner's own
 * backlog would dead-letter a healthy event. The re-sent message starts the
 * Queue's attempt count over, so it carries the failures so far.
 */
async function deferPackageEvent(
	queueMessage: Message<unknown>,
	message: DispatchMessage,
	env: Env,
) {
	const deferrals = message.deferrals ?? 0
	const priorAttempts = failedAttempts(queueMessage, message)
	const continuation = readPackageInvocationContinuation(queueMessage.body)
	const body = {
		...message,
		deferrals: deferrals + 1,
		...(priorAttempts > 0 ? { priorAttempts } : {}),
	} satisfies DispatchMessage
	try {
		await withDeadline(
			{
				label: 'package_events_dispatch_queue.send',
				timeoutMs: outboundTimeoutMs.queue,
			},
			() =>
				env.PACKAGE_EVENTS_DISPATCH_QUEUE.send(
					continuation ? { ...continuation, body } : body,
					{ delaySeconds: ownerCapDeferralDelaySeconds(deferrals) },
				),
		)
		queueMessage.ack()
	} catch (error) {
		console.error('package-events-dispatch-deferral-send-failed', {
			queueMessageId: queueMessage.id,
			topic: message.topic,
			error,
		})
		queueMessage.retry({
			delaySeconds: packageEventsDispatchRetryDelaySeconds,
		})
	}
}

/** Deliveries of this event that failed, across every time it was put back. */
function failedAttempts(
	queueMessage: Message<unknown>,
	message: DispatchMessage,
) {
	return (message.priorAttempts ?? 0) + queueMessage.attempts - 1
}
