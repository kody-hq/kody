import {
	credentialPlacementRefusedCode,
	readCredentialPlacementRefusalFromInvocationBody,
} from '#worker/credentials/placement-refusal.ts'
import { backgroundExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import {
	isRetryablePackageInvocationInfrastructureCode,
	readPreExecutionPackageInvocationInfrastructureCode,
} from '#worker/package-invocations/infrastructure-codes.ts'
import {
	type InvocationReclaimDeferred,
	readInvocationReclaimDeferral,
} from '#worker/package-invocations/queue-deferral.ts'
import { describeDeadLetterBody } from '#worker/dead-letter/metadata.ts'
import { parkDeadLetterMessage } from '#worker/dead-letter/store.ts'
import { getRunRecord } from '#worker/run-records/service.ts'
import { reportConsumerError } from '#worker/outbound/consumer-errors.ts'
import {
	type QueueDisposition,
	settleQueueBatch,
} from '#worker/outbound/queue-settlement.ts'
import {
	isDeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	type AckWebhookDelivery,
	buildWebhookDispatchFailureLogs,
	dispatchWebhookInvocation,
	markAckWebhookDelivery,
	startAckWebhookDeliveryAttempt,
	updateAckWebhookDeliveryExecutionContext,
	webhookAckQueuedHoldMs,
	readWebhookInvocationError,
	readWebhookInvocationResult,
	recordWebhookDelivery,
	withCurrentEndpointOwner,
} from './delivery.ts'
import {
	deleteWebhookDispatchPayload,
	hydrateWebhookDispatchQueueMessage,
	clearWebhookDispatchParkPending,
	markWebhookDispatchParkPending,
	readWebhookDispatchParkPending,
	retainParkedWebhookDispatchPayload,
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
const webhookInvocationDeferred = 'invocation_reclaim_deferred'
/** Matches `kody-webhook-dispatch` consumer `max_retries` in wrangler.jsonc. */
export const webhookDispatchMaxRetries = 10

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

function asInvocationResponseBody(body: unknown): Record<string, unknown> {
	if (body && typeof body === 'object' && !Array.isArray(body)) {
		return body as Record<string, unknown>
	}
	return {}
}

export async function processWebhookDispatch(
	message: WebhookDispatchQueueMessage,
	env: Env,
	options?: { attempts?: number },
): Promise<'terminal' | 'retry' | 'park' | InvocationReclaimDeferred> {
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
	let response: Awaited<ReturnType<typeof dispatchWebhookInvocation>>
	try {
		response = await invokeWithDeadline(message, resolved, env, attempts)
	} catch (error) {
		// A shorter inner deadline (a ledger write, say) keeps its normal retry.
		const invokeDeadline =
			isDeadlineExceededError(error) &&
			error.label === webhookInvokeDeadlineLabel
		if (!invokeDeadline) throw error
		return await parkInvokeDeadline({
			message,
			env,
			error,
			attempts,
			startedAt: dispatchStartedAt,
		})
	}
	const invocationResponse = {
		status: response.status,
		body: asInvocationResponseBody(response.body),
	}
	const deferral = readInvocationReclaimDeferral(invocationResponse)
	if (deferral) {
		await withDeadline(runLogDeadline('mark deferred invocation'), () =>
			markAckWebhookDelivery({
				env,
				delivery: ackDeliveryFromMessage(message),
				state: 'queued',
				holdMs: webhookAckQueuedHoldMs + deferral.delaySeconds * 1000,
				attempts,
				lastError: webhookInvocationDeferred,
			}),
		)
		return deferral
	}
	const retryableCode =
		readPreExecutionPackageInvocationInfrastructureCode(invocationResponse)
	if (retryableCode) {
		if (attempts >= webhookDispatchMaxRetries) {
			const invocationError = readWebhookInvocationError(response.body)
			// Exhausted ack deliveries must land as a visible Activity failure
			// (not only a consumer log). requirePersistence throws into the
			// queue handler retry path when the write does not stick.
			await withDeadline(runLogDeadline('record outcome'), () =>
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
					startedAt: dispatchStartedAt,
					receivedAt: message.receivedAt,
					invocationErrorCode: invocationError.code ?? retryableCode,
					invocationBody: response.body,
					logs: buildWebhookDispatchFailureLogs({
						httpStatus: response.status,
						body: response.body,
						exhausted: true,
						attempts,
					}),
					requirePersistence: true,
					request: response.request,
					executionContext: response.executionContext,
				}),
			)
			return 'park'
		}
		await withDeadline(runLogDeadline('mark retry'), () =>
			markAckWebhookDelivery({
				env,
				delivery: ackDeliveryFromMessage(message),
				state: 'queued',
				holdMs: webhookAckQueuedHoldMs,
				attempts,
				lastError:
					readWebhookInvocationError(response.body).code ?? retryableCode,
			}),
		)
		return 'retry'
	}

	const ok = response.status >= 200 && response.status < 300
	const invocationError = readWebhookInvocationError(response.body)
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
				: placementRefused
					? credentialPlacementRefusedCode
					: `invocation_status_${response.status}`,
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
							httpStatus: response.status,
							body: response.body,
						}),
					}),
			requirePersistence: true,
			request: response.request,
			executionContext: response.executionContext,
		}),
	)
	return !ok &&
		isRetryablePackageInvocationInfrastructureCode(invocationError.code)
		? 'park'
		: 'terminal'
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
/** Room for the aborted invoke to cancel its run and finish its ledger row. */
const webhookInvokeDeadlineLabel = 'webhook dispatch: invoke export'
const webhookInvokeDrainMs = outboundTimeoutMs.durableObject
const webhookInvokeDeadlineErrorCode = 'invocation_deadline_exceeded'

