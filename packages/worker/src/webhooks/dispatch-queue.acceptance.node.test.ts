import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parse } from 'jsonc-parser'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { getParkedDeadLetterMessage } from '#worker/dead-letter/store.ts'
import { handleQueueBatch } from '#worker/queue-handler.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { silenceExpectedConsoleErrors } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	createWebhookDispatchQueueMessage,
	type WebhookDispatchQueueMessage,
} from './dispatch-queue-producer.ts'
import {
	dispatchWebhookInvocation,
	recordWebhookDelivery,
	startAckWebhookDeliveryAttempt,
	markAckWebhookDelivery,
} from './delivery.ts'

import * as Effect from 'effect/Effect'

vi.mock(import('./delivery.ts'), async (importOriginal) => ({
	...(await importOriginal()),
	dispatchWebhookInvocation: vi.fn(),
	recordWebhookDelivery: vi.fn(),
	startAckWebhookDeliveryAttempt: vi.fn(),
	markAckWebhookDelivery: vi.fn(),
}))

const dispatch = vi.mocked(dispatchWebhookInvocation)
const queue = 'kody-webhook-dispatch'
const deadLetterQueue = 'kody-webhook-dispatch-dlq'
const config: {
	env: {
		production: {
			queues: { consumers: Array<{ queue: string; max_retries: number }> }
		}
	}
} = parse(
	readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8'),
)
const configQueue = config.env.production.queues.consumers.find(
	(consumer) => consumer.queue === queue,
)
if (!configQueue) throw new Error(`Missing queue consumer for ${queue}`)
const maxRetries = configQueue.max_retries

beforeEach(() => {
	vi.mocked(recordWebhookDelivery).mockImplementation((input) =>
		Effect.succeed({
			id: input.invocationId ?? 'fixture-run-id',
			userId: input.endpoint.userId,
			startedAt: input.startedAt,
			persistence: 'eager',
			context: { surface: 'webhook', name: input.endpoint.webhookName },
		}),
	)
	vi.mocked(startAckWebhookDeliveryAttempt).mockImplementation(() =>
		Effect.succeed(true),
	)
	vi.mocked(markAckWebhookDelivery).mockImplementation(() =>
		Effect.succeed(true),
	)
})

let sqlite: DatabaseSync | undefined
afterEach(() => {
	sqlite?.close()
	sqlite = undefined
	vi.useRealTimers()
})

function respond(status: number) {
	dispatch.mockImplementation(() =>
		Effect.succeed({ status, body: { result: null }, request: null }),
	)
}

function message(attempts = 1, priorAttempts?: number) {
	const timestamp = new Date('2026-01-15T12:00:00Z')
	const receivedAt = timestamp.toISOString()
	const packageKodyId = '@fixture/package'
	const body: WebhookDispatchQueueMessage = {
		...createWebhookDispatchQueueMessage({
			endpoint: {
				id: 'fixture-endpoint',
				userId: ownerIdFromStored('a'.repeat(64)),
				packageId: 'fixture-package',
				webhookName: 'events',
			},
			packageKodyId,
			exportName: 'handleEvent',
			params: {
				webhook: { packageKodyId, name: 'events', receivedAt },
				request: {
					method: 'POST',
					contentType: 'application/json',
					headers: {},
					body: '{"demo":true}',
					json: null,
				},
			},
			idempotencyKey: 'fixture-idempotency-key',
			deliveryId: 'fixture-webhook-delivery',
			payloadBytes: 13,
			receivedAt,
		}),
		...(priorAttempts === undefined ? {} : { priorAttempts }),
	}
	return {
		id: `queue-msg-${attempts}`,
		timestamp,
		attempts,
		ack: vi.fn(),
		retry: vi.fn(),
		body,
	}
}

function queueHarness() {
	const db = new DatabaseSync(':memory:')
	sqlite = db
	applyAllMigrations(db, new URL('../../migrations/', import.meta.url))
	const APP_DB = createD1FromSqlite(db)
	const env = { APP_DB } as Env
	const ctx = {
		waitUntil: vi.fn(),
		passThroughOnException: vi.fn(),
	} as unknown as ExecutionContext
	return {
		db,
		consume(msg: Message<unknown>) {
			const batch = {
				queue,
				messages: [msg],
				metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
				ackAll: vi.fn(),
				retryAll: vi.fn(),
			}
			return Effect.runPromise(handleQueueBatch(batch, env, ctx))
		},
		read(msg: Message<unknown>) {
			return Effect.runPromise(
				getParkedDeadLetterMessage(APP_DB, {
					deadLetterQueue,
					messageId: msg.id,
				}),
			)
		},
	}
}

