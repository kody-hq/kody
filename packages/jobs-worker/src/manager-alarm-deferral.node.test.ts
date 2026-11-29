import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test, vi } from 'vitest'
import {
	consoleError,
	silenceExpectedConsoleErrors,
} from '#worker/test-support/console-spies.ts'
import {
	jobAccountDeletionDeferralMs,
	jobD1UnavailableRearmDelayMs,
	tryRearmAlarmForRetryableD1Failure,
	trySettleHungRunDueJobsFailure,
} from './manager-alarm-deferral.ts'

const workersHungRequestMessage =
	"The Workers runtime canceled this request because it detected that your Worker's code had hung and would never generate a response. Refer to: https://developers.cloudflare.com/workers/observability/errors/"

type JobManagerAlarmHarness = {
	ctx: {
		blockConcurrencyWhile: <T>(callback: () => Promise<T>) => Promise<T>
		storage: {
			get: (key: string) => Promise<string | undefined>
			getAlarm: () => Promise<number | null>
			setAlarm: (atMs: number) => Promise<void>
			deleteAlarm: () => Promise<void>
		}
	}
	env: {
		HOST: {
			runDueJobsForUser: (input: { userId: string }) => Promise<{
				dueJobCount: number
				successCount: number
				errorCount: number
				jobOutcomes: Array<unknown>
				skippedReason?: 'account_deleted'
			}>
			settleHungDueJobsForUser: (input: { userId: string }) => Promise<{
				settledCount: number
				jobOutcomes: Array<unknown>
			}>
		}
	}
	alarm: (alarmInfo?: {
		retryCount?: number
		isRetry?: boolean
	}) => Promise<void>
}

test('tryRearmAlarmForRetryableD1Failure rearms on long-running export and skips other errors', async () => {
	const setAlarm = vi.fn(async (_atMs: number) => undefined)
	const nowMs = Date.UTC(2026, 9, 16, 12, 0, 0)
	const deferred = await runEdge(
		tryRearmAlarmForRetryableD1Failure({
			setAlarm,
			userId: 'user-1',
			error: new Error('D1_ERROR: Currently processing a long-running export.'),
			phase: 'run_due_jobs',
			retryCount: 3,
			isRetry: true,
			nowMs,
		}),
	)
	expect(deferred).toBe(true)
	expect(setAlarm).toHaveBeenCalledTimes(1)
	expect(setAlarm).toHaveBeenCalledWith(nowMs + jobD1UnavailableRearmDelayMs)

	setAlarm.mockClear()
	const notDeferred = await runEdge(
		tryRearmAlarmForRetryableD1Failure({
			setAlarm,
			userId: 'user-1',
			error: new Error('something else exploded'),
			phase: 'sync_alarm',
			nowMs,
		}),
	)
	expect(notDeferred).toBe(false)
	expect(setAlarm).not.toHaveBeenCalled()
})

test('tryRearmAlarmForRetryableD1Failure keeps an earlier armed alarm', async () => {
	const setAlarm = vi.fn(async (_atMs: number) => undefined)
	const nowMs = Date.UTC(2026, 9, 16, 12, 0, 0)
	const earlierAtMs = nowMs + 5_000
	const deferred = await runEdge(
		tryRearmAlarmForRetryableD1Failure({
			setAlarm,
			getAlarm: async () => earlierAtMs,
			userId: 'user-1',
			error: new Error('D1_ERROR: Currently processing a long-running export.'),
			phase: 'run_due_jobs',
			nowMs,
		}),
	)
	expect(deferred).toBe(true)
	expect(setAlarm).toHaveBeenCalledWith(earlierAtMs)
})

test('JobManager alarm defers retryable D1 failures without rethrowing', async () => {
	silenceExpectedConsoleErrors(['job-scheduler'])
	const { JobManagerBase } = await import('./manager-do.ts')

	const setAlarm = vi.fn(async (_atMs: number) => undefined)
	const getAlarm = vi.fn(async () => null)
	const deleteAlarm = vi.fn(async () => undefined)
	const storageGet = vi.fn(async (key: string) =>
		key === 'user-id' ? 'user-1' : undefined,
	)
	const runDueJobsForUser = vi
		.fn()
		.mockRejectedValue(
			new Error('D1_ERROR: Currently processing a long-running export.'),
		)
	const settleHungDueJobsForUser = vi.fn()
	const put = vi.fn()

	const state = {
		blockConcurrencyWhile: async <T>(callback: () => Promise<T>) => callback(),
		storage: {
			put,
			get: storageGet,
			getAlarm,
			setAlarm,
			deleteAlarm,
		},
	}
	const manager = new (JobManagerBase as unknown as new (
		state: unknown,
		env: unknown,
	) => JobManagerAlarmHarness)(state, {
		HOST: { runDueJobsForUser, settleHungDueJobsForUser },
	})

	await expect(
		manager.alarm({ retryCount: 3, isRetry: true }),
	).resolves.toBeUndefined()
	expect(runDueJobsForUser).toHaveBeenCalledWith({ userId: 'user-1' })
	expect(settleHungDueJobsForUser).not.toHaveBeenCalled()
	expect(setAlarm).toHaveBeenCalledTimes(1)
	const armedAt = setAlarm.mock.calls[0]?.[0]
	expect(typeof armedAt).toBe('number')
	expect(armedAt).toBeGreaterThan(Date.now())
	expect(armedAt).toBeLessThanOrEqual(
		Date.now() + jobD1UnavailableRearmDelayMs + 1_000,
	)
	expect(put).not.toHaveBeenCalled()
})

