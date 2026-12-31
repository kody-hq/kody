import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import type { RunRecord, RunRecordHandle } from './types.ts'

const mocks = vi.hoisted(() => ({
	dispatchRunErrorSubscriptionEvents: vi.fn(async () => []),
	getRun: vi.fn<() => Promise<{ run: Partial<RunRecord> } | null>>(),
	finishRun: vi.fn(async () => ({ ok: true, wrote: true })),
	startRun: vi.fn(async () => ({ ok: true })),
	listRuns: vi.fn(async () => ({ runs: [], nextCursor: null })),
	summarize: vi.fn(async ({ since }: { since: string }) => ({
		since,
		total: 0,
		errors: 0,
		ignored: 0,
		resolved: 0,
		running: 0,
		bySurface: [],
	})),
	listPackageRunSuccesses: vi.fn(async () => []),
	listActivationMilestones: vi.fn(async () => []),
	getAdminInsightsSnapshot: vi.fn(async () => ({
		workflowStatusCounts: [],
		activationMilestones: [],
		jobRunCounts: { success: 0, error: 0 },
	})),
	getSqlBillingStats: vi.fn(async () => ({
		databaseSize: 0,
		rowsReadTotal: 0,
		rowsWrittenTotal: 0,
		ops: [],
	})),
	inspectSqlBilling: vi.fn(async () => ({
		schemaVersion: 11,
		billing: {
			databaseSize: 0,
			rowsReadTotal: 0,
			rowsWrittenTotal: 0,
			ops: [],
		},
		runLogsIndexes: [],
		runLogsColumns: [],
		tableCounts: {
			runs: 0,
			runLogs: 0,
			packageInvocationLedger: 0,
			workflowProjections: 0,
			runDayCounts: 0,
		},
		runCount: { meta: 0, actual: 0, matches: true },
		explainRunLogsDeleteByRunId: [],
		explainRunLogsSelectByRunId: [],
	})),
}))

vi.mock('./package-subscriptions.ts', () => ({
	dispatchRunErrorSubscriptionEvents: mocks.dispatchRunErrorSubscriptionEvents,
}))

const {
	beginRunRecord,
	ensureRunRecordStarted,
	finishRunRecord,
	recoverQueuedRunTerminal,
	listActivationMilestones,
	listPackageRunSuccesses,
	listRunRecords,
	recordRunRecord,
	summarizeRunRecords,
} = await import('./service.ts')

function createEnv(overrides: Partial<Env> = {}) {
	return {
		RUN_LOG: {
			idFromName: () => ({ toString: () => 'run-log-id' }),
			get: () => ({
				startRun: mocks.startRun,
				finishRun: mocks.finishRun,
				getRun: mocks.getRun,
				listRuns: mocks.listRuns,
				summarize: mocks.summarize,
				listPackageRunSuccesses: mocks.listPackageRunSuccesses,
				listActivationMilestones: mocks.listActivationMilestones,
				getAdminInsightsSnapshot: mocks.getAdminInsightsSnapshot,
				getSqlBillingStats: mocks.getSqlBillingStats,
				inspectSqlBilling: mocks.inspectSqlBilling,
			}),
		},
		APP_DB: {},
		BUNDLE_ARTIFACTS_KV: {},
		APP_BASE_URL: 'https://example.com',
		...overrides,
	} as unknown as Env
}

test('the final check summary can retry a failed incremental delivery without repeating successes', async () => {
	const { buildCheckReporter } = await import('./build-progress.ts')
	const appendBuildOutput = vi
		.fn()
		.mockRejectedValueOnce(new Error('RunLog unavailable'))
		.mockResolvedValue(undefined)
	const env = createEnv({
		RUN_LOG: {
			idFromName: () => ({}),
			get: () => ({ appendBuildOutput }),
		} as unknown as Env['RUN_LOG'],
	})
	consoleWarn.mockImplementation(() => {})
	const report = buildCheckReporter(env, ownerIdFromStored('alice'), {
		id: 'workflow',
	})
	const result = { kind: 'typecheck', ok: false, message: 'Missing type.' }
	await report.results([result])
	await report.results([result, result])
	await report.results([result])
	expect(appendBuildOutput).toHaveBeenCalledTimes(2)
	expect(appendBuildOutput.mock.calls[1]).toEqual(
		appendBuildOutput.mock.calls[0],
	)
})

