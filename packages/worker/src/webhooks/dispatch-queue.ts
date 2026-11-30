// effect-edge: settleQueueBatch callback boundary expects Promise-returning decide and afterAck callbacks
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { queueSend } from '@kody-internal/shared/effect/outbound.ts'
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
	DeadlineExceededError,
	outboundTimeoutMs,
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

function retryDispatch(attempts: number): QueueDisposition {
	return {
		kind: 'retry',
		delaySeconds: Math.min(
			webhookDispatchRetryDelaySeconds * 2 ** Math.max(attempts - 1, 0),
			webhookDispatchMaxRetryDelaySeconds,
		),
	}
}

function isLastDispatchAttempt(message: Message<unknown>) {
	// The initial delivery is attempt 1 and does not count as a retry.
	return message.attempts > webhookDispatchMaxRetries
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

function withDeadline<A, E>(
	options: { label: string; timeoutMs: number },
	effectOrFn:
		| Effect.Effect<A, E>
		| ((signal: AbortSignal) => Effect.Effect<A, E>),
): Effect.Effect<A, E | DeadlineExceededError> {
	if (typeof effectOrFn === 'function') {
		return Effect.acquireUseRelease(
			Effect.sync(() => new AbortController()),
			(controller) =>
				effectOrFn(controller.signal).pipe(
					Effect.timeoutOrElse({
						duration: Duration.millis(options.timeoutMs),
						orElse: () => {
							controller.abort()
							return Effect.fail(
								new DeadlineExceededError(options.label, options.timeoutMs),
							)
						},
					}),
				),
			(controller) =>
				Effect.sync(() => {
					controller.abort()
				}),
		)
	}
	return effectOrFn.pipe(
		Effect.timeoutOrElse({
			duration: Duration.millis(options.timeoutMs),
			orElse: () =>
				Effect.fail(
					new DeadlineExceededError(options.label, options.timeoutMs),
				),
		}),
	)
}

export const processWebhookDispatch = Effect.fn(
	'webhooks.dispatch-queue.processWebhookDispatch',
)(function* (
	message: WebhookDispatchQueueMessage,
	env: Env,
	options?: { attempts?: number; lastAttempt?: boolean },
): Effect.fn.Return<'terminal' | 'retry' | 'dead-letter', unknown> {
	const dispatchStartedAt = new Date(
		yield* Clock.currentTimeMillis,
	).toISOString()
	const attempts = options?.attempts ?? 0
	const resolved = resolveWebhookDispatchInvocation(message)
	if (!resolved.ok) {
		yield* withDeadline(
			runLogDeadline('record outcome'),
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
	const response = yield* withDeadline(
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
	const { status } = response
	const transient =
		status === 408 || status === 429 || (status >= 500 && status < 600)
	const invocationError = readWebhookInvocationError(response.body)
	const statusError = `invocation_status_${status}`
	if (transient && !options?.lastAttempt) {
		yield* withDeadline(
			runLogDeadline('mark retry'),
			markAckWebhookDelivery({
				env,
				delivery: ackDeliveryFromMessage(message),
				state: 'queued',
				holdMs: webhookAckQueuedHoldMs,
				attempts,
				lastError: invocationError.code ?? statusError,
			}),
		)
		return 'retry'
	}

	const ok = status >= 200 && status < 300
	const deadLetter = transient || (status >= 400 && status < 500)
	const placementRefused =
		!ok &&
		Boolean(readCredentialPlacementRefusalFromInvocationBody(response.body))
	const record = withDeadline(
		runLogDeadline('record outcome'),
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
					: transient
						? 'invocation_retry_exhausted'
						: statusError,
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
							exhausted: transient,
							attempts,
						}),
					}),
			requirePersistence: true,
			request: response.request,
		}),
	)
	if (!deadLetter) {
		yield* record
		return 'terminal'
	}
	yield* record.pipe(
		Effect.catch((error) => {
			reportConsumerError('webhook-dispatch-terminal-record-failed', {
				deliveryId: message.deliveryId,
				endpointId: message.endpoint.id,
				error,
			})
			return Effect.void
		}),
	)
	return 'dead-letter'
})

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

export const handleWebhookDispatchQueue = Effect.fn(
	'webhooks.dispatch-queue.handleWebhookDispatchQueue',
)(function* (batch: MessageBatch<unknown>, env: Env) {
	yield* settleQueueBatch({
		consumer: 'webhook-dispatch',
		messages: batch.messages,
		failureRetryDelaySeconds: webhookDispatchRetryDelaySeconds,
		decide: (queueMessage) => runEdge(decideWebhookDispatch(queueMessage, env)),
		onDecideFailure: (queueMessage, error) =>
			runEdge(
				Effect.gen(function* () {
					reportConsumerError('webhook-dispatch-decide-failed', {
						queueMessageId: queueMessage.id,
						error,
					})
					return isLastDispatchAttempt(queueMessage)
						? yield* parkWebhookDispatch(queueMessage, env)
						: retryDispatch(queueMessage.attempts)
				}),
			),
	})
})