async function expectRetry(attempts: number, delaySeconds: number) {
	const harness = queueHarness()
	const msg = message(attempts)
	await harness.consume(msg)
	expect(dispatch).toHaveBeenCalledOnce()
	expect(msg.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds })
	expect(msg.ack).not.toHaveBeenCalled()
	expect(await harness.read(msg)).toBeNull()
}

test('the worker queue router runs and acknowledges a successful webhook', async () => {
	respond(200)
	const harness = queueHarness()
	const msg = message()
	await harness.consume(msg)
	expect(dispatch).toHaveBeenCalledOnce()
	expect(msg.ack).toHaveBeenCalledOnce()
	expect(msg.retry).not.toHaveBeenCalled()
	expect(await harness.read(msg)).toBeNull()
})

test('404 is parked through the dead-letter store before ack and does not retry', async () => {
	respond(404)
	const harness = queueHarness()
	const msg = message()
	let parkedAtAck: unknown
	msg.ack.mockImplementation(() => {
		parkedAtAck = harness.db
			.prepare(
				'SELECT message_id FROM dead_letter_messages WHERE message_id = ?',
			)
			.get(msg.id)
	})
	await harness.consume(msg)
	expect(msg.ack).toHaveBeenCalledOnce()
	expect(msg.retry).not.toHaveBeenCalled()
	expect(parkedAtAck).toMatchObject({ message_id: msg.id })
	expect(await harness.read(msg)).toMatchObject({
		messageId: msg.id,
		sourceQueue: queue,
		deadLetterQueue,
		status: 'parked',
	})
})

test.each([408, 429, 503])(
	'HTTP %i is retried with the 30-second base delay',
	async (status) => {
		respond(status)
		await expectRetry(1, 30)
	},
)

test('the fourth attempt retries after 240 seconds', async () => {
	respond(500)
	await expectRetry(4, 240)
})

test('the penultimate attempt retries with a delay capped at one hour', async () => {
	respond(502)
	await expectRetry(maxRetries, 3600)
})

test('a rejected outbound invocation retries with attempt-scaled delay', async () => {
	silenceExpectedConsoleErrors([/^webhook-dispatch-/])
	dispatch.mockImplementation(() =>
		Effect.fail(new TypeError('simulated network failure')),
	)
	await expectRetry(2, 60)
})

test('an outbound invocation that never settles times out and retries', async () => {
	vi.useFakeTimers()
	silenceExpectedConsoleErrors([/^webhook-dispatch-/])
	dispatch.mockImplementation(() => Effect.never)
	const harness = queueHarness()
	const msg = message(3)
	const completion = harness.consume(msg)
	await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
	await completion
	expect(dispatch).toHaveBeenCalledOnce()
	expect(msg.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 120 })
	expect(msg.ack).not.toHaveBeenCalled()
	expect(await harness.read(msg)).toBeNull()
})

test('a transient failure on the broker’s final configured attempt dead-letters instead', async () => {
	respond(503)
	const harness = queueHarness()
	const msg = message(1 + maxRetries)
	await harness.consume(msg)
	expect(dispatch).toHaveBeenCalledOnce()
	expect(msg.retry).not.toHaveBeenCalled()
	expect(msg.ack).toHaveBeenCalledOnce()
	expect(await harness.read(msg)).toMatchObject({
		status: 'parked',
		attempts: 1 + maxRetries,
	})
})

test('already-used delivery attempts still count after a queue deferral', async () => {
	respond(502)
	const harness = queueHarness()
	const msg = message(2, maxRetries - 1)
	await harness.consume(msg)
	expect(dispatch).toHaveBeenCalledOnce()
	expect(msg.retry).not.toHaveBeenCalled()
	expect(msg.ack).toHaveBeenCalledOnce()
	expect(await harness.read(msg)).toMatchObject({
		status: 'parked',
		attempts: 1 + maxRetries,
	})
})

test('a failed dead-letter write keeps the message recoverable until parking succeeds', async () => {
	respond(404)
	silenceExpectedConsoleErrors([/^webhook-dispatch-/])
	const harness = queueHarness()
	harness.db.exec(`
		CREATE TRIGGER fail_parking BEFORE INSERT ON dead_letter_messages
		BEGIN
			SELECT RAISE(ABORT, 'temporary dead-letter write failure');
		END;
	`)
	const first = message()
	await harness.consume(first)
	expect(first.ack).not.toHaveBeenCalled()
	expect(first.retry).toHaveBeenCalledExactlyOnceWith({ delaySeconds: 30 })
	expect(await harness.read(first)).toBeNull()
	harness.db.exec('DROP TRIGGER fail_parking')
	const redelivered = { ...message(2), id: first.id }
	await harness.consume(redelivered)
	expect(redelivered.ack).toHaveBeenCalledOnce()
	expect(redelivered.retry).not.toHaveBeenCalled()
	expect(await harness.read(redelivered)).toMatchObject({ status: 'parked' })
})
