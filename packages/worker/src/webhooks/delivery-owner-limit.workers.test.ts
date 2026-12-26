import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { afterEach, expect, test, vi } from 'vitest'
import { getRunRecord } from '#worker/run-records/service.ts'
import type * as DeliveryModule from './delivery.ts'
import {
	type AckWebhookDelivery,
	markAckWebhookDelivery,
	recordWebhookDelivery,
	startAckWebhookDeliveryAttempt,
	webhookAckOwnerStartedLimit,
	webhookAckQueuedHoldMs,
	webhookAckStartedHoldMs,
} from './delivery.ts'
import { storeWebhookDispatchPayload } from './dispatch-payload-store.ts'
import { handleWebhookDispatchQueue } from './dispatch-queue.ts'
import {
	createWebhookDispatchQueueMessage,
	withSpilledWebhookDispatchPayload,
} from './dispatch-queue-producer.ts'

const mocks = vi.hoisted(() => ({ dispatchWebhookInvocation: vi.fn() }))

vi.mock('./delivery.ts', async (importOriginal) => ({
	...(await importOriginal<typeof DeliveryModule>()),
	dispatchWebhookInvocation: (...args: Array<unknown>) =>
		mocks.dispatchWebhookInvocation(...args),
}))

afterEach(() => {
	vi.useRealTimers()
})

function deliveryFor(owner: string, deliveryId: string): AckWebhookDelivery {
	return {
		endpoint: {
			id: `endpoint-${owner}`,
			userId: ownerIdFromStored(owner),
			packageId: 'package-1',
			webhookName: 'github-merge',
		},
		kodyId: 'ship-pr',
		deliveryId,
		payloadBytes: 10,
		receivedAt: new Date().toISOString(),
	}
}

async function deliveryState(delivery: AckWebhookDelivery) {
	const record = await getRunRecord({
		env,
		userId: delivery.endpoint.userId,
		runId: delivery.deliveryId,
	})
	return record?.run.metadata?.['state'] ?? null
}

test('an owner at the started limit cannot start another delivery until one is requeued, and other owners are unaffected', async () => {
	const owner = `owner-limit-${crypto.randomUUID()}`
	const started = Array.from({ length: webhookAckOwnerStartedLimit }, (_, i) =>
		deliveryFor(owner, `started-${i}`),
	)
	for (const delivery of started) {
		expect(await startAckWebhookDeliveryAttempt({ env, delivery })).toBe(true)
	}

	const waiting = deliveryFor(owner, 'waiting')
	await markAckWebhookDelivery({
		env,
		delivery: waiting,
		state: 'accepted',
		holdMs: webhookAckQueuedHoldMs,
	})
	expect(await startAckWebhookDeliveryAttempt({ env, delivery: waiting })).toBe(
		false,
	)
	expect(await deliveryState(waiting)).toBe('accepted')

	// A redelivery of an already started delivery keeps its own slot.
	expect(
		await startAckWebhookDeliveryAttempt({ env, delivery: started[0]! }),
	).toBe(true)

	const otherOwner = deliveryFor(`owner-other-${crypto.randomUUID()}`, 'other')
	expect(
		await startAckWebhookDeliveryAttempt({ env, delivery: otherOwner }),
	).toBe(true)

	await markAckWebhookDelivery({
		env,
		delivery: started[0]!,
		state: 'queued',
		holdMs: webhookAckQueuedHoldMs,
	})
	expect(await startAckWebhookDeliveryAttempt({ env, delivery: waiting })).toBe(
		true,
	)
	expect(await deliveryState(waiting)).toBe('started')
})

test('started deliveries whose consumer was killed stop counting once their hold lapses', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const owner = `owner-killed-${crypto.randomUUID()}`
	for (let i = 0; i < webhookAckOwnerStartedLimit; i += 1) {
		await startAckWebhookDeliveryAttempt({
			env,
			delivery: deliveryFor(owner, `killed-${i}`),
		})
	}
	const next = deliveryFor(owner, 'next')
	expect(await startAckWebhookDeliveryAttempt({ env, delivery: next })).toBe(
		false,
	)

	vi.setSystemTime(Date.now() + webhookAckStartedHoldMs + 1_000)

	expect(await startAckWebhookDeliveryAttempt({ env, delivery: next })).toBe(
		true,
	)
})

test('accepted deliveries healed to interrupted while they waited take a slot when they finally start', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	const owner = `owner-healed-${crypto.randomUUID()}`
	const waited = Array.from({ length: webhookAckOwnerStartedLimit }, (_, i) =>
		deliveryFor(owner, `waited-${i}`),
	)
	for (const delivery of waited) {
		await markAckWebhookDelivery({
			env,
			delivery,
			state: 'accepted',
			holdMs: webhookAckQueuedHoldMs,
		})
	}

	vi.setSystemTime(Date.now() + webhookAckQueuedHoldMs + 1_000)
	for (const delivery of waited) {
		const record = await getRunRecord({
			env,
			userId: delivery.endpoint.userId,
			runId: delivery.deliveryId,
		})
		expect(record?.run.status).toBe('error')
	}

	for (const delivery of waited) {
		expect(await startAckWebhookDeliveryAttempt({ env, delivery })).toBe(true)
		const record = await getRunRecord({
			env,
			userId: delivery.endpoint.userId,
			runId: delivery.deliveryId,
		})
		expect(record?.run.status).toBe('running')
		expect(record?.run.metadata?.['state']).toBe('started')
	}

	expect(
		await startAckWebhookDeliveryAttempt({
			env,
			delivery: deliveryFor(owner, 'next'),
		}),
	).toBe(false)
})

