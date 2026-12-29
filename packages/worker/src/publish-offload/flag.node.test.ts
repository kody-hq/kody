import { expect, test, vi } from 'vitest'
import { runInFeatureFlagExecution } from '#worker/feature-flags/execution-scope.ts'
import { buildProvidersEnabled } from './flag.ts'

test('a hung flag read retries within the execution memo', async () => {
	vi.useFakeTimers()
	try {
		const batch = vi
			.fn<() => Promise<unknown>>()
			.mockImplementationOnce(() => new Promise(() => {}))
			.mockResolvedValueOnce([
				{ results: [] },
				{ results: [{ enabled: 1, org_id: 'org' }] },
				{ results: [] },
				{ results: [] },
			])
		const db = {
			prepare: () => ({ bind: () => ({ first: async () => ({ id: 1 }) }) }),
			batch,
		} as unknown as D1Database
		const read = () => buildProvidersEnabled(db, 'user', 'org')
		const result = runInFeatureFlagExecution('test-execution', async () => {
			expect(await read()).toBe(true)
			expect(await read()).toBe(true)
		})
		await vi.advanceTimersByTimeAsync(8_150)
		await result
		expect(batch).toHaveBeenCalledTimes(2)
	} finally {
		vi.useRealTimers()
	}
})