test('JobManager alarm still rethrows non-retryable runDueJobs failures', async () => {
	silenceExpectedConsoleErrors(['job-scheduler'])
	const { JobManagerBase } = await import('./manager-do.ts')

	const setAlarm = vi.fn(async (_atMs: number) => undefined)
	const storageGet = vi.fn(async (key: string) =>
		key === 'user-id' ? 'user-1' : undefined,
	)
	const runDueJobsForUser = vi
		.fn()
		.mockRejectedValue(new Error('permanent job host failure'))
	const settleHungDueJobsForUser = vi.fn()

	const state = {
		blockConcurrencyWhile: async <T>(callback: () => Promise<T>) => callback(),
		storage: {
			get: storageGet,
			getAlarm: vi.fn(async () => null),
			setAlarm,
			deleteAlarm: vi.fn(async () => undefined),
		},
	}
	const manager = new (JobManagerBase as unknown as new (
		state: unknown,
		env: unknown,
	) => JobManagerAlarmHarness)(state, {
		HOST: { runDueJobsForUser, settleHungDueJobsForUser },
	})

	await expect(manager.alarm()).rejects.toThrow('permanent job host failure')
	expect(setAlarm).not.toHaveBeenCalled()
	expect(settleHungDueJobsForUser).not.toHaveBeenCalled()
})

async function runAccountDeletedAlarm(currentAlarmAt: number | null) {
	const { JobManagerBase } = await import('./manager-do.ts')

	const setAlarm = vi.fn(async (_atMs: number) => undefined)
	const deleteAlarm = vi.fn(async () => undefined)
	const storageGet = vi.fn(async (key: string) =>
		key === 'user-id' ? 'user-1' : undefined,
	)
	const runDueJobsForUser = vi.fn().mockResolvedValue({
		dueJobCount: 0,
		successCount: 0,
		errorCount: 0,
		jobOutcomes: [],
		skippedReason: 'account_deleted',
	})
	const settleHungDueJobsForUser = vi.fn()
	const put = vi.fn()

	const state = {
		blockConcurrencyWhile: async <T>(callback: () => Promise<T>) => callback(),
		storage: {
			put,
			get: storageGet,
			getAlarm: vi.fn(async () => currentAlarmAt),
			setAlarm,
			deleteAlarm,
		},
	}
	const manager = new (JobManagerBase as unknown as new (
		state: unknown,
		env: unknown,
	) => JobManagerAlarmHarness)(state, {
		HOST: { runDueJobsForUser, settleHungDueJobsForUser },
	})

	await expect(manager.alarm()).resolves.toBeUndefined()
	expect(deleteAlarm).not.toHaveBeenCalled()
	expect(put).not.toHaveBeenCalled()
	expect(settleHungDueJobsForUser).not.toHaveBeenCalled()
	return { setAlarm }
}

test('JobManager alarm defers instead of disarming when the owner account is fenced for deletion', async () => {
	const before = Date.now()
	const { setAlarm } = await runAccountDeletedAlarm(null)
	expect(setAlarm).toHaveBeenCalledTimes(1)
	const armedAt = setAlarm.mock.calls[0]?.[0] ?? 0
	expect(armedAt).toBeGreaterThanOrEqual(before + jobAccountDeletionDeferralMs)
	expect(armedAt).toBeLessThanOrEqual(Date.now() + jobAccountDeletionDeferralMs)
})

test('JobManager account-deletion deferral keeps an earlier armed alarm', async () => {
	const { setAlarm } = await runAccountDeletedAlarm(Date.now() + 60_000)
	expect(setAlarm).not.toHaveBeenCalled()
})

