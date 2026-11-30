import {
	credentialPlacementRefusedCode,
	readCredentialPlacementRefusalFromInvocationBody,
} from '#worker/credentials/placement-refusal.ts'
import { backgroundExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import { describeDeadLetterBody } from '#worker/dead-letter/metadata.ts'
import { parkDeadLetterMessage } from '#worker/dead-letter/store.ts'
import { getRunRecord } from '#worker/run-records/service.ts'
import { reportConsumerError } from '#worker/outbound/consumer-errors.ts'
import {
	type QueueDisposition,
	settleQueueBatch,
} from '#worker/outbound/queue-settlement.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	type AckWebhookDelivery,
	buildWebhookDispatchFailureLogs,
	dispatchWebhookInvocation,
	markAckWebhookDelivery,
	startAckWebhookDeliveryAttempt,
	webhookAckQueuedHoldMs,
	readWebhookInvocationError,
	readWebhookInvocationResult,
	recordWebhookDelivery,
} from './delivery.ts'
import {
	deleteWebhookDispatchPayload,
	hydrateWebhookDispatchQueueMessage,
} from './dispatch-payload-store.ts'
import { ownerCapDeferralDelaySeconds } from '#worker/owner-cap-deferral.ts'
import {
	webhookDispatchDeadLetterQueueName,
	webhookDispatchQueueName,
} from './dispatch-queue-names.ts'
import {
	parseWebhookDispatchQueueMessage,
	type WebhookDispatchQueueMessage,
} from './dispatch-queue-producer.ts'
import {
	buildWebhookCallerIdempotencyHashParams,
	resolveWebhookParamsModeFirstArg,
} from './params.ts'
import { stripUntrustedWebhookSyntheticFields } from './synthetic.ts'

const webhookDispatchRetryDelaySeconds = 30
const webhookDispatchMaxRetryDelaySeconds = 60 * 60
/** Matches `kody-webhook-dispatch` consumer `max_retries` in wrangler.jsonc. */
export const webhookDispatchMaxRetries = 10

function webhookRetryDelaySeconds(attempts: number) {
	return Math.min(
		webhookDispatchRetryDelaySeconds * 2 ** Math.max(attempts - 1, 0),
		webhookDispatchMaxRetryDelaySeconds,
	)
}

function webhookRetryHoldMs(attempts: number) {
	return webhookAckQueuedHoldMs + webhookRetryDelaySeconds(attempts) * 1000
}

function resolveWebhookDispatchInvocation(
	message: WebhookDispatchQueueMessage,
):
	| {
			ok: true
			params: Record<string, unknown>
			idempotencyHashParams?: Record<string, unknown>
	  }
	| { ok: false; code: 'invalid_params' } {
	if (message.inputMode === 'params') {
		const resolved = resolveWebhookParamsModeFirstArg(
			message.params.request.json,
		)
		if (!resolved.ok) return resolved
		return {
			ok: true,
			params: stripUntrustedWebhookSyntheticFields(resolved.params),
		}
	}
	return {
		ok: true,
		params: message.params,
		...(message.callerIdempotency
			? {
					idempotencyHashParams: buildWebhookCallerIdempotencyHashParams({
						json: message.params.request.json,
						bodyText: message.params.request.body,
					}),
				}
			: {}),
	}
}

function ackDeliveryFromMessage(
	message: WebhookDispatchQueueMessage,
): AckWebhookDelivery {
	return {
		endpoint: message.endpoint,
		kodyId: message.packageKodyId,
		deliveryId: message.deliveryId,
		payloadBytes: message.payloadBytes,
		receivedAt: message.receivedAt,
	}
}