const decideWebhookDispatch = Effect.fn(
	'webhooks.dispatch-queue.decideWebhookDispatch',
)(function* (
	queueMessage: Message<unknown>,
	env: Env,
): Effect.fn.Return<QueueDisposition, unknown> {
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
		attemptStartedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
		attempts: (message.priorAttempts ?? 0) + queueMessage.attempts,
	}
	const decision = yield* runAttempt(attempt, env).pipe(
		Effect.catch((error) => processingFailure(attempt, env, error)),
	)
	if (decision.kind === 'ack') return decision
	if (decision.kind === 'retry') {
		if (!isLastDispatchAttempt(queueMessage)) {
			return retryDispatch(queueMessage.attempts)
		}
		yield* recordExhausted(attempt, env, decision.reason)
	}
	return yield* parkWebhookDispatch(queueMessage, env)
})

const runAttempt = Effect.fn('webhooks.dispatch-queue.runAttempt')(function* (
	attempt: DispatchAttempt,
	env: Env,
): Effect.fn.Return<DispatchDecision, unknown> {
	const started = yield* withDeadline(
		runLogDeadline('start attempt'),
		startAckWebhookDeliveryAttempt({
			env,
			delivery: attempt.delivery,
			attempts: attempt.attempts,
		}),
	)
	if (!started) return yield* deferForOwnerCap(attempt, env)
	return yield* dispatchAttempt(attempt, env)
})

const deferForOwnerCap = Effect.fn('webhooks.dispatch-queue.deferForOwnerCap')(
	function* (
		{ queueMessage, message, delivery, attempts }: DispatchAttempt,
		env: Env,
	): Effect.fn.Return<DispatchDecision, unknown> {
		// Re-send instead of retry(): a retry counts toward max_retries, so a
		// long wait behind the owner's own backlog would dead-letter it.
		const deferrals = message.deferrals ?? 0
		const sent = yield* withDeadline(
			{
				label: 'webhook dispatch: defer resend',
				timeoutMs: queueSendTimeoutMs,
			},
			queueSend('webhooks.dispatch-queue.deferResend', () =>
				env.WEBHOOK_DISPATCH_QUEUE.send(
					{
						...message,
						deferrals: deferrals + 1,
						priorAttempts: attempts - 1,
					} satisfies WebhookDispatchQueueMessage,
					{ delaySeconds: ownerCapDeferralDelaySeconds(deferrals) },
				),
			),
		).pipe(
			Effect.as(true),
			Effect.catch((error) => {
				reportConsumerError('webhook-dispatch-deferral-send-failed', {
					queueMessageId: queueMessage.id,
					endpointId: message.endpoint.id,
					error,
				})
				return Effect.succeed(false)
			}),
		)
		if (!sent) return { kind: 'retry', reason: 'deferral_send_failed' }
		// The re-sent copy now carries the delivery. Settling the original any
		// other way than ack would leave two live copies of it.
		yield* withDeadline(
			runLogDeadline('mark deferred'),
			markAckWebhookDelivery({
				env,
				delivery,
				state: 'queued',
				holdMs: webhookAckQueuedHoldMs,
				attempts: attempts - 1,
			}),
		).pipe(
			Effect.catch((error) => {
				reportConsumerError('webhook-dispatch-deferral-mark-failed', {
					queueMessageId: queueMessage.id,
					endpointId: message.endpoint.id,
					error,
				})
				return Effect.void
			}),
		)
		return { kind: 'ack' }
	},
)

const dispatchAttempt = Effect.fn('webhooks.dispatch-queue.dispatchAttempt')(
	function* (
		attempt: DispatchAttempt,
		env: Env,
	): Effect.fn.Return<DispatchDecision, unknown> {
		const { queueMessage, message, attempts } = attempt
		const hydrated = yield* withDeadline(
			kvDeadline('load payload'),
			hydrateWebhookDispatchQueueMessage({
				message,
				kv: env.BUNDLE_ARTIFACTS_KV,
			}),
		)
		if (!hydrated) return yield* payloadMissing(attempt, env)
		const outcome = yield* processWebhookDispatch(hydrated, env, {
			attempts,
			lastAttempt: isLastDispatchAttempt(queueMessage),
		})
		if (outcome === 'retry') {
			return { kind: 'retry', reason: 'invocation_retry' }
		}
		if (outcome === 'dead-letter') return { kind: 'dead-letter' }
		const payloadKvKey = message.payloadKvKey
		if (!payloadKvKey) return { kind: 'ack' }
		return {
			kind: 'ack',
			afterAck: () =>
				runEdge(
					withDeadline(
						kvDeadline('delete payload'),
						deleteWebhookDispatchPayload({
							kv: env.BUNDLE_ARTIFACTS_KV,
							key: payloadKvKey,
						}),
					).pipe(
						Effect.catch((error: unknown) => {
							reportConsumerError('webhook-dispatch-payload-delete-failed', {
								queueMessageId: queueMessage.id,
								endpointId: message.endpoint.id,
								error,
							})
							return Effect.void
						}),
					),
				),
		}
	},
)

