import * as Effect from 'effect/Effect'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { ownerCapDeferralDelaySeconds } from '#worker/owner-cap-deferral.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import {
	handleWebhookDispatchQueue as handleWebhookDispatchQueueEffect,
	processWebhookDispatch as processWebhookDispatchEffect,
	webhookDispatchMaxRetries,
} from './dispatch-queue.ts'
import {
	createWebhookDispatchQueueMessage,
	getWebhookDispatchQueueMessageBytes,
	parseWebhookDispatchQueueMessage,
	webhookDispatchPayloadKvKey,
	webhookDispatchQueueMessageMaxBytes,
	type WebhookDispatchQueueMessage,
} from './dispatch-queue-producer.ts'
import { parseWebhookJsonBody } from './params.ts'

const handleWebhookDispatchQueue = (
	...args: Parameters<typeof handleWebhookDispatchQueueEffect>
) => Effect.runPromise(handleWebhookDispatchQueueEffect(...args))
const processWebhookDispatch = (
	...args: Parameters<typeof processWebhookDispatchEffect>
) => Effect.runPromise(processWebhookDispatchEffect(...args))

const mocks = vi.hoisted(() => ({
	parkDeadLetterMessage: vi.fn(),
	dispatchWebhookInvocation: vi.fn(),
	recordWebhookDelivery: vi.fn(),
	markAckWebhookDelivery: vi.fn(),
	startAckWebhookDeliveryAttempt: vi.fn(
		async (..._args: Array<unknown>) => true,
	),
	getRunRecord: vi.fn(
		async (..._args: Array<unknown>): Promise<unknown> => null,
	),
}))

vi.mock('#worker/dead-letter/store.ts', () => ({
	parkDeadLetterMessage: (...args: Array<unknown>) =>
		Effect.tryPromise({
			try: () => Promise.resolve(mocks.parkDeadLetterMessage(...args)),
			catch: (error) => error,
		}),
}))

vi.mock('#worker/run-records/service.ts', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('#worker/run-records/service.ts')>()
	return {
		...actual,
		getRunRecord: (...args: Array<unknown>) =>
			Effect.tryPromise({
				try: () => mocks.getRunRecord(...args),
				catch: (error) => error,
			}),
	}
})

vi.mock('./delivery.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof import('./delivery.ts')>()
	return {
		...actual,
		dispatchWebhookInvocation: (...args: Array<unknown>) =>
			Effect.tryPromise({
				try: () => Promise.resolve(mocks.dispatchWebhookInvocation(...args)),
				catch: (error) => error,
			}),
		recordWebhookDelivery: (...args: Array<unknown>) =>
			Effect.tryPromise({
				try: () => Promise.resolve(mocks.recordWebhookDelivery(...args)),
				catch: (error) => error,
			}),
		markAckWebhookDelivery: (...args: Array<unknown>) =>
			Effect.tryPromise({
				try: () => Promise.resolve(mocks.markAckWebhookDelivery(...args)),
				catch: (error) => error,
			}),
		startAckWebhookDeliveryAttempt: (...args: Array<unknown>) =>
			Effect.tryPromise({
				try: () =>
					Promise.resolve(mocks.startAckWebhookDeliveryAttempt(...args)),
				catch: (error) => error,
			}),
	}
})

function createMessage(): WebhookDispatchQueueMessage {
	return {
		endpoint: {
			id: 'endpoint-1',
			userId: ownerIdFromStored('user-1'),
			packageId: 'package-1',
			webhookName: 'sentry',
		},
		packageKodyId: 'sentry-triage',
		exportName: './handle-sentry-webhook',
		params: {
			webhook: {
				packageKodyId: 'sentry-triage',
				name: 'sentry',
				receivedAt: '2026-08-08T12:00:00.000Z',
			},
			request: {
				method: 'POST',
				contentType: 'application/json',
				headers: {},
				body: '{"event":"error"}',
				json: { event: 'error' },
			},
		},
		idempotencyKey: 'webhook:endpoint-1:delivery-1',
		deliveryId: 'delivery-1',
		payloadBytes: 17,
		receivedAt: '2026-08-08T12:00:00.000Z',
	}
}

function hydrateParsedDispatchMessage(
	message: WebhookDispatchQueueMessage,
): WebhookDispatchQueueMessage {
	return {
		...message,
		params: {
			...message.params,
			request: {
				...message.params.request,
				json: parseWebhookJsonBody(message.params.request.body),
			},
		},
	}
}