export async function processWebhookDispatch(
	message: WebhookDispatchQueueMessage,
	env: Env,
	options?: { attempts?: number },
): Promise<'terminal' | 'retry' | 'dead-letter'> {
	const dispatchStartedAt = new Date().toISOString()
	const attempts = options?.attempts ?? 0
	const resolved = resolveWebhookDispatchInvocation(message)
	if (!resolved.ok) {
		await withDeadline(runLogDeadline('record outcome'), () =>
			recordWebhookDelivery({
				env,
				endpoint: message.endpoint,
				kodyId: message.packageKodyId,
				outcome: 'rejected',
				httpStatus: 400,
				error: resolved.code,
				payloadBytes: message.payloadBytes,
				invocationId: message.deliveryId,
				attempts,
				startedAt: dispatchStartedAt,
				receivedAt: message.receivedAt,
				logs: [
					{
						level: 'error',
						message: `Webhook dispatch rejected before invoke: ${resolved.code}`,
					},
				],
				requirePersistence: true,
			}),
		)
		return 'terminal'
	}
	const response = await withDeadline(
		{
			label: 'webhook dispatch: invoke export',
			timeoutMs: webhookInvokeTimeoutMs,
		},
		(signal) =>
			dispatchWebhookInvocation({
				env,
				endpoint: message.endpoint,
				packageKodyId: message.packageKodyId,
				exportName: message.exportName,
				params: resolved.params,
				idempotencyKey: message.idempotencyKey,
				claimOwner: message.deliveryId,
				...(message.idempotencyParamsHash === 'ignore'
					? { idempotencyParamsHash: 'ignore' as const }
					: {}),
				...(resolved.idempotencyHashParams
					? { idempotencyHashParams: resolved.idempotencyHashParams }
					: {}),
				executorTimeoutMs: backgroundExecutorTimeoutMs,
				signal,
			}),
	)
	const status = response.status
	const invocationError = readWebhookInvocationError(response.body)
	const transient =
		status === 408 || status === 429 || (status >= 500 && status < 600)
	const exhausted = transient && attempts > webhookDispatchMaxRetries
	if (transient && !exhausted) {
		await withDeadline(runLogDeadline('mark retry'), () =>
			markAckWebhookDelivery({
				env,
				delivery: ackDeliveryFromMessage(message),
				state: 'queued',
				holdMs: webhookRetryHoldMs(attempts),
				attempts,
				lastError: invocationError.code ?? `invocation_status_${status}`,
			}),
		)
		return 'retry'
	}

	const ok = status >= 200 && status < 300
	const deadLetter = exhausted || (status >= 400 && status < 500)
	const placementRefused =
		!ok &&
		Boolean(readCredentialPlacementRefusalFromInvocationBody(response.body))
	await withDeadline(runLogDeadline('record outcome'), () =>
		recordWebhookDelivery({
			env,
			endpoint: message.endpoint,
			kodyId: message.packageKodyId,
			outcome: ok ? 'delivered' : 'failed',
			httpStatus: ok ? 202 : 502,
			error: ok
				? null
				: exhausted
					? 'invocation_retry_exhausted'
					: placementRefused
						? credentialPlacementRefusedCode
						: `invocation_status_${status}`,
			payloadBytes: message.payloadBytes,
			invocationId: message.deliveryId,
			attempts,
			result: readWebhookInvocationResult(response.body),
			startedAt: dispatchStartedAt,
			receivedAt: message.receivedAt,
			...(ok
				? {}
				: {
						invocationErrorCode: placementRefused
							? credentialPlacementRefusedCode
							: invocationError.code,
						invocationBody: response.body,
						logs: buildWebhookDispatchFailureLogs({
							httpStatus: status,
							body: response.body,
							exhausted,
							attempts: attempts - 1,
						}),
					}),
			requirePersistence: true,
			request: response.request,
		}),
	).catch((error: unknown) => {
		if (!deadLetter) throw error
		reportConsumerError('webhook-dispatch-terminal-record-failed', {
			endpointId: message.endpoint.id,
			deliveryId: message.deliveryId,
			error,
		})
	})
	return deadLetter ? 'dead-letter' : 'terminal'
}

const runLogDeadline = (label: string) => ({
	label: `webhook dispatch: ${label}`,
	timeoutMs: outboundTimeoutMs.durableObject,
})
const kvDeadline = (label: string) => ({
	label: `webhook dispatch: ${label}`,
	timeoutMs: outboundTimeoutMs.kv,
})
const queueSendTimeoutMs = 30_000
/** The executor has its own timeout; this only catches a call that never settles. */
const webhookInvokeTimeoutMs = backgroundExecutorTimeoutMs + 60_000

type DispatchAttempt = {
	queueMessage: Message<unknown>
	message: WebhookDispatchQueueMessage
	delivery: AckWebhookDelivery
	attempts: number
	attemptStartedAt: string
}

/** A retry names its reason so the last attempt can record it on the row. */
type DispatchDecision =
	| Extract<QueueDisposition, { kind: 'ack' }>
	| { kind: 'dead-letter' }
	| { kind: 'retry'; reason: string }

function retryDispatch(attempts: number): QueueDisposition {
	return { kind: 'retry', delaySeconds: webhookRetryDelaySeconds(attempts) }
}

export async function handleWebhookDispatchQueue(
	batch: MessageBatch<unknown>,
	env: Env,
) {
	await settleQueueBatch({
		consumer: 'webhook-dispatch',
		messages: batch.messages,
		failureRetryDelaySeconds: webhookDispatchRetryDelaySeconds,
		decide: (queueMessage) =>
			decideWebhookDispatch(queueMessage, batch.queue, env),
		onDecideFailure: async (queueMessage, error) => {
			reportConsumerError('webhook-dispatch-decide-failed', {
				queueMessageId: queueMessage.id,
				error,
			})
			// If parking itself failed, leave the message with Cloudflare; at
			// the broker's limit this hands it to the configured DLQ.
			return retryDispatch(queueMessage.attempts)
		},
	})
}