test('a stalled progress write releases the check after two seconds', async () => {
	const { buildCheckReporter } = await import('./build-progress.ts')
	const setWorkflowProjectionProgress = vi.fn(
		() => new Promise<never>(() => {}),
	)
	const env = createEnv({
		RUN_LOG: {
			idFromName: () => ({}),
			get: () => ({ setWorkflowProjectionProgress }),
		} as unknown as Env['RUN_LOG'],
	})
	consoleWarn.mockImplementation(() => {})
	vi.useFakeTimers()
	try {
		const report = buildCheckReporter(env, ownerIdFromStored('alice'), {
			id: 'workflow',
		})
		const task = report.task('typecheck', 'started')
		await vi.advanceTimersByTimeAsync(2000)
		await task
		expect(setWorkflowProjectionProgress).toHaveBeenCalledOnce()
	} finally {
		vi.useRealTimers()
	}
})

test('a stalled log observer cannot stall each batch of the same execution', async () => {
	const { buildConsoleReporter, reportBuilderOutput } =
		await import('./build-progress.ts')
	const appendBuildOutput = vi.fn(() => new Promise<void>(() => {}))
	const userId = ownerIdFromStored('alice')
	const env = createEnv({
		RUN_LOG: {
			idFromName: () => ({}),
			get: () => ({ appendBuildOutput }),
		} as unknown as Env['RUN_LOG'],
	})
	const report = buildConsoleReporter(env, userId, 'workflow', 'attempt')
	vi.useFakeTimers()
	consoleWarn.mockImplementation(() => {})
	try {
		const blocked = report(['first'])
		await vi.advanceTimersByTimeAsync(2000)
		await blocked
		await report(['second'])
		expect(appendBuildOutput).toHaveBeenCalledTimes(1)
		const replay = reportBuilderOutput(
			env,
			userId,
			'workflow',
			Array(100).fill('line'),
		)
		await vi.advanceTimersByTimeAsync(2000)
		expect(await replay).toBe(false)
		expect(appendBuildOutput).toHaveBeenCalledTimes(2)
	} finally {
		vi.useRealTimers()
	}
})

test('finishRunRecord dispatches run.error.recorded only for persisted non-subscription errors', async () => {
	consoleWarn.mockImplementation(() => {})
	const env = createEnv()

	const errorHandle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: { surface: 'job', name: 'daily', jobId: 'job-1' },
	})
	expect(errorHandle).not.toBeNull()
	const timeoutError = new Error('Execution timed out after 2.5s')
	timeoutError.name = 'TimeoutError'
	await finishRunRecord({
		env,
		handle: errorHandle,
		status: 'error',
		logs: ['started context lookup'],
		error: timeoutError,
	})
	expect(mocks.finishRun).toHaveBeenCalledTimes(1)
	expect(mocks.dispatchRunErrorSubscriptionEvents).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			run: expect.objectContaining({
				id: errorHandle!.id,
				status: 'error',
				surface: 'job',
				errorName: 'TimeoutError',
				errorMessage: 'Execution timed out after 2.5s',
			}),
		}),
	)
	expect(mocks.finishRun).toHaveBeenCalledWith({
		run: expect.objectContaining({
			errorName: 'TimeoutError',
		}),
		logs: [
			expect.objectContaining({
				level: 'log',
				message: 'started context lookup',
			}),
		],
	})

	mocks.dispatchRunErrorSubscriptionEvents.mockClear()
	const successHandle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: { surface: 'job', name: 'ok', packageId: 'pkg-a' },
	})
	await finishRunRecord({
		env,
		handle: successHandle,
		status: 'success',
	})
	expect(mocks.dispatchRunErrorSubscriptionEvents).not.toHaveBeenCalled()
	expect(mocks.finishRun).toHaveBeenCalledTimes(2)

	const subscriptionHandle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: { surface: 'subscription', name: 'run.error.recorded' },
	})
	await finishRunRecord({
		env,
		handle: subscriptionHandle,
		status: 'error',
		error: new Error('handler failed'),
	})
	expect(mocks.dispatchRunErrorSubscriptionEvents).not.toHaveBeenCalled()

	await recordRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: { surface: 'execute', name: 'adhoc' },
		status: 'error',
		error: new Error('execute failed'),
	})
	expect(mocks.dispatchRunErrorSubscriptionEvents).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			run: expect.objectContaining({
				status: 'error',
				surface: 'execute',
				errorMessage: 'execute failed',
			}),
		}),
	)

	mocks.dispatchRunErrorSubscriptionEvents.mockClear()
	mocks.finishRun.mockResolvedValueOnce({ ok: true, wrote: false })
	const fencedHandle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: {
			surface: 'job',
			name: 'scheduled',
			jobId: 'job-1',
			idempotencyKey: 'scheduled-job:job-1:2026-08-21T10:00:00.000Z',
		},
	})
	await expect(
		finishRunRecord({
			env,
			handle: fencedHandle,
			status: 'error',
			error: new Error('late stranded error'),
		}),
	).resolves.toBe(false)
	expect(mocks.dispatchRunErrorSubscriptionEvents).not.toHaveBeenCalled()

	mocks.dispatchRunErrorSubscriptionEvents.mockClear()
	mocks.finishRun.mockRejectedValueOnce(new Error('do unavailable'))
	const rpcFailHandle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: { surface: 'job', name: 'daily' },
	})
	await expect(
		finishRunRecord({
			env,
			handle: rpcFailHandle,
			status: 'error',
			error: new Error('boom'),
		}),
	).resolves.toBe(false)
	expect(mocks.dispatchRunErrorSubscriptionEvents).not.toHaveBeenCalled()

	mocks.finishRun.mockRejectedValueOnce(new Error('do unavailable'))
	await expect(
		recordRunRecord({
			env,
			userId: ownerIdFromStored('user-1'),
			context: { surface: 'webhook', name: 'durable-hook' },
			status: 'success',
		}),
	).resolves.toBeNull()

	mocks.dispatchRunErrorSubscriptionEvents.mockRejectedValueOnce(
		new Error('dispatch exploded'),
	)
	const swallowHandle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: { surface: 'webhook', name: 'hook' },
	})
	await expect(
		finishRunRecord({
			env,
			handle: swallowHandle,
			status: 'error',
			error: new Error('boom'),
		}),
	).resolves.toBe(true)
	expect(consoleWarn).toHaveBeenCalledWith(
		'run-error-subscription-dispatch-failed',
		expect.any(Error),
	)
})

