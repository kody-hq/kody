import { DeadlineExceededError } from '@kody-internal/shared/with-deadline.ts'
import type * as ServiceModule from '#worker/run-records/service.ts'
import type * as DeliveryModule from './delivery.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { ownerCapDeferralDelaySeconds } from '#worker/owner-cap-deferral.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import {
	handleWebhookDispatchQueue,
	processWebhookDispatch,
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

const mocks = vi.hoisted(() => ({
	dispatchWebhookInvocation: vi.fn(),
	recordWebhookDelivery: vi.fn(),
	markAckWebhookDelivery: vi.fn(),
	startAckWebhookDeliveryAttempt: vi.fn(
		async (..._args: Array<unknown>) => true,
	),
	getRunRecord: vi.fn(
		async (..._args: Array<unknown>): Promise<unknown> => null,
	),
	parkDeadLetterMessage: vi.fn(async (..._args: Array<unknown>) => {}),
}))

vi.mock('#worker/dead-letter/store.ts', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('#worker/dead-letter/store.ts')>()
	return {
		...actual,
		parkDeadLetterMessage: (...args: Array<unknown>) =>
			mocks.parkDeadLetterMessage(...args),
	}
})

vi.mock('#worker/run-records/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof ServiceModule>()
	return {
		...actual,
		getRunRecord: (...args: Array<unknown>) => mocks.getRunRecord(...args),
	}
})

vi.mock('./delivery.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof DeliveryModule>()
	return {
		...actual,
		dispatchWebhookInvocation: (...args: Array<unknown>) =>
			mocks.dispatchWebhookInvocation(...args),
		recordWebhookDelivery: (...args: Array<unknown>) =>
			mocks.recordWebhookDelivery(...args),
		markAckWebhookDelivery: (...args: Array<unknown>) =>
			mocks.markAckWebhookDelivery(...args),
		startAckWebhookDeliveryAttempt: (...args: Array<unknown>) =>
			mocks.startAckWebhookDeliveryAttempt(...args),
		withCurrentEndpointOwner: async (message: unknown) => message,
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

const emptyKvEnv = {
	BUNDLE_ARTIFACTS_KV: {
		get: async () => null,
		put: async () => {},
		delete: async () => {},
	},
} as unknown as Env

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

	const processing = processWebhookDispatch(createMessage(), emptyKvEnv)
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
		emptyKvEnv,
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
	exhausted.attempts = webhookDispatchMaxRetries

	await handleWebhookDispatchQueue(createBatch([exhausted]), emptyKvEnv)

	expect(queueOutcome(exhausted)).toEqual(acked)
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
	const message = createMessage()
	const retry = createQueueMessage('owner-retry', message)
	retry.attempts = 2

	await handleWebhookDispatchQueue(createBatch([retry]), emptyKvEnv)

	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledWith(
		expect.objectContaining({
			idempotencyKey: message.idempotencyKey,
			claimOwner: message.deliveryId,
		}),
	)
	expect(queueOutcome(retry)).toEqual(retried)
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
})

test('exhausted invocation_in_progress without a reclaim time records a visible failed delivery', async () => {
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
	const exhausted = createQueueMessage('in-progress-exhausted', createMessage())
	exhausted.attempts = webhookDispatchMaxRetries

	await handleWebhookDispatchQueue(createBatch([exhausted]), emptyKvEnv)

	expect(queueOutcome(exhausted)).toEqual(acked)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			httpStatus: 502,
			error: 'invocation_retry_exhausted',
			invocationId: 'delivery-1',
			invocationErrorCode: 'invocation_in_progress',
			requirePersistence: true,
			logs: expect.arrayContaining([
				expect.objectContaining({
					level: 'error',
					message: expect.stringMatching(/gave up after/i),
				}),
				expect.objectContaining({
					level: 'error',
					message: 'Invocation error code: invocation_in_progress',
				}),
			]),
		}),
	)
})