async function decideWebhookDispatch(
	queueMessage: Message<unknown>,
	sourceQueue: string,
	env: Env,
): Promise<QueueDisposition> {
	const message = parseWebhookDispatchQueueMessage(queueMessage.body)
	if (!message) {
		reportConsumerError('webhook-dispatch-message-invalid', {
			queueMessageId: queueMessage.id,
		})
		return { kind: 'ack' }
	}
	const attempt: DispatchAttempt = {
		queueMessage,
		message,
		delivery: ackDeliveryFromMessage(message),
		attemptStartedAt: new Date().toISOString(),
		attempts: (message.priorAttempts ?? 0) + queueMessage.attempts,
	}
	if (attempt.attempts > webhookDispatchMaxRetries + 1) {
		return parkWebhookDispatch(attempt, sourceQueue, env)
	}
	let decision: DispatchDecision
	try {
		decision = await runAttempt(attempt, env)
	} catch (error) {
		decision = await processingFailure(attempt, env, error)
	}
	if (decision.kind === 'ack') return decision
	if (decision.kind === 'retry') {
		// Cloudflare counts the first delivery as attempt 1, not a retry.
		if (attempt.attempts <= webhookDispatchMaxRetries) {
			return retryDispatch(attempt.attempts)
		}
		await recordExhausted(attempt, env, decision.reason)
	}
	return parkWebhookDispatch(attempt, sourceQueue, env)
}

async function parkWebhookDispatch(
	{ queueMessage, attempts }: DispatchAttempt,
	sourceQueue: string,
	env: Env,
): Promise<QueueDisposition> {
	const { bodyJson, metadata } = describeDeadLetterBody(queueMessage.body)
	await withDeadline(
		{
			label: 'webhook dispatch: park dead letter',
			timeoutMs: outboundTimeoutMs.d1,
		},
		() =>
			parkDeadLetterMessage(env.APP_DB, {
				deadLetterQueue: webhookDispatchDeadLetterQueueName,
				messageId: queueMessage.id,
				sourceQueue,
				bodyJson,
				metadata,
				attempts,
				enqueuedAtMs: queueMessage.timestamp.getTime(),
				parkedAtMs: Date.now(),
			}),
	)
	return { kind: 'ack' }
}

async function runAttempt(
	attempt: DispatchAttempt,
	env: Env,
): Promise<DispatchDecision> {
	const started = await withDeadline(runLogDeadline('start attempt'), () =>
		startAckWebhookDeliveryAttempt({
			env,
			delivery: attempt.delivery,
			attempts: attempt.attempts,
		}),
	)
	if (!started) return deferForOwnerCap(attempt, env)
	return dispatchAttempt(attempt, env)
}

async function deferForOwnerCap(
	{ queueMessage, message, delivery, attempts }: DispatchAttempt,
	env: Env,
): Promise<DispatchDecision> {
	// Re-send instead of retry(): a retry counts toward max_retries, so a
	// long wait behind the owner's own backlog would dead-letter it.
	const deferrals = message.deferrals ?? 0
	try {
		await withDeadline(
			{
				label: 'webhook dispatch: re-send deferred message',
				timeoutMs: queueSendTimeoutMs,
			},
			() =>
				env.WEBHOOK_DISPATCH_QUEUE.send(
					{
						...message,
						deferrals: deferrals + 1,
						priorAttempts: attempts - 1,
					} satisfies WebhookDispatchQueueMessage,
					{ delaySeconds: ownerCapDeferralDelaySeconds(deferrals) },
				),
		)
	} catch (error) {
		reportConsumerError('webhook-dispatch-deferral-send-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error,
		})
		return { kind: 'retry', reason: 'deferral_send_failed' }
	}
	// The re-sent copy now carries the delivery. Settling the original any
	// other way than ack would leave two live copies of it.
	try {
		await withDeadline(runLogDeadline('mark deferred'), () =>
			markAckWebhookDelivery({
				env,
				delivery,
				state: 'queued',
				holdMs: webhookAckQueuedHoldMs,
				attempts: attempts - 1,
			}),
		)
	} catch (error) {
		reportConsumerError('webhook-dispatch-deferral-mark-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error,
		})
	}
	return { kind: 'ack' }
}

