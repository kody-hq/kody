import * as Effect from 'effect/Effect'
import { afterEach, expect, test, vi } from 'vitest'
import { catchDeadline, deadlineFailure } from './typed-failure.ts'
import {
	DeadlineExceededError,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

afterEach(() => vi.useRealTimers())

test('a call that settles in time resolves and clears its timer', async () => {
	vi.useFakeTimers()
	const result = Promise.withResolvers<number>()
	const pending = Effect.runPromise(
		withDeadline({ label: 'test.ok', timeoutMs: 50 }, () => result.promise),
	)
	expect(vi.getTimerCount()).toBe(1)
	result.resolve(7)
	await expect(pending).resolves.toBe(7)
	expect(vi.getTimerCount()).toBe(0)
})

test('an expired deadline aborts the signal and rejects with a typed failure', async () => {
	vi.useFakeTimers()
	let signal: AbortSignal | undefined
	const pending = Effect.runPromise(
		withDeadline({ label: 'test.hang', timeoutMs: 10 }, (callSignal) => {
			signal = callSignal
			return new Promise<never>(() => {})
		}),
	).catch((caught: unknown) => caught)
	await vi.advanceTimersByTimeAsync(10)
	const error = await pending
	expect(error).toBeInstanceOf(DeadlineExceededError)
	expect(signal?.aborted).toBe(true)
	expect(deadlineFailure(error)).toEqual({
		kind: 'deadline_exceeded',
		label: 'test.hang',
		timeoutMs: 10,
	})
})

test('catchDeadline returns the deadline failure and rethrows anything else', async () => {
	vi.useFakeTimers()
	const started = Promise.withResolvers<void>()
	const pending = Effect.runPromise(
		catchDeadline(() =>
			withDeadline({ label: 'test.step', timeoutMs: 5 }, () => {
				started.resolve()
				return new Promise<never>(() => {})
			}),
		),
	)
	await started.promise
	await vi.advanceTimersByTimeAsync(5)
	await expect(pending).resolves.toMatchObject({ kind: 'deadline_exceeded' })
	await expect(
		Effect.runPromise(catchDeadline(() => Effect.fail(new Error('boom')))),
	).rejects.toThrow('boom')
})