test('ack webhooks defer a busy claim until the stale cutoff and ack the replay', async () => {
	mocks.dispatchWebhookInvocation
		.mockResolvedValueOnce({
			status: 409,
			body: {
				ok: false,
				error: {
					code: 'invocation_in_progress',
					message: 'Already processing.',
					details: { reclaimAtMs: Date.now() + 50_500 },
				},
			},
		})
		.mockResolvedValueOnce(handledResponse)
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	const busy = createQueueMessage('busy', createMessage())
	busy.attempts = webhookDispatchMaxRetries

	await handleWebhookDispatchQueue(createBatch([busy]), emptyKvEnv)
	expect(queueOutcome(busy)).toEqual({
		acks: 0,
		retries: [[{ delaySeconds: 51 }]],
	})
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
	expect(mocks.parkDeadLetterMessage).not.toHaveBeenCalled()
	expect(consoleError).not.toHaveBeenCalled()
	expect(mocks.markAckWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({ lastError: 'invocation_reclaim_deferred' }),
	)

	const replay = {
		...createQueueMessage('busy', busy.body),
		attempts: busy.attempts + 1,
	}
	mocks.getRunRecord.mockResolvedValueOnce({
		run: {
			status: 'running',
			metadata: { lastError: 'invocation_reclaim_deferred' },
		},
	})
	await handleWebhookDispatchQueue(createBatch([replay]), emptyKvEnv)
	expect(queueOutcome(replay)).toEqual(acked)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({ outcome: 'delivered' }),
	)
	expect(mocks.parkDeadLetterMessage).not.toHaveBeenCalled()
})

test('over-budget invocation recovery waits for owner admission without losing the deferral marker', async () => {
	const original = createQueueMessage('busy', createMessage())
	original.attempts = webhookDispatchMaxRetries + 1
	const send =
		vi.fn<
			(
				body: WebhookDispatchQueueMessage,
				options: QueueSendOptions,
			) => Promise<void>
		>()
	const env = {
		...emptyKvEnv,
		WEBHOOK_DISPATCH_QUEUE: { send },
	} as unknown as Env
	mocks.getRunRecord.mockResolvedValue({
		run: {
			status: 'running',
			metadata: { lastError: 'invocation_reclaim_deferred' },
		},
	})
	mocks.startAckWebhookDeliveryAttempt
		.mockResolvedValueOnce(false)
		.mockResolvedValueOnce(true)
	mocks.dispatchWebhookInvocation.mockResolvedValueOnce(handledResponse)
	mocks.recordWebhookDelivery.mockResolvedValueOnce(undefined)

	await handleWebhookDispatchQueue(createBatch([original]), env)
	expect(queueOutcome(original)).toEqual(acked)
	expect(mocks.dispatchWebhookInvocation).not.toHaveBeenCalled()
	expect(mocks.markAckWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			attempts: webhookDispatchMaxRetries,
			lastError: 'invocation_reclaim_deferred',
		}),
	)
	expect(send).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			priorAttempts: webhookDispatchMaxRetries,
		}),
		{ delaySeconds: expect.any(Number) },
	)
	expect(send.mock.calls[0]?.[1].delaySeconds).toBeGreaterThanOrEqual(3)
	expect(send.mock.calls[0]?.[1].delaySeconds).toBeLessThanOrEqual(5)

	const resent = createQueueMessage('recovery', send.mock.calls[0]![0])
	await handleWebhookDispatchQueue(createBatch([resent]), env)
	expect(queueOutcome(resent)).toEqual(acked)
	expect(mocks.startAckWebhookDeliveryAttempt).toHaveBeenCalledTimes(2)
	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledOnce()
	expect(mocks.parkDeadLetterMessage).not.toHaveBeenCalled()
})