test('a replayable finish uses the original terminal time and skips notifications on a no-op', async () => {
	mocks.dispatchRunErrorSubscriptionEvents.mockClear()
	mocks.finishRun.mockResolvedValueOnce({ ok: true, wrote: false })
	const handle: RunRecordHandle = {
		id: 'replayed-error',
		userId: ownerIdFromStored('user-1'),
		startedAt: '2026-01-01T00:00:00.000Z',
		persistence: 'eager',
		context: { surface: 'job', jobId: 'daily' },
	}
	expect(
		await finishRunRecord({
			env: createEnv(),
			handle,
			status: 'error',
			error: new Error('queue expired'),
			finishedAt: '2026-01-01T00:00:01.250Z',
			skipIfTerminal: true,
		}),
	).toBe(false)
	expect(mocks.finishRun).toHaveBeenLastCalledWith({
		run: expect.objectContaining({
			finishedAt: '2026-01-01T00:00:01.250Z',
			durationMs: 1_250,
		}),
		logs: [],
		skipIfTerminal: true,
	})
	expect(mocks.dispatchRunErrorSubscriptionEvents).not.toHaveBeenCalled()
})

test('recovery dispatches the saved queue error without rewriting a terminal run', async () => {
	const env = createEnv()
	const userId = ownerIdFromStored('user-1')
	const handle: RunRecordHandle = {
		userId,
		id: 'manual-error',
		startedAt: '2026-01-01T00:00:00.000Z',
		persistence: 'eager',
		context: { surface: 'job', jobId: 'job-1' },
	}
	const error = Object.assign(new Error('maintenance'), {
		name: 'ExecutionContextUnavailable',
	})
	const finishedAt = '2026-01-01T00:00:01.250Z'
	const saved = {
		id: handle.id,
		status: 'error' as const,
		surface: 'job' as const,
		jobId: 'job-1',
		startedAt: handle.startedAt,
		finishedAt,
		errorName: error.name,
		errorMessage: error.message,
		metadata: {},
	}
	const resume = () =>
		recoverQueuedRunTerminal({ env, handle, error, finishedAt })
	mocks.finishRun.mockClear()
	mocks.dispatchRunErrorSubscriptionEvents.mockClear()
	mocks.getRun.mockResolvedValueOnce({ run: saved })
	await expect(resume()).resolves.toEqual({ status: 'error', finishedAt })
	expect(mocks.dispatchRunErrorSubscriptionEvents).toHaveBeenCalledWith(
		expect.objectContaining({
			userId,
			run: expect.objectContaining({
				id: handle.id,
				finishedAt,
				errorName: error.name,
				errorMessage: error.message,
				jobId: 'job-1',
			}),
		}),
	)
	// An interrupted notification may be handed off again under the same key.
	mocks.getRun.mockResolvedValueOnce({ run: saved })
	await resume()
	expect(mocks.dispatchRunErrorSubscriptionEvents.mock.calls[1]).toEqual(
		mocks.dispatchRunErrorSubscriptionEvents.mock.calls[0],
	)
	for (const other of [
		{ status: 'success' as const },
		{ errorName: 'OtherError' },
		{ finishedAt: handle.startedAt },
		{ parentRunId: 'parent' },
		{ surface: 'subscription' as const },
	]) {
		mocks.getRun.mockResolvedValueOnce({ run: { ...saved, ...other } })
		await resume()
	}
	expect(mocks.dispatchRunErrorSubscriptionEvents).toHaveBeenCalledTimes(2)
	expect(mocks.finishRun).not.toHaveBeenCalled()
	mocks.getRun.mockResolvedValueOnce(null)
	await expect(resume()).resolves.toBeUndefined()
})

