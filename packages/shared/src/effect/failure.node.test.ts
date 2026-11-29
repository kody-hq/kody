import * as Effect from 'effect/Effect'
import { expect, test } from 'vitest'
import { runEdge } from './edge.ts'
import { NonErrorEffectFailure, toEffectError } from './failure.ts'

test('typed catches retain the original domain error', async () => {
	const error = new TypeError('domain error')
	const work = Effect.try({
		try: () => {
			throw error
		},
		catch: toEffectError,
	})
	await expect(runEdge(work)).rejects.toBe(error)
})

test('typed catches retain non-Error causes at the runtime boundary', async () => {
	const cause = { message: 'upstream error' }
	const work = Effect.tryPromise({
		try: () => Promise.reject(cause),
		catch: toEffectError,
	})
	const result = await runEdge(Effect.result(work))
	expect(result._tag).toBe('Failure')
	if (result._tag === 'Failure') {
		expect(result.failure).toBeInstanceOf(NonErrorEffectFailure)
		expect(result.failure.cause).toBe(cause)
	}
	await expect(runEdge(work)).rejects.toBe(cause)
})
