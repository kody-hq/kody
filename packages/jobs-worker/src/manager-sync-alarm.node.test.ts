import { setImmediate } from 'node:timers/promises'
import { expect, test, vi } from 'vitest'
import { silenceExpectedConsoleErrors } from '#worker/test-support/console-spies.ts'
import type { JobsWorkerEnv } from './env.ts'
import { JobManagerBase } from './manager-do.ts'
import * as store from './store.ts'

const owner = { userId: 'user-1' }
type NextJob = Awaited<ReturnType<typeof store.getNextRunnableJob>>

function managerHarness() {
	let alarm: number | null = null
	const storage = {
		get: vi.fn(async () => owner.userId),
		put: vi.fn(async () => {}),
		getAlarm: async () => alarm,
		setAlarm: async (at: number) => {
			alarm = at
		},
		deleteAlarm: async () => {
			alarm = null
		},
		deleteAll: vi.fn(async () => {}),
	}
	const runDueJobsForUser = vi.fn()
	const runJobNow = vi.fn()
	const manager = new JobManagerBase(
		{
			storage,
			blockConcurrencyWhile: <T>(callback: () => Promise<T>) => callback(),
		} as unknown as DurableObjectState,
		{ HOST: { runDueJobsForUser, runJobNow } } as unknown as JobsWorkerEnv,
	)
	return { manager, storage, runDueJobsForUser, runJobNow }
}

test('repeated syncs preserve an imminent backlog wake until the schedule changes', async () => {
	const { manager, storage } = managerHarness()
	const start = Date.UTC(2026, 9, 16, 12)
	using clock = vi.spyOn(Date, 'now').mockReturnValue(start)
	const job = (at: number) =>
		({ id: 'job', nextRunAt: new Date(at).toISOString() }) as NextJob
	using lookup = vi
		.spyOn(store, 'getNextRunnableJob')
		.mockResolvedValue(job(start))
	await storage.setAlarm(start + 60_000)
	await manager.syncAlarm(owner)
	expect(await storage.getAlarm()).toBe(start + 1_000)
	for (const elapsed of [500, 900]) {
		clock.mockReturnValue(start + elapsed)
		await manager.syncAlarm(owner)
		expect(await storage.getAlarm()).toBe(start + 1_000)
	}
	lookup.mockResolvedValueOnce(job(start + 30_000))
	await manager.syncAlarm(owner)
	expect(await storage.getAlarm()).toBe(start + 30_000)
	lookup.mockResolvedValueOnce(null)
	await manager.syncAlarm(owner)
	expect(await storage.getAlarm()).toBeNull()
})

test('a wake consumed during the D1 lookup is replaced when the job becomes due', async () => {
	const { manager, storage } = managerHarness()
	const start = Date.UTC(2026, 9, 16, 12)
	using clock = vi.spyOn(Date, 'now').mockReturnValue(start)
	await storage.setAlarm(start + 500)
	using lookup = vi
		.spyOn(store, 'getNextRunnableJob')
		.mockImplementationOnce(async () => {
			clock.mockReturnValue(start + 800)
			await storage.deleteAlarm()
			return {
				id: 'job',
				nextRunAt: new Date(start + 500).toISOString(),
			} as NextJob
		})
	await manager.syncAlarm(owner)
	expect(lookup).toHaveBeenCalledOnce()
	expect(await storage.getAlarm()).toBe(start + 1_800)
})

test.each(['empty', 'later', 'failed'])(
	'a slow %s sync cannot erase an earlier job scheduled concurrently',
	async (result) => {
		const { manager, storage } = managerHarness()
		const read = Promise.withResolvers<NextJob>()
		const started = Promise.withResolvers<void>()
		const earlier = Date.now() + 60_000
		const job = (at: number) =>
			({ id: 'job', nextRunAt: new Date(at).toISOString() }) as NextJob
		using lookup = vi
			.spyOn(store, 'getNextRunnableJob')
			.mockImplementationOnce(() => {
				started.resolve()
				return read.promise
			})
			.mockResolvedValueOnce(job(earlier))
		const first = manager.syncAlarm({ ...owner, source: 'alarm' })
		await started.promise
		const next = manager.syncAlarm(owner)
		await setImmediate()
		expect(lookup).toHaveBeenCalledTimes(1)
		if (result === 'failed') {
			silenceExpectedConsoleErrors(['job-scheduler'])
			read.reject(new Error('D1 unavailable'))
			await expect(first).rejects.toThrow('D1 unavailable')
		} else {
			read.resolve(result === 'empty' ? null : job(earlier + 60_000))
			await first
		}
		await next
		expect(lookup).toHaveBeenCalledTimes(2)
		expect(await storage.getAlarm()).toBe(earlier)
	},
)

test('purge waits out a prior sync and removes the alarm it sets', async () => {
	const { manager, storage } = managerHarness()
	const read = Promise.withResolvers<NextJob>()
	const started = Promise.withResolvers<void>()
	using lookup = vi
		.spyOn(store, 'getNextRunnableJob')
		.mockImplementation(() => {
			started.resolve()
			return read.promise
		})
	const syncing = manager.syncAlarm(owner)
	await started.promise
	const purging = manager.purgeUser(owner)
	await setImmediate()
	expect(storage.deleteAll).not.toHaveBeenCalled()
	read.resolve({
		id: 'job',
		nextRunAt: new Date(Date.now() + 60_000).toISOString(),
	} as NextJob)
	await Promise.all([syncing, purging])
	expect(lookup).toHaveBeenCalledOnce()
	expect(storage.deleteAll).toHaveBeenCalledOnce()
	expect(await storage.getAlarm()).toBeNull()
})

test.each(['deferred', 'failed'])(
	'a %s alarm returning from HOST after a purge cannot recreate its wake',
	async (outcome) => {
		const { manager, storage, runDueJobsForUser } = managerHarness()
		const started = Promise.withResolvers<void>()
		const reply = Promise.withResolvers<{ skippedReason: 'account_deleted' }>()
		runDueJobsForUser.mockImplementation(() => {
			started.resolve()
			return reply.promise
		})
		const alarm = manager.alarm()
		await started.promise
		await manager.purgeUser(owner)
		if (outcome === 'failed') reply.reject(new Error('HOST unavailable'))
		else reply.resolve({ skippedReason: 'account_deleted' })
		await alarm
		expect(await storage.getAlarm()).toBeNull()
		expect(storage.put).not.toHaveBeenCalled()
	},
)

test('a manual run that fails after a purge propagates its error without resyncing', async () => {
	const { manager, storage, runJobNow } = managerHarness()
	const reply = Promise.withResolvers<never>()
	runJobNow.mockReturnValue(reply.promise)
	const run = manager.runNow({ ...owner, jobId: 'job' })
	await manager.purgeUser(owner)
	reply.reject(new Error('manual run failed'))
	await expect(run).rejects.toThrow('manual run failed')
	expect(storage.put).not.toHaveBeenCalled()
})