test('finishRunRecord leaves run.error.recorded to the parent of a child run', async () => {
	consoleWarn.mockImplementation(() => {})
	mocks.dispatchRunErrorSubscriptionEvents.mockClear()
	const env = createEnv()
	const childHandle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: { surface: 'job', name: 'daily', parentRunId: 'parent-run' },
	})
	await finishRunRecord({
		env,
		handle: childHandle,
		status: 'error',
		error: new Error('The run was cancelled (deadline).'),
	})
	expect(mocks.finishRun).toHaveBeenCalledWith(
		expect.objectContaining({
			run: expect.objectContaining({
				id: childHandle!.id,
				status: 'error',
				parentRunId: 'parent-run',
			}),
		}),
	)
	expect(mocks.dispatchRunErrorSubscriptionEvents).not.toHaveBeenCalled()
})

test('ensureRunRecordStarted reissues the running insert and swallows RPC failures', async () => {
	consoleWarn.mockImplementation(() => {})
	const env = createEnv()
	const handle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: {
			surface: 'execute',
			name: null,
			idempotencyKey: 'execute:key-1',
		},
	})
	expect(handle).not.toBeNull()
	mocks.startRun.mockClear()
	await expect(ensureRunRecordStarted({ env, handle })).resolves.toBe(true)
	expect(mocks.startRun).toHaveBeenCalledTimes(1)
	expect(mocks.startRun).toHaveBeenCalledWith(
		expect.objectContaining({
			run: expect.objectContaining({
				id: handle?.id,
				status: 'running',
				idempotencyKey: 'execute:key-1',
			}),
		}),
	)

	mocks.startRun.mockRejectedValueOnce(new Error('do unavailable'))
	await expect(ensureRunRecordStarted({ env, handle })).resolves.toBe(false)
	expect(consoleWarn).toHaveBeenCalledWith(
		'run-record-ensure-start-failed',
		expect.any(Error),
	)
	await expect(ensureRunRecordStarted({ env, handle: null })).resolves.toBe(
		false,
	)
})

test('finishRunRecord awaits the terminal Durable Object write before scheduling side effects', async () => {
	let releaseFinish!: () => void
	const finishGate = new Promise<void>((resolve) => {
		releaseFinish = resolve
	})
	const finishRun = vi.fn(async () => {
		await finishGate
		return { ok: true, wrote: true }
	})
	const env = createEnv({
		RUN_LOG: {
			idFromName: () => ({ toString: () => 'run-log-id' }),
			get: () => ({ finishRun }),
		} as unknown as Env['RUN_LOG'],
	})
	const waitUntil = vi.fn<(promise: Promise<unknown>) => void>()
	const handle: RunRecordHandle = {
		id: 'slow-export-run',
		userId: ownerIdFromStored('user-1'),
		startedAt: new Date().toISOString(),
		persistence: 'eager',
		context: { surface: 'export', name: './slow-export' },
	}

	const onPersisted = vi.fn(() => undefined)
	let settled = false
	const finishing = finishRunRecord({
		env,
		handle,
		status: 'success',
		onPersisted,
		waitUntil,
	}).then(() => {
		settled = true
	})
	await Promise.resolve()
	expect(settled).toBe(false)
	expect(waitUntil).not.toHaveBeenCalled()
	expect(onPersisted).not.toHaveBeenCalled()

	releaseFinish()
	await finishing
	expect(finishRun).toHaveBeenCalledTimes(1)
	expect(waitUntil).toHaveBeenCalledTimes(1)
	expect(onPersisted).toHaveBeenCalledExactlyOnceWith('success', 'eager')
	expect(onPersisted).toHaveBeenCalledBefore(waitUntil)
})