function invokeWithDeadline(
	message: WebhookDispatchQueueMessage,
	resolved: {
		params: Record<string, unknown>
		idempotencyHashParams?: Record<string, unknown> | null
	},
	env: Env,
	attempts: number,
) {
	const delivery = ackDeliveryFromMessage(message)
	return withDeadline(
		{
			label: webhookInvokeDeadlineLabel,
			timeoutMs: webhookInvokeTimeoutMs,
			drainMs: webhookInvokeDrainMs,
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
				onExecutionContextUpdate: async (executionContext) => {
					await updateAckWebhookDeliveryExecutionContext({
						env,
						delivery,
						attempts,
						executionContext,
					})
				},
				signal,
			}),
	)
}

/**
 * The export's own limit ends a slow export first, so an invoke that outlives
 * it is a platform fault: report it, record it, and park it. Retrying would
 * run the export again, so it waits in the DLQ for an explicit replay.
 */
async function parkInvokeDeadline(input: {
	message: WebhookDispatchQueueMessage
	env: Env
	error: Error
	attempts: number
	startedAt: string
}): Promise<'park'> {
	const { message, env } = input
	reportConsumerError('webhook-dispatch-invoke-deadline-exceeded', {
		endpointId: message.endpoint.id,
		error: input.error,
	})
	const minutes = (ms: number) => Math.round(ms / 60_000)
	try {
		await withDeadline(runLogDeadline('record deadline'), () =>
			recordWebhookDelivery({
				env,
				endpoint: message.endpoint,
				kodyId: message.packageKodyId,
				outcome: 'failed',
				httpStatus: 504,
				error: webhookInvokeDeadlineErrorCode,
				payloadBytes: message.payloadBytes,
				invocationId: message.deliveryId,
				attempts: input.attempts,
				startedAt: input.startedAt,
				receivedAt: message.receivedAt,
				invocationErrorCode: webhookInvokeDeadlineErrorCode,
				logs: [
					{
						level: 'error',
						message: `Kody stopped waiting on this export after the ${minutes(webhookInvokeTimeoutMs)} minute webhook dispatch deadline and asked it to stop. Exports get ${minutes(backgroundExecutorTimeoutMs)} minutes, so this was a Kody fault, not your code. The delivery is parked and does not rerun on its own; replay it to run it again. If the export does slow work, return within ${minutes(backgroundExecutorTimeoutMs)} minutes and hand the slow part to a job or workflow.`,
					},
				],
				requirePersistence: true,
			}),
		)
	} catch (error) {
		// The DLQ row still shows the delivery; a retry would rerun the export.
		reportConsumerError('webhook-dispatch-deadline-record-failed', {
			endpointId: message.endpoint.id,
			error,
		})
	}
	return 'park'
}

type DispatchAttempt = {
	queueMessage: Message<unknown>
	message: WebhookDispatchQueueMessage
	/** Owner the delivery was queued under; its KV payload and park marker keys use it. */
	queuedMessage: WebhookDispatchQueueMessage
	delivery: AckWebhookDelivery
	attempts: number
	attemptStartedAt: string
}

/** A retry names its reason so the last attempt can record it on the row. */
type DispatchDecision =
	| Extract<QueueDisposition, { kind: 'ack' }>
	| { kind: 'retry'; reason: string }
	| { kind: 'defer'; delaySeconds: number }
	| { kind: 'park' }

const retryDispatch: QueueDisposition = {
	kind: 'retry',
	delaySeconds: webhookDispatchRetryDelaySeconds,
}