function queuedDispatchMessage(
	input: Parameters<typeof createWebhookDispatchQueueMessage>[0],
): WebhookDispatchQueueMessage {
	const parsed = parseWebhookDispatchQueueMessage(
		createWebhookDispatchQueueMessage(input),
	)
	if (!parsed) throw new Error('expected serialized queue message to parse')
	return hydrateParsedDispatchMessage(parsed)
}

function createQueueMessage(id: string, body: unknown) {
	return {
		id,
		timestamp: new Date('2026-08-08T12:00:00.000Z'),
		body,
		attempts: 1,
		ack: vi.fn<() => void>(),
		retry: vi.fn<(options?: { delaySeconds?: number }) => void>(),
	}
}

function createBatch(messages: Array<ReturnType<typeof createQueueMessage>>) {
	return {
		queue: 'kody-webhook-dispatch',
		messages,
		ackAll: vi.fn<() => void>(),
		retryAll: vi.fn<() => void>(),
	} as unknown as MessageBatch<unknown>
}

const handledResponse = {
	status: 200,
	body: { ok: true, result: { handled: true } },
}

function queueOutcome(message: ReturnType<typeof createQueueMessage>) {
	return {
		acks: message.ack.mock.calls.length,
		retries: message.retry.mock.calls,
	}
}

const acked = { acks: 1, retries: [] }
const retried = { acks: 0, retries: [[{ delaySeconds: 30 }]] }
const lastDeliveryAttempt = webhookDispatchMaxRetries + 1

function withRequestBody(
	body: string,
	extra: Partial<WebhookDispatchQueueMessage> = {},
) {
	const message = createMessage()
	return queuedDispatchMessage({
		...message,
		...extra,
		params: {
			...message.params,
			request: { ...message.params.request, body, json: { ignored: true } },
		},
	})
}

test('ack webhook work outlives the old waitUntil window and persists a terminal result', async () => {
	vi.useFakeTimers()
	mocks.dispatchWebhookInvocation.mockImplementation(
		() =>
			new Promise((resolve) => {
				setTimeout(() => resolve(handledResponse), 31_000)
			}),
	)
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)

	const processing = processWebhookDispatch(createMessage(), {} as Env)
	await vi.advanceTimersByTimeAsync(30_000)
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
	await vi.advanceTimersByTimeAsync(1_000)
	await expect(processing).resolves.toBe('terminal')
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'delivered',
			httpStatus: 202,
			invocationId: 'delivery-1',
			result: { handled: true },
		}),
	)
	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledWith(
		expect.objectContaining({ executorTimeoutMs: 300_000 }),
	)
	vi.useRealTimers()
})

test('queue retries incomplete terminal persistence and acks terminal outcomes', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation
		.mockResolvedValueOnce({
			status: 500,
			body: { ok: false, error: { code: 'idempotency_persistence_failed' } },
		})
		.mockResolvedValueOnce({
			status: 503,
			body: { ok: false, error: { code: 'artifact_preparation_failed' } },
		})
		.mockResolvedValue(handledResponse)
	mocks.recordWebhookDelivery
		.mockResolvedValueOnce(undefined)
		.mockRejectedValueOnce(new Error('RunLog unavailable'))
	const retry = createQueueMessage('retry', createMessage())
	const artifactRetry = createQueueMessage('artifact-retry', createMessage())
	const terminal = createQueueMessage('terminal', createMessage())
	const persistenceFailure = createQueueMessage(
		'persistence-failure',
		createMessage(),
	)
	const invalid = createQueueMessage('invalid', { endpoint: null })

	await handleWebhookDispatchQueue(
		createBatch([retry, artifactRetry, terminal, persistenceFailure, invalid]),
		{} as Env,
	)

	expect(
		[retry, artifactRetry, terminal, persistenceFailure, invalid].map(
			queueOutcome,
		),
	).toEqual([retried, retried, acked, retried, acked])
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledTimes(2)
})

