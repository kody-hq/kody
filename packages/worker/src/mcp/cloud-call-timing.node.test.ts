import {
	createCloudCallTiming,
	timeCloudDispatch,
} from './cloud-call-timing.ts'
import { measureAccountWriteLease } from '#worker/account/deletion-state.ts'
import { expect, test, vi } from 'vitest'

test('hosted operations separate dispatch and preserve failure counts across overlapping calls', async () => {
	const recorder = createCloudCallTiming()
	const result = await Promise.allSettled([
		recorder.measure(() => timeCloudDispatch(async () => 42)),
		recorder.measure(() =>
			timeCloudDispatch(async () => {
				throw new Error('expected')
			}),
		),
	])
	expect(result.map(({ status }) => status)).toEqual(['fulfilled', 'rejected'])
	expect(recorder.summary(18)).toMatchObject({
		executeMs: 18,
		callCount: 2,
		hopFailedCount: 1,
		hopSamplesDropped: 0,
		hopAccountStateMs: 0,
		hopWriteLeaseMs: 0,
		hopOperationP50Ms: expect.any(Number),
		hopDispatchP50Ms: expect.any(Number),
	})
})

test('write lease timing excludes account lookup and operation even on failure', async () => {
	vi.useFakeTimers()
	try {
		vi.setSystemTime(1000)
		const timing: Array<{ name: string; durationMs: number }> = []
		await expect(
			measureAccountWriteLease(
				timing,
				async () => {
					vi.setSystemTime(1060)
					throw new Error('write failed')
				},
				async (write, accountTiming) => {
					accountTiming?.push({ name: 'accountState', durationMs: 4 })
					vi.setSystemTime(1020)
					try {
						return await write()
					} finally {
						vi.setSystemTime(1070)
					}
				},
			),
		).rejects.toThrow('write failed')
		expect(timing).toEqual([
			{ name: 'accountState', durationMs: 4 },
			{ name: 'write_lease', durationMs: 26 },
		])
	} finally {
		vi.useRealTimers()
	}
})