const payloadMissing = Effect.fn('webhooks.dispatch-queue.payloadMissing')(
	function* (
		{ queueMessage, message, attempts }: DispatchAttempt,
		env: Env,
	): Effect.fn.Return<DispatchDecision, unknown> {
		// A redelivery after success finds its spill already deleted; the
		// finished row is the answer, not a missing payload.
		const existingResult = yield* withDeadline(
			runLogDeadline('read run record'),
			getRunRecord({
				env,
				userId: message.endpoint.userId,
				runId: message.deliveryId,
			}),
		).pipe(
			Effect.map((value) => ({ ok: true as const, value })),
			Effect.catch((error) => {
				// Without the row we cannot tell a finished delivery from a lost
				// payload; recording a failure here would overwrite a delivered row.
				reportConsumerError('webhook-dispatch-run-record-read-failed', {
					queueMessageId: queueMessage.id,
					endpointId: message.endpoint.id,
					error,
				})
				return Effect.succeed({ ok: false as const })
			}),
		)
		if (!existingResult.ok) {
			return { kind: 'retry', reason: 'run_record_read_failed' }
		}
		if (existingResult.value && existingResult.value.run.status !== 'running') {
			return { kind: 'ack' }
		}
		reportConsumerError('webhook-dispatch-payload-missing', {
			queueMessageId: queueMessage.id,
			endpointId: message.endpoint.id,
			deliveryId: message.deliveryId,
		})
		const missingStartedAt = new Date(
			yield* Clock.currentTimeMillis,
		).toISOString()
		const recorded = yield* withDeadline(
			runLogDeadline('record missing payload'),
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
		).pipe(
			Effect.as(true),
			Effect.catch((error) => {
				reportConsumerError('webhook-dispatch-payload-missing-record-failed', {
					queueMessageId: queueMessage.id,
					endpointId: message.endpoint.id,
					error,
				})
				return Effect.succeed(false)
			}),
		)
		if (!recorded) {
			return { kind: 'retry', reason: 'payload_missing_record_failed' }
		}
		return { kind: 'ack' }
	},
)

const processingFailure = Effect.fn(
	'webhooks.dispatch-queue.processingFailure',
)(function* (
	{ queueMessage, message, delivery, attempts }: DispatchAttempt,
	env: Env,
	error: unknown,
): Effect.fn.Return<DispatchDecision, unknown> {
	reportConsumerError('webhook-dispatch-queue-processing-failed', {
		queueMessageId: queueMessage.id,
		endpointId: message.endpoint.id,
		error,
	})
	const reason = `dispatch_processing_failed: ${
		error instanceof Error ? error.message : String(error)
	}`.slice(0, 500)
	// The last attempt records a terminal row instead (recordExhausted).
	if (isLastDispatchAttempt(queueMessage)) return { kind: 'retry', reason }
	yield* withDeadline(
		runLogDeadline('mark retry'),
		markAckWebhookDelivery({
			env,
			delivery,
			state: 'queued',
			holdMs: webhookAckQueuedHoldMs,
			attempts,
			lastError: reason,
		}),
	).pipe(
		Effect.catch((markError) => {
			reportConsumerError('webhook-dispatch-mark-retry-failed', {
				queueMessageId: queueMessage.id,
				endpointId: message.endpoint.id,
				error: markError,
			})
			return Effect.void
		}),
	)
	return { kind: 'retry', reason }
})

const recordExhausted = Effect.fn('webhooks.dispatch-queue.recordExhausted')(
	function* (
		{ queueMessage, message, attempts, attemptStartedAt }: DispatchAttempt,
		env: Env,
		reason: string,
	) {
		yield* withDeadline(
			runLogDeadline('record exhausted'),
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
		).pipe(
			Effect.catch((error) => {
				reportConsumerError('webhook-dispatch-exhausted-record-failed', {
					queueMessageId: queueMessage.id,
					endpointId: message.endpoint.id,
					error,
				})
				return Effect.void
			}),
		)
	},
)

const parkWebhookDispatch = Effect.fn('webhooks.dispatch-queue.park')(
	function* (
		message: Message<unknown>,
		env: Env,
	): Effect.fn.Return<QueueDisposition> {
		const { bodyJson, metadata } = describeDeadLetterBody(message.body)
		const parkedAtMs = yield* Clock.currentTimeMillis
		return yield* parkDeadLetterMessage(env.APP_DB, {
			deadLetterQueue: webhookDispatchDeadLetterQueueName,
			messageId: message.id,
			sourceQueue: webhookDispatchQueueName,
			bodyJson,
			metadata,
			attempts: message.attempts,
			enqueuedAtMs: message.timestamp.getTime(),
			parkedAtMs,
		}).pipe(
			Effect.as({ kind: 'ack' } as const),
			Effect.catch((error) => {
				reportConsumerError('webhook-dispatch-dead-letter-park-failed', {
					queueMessageId: message.id,
					error,
				})
				// At the retry limit the broker forwards to the configured DLQ
				// instead of redelivering to this consumer.
				return Effect.succeed(retryDispatch(message.attempts))
			}),
		)
	},
)

export { webhookDispatchQueueName }