test('queue records a terminal failure when retryable artifact prep is exhausted', async () => {
	mocks.dispatchWebhookInvocation.mockResolvedValue({
		status: 503,
		body: {
			ok: false,
			error: {
				code: 'artifact_preparation_failed',
				message: 'Package artifact preparation failed before execution.',
			},
		},
	})
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	const exhausted = createQueueMessage('exhausted', createMessage())
	exhausted.attempts = lastDeliveryAttempt

	await handleWebhookDispatchQueue(createBatch([exhausted]), {} as Env)

	expect(queueOutcome(exhausted)).toEqual(acked)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledWith(
		undefined,
		expect.objectContaining({
			deadLetterQueue: 'kody-webhook-dispatch-dlq',
			sourceQueue: 'kody-webhook-dispatch',
			messageId: exhausted.id,
			attempts: lastDeliveryAttempt,
		}),
	)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			httpStatus: 502,
			error: 'invocation_retry_exhausted',
			invocationId: 'delivery-1',
			invocationErrorCode: 'artifact_preparation_failed',
			receivedAt: '2026-08-08T12:00:00.000Z',
			logs: expect.arrayContaining([
				expect.objectContaining({
					level: 'error',
					message: expect.stringMatching(/gave up after/i),
				}),
				expect.objectContaining({
					level: 'error',
					message: 'Invocation error code: artifact_preparation_failed',
				}),
			]),
		}),
	)
})

test('ack retries pass deliveryId as claimOwner so a dead attempt can be taken over', async () => {
	mocks.dispatchWebhookInvocation.mockResolvedValue({
		status: 503,
		body: {
			ok: false,
			error: {
				code: 'invocation_in_progress',
				message:
					'This idempotency key is already processing for the requested package export.',
			},
		},
	})
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	const message = createMessage()
	const retry = createQueueMessage('owner-retry', message)
	retry.attempts = 2

	await handleWebhookDispatchQueue(createBatch([retry]), {} as Env)

	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledWith(
		expect.objectContaining({
			idempotencyKey: message.idempotencyKey,
			claimOwner: message.deliveryId,
		}),
	)
	expect(retry.ack).not.toHaveBeenCalled()
	expect(retry.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 60 })
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
})

test('permanent invocation_in_progress records a visible failed delivery and parks it before ack', async () => {
	mocks.dispatchWebhookInvocation.mockResolvedValue({
		status: 409,
		body: {
			ok: false,
			error: {
				code: 'invocation_in_progress',
				message:
					'This idempotency key is already processing for the requested package export.',
			},
		},
	})
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	const conflict = createQueueMessage('in-progress-conflict', createMessage())

	await handleWebhookDispatchQueue(createBatch([conflict]), {} as Env)

	expect(queueOutcome(conflict)).toEqual(acked)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledExactlyOnceWith(
		undefined,
		expect.objectContaining({
			messageId: conflict.id,
			bodyJson: JSON.stringify(conflict.body),
			attempts: 1,
			enqueuedAtMs: conflict.timestamp.getTime(),
		}),
	)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledBefore(conflict.ack)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			httpStatus: 502,
			error: 'invocation_status_409',
			invocationId: 'delivery-1',
			invocationErrorCode: 'invocation_in_progress',
			requirePersistence: true,
			logs: expect.arrayContaining([
				expect.objectContaining({
					level: 'error',
					message: 'Webhook export invocation failed with HTTP 409.',
				}),
				expect.objectContaining({
					level: 'error',
					message: 'Invocation error code: invocation_in_progress',
				}),
			]),
		}),
	)
})

test('queue retries all 5xx and records exhausted invokes with logs', async () => {
	mocks.dispatchWebhookInvocation
		.mockResolvedValueOnce({
			status: 500,
			body: {
				ok: false,
				error: {
					code: 'idempotency_conflict_unresolved',
					message: 'Package invocation disappeared while polling.',
				},
			},
		})
		.mockResolvedValueOnce({
			status: 500,
			body: {
				ok: false,
				error: {
					code: 'invocation_failed',
					message: 'Sandbox blew up before user code.',
				},
			},
		})
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	const conflict = createQueueMessage('conflict', createMessage())
	const failed = createQueueMessage('failed', createMessage())
	failed.attempts = lastDeliveryAttempt

	await handleWebhookDispatchQueue(createBatch([conflict, failed]), {} as Env)

	expect([conflict, failed].map(queueOutcome)).toEqual([retried, acked])
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledTimes(1)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			httpStatus: 502,
			error: 'invocation_retry_exhausted',
			invocationErrorCode: 'invocation_failed',
			// The export's own error rides along so the webhook run can show it.
			invocationBody: {
				ok: false,
				error: {
					code: 'invocation_failed',
					message: 'Sandbox blew up before user code.',
				},
			},
			receivedAt: '2026-08-08T12:00:00.000Z',
			logs: expect.arrayContaining([
				expect.objectContaining({
					level: 'error',
					message: expect.stringMatching(/gave up after/i),
				}),
				expect.objectContaining({
					level: 'error',
					message: 'Invocation error code: invocation_failed',
				}),
			]),
		}),
	)
	const recorded = mocks.recordWebhookDelivery.mock.calls[0]?.[0] as {
		startedAt: string
		receivedAt: string
	}
	expect(recorded.startedAt).not.toBe(recorded.receivedAt)
})