test('authorization_unavailable retries inside the queue budget, then parks with its body kept and is never rerun automatically', async () => {
	const unavailable = {
		status: 503,
		body: {
			ok: false,
			error: {
				code: 'authorization_unavailable',
				message:
					'Kody could not verify permissions for this request (authorization_unavailable). Retry after 30 seconds.',
			},
		},
	}
	mocks.dispatchWebhookInvocation.mockResolvedValue(unavailable)
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	mocks.parkDeadLetterMessage.mockClear()
	const payloadKvKey = webhookDispatchPayloadKvKey('user-1', 'delivery-1')
	const puts: Array<[string, string, unknown]> = []
	const deletes: Array<string> = []
	const kv = {
		get: async (key: string) =>
			key === payloadKvKey ? '{"event":"error"}' : null,
		put: async (key: string, value: string, options: unknown) =>
			void puts.push([key, value, options]),
		delete: async (key: string) => void deletes.push(key),
	}
	const spilled = { ...createMessage(), payloadKvKey }
	spilled.params = {
		...spilled.params,
		request: { ...spilled.params.request, body: '', json: null },
	}
	const env = { BUNDLE_ARTIFACTS_KV: kv, APP_DB: {} } as unknown as Env

	const early = createQueueMessage('early', spilled)
	await handleWebhookDispatchQueue(createBatch([early]), env)
	expect(queueOutcome(early)).toEqual(retried)
	expect(mocks.parkDeadLetterMessage).not.toHaveBeenCalled()

	const last = createQueueMessage('last', spilled)
	last.attempts = webhookDispatchMaxRetries
	await handleWebhookDispatchQueue(createBatch([last]), env)
	expect(queueOutcome(last)).toEqual(acked)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledTimes(1)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledWith(
		env.APP_DB,
		expect.objectContaining({
			deadLetterQueue: 'kody-webhook-dispatch-dlq',
			messageId: 'last',
			sourceQueue: 'kody-webhook-dispatch',
			bodyJson: JSON.stringify(spilled),
		}),
	)
	expect(puts).toEqual([
		[payloadKvKey, '{"event":"error"}', { expirationTtl: 14 * 24 * 60 * 60 }],
	])
	expect(deletes).not.toContain(payloadKvKey)
	expect(mocks.recordWebhookDelivery).toHaveBeenLastCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			error: 'invocation_retry_exhausted',
			invocationErrorCode: 'authorization_unavailable',
		}),
	)
})

test('a real permission denial is a terminal failure: acked, body deleted, not parked', async () => {
	mocks.dispatchWebhookInvocation.mockResolvedValue({
		status: 500,
		body: {
			ok: false,
			error: {
				code: 'execution_failed',
				message:
					'Kody returned insufficient_scope: your org role does not grant "package:execute".',
			},
		},
	})
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	mocks.parkDeadLetterMessage.mockClear()
	const payloadKvKey = webhookDispatchPayloadKvKey('user-1', 'delivery-1')
	const deletes: Array<string> = []
	const kv = {
		get: async () => '{"event":"error"}',
		delete: async (key: string) => void deletes.push(key),
	}
	const spilled = { ...createMessage(), payloadKvKey }
	const denied = createQueueMessage('denied', spilled)

	await handleWebhookDispatchQueue(createBatch([denied]), {
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env)

	expect(queueOutcome(denied)).toEqual(acked)
	expect(mocks.parkDeadLetterMessage).not.toHaveBeenCalled()
	expect(deletes).toEqual([payloadKvKey])
})

test('a park that fails retries only to park: the retried message never reruns the export', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockClear().mockResolvedValue({
		status: 503,
		body: {
			ok: false,
			error: { code: 'durable_object_reset', message: 'reset' },
		},
	})
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	mocks.parkDeadLetterMessage
		.mockClear()
		.mockRejectedValueOnce(new Error('APP_DB unavailable'))
		.mockResolvedValueOnce(undefined)
	const values = new Map<string, string>()
	const kv = {
		get: async (key: string) => values.get(key) ?? null,
		put: async (key: string, value: string) => void values.set(key, value),
		delete: async (key: string) => void values.delete(key),
	}
	const env = { BUNDLE_ARTIFACTS_KV: kv, APP_DB: {} } as unknown as Env

	const first = createQueueMessage('first', createMessage())
	await handleWebhookDispatchQueue(createBatch([first]), env)
	expect(queueOutcome(first)).toEqual(retried)
	expect(values.size).toBe(1)

	const retry = { ...createQueueMessage('first', createMessage()), attempts: 2 }
	await handleWebhookDispatchQueue(createBatch([retry]), env)
	expect(queueOutcome(retry)).toEqual(acked)
	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledTimes(1)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledTimes(2)
	expect(values.size).toBe(0)
})

