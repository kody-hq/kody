import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import { runEdge } from './edge.ts'
import { type QueueDisposition, settleQueueBatch } from './queue.ts'

class TestFailure extends Data.TaggedError('TestFailure')<{
	readonly message: string
}> {}

function queueMessage(
	id: string,
	options: {
		ack?: () => void
		retry?: (options?: { delaySeconds?: number }) => void
	} = {},
) {
	const calls: Array<string> = []
	return {
		id,
		calls,
		ack: options.ack ?? (() => calls.push('ack')),
		retry:
			options.retry ??
			((retryOptions?: { delaySeconds?: number }) =>
				calls.push(`retry:${retryOptions?.delaySeconds}`)),
	}
}

test('every message in a partially failing batch is settled exactly once', async () => {
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
	const messages = ['ok', 'throws', 'retry', 'fallback-throws'].map((id) =>
		queueMessage(id),
	)
	await runEdge(
		settleQueueBatch({
			consumer: 'test',
			messages,
			failureRetryDelaySeconds: 9,
			decide: (message): Effect.Effect<QueueDisposition, TestFailure> => {
				if (message.id === 'ok') return Effect.succeed({ kind: 'ack' })
				if (message.id === 'retry') {
					return Effect.succeed({ kind: 'retry', delaySeconds: 3 })
				}
				return Effect.fail(new TestFailure({ message: message.id }))
			},
			onDecideFailure: (message) =>
				message.id === 'fallback-throws'
					? Effect.die(new TestFailure({ message: 'fallback' }))
					: Effect.succeed({ kind: 'retry', delaySeconds: 5 }),
		}),
	)
	expect(messages.map((message) => message.calls)).toEqual([
		['ack'],
		['retry:5'],
		['retry:3'],
		['retry:9'],
	])
	expect(consoleError).toHaveBeenCalledWith(
		'test-failure-handling-failed',
		expect.objectContaining({ queueMessageId: 'fallback-throws' }),
	)
	consoleError.mockRestore()
})

test('retry delays clamp to what Cloudflare Queues accepts', async () => {
	const messages = ['nan', 'negative', 'fraction', 'huge'].map((id) =>
		queueMessage(id),
	)
	const delays: Record<string, number> = {
		nan: Number.NaN,
		negative: -5,
		fraction: 1.2,
		huge: 10 ** 9,
	}
	await runEdge(
		settleQueueBatch({
			consumer: 'test',
			messages,
			failureRetryDelaySeconds: 1,
			decide: (message) =>
				Effect.succeed({
					kind: 'retry',
					delaySeconds: delays[message.id]!,
				}),
			onDecideFailure: () => Effect.succeed({ kind: 'retry', delaySeconds: 1 }),
		}),
	)
	expect(messages.map((message) => message.calls)).toEqual([
		['retry:0'],
		['retry:0'],
		['retry:2'],
		[`retry:${12 * 60 * 60}`],
	])
})

test('throwing ack and retry methods are reported without stopping the batch', async () => {
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
	const messages = [
		queueMessage('ack-throws', {
			ack: () => {
				throw new Error('ack failed')
			},
		}),
		queueMessage('retry-throws', {
			retry: () => {
				throw new Error('retry failed')
			},
		}),
		queueMessage('later'),
	]
	await runEdge(
		settleQueueBatch({
			consumer: 'test',
			messages,
			failureRetryDelaySeconds: 1,
			decide: (message) => {
				if (message.id === 'ack-throws') {
					return Effect.succeed({
						kind: 'ack',
						afterAck: Effect.sync(() => {
							message.calls.push('after-ack')
						}),
					})
				}
				if (message.id === 'retry-throws') {
					return Effect.succeed({ kind: 'retry', delaySeconds: 2 })
				}
				return Effect.succeed({ kind: 'ack' })
			},
			onDecideFailure: () => Effect.succeed({ kind: 'retry', delaySeconds: 1 }),
		}),
	)
	expect(messages[0]?.calls).toEqual([])
	expect(messages[2]?.calls).toEqual(['ack'])
	expect(consoleError).toHaveBeenCalledTimes(2)
	expect(consoleError).toHaveBeenCalledWith(
		'test-settle-failed',
		expect.objectContaining({ queueMessageId: 'ack-throws' }),
	)
	expect(consoleError).toHaveBeenCalledWith(
		'test-settle-failed',
		expect.objectContaining({ queueMessageId: 'retry-throws' }),
	)
	consoleError.mockRestore()
})

test('afterAck runs only after ack and its failure is reported, not raised', async () => {
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
	const message = queueMessage('m')
	await runEdge(
		settleQueueBatch({
			consumer: 'test',
			messages: [message],
			failureRetryDelaySeconds: 9,
			decide: () =>
				Effect.succeed({
					kind: 'ack',
					afterAck: Effect.sync(() => message.calls.push('cleanup')).pipe(
						Effect.andThen(
							Effect.fail(new TestFailure({ message: 'cleanup failed' })),
						),
					),
				}),
			onDecideFailure: () => Effect.succeed({ kind: 'retry', delaySeconds: 1 }),
		}),
	)
	expect(message.calls).toEqual(['ack', 'cleanup'])
	expect(consoleError).toHaveBeenCalledWith(
		'test-after-ack-failed',
		expect.objectContaining({ queueMessageId: 'm' }),
	)
	consoleError.mockRestore()
})

test('concurrency defaults to one, floors finite values, and treats non-finite as one', async () => {
	for (const [concurrency, expected] of [
		[undefined, 1],
		[2, 2],
		[2.5, 2],
		[0, 1],
		[Number.NaN, 1],
		[Number.POSITIVE_INFINITY, 1],
	] as const) {
		let inFlight = 0
		let peak = 0
		await runEdge(
			settleQueueBatch({
				consumer: 'test',
				messages: ['a', 'b', 'c', 'd', 'e'].map((id) => queueMessage(id)),
				failureRetryDelaySeconds: 1,
				concurrency,
				decide: () =>
					Effect.sync(() => {
						inFlight += 1
						peak = Math.max(peak, inFlight)
					}).pipe(
						Effect.andThen(Effect.yieldNow),
						Effect.andThen(
							Effect.sync(() => {
								inFlight -= 1
								return { kind: 'ack' } as const
							}),
						),
					),
				onDecideFailure: () =>
					Effect.succeed({ kind: 'retry', delaySeconds: 1 }),
			}),
		)
		expect(peak).toBe(expected)
	}
})

test('an empty batch completes', async () => {
	await expect(
		runEdge(
			settleQueueBatch({
				consumer: 'test',
				messages: [],
				failureRetryDelaySeconds: 1,
				decide: () => Effect.succeed({ kind: 'ack' }),
				onDecideFailure: () =>
					Effect.succeed({ kind: 'retry', delaySeconds: 1 }),
			}),
		),
	).resolves.toBeUndefined()
})