test('queue records credential_placement_refused for an ack delivery the fetch gateway refused', async () => {
	mocks.dispatchWebhookInvocation.mockResolvedValueOnce({
		status: 500,
		body: {
			ok: false,
			error: {
				code: 'execution_failed',
				message:
					'Secret "token" cannot be sent to host "api.example.com" over plain HTTP. (credential_placement_refused, slot "token")',
			},
		},
	})
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	const refused = createQueueMessage('refused', createMessage())
	refused.attempts = lastDeliveryAttempt

	await handleWebhookDispatchQueue(createBatch([refused]), {} as Env)

	expect(queueOutcome(refused)).toEqual(acked)
	expect(mocks.recordWebhookDelivery).toHaveBeenLastCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			httpStatus: 502,
			error: 'credential_placement_refused',
			invocationErrorCode: 'credential_placement_refused',
		}),
	)
})

test.each([
	[408, 1, 30],
	[429, 3, 120],
	[502, webhookDispatchMaxRetries - 3, 1920],
	[599, webhookDispatchMaxRetries, 3600],
])(
	'HTTP %i on attempt %i retries after %i seconds',
	async (status, attempts, delaySeconds) => {
		mocks.dispatchWebhookInvocation.mockResolvedValueOnce({ status, body: {} })
		const message = createQueueMessage('transient', {
			...createMessage(),
			priorAttempts: webhookDispatchMaxRetries,
		})
		message.attempts = attempts

		await handleWebhookDispatchQueue(createBatch([message]), {} as Env)

		expect(message.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds })
		expect(message.ack).not.toHaveBeenCalled()
		expect(mocks.parkDeadLetterMessage).not.toHaveBeenCalled()
		expect(mocks.markAckWebhookDelivery).toHaveBeenCalledWith(
			expect.objectContaining({
				attempts: webhookDispatchMaxRetries + attempts,
			}),
		)
	},
)

test('permanent failed deliveries keep their spilled payload for dead-letter replay', async () => {
	mocks.dispatchWebhookInvocation.mockResolvedValueOnce({
		status: 401,
		body: {},
	})
	const body = {
		...createMessage(),
		payloadKvKey: webhookDispatchPayloadKvKey('user-1', 'delivery-1'),
	}
	const message = createQueueMessage('unauthorized', body)
	const remove = vi.fn()

	await handleWebhookDispatchQueue(createBatch([message]), {
		BUNDLE_ARTIFACTS_KV: {
			get: vi.fn(async () => '{"event":"error"}'),
			delete: remove,
		},
	} as unknown as Env)

	expect(queueOutcome(message)).toEqual(acked)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledWith(
		undefined,
		expect.objectContaining({ bodyJson: JSON.stringify(body) }),
	)
	expect(remove).not.toHaveBeenCalled()
})

test('webhook queue parser rejects malformed isolation and delivery fields', () => {
	const message = createMessage()
	const accepted: Array<WebhookDispatchQueueMessage> = [
		message,
		{ ...message, idempotencyParamsHash: 'ignore' },
		{ ...message, inputMode: 'params' },
		{ ...message, callerIdempotency: true },
	]
	expect(accepted.map(parseWebhookDispatchQueueMessage)).toEqual(accepted)
	const rejected: Array<unknown> = [
		{
			...message,
			endpoint: { ...message.endpoint, userId: '' as OwnerId },
		},
		{ ...message, payloadBytes: -1 },
		{ ...message, params: [] },
		{ ...message, idempotencyParamsHash: 'include' },
		{ ...message, inputMode: 'request' },
		{ ...message, callerIdempotency: false },
	]
	expect(rejected.map(parseWebhookDispatchQueueMessage)).toEqual(
		rejected.map(() => null),
	)
	expect(getWebhookDispatchQueueMessageBytes(message)).toBeLessThan(
		webhookDispatchQueueMessageMaxBytes,
	)
})