test('a confirmed write is observed before subscribers run, without changing the wait for delivery', async () => {
	const env = createEnv()
	const handle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: { surface: 'execute' },
	})
	const notifying = Promise.withResolvers<void>()
	const delivery = Promise.withResolvers<void>()
	mocks.dispatchRunErrorSubscriptionEvents.mockImplementationOnce(async () => {
		notifying.resolve()
		await delivery.promise
		return []
	})
	const onPersisted = vi.fn(() => {
		throw new Error('diagnostics unavailable')
	})
	let settled = false
	const finishing = finishRunRecord({
		env,
		handle,
		status: 'error',
		onPersisted,
	}).then((saved) => {
		settled = true
		return saved
	})
	try {
		await Promise.race([notifying.promise, finishing])
		expect(onPersisted).toHaveBeenCalledExactlyOnceWith('error', 'eager')
		expect(onPersisted).toHaveBeenCalledBefore(
			mocks.dispatchRunErrorSubscriptionEvents,
		)
		expect(settled).toBe(false)
	} finally {
		delivery.resolve()
		await expect(finishing).resolves.toBe(true)
	}
	expect(mocks.finishRun).toHaveBeenCalledTimes(1)
	expect(mocks.dispatchRunErrorSubscriptionEvents).toHaveBeenCalledTimes(1)
})

test('a skipped success does not publish a terminal write', async () => {
	const env = createEnv()
	const handle = beginRunRecord({
		env,
		userId: ownerIdFromStored('user-1'),
		context: { surface: 'export' },
	})
	const onPersisted = vi.fn()
	await expect(
		finishRunRecord({ env, handle, status: 'success', onPersisted }),
	).resolves.toBe(true)
	expect(mocks.finishRun).not.toHaveBeenCalled()
	expect(onPersisted).not.toHaveBeenCalled()
})

test('activation reads never throw when RunLog is missing or RPC fails', async () => {
	consoleWarn.mockImplementation(() => {})
	const envWithoutBinding = {} as Env
	await expect(
		listPackageRunSuccesses({
			env: envWithoutBinding,
			userId: ownerIdFromStored('user-1'),
		}),
	).resolves.toEqual([])
	await expect(
		listActivationMilestones({
			env: envWithoutBinding,
			userId: ownerIdFromStored('user-1'),
		}),
	).resolves.toEqual([])

	mocks.listPackageRunSuccesses.mockRejectedValueOnce(
		new Error('do unavailable'),
	)
	mocks.listActivationMilestones.mockRejectedValueOnce(
		new Error('do unavailable'),
	)
	const env = createEnv()
	await expect(
		listPackageRunSuccesses({ env, userId: ownerIdFromStored('user-1') }),
	).resolves.toEqual([])
	await expect(
		listActivationMilestones({ env, userId: ownerIdFromStored('user-1') }),
	).resolves.toEqual([])
	expect(consoleWarn).toHaveBeenCalledWith(
		'package-run-successes-list-failed',
		expect.any(Error),
	)
	expect(consoleWarn).toHaveBeenCalledWith(
		'activation-milestones-list-failed',
		expect.any(Error),
	)
})

test('listRunRecords normalizes since/until to UTC ISO before lexical RunLog compares', async () => {
	mocks.listRuns.mockClear()
	await listRunRecords({
		env: createEnv(),
		userId: ownerIdFromStored('user-1'),
		filter: {
			since: '2026-10-11T00:56:00-06:00',
			until: '2026-10-12T04:00:00Z',
		},
	})
	expect(mocks.listRuns).toHaveBeenCalledWith(
		expect.objectContaining({
			since: '2026-10-11T06:56:00.000Z',
			until: '2026-10-12T04:00:00.000Z',
		}),
	)
	await expect(
		listRunRecords({
			env: createEnv(),
			userId: ownerIdFromStored('user-1'),
			filter: { until: 'not-a-timestamp' },
		}),
	).rejects.toThrow(/Invalid ISO timestamp filter/)
})

test('summarizeRunRecords normalizes since to UTC ISO and rejects invalid timestamps', async () => {
	mocks.summarize.mockClear()
	await summarizeRunRecords({
		env: createEnv(),
		userId: ownerIdFromStored('user-1'),
		since: '2026-10-11T00:56:00-06:00',
	})
	expect(mocks.summarize).toHaveBeenCalledWith(
		expect.objectContaining({
			since: '2026-10-11T06:56:00.000Z',
		}),
	)
	await expect(
		summarizeRunRecords({
			env: createEnv(),
			userId: ownerIdFromStored('user-1'),
			since: 'not-a-date',
		}),
	).rejects.toThrow(/Invalid ISO timestamp filter/)
})
