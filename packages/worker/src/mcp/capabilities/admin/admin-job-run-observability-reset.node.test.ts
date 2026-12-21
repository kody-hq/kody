import type { JobsStore } from '@kody-internal/shared/jobs/store.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import type * as AuditLog from '#worker/audit-log.ts'
import type * as JobsDataModule from '#worker/jobs/jobs-data.ts'
import type * as RunRecordsModule from '#worker/run-records/service.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

const mocks = vi.hoisted(() => ({
	getJobById: vi.fn<JobsStore['getJobById']>(),
	clearJobLastRunStatus: vi.fn<JobsStore['clearJobLastRunStatus']>(),
	getJobRunObservability:
		vi.fn<typeof RunRecordsModule.getJobRunObservability>(),
	deleteJobRunObservability:
		vi.fn<typeof RunRecordsModule.deleteJobRunObservability>(),
	logAuditEvent: vi.fn<typeof AuditLog.logAuditEvent>(async () => ({
		persisted: false,
		failedSinks: [],
	})),
}))

vi.mock('#worker/jobs/jobs-data.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof JobsDataModule>()
	return {
		...actual,
		jobsData: () =>
			({
				getJobById: mocks.getJobById,
				clearJobLastRunStatus: mocks.clearJobLastRunStatus,
			}) as unknown as JobsStore,
	}
})

vi.mock('#worker/run-records/service.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof RunRecordsModule>()
	return {
		...actual,
		getJobRunObservability: mocks.getJobRunObservability,
		deleteJobRunObservability: mocks.deleteJobRunObservability,
	}
})

vi.mock('#worker/audit-log.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof AuditLog>()
	return {
		...actual,
		logAuditEvent: mocks.logAuditEvent,
	}
})

const { adminJobRunObservabilityResetCapability } =
	await import('./admin-job-run-observability-reset.ts')

const ownerId = testStableUserIdFromEmail('job-obs-owner@example.com')
const adminUserId = testStableUserIdFromEmail('job-obs-admin@example.com')
const jobId = 'package-job:7460c044-509b-47a2-a163-23e225c3de97:reconcile'
const reason = 'Clear stale skip errors recorded before PR #6526.'

function createAdminCtx() {
	const first = vi.fn().mockResolvedValue({
		id: 1,
		stable_user_id: adminUserId,
		email: 'admin@example.com',
		username: 'admin',
	})
	const prepare = vi.fn(() => ({
		bind: vi.fn(() => ({ first })),
	}))
	return {
		env: { APP_DB: { prepare } } as unknown as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored(adminUserId),
				email: 'admin@example.com',
				displayName: 'Admin',
				roles: ['admin'],
			},
		}),
	} as never
}

beforeEach(() => {
	vi.clearAllMocks()
})

test('dry_run inspects observability without deleting RunLog or clearing D1', async () => {
	mocks.getJobById.mockResolvedValue({
		id: jobId,
		claim_token: null,
		last_run_at: '2026-12-19T12:00:00.000Z',
		last_run_status: 'error',
	} as never)
	mocks.getJobRunObservability.mockResolvedValue({
		jobId,
		lastRunAt: '2026-12-19T12:00:00.000Z',
		lastRunStatus: 'error',
		lastRunError: 'No enablement configured',
		lastDurationMs: 12,
		runCount: 50,
		successCount: 0,
		errorCount: 50,
		updatedAt: '2026-12-19T12:00:00.000Z',
	})

	const result = await adminJobRunObservabilityResetCapability.handler(
		{
			stable_user_id: ownerId,
			job_id: jobId,
			dry_run: true,
			reason,
		},
		createAdminCtx(),
	)

	expect(result).toEqual({
		job_id: jobId,
		dry_run: true,
		before: {
			d1_last_run_at: '2026-12-19T12:00:00.000Z',
			d1_last_run_status: 'error',
			run_log: {
				last_run_at: '2026-12-19T12:00:00.000Z',
				last_run_status: 'error',
				last_run_error: 'No enablement configured',
				last_duration_ms: 12,
				run_count: 50,
				success_count: 0,
				error_count: 50,
				updated_at: '2026-12-19T12:00:00.000Z',
			},
		},
		run_log_deleted: false,
		d1_cleared: false,
	})
	expect(mocks.deleteJobRunObservability).not.toHaveBeenCalled()
	expect(mocks.clearJobLastRunStatus).not.toHaveBeenCalled()
})