test('queue dispatch unwraps params-mode first args and hashes request-mode caller keys', async () => {
	mocks.dispatchWebhookInvocation.mockResolvedValue(handledResponse)
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	const dispatch = async (message: WebhookDispatchQueueMessage) => {
		await expect(processWebhookDispatch(message, {} as Env)).resolves.toBe(
			'terminal',
		)
		return mocks.dispatchWebhookInvocation.mock.lastCall?.[0]
	}

	expect(
		await dispatch(
			withRequestBody(
				JSON.stringify({
					params: { messageId: 'm-1' },
					idempotencyKey: 'evt-1',
				}),
				{ inputMode: 'params' },
			),
		),
	).toMatchObject({ params: { messageId: 'm-1' } })

	const routed = {
		route: 'linkedin/register-video-upload',
		dryRun: false,
		params: { fileSizeBytes: 12 },
	}
	expect(
		await dispatch(
			withRequestBody(JSON.stringify(routed), { inputMode: 'params' }),
		),
	).toMatchObject({ params: routed })

	const uniqueKeyRequestMode = queuedDispatchMessage(createMessage())
	const uniqueKeyCall = await dispatch(uniqueKeyRequestMode)
	expect(uniqueKeyCall).toMatchObject({ params: uniqueKeyRequestMode.params })
	expect(uniqueKeyCall).not.toHaveProperty('idempotencyHashParams')

	const callerKeyRequestMode = queuedDispatchMessage({
		...createMessage(),
		callerIdempotency: true,
		idempotencyKey: 'caller-evt-1',
	})
	expect(await dispatch(callerKeyRequestMode)).toMatchObject({
		params: callerKeyRequestMode.params,
		idempotencyHashParams: { event: 'error' },
	})

	await dispatch(
		withRequestBody('["not","an","object"]', { inputMode: 'params' }),
	)
	expect(mocks.recordWebhookDelivery).toHaveBeenLastCalledWith(
		expect.objectContaining({
			outcome: 'rejected',
			httpStatus: 400,
			error: 'invalid_params',
		}),
	)
})

test('queue hydrates spilled payloads, deletes them after terminal work, and acks a missing spill', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockResolvedValue(handledResponse)
	mocks.recordWebhookDelivery
		.mockResolvedValueOnce(undefined)
		.mockResolvedValueOnce(undefined)
		.mockRejectedValueOnce(new Error('RunLog unavailable'))

	const payloadKvKey = webhookDispatchPayloadKvKey('user-1', 'delivery-1')
	const values = new Map([[payloadKvKey, '{"event":"error","extra":"spill"}']])
	const kv = {
		get: async (key: string) => values.get(key) ?? null,
		delete: async (key: string) => void values.delete(key),
	}
	const spilled = createMessage()
	spilled.params.request.body = ''
	spilled.params.request.json = null
	spilled.payloadKvKey = payloadKvKey
	const missingSpill = (deliveryId: string) =>
		createQueueMessage(deliveryId, {
			...spilled,
			deliveryId,
			idempotencyKey: `webhook:endpoint-1:${deliveryId}`,
			payloadKvKey: webhookDispatchPayloadKvKey('user-1', deliveryId),
		})
	const queued = createQueueMessage('spilled', spilled)
	const missing = missingSpill('delivery-missing')
	const missingRecordFailure = missingSpill('delivery-missing-record')

	await handleWebhookDispatchQueue(
		createBatch([queued, missing, missingRecordFailure]),
		{ BUNDLE_ARTIFACTS_KV: kv } as unknown as Env,
	)

	expect([queued, missing, missingRecordFailure].map(queueOutcome)).toEqual([
		acked,
		acked,
		retried,
	])
	expect(values.has(payloadKvKey)).toBe(false)
	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledTimes(1)
	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledWith(
		expect.objectContaining({
			params: expect.objectContaining({
				request: expect.objectContaining({
					body: '{"event":"error","extra":"spill"}',
					json: { event: 'error', extra: 'spill' },
				}),
			}),
		}),
	)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			error: 'ack_queue_payload_missing',
			invocationId: 'delivery-missing',
		}),
	)
})

