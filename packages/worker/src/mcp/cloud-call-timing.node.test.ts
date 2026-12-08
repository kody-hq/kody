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

test('a rejected call without dispatch contributes only to operation time', async () => {
	vi.useFakeTimers()
	try {
		vi.setSystemTime(1000)
		const recorder = createCloudCallTiming()
		await expect(
			recorder.measure(async () => {
				vi.setSystemTime(1030)
				throw new Error('access denied')
			}),
		).rejects.toThrow('access denied')
		expect(recorder.summary()).toMatchObject({
			hopOperationMs: 30,
			hopDispatchMs: 0,
		})
		await expect(
			recorder.measure(async () => {
				vi.setSystemTime(1040)
				return 42
			}),
		).resolves.toBe(42)
		await expect(
			recorder.measure(async () => {
				vi.setSystemTime(1050)
				return timeCloudDispatch(async () => {
					vi.setSystemTime(1070)
					throw new Error('dispatch failed')
				})
			}),
		).rejects.toThrow('dispatch failed')
		expect(recorder.summary()).toMatchObject({
			hopOperationMs: 70,
			hopDispatchMs: 30,
			hopFailedCount: 2,
		})
	} finally {
		vi.useRealTimers()
	}
})

test('a timeout snapshot shows pending calls without waiting or changing later', async () => {
	const recorder = createCloudCallTiming()
	const { promise: pending, resolve } = Promise.withResolvers<number>()
	const call = recorder.measure(() => timeCloudDispatch(() => pending))
	await recorder.measure(async () => 42)
	const snapshot = recorder.summary(125)
	expect(snapshot).toMatchObject({
		executeMs: 125,
		callCount: 1,
		pendingCallCount: 1,
	})
	resolve(42)
	await call
	expect(recorder.summary()).toMatchObject({
		callCount: 2,
		pendingCallCount: 0,
	})
	expect(snapshot.pendingCallCount).toBe(1)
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