test('a redelivery of a finished delivery leaves its recorded outcome in place', async () => {
	const delivery = deliveryFor(`owner-finished-${crypto.randomUUID()}`, 'done')
	expect(await startAckWebhookDeliveryAttempt({ env, delivery })).toBe(true)
	await recordWebhookDelivery({
		env,
		endpoint: delivery.endpoint,
		kodyId: delivery.kodyId,
		outcome: 'delivered',
		httpStatus: 200,
		payloadBytes: delivery.payloadBytes,
		invocationId: delivery.deliveryId,
		startedAt: new Date().toISOString(),
		receivedAt: delivery.receivedAt,
		requirePersistence: true,
	})

	expect(await startAckWebhookDeliveryAttempt({ env, delivery })).toBe(true)

	const record = await getRunRecord({
		env,
		userId: delivery.endpoint.userId,
		runId: delivery.deliveryId,
	})
	expect(record?.run.status).toBe('success')
	expect(record?.run.metadata?.['state']).toBe('succeeded')
})

test('a spilled delivery queued before a package transfer survives waiting behind the new owner and runs once in its workspace', async () => {
	const oldOwner = `owner-before-${crypto.randomUUID()}`
	const newOwner = `owner-after-${crypto.randomUUID()}`
	const delivery = deliveryFor(oldOwner, crypto.randomUUID())
	const { endpoint, deliveryId, kodyId, receivedAt } = delivery
	const body = JSON.stringify({ padding: 'x'.repeat(130_000) })
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS webhook_endpoints (
			id TEXT PRIMARY KEY, user_id TEXT NOT NULL, deleted_at TEXT
		)`,
	).run()
	await env.APP_DB.prepare(
		`INSERT INTO webhook_endpoints (id, user_id) VALUES (?, ?)`,
	)
		.bind(endpoint.id, newOwner)
		.run()
	const payloadKvKey = await storeWebhookDispatchPayload({
		kv: env.BUNDLE_ARTIFACTS_KV,
		userId: oldOwner,
		deliveryId,
		body,
	})
	const queued = withSpilledWebhookDispatchPayload(
		createWebhookDispatchQueueMessage({
			endpoint,
			packageKodyId: kodyId,
			exportName: './handle',
			params: {
				webhook: {
					packageKodyId: kodyId,
					name: endpoint.webhookName,
					receivedAt,
				},
				request: {
					method: 'POST',
					contentType: 'application/json',
					headers: {},
					body,
					json: null,
				},
			},
			idempotencyKey: `webhook:${endpoint.id}:${deliveryId}`,
			deliveryId,
			payloadBytes: body.length,
			receivedAt,
		}),
		payloadKvKey,
	)
	const running = Array.from({ length: webhookAckOwnerStartedLimit }, (_, i) =>
		deliveryFor(newOwner, `running-${i}`),
	)
	for (const started of running) {
		await startAckWebhookDeliveryAttempt({ env, delivery: started })
	}
	mocks.dispatchWebhookInvocation.mockResolvedValue({
		status: 200,
		body: { ok: true, result: null },
		request: null,
	})
	const send = vi.fn(async (_body: unknown) => {})
	const deliver = async (messageBody: unknown, attempts: number) => {
		const message = {
			id: crypto.randomUUID(),
			timestamp: new Date(),
			body: messageBody,
			attempts,
			ack: vi.fn(),
			retry: vi.fn(),
		}
		await handleWebhookDispatchQueue(
			{ messages: [message] } as unknown as MessageBatch<unknown>,
			{
				APP_DB: env.APP_DB,
				BUNDLE_ARTIFACTS_KV: env.BUNDLE_ARTIFACTS_KV,
				RUN_LOG: env.RUN_LOG,
				WEBHOOK_DISPATCH_QUEUE: { send },
			} as unknown as Env,
		)
		expect(message.ack).toHaveBeenCalledTimes(1)
		expect(message.retry).not.toHaveBeenCalled()
	}

	// Two deferrals in a row: the counters must carry across each re-send.
	await deliver(queued, 3)
	await deliver(send.mock.calls[0]?.[0], 1)
	expect(mocks.dispatchWebhookInvocation).not.toHaveBeenCalled()
	expect(send).toHaveBeenCalledTimes(2)
	expect(send.mock.calls[1]?.[0]).toMatchObject({
		deferrals: 2,
		priorAttempts: 2,
	})

	await markAckWebhookDelivery({
		env,
		delivery: running[0]!,
		state: 'queued',
		holdMs: webhookAckQueuedHoldMs,
	})
	await deliver(send.mock.calls[1]?.[0], 1)

	expect(mocks.dispatchWebhookInvocation).toHaveBeenCalledTimes(1)
	expect(mocks.dispatchWebhookInvocation.mock.calls[0]?.[0]).toMatchObject({
		endpoint: { id: endpoint.id, userId: newOwner },
		params: { request: { body } },
	})
	const landed = await getRunRecord({
		env,
		userId: ownerIdFromStored(newOwner),
		runId: deliveryId,
	})
	expect(landed?.run.status).toBe('success')
	expect(await deliveryState(delivery)).toBeNull()
	expect(await env.BUNDLE_ARTIFACTS_KV.get(payloadKvKey)).toBeNull()
})