test('the consumer marks the accepted row started, then queued with the reason when an attempt fails before the export runs', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation
		.mockRejectedValueOnce(new Error('No such module ".__kody_linked__/x"'))
		.mockResolvedValueOnce({
			status: 503,
			body: { ok: false, error: { code: 'artifact_preparation_failed' } },
		})
	const crashed = createQueueMessage('crashed', createMessage())
	const transient = createQueueMessage('transient', createMessage())

	await handleWebhookDispatchQueue(createBatch([crashed, transient]), {} as Env)

	expect([crashed, transient].map(queueOutcome)).toEqual([retried, retried])
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
	const marks = mocks.markAckWebhookDelivery.mock.calls.map(
		([input]) =>
			[
				input.delivery.deliveryId,
				input.state,
				input.lastError ?? null,
			] as const,
	)
	expect(mocks.startAckWebhookDeliveryAttempt).toHaveBeenCalledTimes(2)
	expect(marks).toEqual([
		[
			'delivery-1',
			'queued',
			'dispatch_processing_failed: No such module ".__kody_linked__/x"',
		],
		['delivery-1', 'queued', 'artifact_preparation_failed'],
	])
})

test('a thrown processing error on the last attempt finishes the row failed instead of waiting for the hold', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockRejectedValueOnce(new Error('boom'))
	const last = {
		...createQueueMessage('last', createMessage()),
		attempts: lastDeliveryAttempt,
	}

	await handleWebhookDispatchQueue(createBatch([last]), {} as Env)

	expect(queueOutcome(last)).toEqual(acked)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			error: 'invocation_retry_exhausted',
			invocationErrorCode: 'dispatch_processing_failed',
			invocationId: 'delivery-1',
			attempts: lastDeliveryAttempt,
		}),
	)
})

test('a redelivered spilled message whose delivery already finished is acked without overwriting the row', async () => {
	mocks.getRunRecord.mockResolvedValueOnce({
		run: { id: 'delivery-1', status: 'success' },
		logs: [],
	})
	const spilled = createMessage()
	spilled.params.request.body = ''
	spilled.params.request.json = null
	const redelivered = createQueueMessage('redelivered', {
		...spilled,
		payloadKvKey: webhookDispatchPayloadKvKey('user-1', 'delivery-1'),
	})
	const kv = { get: vi.fn(async () => null), delete: vi.fn() }

	await handleWebhookDispatchQueue(createBatch([redelivered]), {
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env)

	expect(queueOutcome(redelivered)).toEqual(acked)
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
	expect(mocks.dispatchWebhookInvocation).not.toHaveBeenCalled()
})

test('a delivery whose owner is at the started limit is re-sent with a delay instead of run or retried, and keeps its attempt count', async () => {
	mocks.startAckWebhookDeliveryAttempt
		.mockResolvedValueOnce(false)
		.mockResolvedValueOnce(true)
	mocks.dispatchWebhookInvocation.mockResolvedValueOnce(handledResponse)
	const send =
		vi.fn<(body: unknown, options?: { delaySeconds?: number }) => void>()
	const env = { WEBHOOK_DISPATCH_QUEUE: { send } } as unknown as Env
	const overLimit = {
		...createQueueMessage('over-limit', createMessage()),
		attempts: 3,
	}

	await handleWebhookDispatchQueue(createBatch([overLimit]), env)

	expect(queueOutcome(overLimit)).toEqual(acked)
	expect(mocks.dispatchWebhookInvocation).not.toHaveBeenCalled()
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
	const [resent, options] = send.mock.calls[0] ?? []
	expect(resent).toMatchObject({
		deliveryId: 'delivery-1',
		deferrals: 1,
		priorAttempts: 2,
	})
	expect(options?.delaySeconds).toBeGreaterThanOrEqual(3)
	expect(options?.delaySeconds).toBeLessThanOrEqual(5)
	expect(mocks.markAckWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({ state: 'queued', attempts: 2 }),
	)

	// The re-sent message starts its own queue count; the delivery's does not reset.
	const redelivered = createQueueMessage(
		'redelivered',
		parseWebhookDispatchQueueMessage(resent),
	)
	await handleWebhookDispatchQueue(createBatch([redelivered]), env)

	expect(queueOutcome(redelivered)).toEqual(acked)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({ outcome: 'delivered', attempts: 3 }),
	)
})