test('an attempt past the retry budget records the failure and parks without running the export', async () => {
	mocks.dispatchWebhookInvocation.mockClear()
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	mocks.parkDeadLetterMessage.mockClear().mockResolvedValueOnce(undefined)
	const late = {
		...createQueueMessage('late', createMessage()),
		attempts: webhookDispatchMaxRetries + 1,
	}

	await handleWebhookDispatchQueue(createBatch([late]), emptyKvEnv)

	expect(queueOutcome(late)).toEqual(acked)
	expect(mocks.dispatchWebhookInvocation).not.toHaveBeenCalled()
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			error: 'invocation_retry_exhausted',
			invocationErrorCode: 'retry_budget_exhausted',
		}),
	)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledTimes(1)
})

test.each([
	['success', 0],
	['error', 1],
] as const)(
	'an attempt past the retry budget keeps a finished %s row and does not rerun',
	async (status, parks) => {
		mocks.dispatchWebhookInvocation.mockClear()
		mocks.recordWebhookDelivery.mockClear()
		mocks.parkDeadLetterMessage.mockClear().mockResolvedValue(undefined)
		mocks.getRunRecord.mockResolvedValueOnce({
			run: { status, metadata: {} },
			logs: [],
		})
		const late = {
			...createQueueMessage('late', createMessage()),
			attempts: webhookDispatchMaxRetries + 1,
		}

		await handleWebhookDispatchQueue(createBatch([late]), emptyKvEnv)

		expect(queueOutcome(late)).toEqual(acked)
		expect(mocks.dispatchWebhookInvocation).not.toHaveBeenCalled()
		expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
		expect(mocks.parkDeadLetterMessage).toHaveBeenCalledTimes(parks)
	},
)

test('a DLQ replay runs the export even though its delivery row already failed', async () => {
	mocks.dispatchWebhookInvocation.mockClear().mockResolvedValue(handledResponse)
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	mocks.getRunRecord.mockResolvedValue({
		run: {
			status: 'error',
			errorName: 'invocation_retry_exhausted',
			metadata: {},
		},
		logs: [],
	})
	const kv = { get: async () => null, delete: async () => {} }
	const replay = {
		...createQueueMessage('replay', createMessage()),
		attempts: 2,
	}

	await handleWebhookDispatchQueue(createBatch([replay]), {
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env)

	expect(queueOutcome(replay)).toEqual(acked)
	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledTimes(1)
	mocks.getRunRecord.mockReset().mockResolvedValue(null)
})

test('a park whose pending marker cannot be written still retries so the delivery reaches the DLQ', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockResolvedValue({
		status: 503,
		body: {
			ok: false,
			error: { code: 'durable_object_reset', message: 'reset' },
		},
	})
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	mocks.parkDeadLetterMessage
		.mockClear()
		.mockRejectedValueOnce(new Error('APP_DB unavailable'))
	const message = createQueueMessage('unmarked', createMessage())
	const kv = {
		get: async () => null,
		put: async () => {
			throw new Error('KV unavailable')
		},
		delete: async () => {},
	}

	await handleWebhookDispatchQueue(createBatch([message]), {
		BUNDLE_ARTIFACTS_KV: kv,
	} as unknown as Env)

	expect(queueOutcome(message)).toEqual(retried)
})