test('dry_run false clears jobs store last_run fields and deletes RunLog observability', async () => {
	mocks.getJobById.mockResolvedValue({
		id: jobId,
		claim_token: null,
		last_run_at: '2026-12-19T12:00:00.000Z',
		last_run_status: 'error',
	} as never)
	mocks.getJobRunObservability.mockResolvedValue({
		jobId,
		lastRunAt: '2026-12-19T12:00:00.000Z',
		lastRunStatus: 'error',
		lastRunError: 'No enablement configured',
		lastDurationMs: 12,
		runCount: 50,
		successCount: 0,
		errorCount: 50,
		updatedAt: '2026-12-19T12:00:00.000Z',
	})
	mocks.clearJobLastRunStatus.mockResolvedValue({
		matched: true,
		cleared: true,
	})
	mocks.deleteJobRunObservability.mockResolvedValue({ deleted: true })

	const result = await adminJobRunObservabilityResetCapability.handler(
		{
			stable_user_id: ownerId,
			job_id: jobId,
			dry_run: false,
			reason,
		},
		createAdminCtx(),
	)

	expect(result.dry_run).toBe(false)
	expect(result.run_log_deleted).toBe(true)
	expect(result.d1_cleared).toBe(true)
	expect(mocks.getJobRunObservability).toHaveBeenCalledWith(
		expect.objectContaining({ userId: ownerId, jobId, strict: true }),
	)
	expect(mocks.deleteJobRunObservability).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerId,
			jobId,
			expectedUpdatedAt: '2026-12-19T12:00:00.000Z',
			expectedRunCount: 50,
		}),
	)
	expect(mocks.clearJobLastRunStatus).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerId,
			jobId,
			expectedLastRunAt: '2026-12-19T12:00:00.000Z',
			expectedLastRunStatus: 'error',
		}),
	)
	expect(mocks.logAuditEvent).toHaveBeenCalled()
})

test('validates null/null D1 snapshot before deleting RunLog observability', async () => {
	mocks.getJobById.mockResolvedValue({
		id: jobId,
		claim_token: null,
		last_run_at: null,
		last_run_status: null,
	} as never)
	mocks.getJobRunObservability.mockResolvedValue({
		jobId,
		lastRunAt: '2026-12-19T12:00:00.000Z',
		lastRunStatus: 'error',
		lastRunError: 'Stale',
		lastDurationMs: 12,
		runCount: 1,
		successCount: 0,
		errorCount: 1,
		updatedAt: '2026-12-19T12:00:00.000Z',
	})
	mocks.clearJobLastRunStatus.mockResolvedValue({
		matched: false,
		cleared: false,
	})

	await expect(
		adminJobRunObservabilityResetCapability.handler(
			{
				stable_user_id: ownerId,
				job_id: jobId,
				dry_run: false,
				reason,
			},
			createAdminCtx(),
		),
	).rejects.toThrow('Job run state changed concurrently')
	expect(mocks.deleteJobRunObservability).not.toHaveBeenCalled()
})

test('refuses apply while the job is claimed/running', async () => {
	mocks.getJobById.mockResolvedValue({
		id: jobId,
		claim_token: 'claim-1',
		last_run_at: '2026-12-19T12:00:00.000Z',
		last_run_status: 'error',
	} as never)
	mocks.getJobRunObservability.mockResolvedValue(null)

	await expect(
		adminJobRunObservabilityResetCapability.handler(
			{
				stable_user_id: ownerId,
				job_id: jobId,
				dry_run: false,
				reason,
			},
			createAdminCtx(),
		),
	).rejects.toThrow('Job is currently claimed/running')
	expect(mocks.clearJobLastRunStatus).not.toHaveBeenCalled()
	expect(mocks.deleteJobRunObservability).not.toHaveBeenCalled()
})

test('throws McpCallerError when the job does not exist for that owner', async () => {
	mocks.getJobById.mockResolvedValue(null)

	await expect(
		adminJobRunObservabilityResetCapability.handler(
			{
				stable_user_id: ownerId,
				job_id: jobId,
				dry_run: false,
				reason,
			},
			createAdminCtx(),
		),
	).rejects.toThrow(`Job not found: stable_user_id=${ownerId};job_id=${jobId}.`)
	expect(mocks.deleteJobRunObservability).not.toHaveBeenCalled()
	expect(mocks.clearJobLastRunStatus).not.toHaveBeenCalled()
})
