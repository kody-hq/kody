import { expect, test } from 'vitest'
import { applyExecutionOutcome } from './process-due-jobs.ts'
import type { JobRecord } from './types.ts'

function baseJob(overrides: Partial<JobRecord> = {}): JobRecord {
	return {
		id: 'job_1',
		userId: 'usr_1' as JobRecord['userId'],
		name: 'Nightly sync',
		sourceId: 'src_1',
		publishedCommit: 'abc123',
		schedule: { type: 'interval', every: '1h' },
		timezone: 'UTC',
		enabled: true,
		killSwitchEnabled: false,
		createdAt: '2026-11-30T00:00:00.000Z',
		updatedAt: '2026-11-30T00:00:00.000Z',
		nextRunAt: '2026-11-30T01:00:00.000Z',
		lastRunAt: '2026-11-29T23:00:00.000Z',
		lastRunStatus: 'error',
		...overrides,
	} as JobRecord
}

test('applyExecutionOutcome preserves lastRunStatus and lastRunAt when execution is deferred to a context', () => {
	const job = baseJob({
		lastRunStatus: 'error',
		lastRunAt: '2026-11-29T23:00:00.000Z',
	})
	const updated = applyExecutionOutcome(
		job,
		{
			execution: {
				ok: true,
				deferred: true,
				result: { status: 'running_on_execution_context', runId: 'run_1' },
				logs: [],
			},
			startedAt: '2026-11-30T01:00:00.000Z',
			finishedAt: '2026-11-30T01:05:00.000Z',
			durationMs: 300_000,
		},
		{ nextRunAt: '2026-11-30T02:00:00.000Z' },
	)

	expect(updated.lastRunStatus).toBe('error')
	expect(updated.lastRunAt).toBe('2026-11-29T23:00:00.000Z')
	expect(updated.nextRunAt).toBe('2026-11-30T02:00:00.000Z')
})

test('applyExecutionOutcome writes success when execution completes without deferral', () => {
	const job = baseJob({ lastRunStatus: 'error' })
	const updated = applyExecutionOutcome(
		job,
		{
			execution: { ok: true, result: { synced: 5 }, logs: [] },
			startedAt: '2026-11-30T01:00:00.000Z',
			finishedAt: '2026-11-30T01:00:05.000Z',
			durationMs: 5_000,
		},
		{ nextRunAt: '2026-11-30T02:00:00.000Z' },
	)

	expect(updated.lastRunStatus).toBe('success')
	expect(updated.lastRunAt).toBe('2026-11-30T01:00:05.000Z')
})