test('a deferral that cannot be re-sent retries the original message so the delivery is not lost', async () => {
	consoleError.mockImplementation(() => {})
	mocks.startAckWebhookDeliveryAttempt.mockResolvedValueOnce(false)
	const env = {
		WEBHOOK_DISPATCH_QUEUE: {
			send: vi.fn(async () => {
				throw new Error('queue unavailable')
			}),
		},
	} as unknown as Env
	const overLimit = createQueueMessage('over-limit', createMessage())

	await handleWebhookDispatchQueue(createBatch([overLimit]), env)

	expect(queueOutcome(overLimit)).toEqual(retried)
	expect(mocks.dispatchWebhookInvocation).not.toHaveBeenCalled()
})

test('deferral delay doubles per deferral and stops at five minutes', () => {
	const longest = (deferrals: number) =>
		ownerCapDeferralDelaySeconds(deferrals, () => 1)
	expect([0, 1, 2, 6, 50].map(longest)).toEqual([5, 10, 20, 300, 300])
	expect(ownerCapDeferralDelaySeconds(6, () => 0)).toBe(150)
})

test('a spilled message whose payload is gone is retried, not recorded as missing, when its run record cannot be read', async () => {
	consoleError.mockImplementation(() => {})
	mocks.getRunRecord.mockRejectedValueOnce(new Error('run log unavailable'))
	const spilled = createMessage()
	spilled.params.request.body = ''
	spilled.params.request.json = null
	const redelivered = createQueueMessage('redelivered', {
		...spilled,
		payloadKvKey: webhookDispatchPayloadKvKey('user-1', 'delivery-1'),
	})
	const kv = { get: vi.fn(async () => null), delete: vi.fn() }

	await handleWebhookDispatchQueue(createBatch([redelivered]), {
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env)

	expect(queueOutcome(redelivered)).toEqual(retried)
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
	expect(mocks.dispatchWebhookInvocation).not.toHaveBeenCalled()
})

test('a deferral that was re-sent acks the original even when marking the row deferred fails, so only one live copy remains', async () => {
	consoleError.mockImplementation(() => {})
	mocks.startAckWebhookDeliveryAttempt.mockResolvedValueOnce(false)
	mocks.markAckWebhookDelivery.mockRejectedValueOnce(new Error('run log down'))
	const send = vi.fn(async () => {})
	const overLimit = createQueueMessage('over-limit', createMessage())

	await handleWebhookDispatchQueue(createBatch([overLimit]), {
		WEBHOOK_DISPATCH_QUEUE: { send },
	} as unknown as Env)

	expect(send).toHaveBeenCalledTimes(1)
	expect(queueOutcome(overLimit)).toEqual(acked)
	expect(consoleError).toHaveBeenCalledWith(
		'webhook-dispatch-deferral-mark-failed',
		expect.objectContaining({ queueMessageId: 'over-limit' }),
	)
})

test('an owner at the started limit is never invoked: not on a late deferral, not on the last attempt, and not when the re-send fails', async () => {
	consoleError.mockImplementation(() => {})
	mocks.startAckWebhookDeliveryAttempt.mockResolvedValue(false)
	const send = vi
		.fn<(body: unknown, options?: { delaySeconds?: number }) => Promise<void>>()
		.mockResolvedValueOnce()
		.mockResolvedValueOnce()
		.mockRejectedValueOnce(new Error('queue unavailable'))
	const env = { WEBHOOK_DISPATCH_QUEUE: { send } } as unknown as Env
	const lateDeferral = createQueueMessage('late-deferral', {
		...createMessage(),
		deferrals: 40,
		priorAttempts: 1,
	})
	const lastAttempt = {
		...createQueueMessage('last-attempt', createMessage()),
		attempts: lastDeliveryAttempt,
	}
	const failedResend = createQueueMessage('failed-resend', createMessage())

	await handleWebhookDispatchQueue(
		createBatch([lateDeferral, lastAttempt, failedResend]),
		env,
	)

	expect(mocks.dispatchWebhookInvocation).not.toHaveBeenCalled()
	expect(mocks.startAckWebhookDeliveryAttempt).toHaveBeenCalledTimes(3)
	expect([lateDeferral, lastAttempt, failedResend].map(queueOutcome)).toEqual([
		acked,
		acked,
		retried,
	])
	expect(send.mock.calls.map(([body]) => body)).toEqual([
		expect.objectContaining({ deferrals: 41, priorAttempts: 1 }),
		expect.objectContaining({ priorAttempts: lastDeliveryAttempt - 1 }),
		expect.objectContaining({ deferrals: 1 }),
	])
	expect(send.mock.calls[0]?.[1]?.delaySeconds).toBeLessThanOrEqual(300)
})

test('failed owner deferral and unavailable run record on the last attempt get Activity rows and are parked', async () => {
	consoleError.mockImplementation(() => {})
	mocks.startAckWebhookDeliveryAttempt
		.mockResolvedValueOnce(false)
		.mockResolvedValue(true)
	mocks.getRunRecord.mockRejectedValueOnce(new Error('run log unavailable'))
	const last = (id: string, body: unknown) => ({
		...createQueueMessage(id, body),
		attempts: lastDeliveryAttempt,
	})
	const deferralFailed = last('deferral-failed', createMessage())
	const spilled = createMessage()
	spilled.params.request.body = ''
	spilled.params.request.json = null
	const readFailed = last('read-failed', {
		...spilled,
		payloadKvKey: webhookDispatchPayloadKvKey('user-1', 'delivery-1'),
	})
	const env = {
		WEBHOOK_DISPATCH_QUEUE: {
			send: vi.fn(async () => {
				throw new Error('queue unavailable')
			}),
		},
		BUNDLE_ARTIFACTS_KV: { get: vi.fn(async () => null), delete: vi.fn() },
	} as unknown as Env

	await handleWebhookDispatchQueue(
		createBatch([deferralFailed, readFailed]),
		env,
	)

	expect([deferralFailed, readFailed].map(queueOutcome)).toEqual([acked, acked])
	expect(
		mocks.parkDeadLetterMessage.mock.calls.map(
			([, parked]) => parked.messageId,
		),
	).toEqual(['deferral-failed', 'read-failed'])
	expect(
		mocks.recordWebhookDelivery.mock.calls.map(([input]) => [
			input.error,
			input.invocationErrorCode,
		]),
	).toEqual([
		['invocation_retry_exhausted', 'deferral_send_failed'],
		['invocation_retry_exhausted', 'run_record_read_failed'],
	])
})

test('a last attempt is parked even when the terminal Activity row cannot be written', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockRejectedValueOnce(new Error('boom'))
	mocks.recordWebhookDelivery.mockRejectedValueOnce(new Error('run log down'))
	const last = {
		...createQueueMessage('last', createMessage()),
		attempts: lastDeliveryAttempt,
	}

	await handleWebhookDispatchQueue(createBatch([last]), {} as Env)

	expect(queueOutcome(last)).toEqual(acked)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledBefore(last.ack)
})