export async function handleWebhookDispatchQueue(
	batch: MessageBatch<unknown>,
	env: Env,
) {
	await settleQueueBatch({
		consumer: 'webhook-dispatch',
		messages: batch.messages,
		failureRetryDelaySeconds: webhookDispatchRetryDelaySeconds,
		decide: (queueMessage) => decideWebhookDispatch(queueMessage, env),
		onDecideFailure: async (queueMessage, error) => {
			reportConsumerError('webhook-dispatch-decide-failed', {
				queueMessageId: queueMessage.id,
				error,
			})
			return retryDispatch
		},
	})
}

async function decideWebhookDispatch(
	queueMessage: Message<unknown>,
	env: Env,
): Promise<QueueDisposition> {
	const parsed = parseWebhookDispatchQueueMessage(queueMessage.body)
	if (!parsed) {
		reportConsumerError('webhook-dispatch-message-invalid', {
			queueMessageId: queueMessage.id,
		})
		return { kind: 'ack' }
	}
	const message = await withCurrentEndpointOwner(parsed, env)
	const attempt: DispatchAttempt = {
		queueMessage,
		message,
		queuedMessage: parsed,
		delivery: ackDeliveryFromMessage(message),
		attemptStartedAt: new Date().toISOString(),
		attempts: (message.priorAttempts ?? 0) + queueMessage.attempts,
	}
	let decision: DispatchDecision
	try {
		decision = await runAttempt(attempt, env)
	} catch (error) {
		decision = await processingFailure(attempt, env, error)
	}
	if (decision.kind === 'ack') return decision
	if (decision.kind === 'park') return parkDelivery(attempt, env)
	if (decision.kind === 'defer') {
		return { kind: 'retry', delaySeconds: decision.delaySeconds }
	}
	if (attempt.attempts < webhookDispatchMaxRetries) return retryDispatch
	return recordExhausted(attempt, env, decision.reason)
}

async function runAttempt(
	attempt: DispatchAttempt,
	env: Env,
): Promise<DispatchDecision> {
	if (attempt.attempts > webhookDispatchMaxRetries) {
		if (attempt.queueMessage.attempts > 1) {
			const pending = await parkPending(attempt, env)
			if (pending) return pending
		}
		return pastBudget(attempt, env)
	}
	const started = await startAttempt(attempt, env)
	if (!started) return deferForOwnerCap(attempt, env)
	if (attempt.queueMessage.attempts > 1) {
		const pending = await parkPending(attempt, env)
		if (pending) return pending
	}
	return dispatchAttempt(attempt, env)
}

function startAttempt(attempt: DispatchAttempt, env: Env) {
	return withDeadline(runLogDeadline('start attempt'), () =>
		startAckWebhookDeliveryAttempt({
			env,
			delivery: attempt.delivery,
			attempts: attempt.attempts,
		}),
	)
}

/**
 * The final Queue delivery can follow a lease deferral or a failed park.
 * Only a deferred delivery may return to the invocation ledger.
 */
async function pastBudget(
	attempt: DispatchAttempt,
	env: Env,
): Promise<DispatchDecision> {
	const { queueMessage, message } = attempt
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
		reportConsumerError('webhook-dispatch-run-record-read-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error,
		})
		return { kind: 'park' }
	}
	const status = existing?.run.status
	if (status === 'success') return { kind: 'ack' }
	if (status != null && status !== 'running') return { kind: 'park' }
	if (
		attempt.attempts === webhookDispatchMaxRetries + 1 &&
		existing?.run.metadata?.['lastError'] === webhookInvocationDeferred
	) {
		if (!(await startAttempt(attempt, env))) {
			return deferForOwnerCap(attempt, env, webhookInvocationDeferred)
		}
		return dispatchAttempt(attempt, env)
	}
	return { kind: 'retry', reason: 'retry_budget_exhausted' }
}

/**
 * A park that failed left a marker and retried the message, so this attempt
 * only parks: the ledger freed the key, and running the export again would be
 * an automatic rerun. A first attempt (including a DLQ replay) never checks.
 */
async function parkPending(
	{ queueMessage, message, queuedMessage }: DispatchAttempt,
	env: Env,
): Promise<DispatchDecision | null> {
	try {
		const pending = await withDeadline(kvDeadline('read park marker'), () =>
			readWebhookDispatchParkPending({
				kv: env.BUNDLE_ARTIFACTS_KV,
				userId: queuedMessage.endpoint.userId,
				deliveryId: message.deliveryId,
			}),
		)
		return pending ? { kind: 'park' } : null
	} catch (error) {
		reportConsumerError('webhook-dispatch-park-marker-read-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error,
		})
		return { kind: 'retry', reason: 'park_marker_read_failed' }
	}
}