test('a saved result that cannot be returned is a terminal failure, not parked', async () => {
	mocks.dispatchWebhookInvocation.mockResolvedValue({
		status: 500,
		body: {
			ok: false,
			error: {
				code: 'idempotency_response_unavailable',
				message: 'Stored package invocation response is unavailable.',
			},
		},
	})
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	mocks.parkDeadLetterMessage.mockClear()
	const replayed = createQueueMessage('replayed', createMessage())

	await handleWebhookDispatchQueue(createBatch([replayed]), emptyKvEnv)

	expect(queueOutcome(replayed)).toEqual(acked)
	expect(mocks.parkDeadLetterMessage).not.toHaveBeenCalled()
})

test('queue retries pre-execution conflict codes and records failed invokes with logs', async () => {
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

	await handleWebhookDispatchQueue(createBatch([conflict, failed]), emptyKvEnv)

	expect([conflict, failed].map(queueOutcome)).toEqual([retried, acked])
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledTimes(1)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			httpStatus: 502,
			error: 'invocation_status_500',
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
					message: 'Webhook export invocation failed with HTTP 500.',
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

	await handleWebhookDispatchQueue(createBatch([refused]), emptyKvEnv)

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
		await expect(processWebhookDispatch(message, emptyKvEnv)).resolves.toBe(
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
		.mockResolvedValueOnce({
			status: 503,
			body: { ok: false, error: { code: 'storage_moving' } },
		})
	const crashed = createQueueMessage('crashed', createMessage())
	const transient = createQueueMessage('transient', createMessage())
	const moving = createQueueMessage('moving', createMessage())

	await handleWebhookDispatchQueue(
		createBatch([crashed, transient, moving]),
		emptyKvEnv,
	)

	expect([crashed, transient, moving].map(queueOutcome)).toEqual([
		retried,
		retried,
		retried,
	])
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
	const marks = mocks.markAckWebhookDelivery.mock.calls.map(
		([input]) =>
			[
				input.delivery.deliveryId,
				input.state,
				input.lastError ?? null,
			] as const,
	)
	expect(mocks.startAckWebhookDeliveryAttempt).toHaveBeenCalledTimes(3)
	expect(marks).toEqual([
		[
			'delivery-1',
			'queued',
			'dispatch_processing_failed: No such module ".__kody_linked__/x"',
		],
		['delivery-1', 'queued', 'artifact_preparation_failed'],
		['delivery-1', 'queued', 'storage_moving'],
	])
})

test('a thrown processing error on the last attempt finishes the row failed instead of waiting for the hold', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockRejectedValueOnce(new Error('boom'))
	const last = {
		...createQueueMessage('last', createMessage()),
		attempts: webhookDispatchMaxRetries,
	}

	await handleWebhookDispatchQueue(createBatch([last]), emptyKvEnv)

	expect(queueOutcome(last)).toEqual(acked)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			error: 'invocation_retry_exhausted',
			invocationErrorCode: 'dispatch_processing_failed',
			invocationId: 'delivery-1',
			attempts: webhookDispatchMaxRetries,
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
		attempts: webhookDispatchMaxRetries,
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
		expect.objectContaining({ priorAttempts: webhookDispatchMaxRetries - 1 }),
		expect.objectContaining({ deferrals: 1 }),
	])
	expect(send.mock.calls[0]?.[1]?.delaySeconds).toBeLessThanOrEqual(300)
})

