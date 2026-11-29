import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test, vi } from 'vitest'
import {
	memoizeForFeatureFlagExecution,
	runInFeatureFlagExecution,
} from './execution-scope.ts'

test('reads are shared within an execution id and never outside one', async () => {
	const load = vi.fn(async () => true)
	const read = memoizeForFeatureFlagExecution('global:x', () =>
		Effect.tryPromise({ try: load, catch: (error) => error }),
	)

	await runEdge(read)
	await runEdge(runInFeatureFlagExecution(null, read))
	expect(load).toHaveBeenCalledTimes(2)

	await runEdge(runInFeatureFlagExecution('execution-a', read))
	await runEdge(runInFeatureFlagExecution('execution-a', read))
	expect(load).toHaveBeenCalledTimes(3)

	await runEdge(runInFeatureFlagExecution('execution-b', read))
	expect(load).toHaveBeenCalledTimes(4)
})

test('a failed read is not kept for the execution', async () => {
	const load = vi
		.fn<() => Promise<boolean>>()
		.mockRejectedValueOnce(new Error('D1 blip'))
		.mockResolvedValueOnce(true)
	const read = () =>
		runEdge(
			runInFeatureFlagExecution(
				'execution-retry',
				memoizeForFeatureFlagExecution('global:y', () =>
					Effect.tryPromise({ try: load, catch: (error) => error }),
				),
			),
		)

	await expect(read()).rejects.toThrow('D1 blip')
	await expect(read()).resolves.toBe(true)
	await expect(read()).resolves.toBe(true)
	expect(load).toHaveBeenCalledTimes(2)
})

test('a gateway call never awaits a read another call still has in flight', async () => {
	let resolveFirst!: (value: boolean) => void
	const load = vi
		.fn<() => Promise<boolean>>()
		.mockImplementationOnce(
			() => new Promise<boolean>((resolve) => (resolveFirst = resolve)),
		)
		.mockResolvedValue(false)
	const gatewayCall = () =>
		runEdge(
			runInFeatureFlagExecution(
				'execution-concurrent',
				memoizeForFeatureFlagExecution('global:z', () =>
					Effect.tryPromise({ try: load, catch: (error) => error }),
				),
			),
		)

	const first = gatewayCall()
	const second = gatewayCall()
	expect(second).not.toBe(first)
	expect(load).toHaveBeenCalledTimes(2)
	await expect(second).resolves.toBe(false)

	resolveFirst(true)
	await expect(first).resolves.toBe(true)
	// The latest settled value is shared with later calls in the execution.
	await expect(gatewayCall()).resolves.toBe(true)
	expect(load).toHaveBeenCalledTimes(2)
})

test('reads within one gateway call share the in-flight load', async () => {
	const load = vi.fn(async () => true)
	const loadShared = () =>
		memoizeForFeatureFlagExecution('global:w', () =>
			Effect.tryPromise({ try: load, catch: (error) => error }),
		)
	const [a, b] = await runEdge(
		runInFeatureFlagExecution(
			'execution-one-call',
			Effect.all([loadShared(), loadShared()], { concurrency: 2 }),
		),
	)
	expect([a, b]).toEqual([true, true])
	expect(load).toHaveBeenCalledTimes(1)
})