async function deferForOwnerCap(
	{ queueMessage, message, queuedMessage, delivery, attempts }: DispatchAttempt,
	env: Env,
	lastError?: string,
): Promise<DispatchDecision> {
	// Re-send instead of retry(): a retry counts toward max_retries, so a
	// long wait behind the owner's own backlog would dead-letter it. Send the
	// message as queued: its payload key names the owner it was queued under,
	// and the next attempt looks up the current owner again.
	const deferrals = queuedMessage.deferrals ?? 0
	try {
		await withDeadline(
			{
				label: 'webhook dispatch: re-send deferred message',
				timeoutMs: queueSendTimeoutMs,
			},
			() =>
				env.WEBHOOK_DISPATCH_QUEUE.send(
					{
						...queuedMessage,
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
				lastError,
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
	const { queueMessage, message, queuedMessage, attempts } = attempt
	const hydrated = await withDeadline(kvDeadline('load payload'), () =>
		hydrateWebhookDispatchQueueMessage({
			message: queuedMessage,
			kv: env.BUNDLE_ARTIFACTS_KV,
		}),
	)
	if (!hydrated) return payloadMissing(attempt, env)
	const outcome = await processWebhookDispatch(
		{ ...hydrated, endpoint: message.endpoint },
		env,
		{ attempts },
	)
	if (outcome === 'retry') return { kind: 'retry', reason: 'invocation_retry' }
	if (outcome === 'park') return { kind: 'park' }
	if (typeof outcome !== 'string') {
		return { kind: 'defer', delaySeconds: outcome.delaySeconds }
	}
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
	if (attempts >= webhookDispatchMaxRetries) return { kind: 'retry', reason }
	try {
		await withDeadline(runLogDeadline('mark retry'), () =>
			markAckWebhookDelivery({
				env,
				delivery,
				state: 'queued',
				holdMs: webhookAckQueuedHoldMs,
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

/**
 * Every retry on the last attempt ends here: the delivery gets a terminal
 * Activity row and is parked, so nothing reaches the dead-letter queue
 * without a visible failure. Retries only when the row cannot be written.
 */
async function recordExhausted(
	attempt: DispatchAttempt,
	env: Env,
	reason: string,
): Promise<QueueDisposition> {
	const { queueMessage, message, attempts, attemptStartedAt } = attempt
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
		return retryDispatch
	}
	return parkDelivery(attempt, env)
}

/**
 * A delivery that ended in a platform fault parks in the webhook DLQ (the
 * same row its consumer writes) instead of being acked away, and keeps its
 * spilled body, so adminDeadLetterQueueReplay runs it again under its
 * delivery id. The invocation ledger freed the key (a deadline cancel frees
 * it too), so the replay executes.
 */
async function parkDelivery(
	{ queueMessage, message, queuedMessage, attempts }: DispatchAttempt,
	env: Env,
): Promise<QueueDisposition> {
	const kv = env.BUNDLE_ARTIFACTS_KV
	const userId = queuedMessage.endpoint.userId
	const deliveryId = message.deliveryId
	try {
		const payloadKvKey = message.payloadKvKey
		if (payloadKvKey) {
			await withDeadline(kvDeadline('retain parked payload'), () =>
				retainParkedWebhookDispatchPayload({
					kv: env.BUNDLE_ARTIFACTS_KV,
					key: payloadKvKey,
				}),
			)
		}
		const { bodyJson, metadata } = describeDeadLetterBody(queueMessage.body)
		await withDeadline(
			{ label: 'webhook dispatch: park', timeoutMs: outboundTimeoutMs.d1 },
			() =>
				parkDeadLetterMessage(env.APP_DB, {
					deadLetterQueue: webhookDispatchDeadLetterQueueName,
					messageId: queueMessage.id,
					sourceQueue: webhookDispatchQueueName,
					bodyJson,
					metadata,
					attempts,
					enqueuedAtMs: queueMessage.timestamp.getTime(),
					parkedAtMs: Date.now(),
				}),
		)
	} catch (error) {
		reportConsumerError('webhook-dispatch-park-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error,
		})
		// The marker makes the retried message park instead of rerunning.
		// Without it a retry may rerun, but only inside the queue budget: an
		// exhausted message still lands in the DLQ, so it is never lost.
		await withDeadline(kvDeadline('mark park pending'), () =>
			markWebhookDispatchParkPending({ kv, userId, deliveryId }),
		).catch((markError: unknown) =>
			reportConsumerError('webhook-dispatch-park-marker-write-failed', {
				queueMessageId: queueMessage.id,
				endpointId: message.endpoint.id,
				error: markError,
			}),
		)
		return retryDispatch
	}
	await withDeadline(kvDeadline('clear park marker'), () =>
		clearWebhookDispatchParkPending({ kv, userId, deliveryId }),
	).catch((error: unknown) =>
		reportConsumerError('webhook-dispatch-park-marker-clear-failed', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			error,
		}),
	)
	return { kind: 'ack' }
}