test('every retry on the last attempt ends in a terminal Activity row instead of a silent dead letter', async () => {
	consoleError.mockImplementation(() => {})
	mocks.startAckWebhookDeliveryAttempt
		.mockResolvedValueOnce(false)
		.mockResolvedValue(true)
	mocks.getRunRecord.mockRejectedValueOnce(new Error('run log unavailable'))
	const last = (id: string, body: unknown) => ({
		...createQueueMessage(id, body),
		attempts: webhookDispatchMaxRetries,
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
		mocks.recordWebhookDelivery.mock.calls.map(([input]) => [
			input.error,
			input.invocationErrorCode,
		]),
	).toEqual([
		['invocation_retry_exhausted', 'deferral_send_failed'],
		['invocation_retry_exhausted', 'run_record_read_failed'],
	])
})

test('a last attempt whose terminal row cannot be written is retried, not acked', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockRejectedValueOnce(new Error('boom'))
	mocks.recordWebhookDelivery.mockRejectedValueOnce(new Error('run log down'))
	const last = {
		...createQueueMessage('last', createMessage()),
		attempts: webhookDispatchMaxRetries,
	}

	await handleWebhookDispatchQueue(createBatch([last]), emptyKvEnv)

	expect(queueOutcome(last)).toEqual(retried)
})

test('a processing failure is logged once and the export call gets the deadline signal', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockRejectedValueOnce(new Error('boom'))
	const failing = createQueueMessage('failing', createMessage())

	await handleWebhookDispatchQueue(createBatch([failing]), emptyKvEnv)

	expect(queueOutcome(failing)).toEqual(retried)
	expect(
		consoleError.mock.calls.filter(
			([event]) => event === 'webhook-dispatch-queue-processing-failed',
		),
	).toHaveLength(1)
	const [invocation] = mocks.dispatchWebhookInvocation.mock.calls[0] ?? []
	expect(invocation?.signal).toBeInstanceOf(AbortSignal)
})

test('an invoke past its deadline cancels the run, records it, and parks without a rerun', async () => {
	vi.useFakeTimers()
	consoleError.mockImplementation(() => {})
	let cancelled = false
	mocks.dispatchWebhookInvocation.mockImplementation(
		({ signal }: { signal: AbortSignal }) =>
			new Promise((resolve) => {
				signal.addEventListener('abort', () =>
					setTimeout(() => {
						cancelled = true
						resolve({ status: 500, body: { ok: false } })
					}, 5_000),
				)
			}),
	)
	mocks.recordWebhookDelivery.mockResolvedValue(undefined)
	const env = { ...emptyKvEnv, APP_DB: {} } as unknown as Env
	const slow = createQueueMessage('slow', createMessage())

	const handling = handleWebhookDispatchQueue(createBatch([slow]), env)
	await vi.advanceTimersByTimeAsync(360_000)
	expect(cancelled).toBe(false)
	expect(mocks.recordWebhookDelivery).not.toHaveBeenCalled()
	await vi.advanceTimersByTimeAsync(5_000)
	await handling
	vi.useRealTimers()

	expect(cancelled).toBe(true)
	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledTimes(1)
	expect(mocks.recordWebhookDelivery).toHaveBeenCalledWith(
		expect.objectContaining({
			outcome: 'failed',
			httpStatus: 504,
			error: 'invocation_deadline_exceeded',
			logs: [
				expect.objectContaining({
					message: expect.stringContaining(
						'after the 6 minute webhook dispatch deadline',
					),
				}),
			],
		}),
	)
	expect(mocks.parkDeadLetterMessage).toHaveBeenCalledTimes(1)
	expect(queueOutcome(slow)).toEqual(acked)
	expect(consoleError.mock.calls.map(([event]) => event as string)).toEqual([
		'webhook-dispatch-invoke-deadline-exceeded',
	])
})

test('a shorter inner deadline inside the invoke keeps the normal retry', async () => {
	consoleError.mockImplementation(() => {})
	mocks.dispatchWebhookInvocation.mockRejectedValueOnce(
		new DeadlineExceededError('package invocation: release claim', 150_000),
	)
	const failing = createQueueMessage('inner', createMessage())

	await handleWebhookDispatchQueue(createBatch([failing]), emptyKvEnv)

	expect(queueOutcome(failing)).toEqual(retried)
	expect(mocks.parkDeadLetterMessage).not.toHaveBeenCalled()
})