test('a failed park on the last attempt leaves the message to the broker DLQ', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockResolvedValueOnce({
		status: 429,
		body: {},
	})
	mocks.parkDeadLetterMessage.mockRejectedValueOnce(
		new Error('APP_DB unavailable'),
	)
	const last = {
		...createQueueMessage('last', createMessage()),
		attempts: lastDeliveryAttempt,
	}

	await handleWebhookDispatchQueue(createBatch([last]), {} as Env)

	expect(last.ack).not.toHaveBeenCalled()
	expect(last.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 3600 })
})

test('a timed out invocation retries with the attempt-based delay', async () => {
	consoleError.mockImplementation(() => {})
	vi.useFakeTimers()
	try {
		mocks.dispatchWebhookInvocation.mockImplementationOnce(
			() => new Promise(() => {}),
		)
		const message = createQueueMessage('timeout', createMessage())
		message.attempts = 2
		const processing = handleWebhookDispatchQueue(
			createBatch([message]),
			{} as Env,
		)
		await vi.advanceTimersByTimeAsync(360_000)
		await processing

		expect(message.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 60 })
		expect(message.ack).not.toHaveBeenCalled()
		expect(mocks.parkDeadLetterMessage).not.toHaveBeenCalled()
	} finally {
		vi.useRealTimers()
	}
})

test('a processing failure is logged once and the export call gets the deadline signal', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockRejectedValueOnce(new Error('boom'))
	const failing = createQueueMessage('failing', createMessage())

	await handleWebhookDispatchQueue(createBatch([failing]), {} as Env)

	expect(queueOutcome(failing)).toEqual(retried)
	expect(
		consoleError.mock.calls.filter(
			([event]) => event === 'webhook-dispatch-queue-processing-failed',
		),
	).toHaveLength(1)
	const [invocation] = mocks.dispatchWebhookInvocation.mock.calls[0] ?? []
	expect(invocation?.signal).toBeInstanceOf(AbortSignal)
})