async function dispatchAttempt(
	attempt: DispatchAttempt,
	env: Env,
): Promise<DispatchDecision> {
	const { queueMessage, message, attempts } = attempt
	const hydrated = await withDeadline(kvDeadline('load payload'), () =>
		hydrateWebhookDispatchQueueMessage({
			message,
			kv: env.BUNDLE_ARTIFACTS_KV,
		}),
	)
	if (!hydrated) return payloadMissing(attempt, env)
	const outcome = await processWebhookDispatch(hydrated, env, { attempts })
	if (outcome === 'retry') return { kind: 'retry', reason: 'invocation_retry' }
	if (outcome === 'dead-letter') return { kind: 'dead-letter' }
	const payloadKvKey = message.payloadKvKey
	if (!payloadKvKey) return { kind: 'ack' }
	return {
		kind: 'ack',
		afterAck: () =>
			withDeadline(kvDeadline('delete payload'), () =>
				deleteWebhookDispatchPayload({
					kv: env.BUNDLE_ARTIFACTS_KV,
					key: payloadKvKey,
				}),
			).catch((error: unknown) => {
				reportConsumerError('webhook-dispatch-payload-delete-failed', {
					queueMessageId: queueMessage.id,
					endpointId: message.endpoint.id,
					error,
				})
			}),
	}
}

async function payloadMissing(
	{ queueMessage, message, attempts }: DispatchAttempt,
	env: Env,
): Promise<DispatchDecision> {
	// A redelivery after success finds its spill already deleted; the
	// finished row is the answer, not a missing payload.
	let existing: Awaited<ReturnType<typeof getRunRecord>>
	try {
		existing = await withDeadline(runLogDeadline('read run record'), () =>
			getRunRecord({
				env,
				userId: message.endpoint.userId,
				runId: message.deliveryId,
			}),
		)
	} catch (error) {
		// Without the row we cannot tell a finished delivery from a lost
		// payload; recording a failure here would overwrite a delivered row.
		reportConsumerError('webhook-dispatch-run-record-read-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error,
		})
		return { kind: 'retry', reason: 'run_record_read_failed' }
	}
	if (existing && existing.run.status !== 'running') return { kind: 'ack' }
	reportConsumerError('webhook-dispatch-payload-missing', {
		queueMessageId: queueMessage.id,
		endpointId: message.endpoint.id,
		deliveryId: message.deliveryId,
	})
	const missingStartedAt = new Date().toISOString()
	try {
		await withDeadline(runLogDeadline('record missing payload'), () =>
			recordWebhookDelivery({
				env,
				endpoint: message.endpoint,
				kodyId: message.packageKodyId,
				outcome: 'failed',
				httpStatus: 502,
				error: 'ack_queue_payload_missing',
				payloadBytes: message.payloadBytes,
				invocationId: message.deliveryId,
				attempts,
				startedAt: missingStartedAt,
				receivedAt: message.receivedAt,
				logs: [
					{
						level: 'error',
						message:
							'Ack-queue spilled webhook body was missing from ephemeral storage.',
					},
				],
				requirePersistence: true,
			}),
		)
	} catch (error) {
		reportConsumerError('webhook-dispatch-payload-missing-record-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error,
		})
		return { kind: 'retry', reason: 'payload_missing_record_failed' }
	}
	return { kind: 'ack' }
}

async function processingFailure(
	{ queueMessage, message, delivery, attempts }: DispatchAttempt,
	env: Env,
	error: unknown,
): Promise<DispatchDecision> {
	reportConsumerError('webhook-dispatch-queue-processing-failed', {
		queueMessageId: queueMessage.id,
		endpointId: message.endpoint.id,
		error,
	})
	const reason = `dispatch_processing_failed: ${
		error instanceof Error ? error.message : String(error)
	}`.slice(0, 500)
	// The last attempt records a terminal row instead (recordExhausted).
	if (attempts > webhookDispatchMaxRetries) return { kind: 'retry', reason }
	try {
		await withDeadline(runLogDeadline('mark retry'), () =>
			markAckWebhookDelivery({
				env,
				delivery,
				state: 'queued',
				holdMs: webhookRetryHoldMs(attempts),
				attempts,
				lastError: reason,
			}),
		)
	} catch (markError) {
		reportConsumerError('webhook-dispatch-mark-retry-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error: markError,
		})
	}
	return { kind: 'retry', reason }
}

async function recordExhausted(
	{ queueMessage, message, attempts, attemptStartedAt }: DispatchAttempt,
	env: Env,
	reason: string,
) {
	try {
		await withDeadline(runLogDeadline('record exhausted'), () =>
			recordWebhookDelivery({
				env,
				endpoint: message.endpoint,
				kodyId: message.packageKodyId,
				outcome: 'failed',
				httpStatus: 502,
				error: 'invocation_retry_exhausted',
				payloadBytes: message.payloadBytes,
				invocationId: message.deliveryId,
				attempts,
				startedAt: attemptStartedAt,
				receivedAt: message.receivedAt,
				invocationErrorCode: reason.split(':')[0] ?? reason,
				logs: [{ level: 'error', message: reason }],
				requirePersistence: true,
			}),
		)
	} catch (error) {
		reportConsumerError('webhook-dispatch-exhausted-record-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error,
		})
	}
}

export { webhookDispatchQueueName }