test('trySettleHungRunDueJobsFailure settles claimed jobs and ignores other errors', async () => {
	const settleHungDueJobsForUser = vi
		.fn()
		.mockResolvedValue({ settledCount: 2, jobOutcomes: [] })
	expect(
		await runEdge(
			trySettleHungRunDueJobsFailure({
				settleHungDueJobsForUser,
				userId: 'user-1',
				error: new Error(workersHungRequestMessage),
				retryCount: 0,
				isRetry: false,
			}),
		),
	).toBe(true)
	expect(settleHungDueJobsForUser).toHaveBeenCalledWith({ userId: 'user-1' })

	settleHungDueJobsForUser.mockClear()
	expect(
		await runEdge(
			trySettleHungRunDueJobsFailure({
				settleHungDueJobsForUser,
				userId: 'user-1',
				error: new Error('permanent job host failure'),
			}),
		),
	).toBe(false)
	expect(settleHungDueJobsForUser).not.toHaveBeenCalled()
})

test('JobManager alarm settles hung HOST cancellations without rethrowing', async () => {
	silenceExpectedConsoleErrors(['job-scheduler'])
	const { JobManagerBase } = await import('./manager-do.ts')

	const setAlarm = vi.fn(async (_atMs: number) => undefined)
	const storageGet = vi.fn(async (key: string) =>
		key === 'user-id' ? 'user-1' : undefined,
	)
	const runDueJobsForUser = vi
		.fn()
		.mockRejectedValue(new Error(workersHungRequestMessage))
	const settleHungDueJobsForUser = vi.fn().mockResolvedValue({
		settledCount: 1,
		jobOutcomes: [],
	})
	const put = vi.fn().mockResolvedValue(undefined)
	const bind = vi.fn(() => ({
		run: async () => ({ meta: { changes: 0 } }),
		first: async () => null,
	}))
	const jobsDb = { prepare: () => ({ bind }) }

	const state = {
		blockConcurrencyWhile: async <T>(callback: () => Promise<T>) => callback(),
		storage: {
			put,
			get: storageGet,
			getAlarm: vi.fn(async () => null),
			setAlarm,
			deleteAlarm: vi.fn(async () => undefined),
		},
	}
	const manager = new (JobManagerBase as unknown as new (
		state: unknown,
		env: unknown,
	) => JobManagerAlarmHarness)(state, {
		HOST: { runDueJobsForUser, settleHungDueJobsForUser },
		JOBS_DB: jobsDb,
	})

	await expect(manager.alarm()).resolves.toBeUndefined()
	expect(settleHungDueJobsForUser).toHaveBeenCalledWith({ userId: 'user-1' })
	expect(put).toHaveBeenCalledWith('user-id', 'user-1')
	expect(bind).toHaveBeenCalledWith(
		expect.any(String),
		expect.any(String),
		'user-1',
		expect.any(String),
	)
	expect(setAlarm).not.toHaveBeenCalled()
})

test('JobManager alarm defers retryable D1 failures from syncAlarm', async () => {
	silenceExpectedConsoleErrors(['job-scheduler'])
	const { JobManagerBase } = await import('./manager-do.ts')

	const setAlarm = vi.fn(async (_atMs: number) => undefined)
	const storageGet = vi.fn(async (key: string) =>
		key === 'user-id' ? 'user-1' : undefined,
	)
	const runDueJobsForUser = vi.fn().mockResolvedValue({
		dueJobCount: 0,
		successCount: 0,
		errorCount: 0,
		jobOutcomes: [],
	})
	const settleHungDueJobsForUser = vi.fn()
	const put = vi.fn().mockResolvedValue(undefined)
	const run = vi
		.fn()
		.mockRejectedValue(
			new Error('D1_ERROR: Currently processing a long-running export.'),
		)

	const bind = vi.fn(() => ({ run }))
	const jobsDb = { prepare: () => ({ bind }) }
	const state = {
		blockConcurrencyWhile: async <T>(callback: () => Promise<T>) => callback(),
		storage: {
			put,
			get: storageGet,
			getAlarm: vi.fn(async () => null),
			setAlarm,
			deleteAlarm: vi.fn(async () => undefined),
		},
	}
	const manager = new (JobManagerBase as unknown as new (
		state: unknown,
		env: unknown,
	) => JobManagerAlarmHarness)(state, {
		HOST: { runDueJobsForUser, settleHungDueJobsForUser },
		JOBS_DB: jobsDb,
	})

	await expect(manager.alarm()).resolves.toBeUndefined()
	expect(put).toHaveBeenCalledWith('user-id', 'user-1')
	expect(bind).toHaveBeenCalledWith(
		expect.any(String),
		expect.any(String),
		'user-1',
		expect.any(String),
	)
	expect(consoleError).toHaveBeenCalledWith(
		'job-scheduler',
		expect.stringMatching(/"event":"sync_alarm_failed".*"source":"alarm"/),
	)
	expect(setAlarm).toHaveBeenCalledTimes(1)
	expect(settleHungDueJobsForUser).not.toHaveBeenCalled()
})
