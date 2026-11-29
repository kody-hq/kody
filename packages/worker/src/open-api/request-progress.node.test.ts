import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import { consoleInfo } from '#worker/test-support/console-spies.ts'
import {
	readApiRequestProgress,
	recordApiRequestProgress,
	runWithApiRequestProgress,
} from './request-progress.ts'

function createKv() {
	const store = new Map<string, string>()
	const kv = {
		async put(key: string, value: string) {
			store.set(key, value)
		},
		async get(key: string, type?: string) {
			const value = store.get(key)
			if (value === undefined) return null
			return type === 'json' ? JSON.parse(value) : value
		},
	}
	return { store, env: { BUNDLE_ARTIFACTS_KV: kv } as unknown as Env }
}

const progress = {
	step: 'execute_run',
	runId: '55088ed5-95c8-4aa3-96b1-7e4d4b9368e0',
	idempotencyKey: null,
} as const

test('records nothing outside an API request or for an unsafe request id', async () => {
	const { env, store } = createKv()
	await Effect.runPromise(recordApiRequestProgress(progress))
	await Effect.runPromise(
		runWithApiRequestProgress(
			{ env, requestId: 'not a ray id: x' },
			async () => {
				await Effect.runPromise(recordApiRequestProgress(progress))
			},
		),
	)
	await Effect.runPromise(
		runWithApiRequestProgress({ env, requestId: null }, async () => {
			await Effect.runPromise(recordApiRequestProgress(progress))
		}),
	)
	expect(store.size).toBe(0)
})

test('reads back the run an execute request started', async () => {
	const { env } = createKv()
	await Effect.runPromise(
		runWithApiRequestProgress(
			{ env, requestId: 'a59c8773280b0071' },
			async () => {
				await Effect.runPromise(
					recordApiRequestProgress({
						step: 'execute_run',
						runId: '55088ed5-95c8-4aa3-96b1-7e4d4b9368e0',
						idempotencyKey: null,
					}),
				)
			},
		),
	)
	expect(
		await Effect.runPromise(
			readApiRequestProgress({ env, requestId: 'a59c8773280b0071' }),
		),
	).toEqual({
		step: 'execute_run',
		runId: '55088ed5-95c8-4aa3-96b1-7e4d4b9368e0',
		idempotencyKey: null,
	})
	expect(
		await Effect.runPromise(
			readApiRequestProgress({ env, requestId: 'other' }),
		),
	).toBeNull()
})

test('reports KV deadlines without failing request progress writes or reads', async () => {
	vi.useFakeTimers()
	try {
		const never = () => new Promise<never>(() => {})
		const env = {
			BUNDLE_ARTIFACTS_KV: { put: never, get: never },
		} as unknown as Env
		const input = { env, requestId: 'a59c8773280b0071' }
		const write = Effect.runPromise(
			runWithApiRequestProgress(input, () =>
				Effect.runPromise(recordApiRequestProgress(progress)),
			),
		)
		const read = Effect.runPromise(readApiRequestProgress(input))

		await vi.advanceTimersByTimeAsync(2_000)
		await expect(write).resolves.toBeUndefined()
		await expect(read).resolves.toBeNull()
		for (const label of [
			'api_request_progress.write',
			'api_request_progress.read',
		]) {
			expect(consoleInfo).toHaveBeenCalledWith(
				JSON.stringify({
					event: 'handled_error',
					label,
					error: `${label} exceeded its 2000ms deadline`,
				}),
			)
		}
	} finally {
		vi.useRealTimers()
	}
})
