import { DatabaseSync } from 'node:sqlite'
import type * as HighlightCodeModule from '#app/highlight-code.ts'
import type * as authenticatedUserModule from '#app/authenticated-user.ts'
import type * as appBaseUrl from '#worker/app-base-url.ts'
import type { JobRecord } from '@kody-internal/shared/jobs/types.ts'
import { packageIdFromJobId } from '#worker/jobs/package-job-id.ts'
import type { JobRow } from '@kody-internal/shared/jobs/repo.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import type { JobRunObservabilityRecord } from '#worker/run-records/job-run-observability.ts'
import type { RunRecord } from '#worker/run-records/types.ts'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { highlightJsonValue } from '#app/highlight-code.ts'
import {
	loadAccountJobDetail,
	loadAccountJobList,
	loadAccountJobParams,
	loadAccountJobRecentRuns,
} from '#app/account-jobs-data.ts'
import { runAccountJobNow, setAccountJobKillSwitch } from './account-jobs.ts'

vi.mock('#app/highlight-code.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof HighlightCodeModule>()
	return { ...actual, highlightJsonValue: vi.fn(actual.highlightJsonValue) }
})

const mockMutations = vi.hoisted(() => ({
	updateJob: vi.fn(),
	runJobNowViaManager: vi.fn(),
	getAppBaseUrl: vi.fn<typeof appBaseUrl.getAppBaseUrl>(
		() => 'https://example.com',
	),
}))

vi.mock('#worker/app-base-url.ts', () => ({
	getAppBaseUrl: (...args: Parameters<typeof appBaseUrl.getAppBaseUrl>) =>
		mockMutations.getAppBaseUrl(...args),
}))

vi.mock('#worker/jobs/service.ts', () => ({
	updateJob: (...args: Array<unknown>) => mockMutations.updateJob(...args),
}))

vi.mock('#worker/jobs/manager-client.ts', () => ({
	runJobNowViaManager: (...args: Array<unknown>) =>
		mockMutations.runJobNowViaManager(...args),
}))

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof authenticatedUserModule.readAuthenticatedAppUser>>
>

const orgId = ownerIdFromStored('org-acme')
const otherOrgId = ownerIdFromStored('org-other')
const personId = personIdFromStored('stable-user-1')
const grantorId = personIdFromStored('stable-owner-2')
const jobsRequestUrl = 'https://example.com/@acme/-/jobs'

function makeJobRecord(
	overrides: Partial<JobRecord> & { id: string },
): JobRecord {
	const now = new Date(0).toISOString()
	return {
		version: 1,
		userId: orgId,
		name: 'Nightly package job',
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
		storageId: 'storage-1',
		params: { topic: 'news' },
		schedule: { type: 'cron', expression: '0 9 * * *' },
		timezone: 'UTC',
		enabled: true,
		killSwitchEnabled: false,
		expiresAt: null,
		createdAt: now,
		updatedAt: now,
		nextRunAt: '2026-07-26T09:00:00.000Z',
		lastRunAt: '2026-07-25T09:00:00.000Z',
		lastRunStatus: 'success',
		runCount: 0,
		successCount: 0,
		errorCount: 0,
		...overrides,
	}
}

function toJobRow(record: JobRecord): JobRow {
	return {
		id: record.id,
		user_id: record.userId,
		created_by_user_id: null,
		owner_transfer_id: null,
		deleted_at: null,
		deleting_at: null,
		name: record.name,
		source_id: record.sourceId,
		published_commit: record.publishedCommit,
		repo_check_policy_json: null,
		storage_id: record.storageId,
		params_json: record.params ? JSON.stringify(record.params) : null,
		schedule_json: JSON.stringify(record.schedule),
		timezone: record.timezone,
		enabled: record.enabled ? 1 : 0,
		kill_switch_enabled: record.killSwitchEnabled ? 1 : 0,
		expires_at: record.expiresAt,
		disabled_reason: record.disabledReason ?? null,
		caller_context_json: '{}',
		created_at: record.createdAt,
		updated_at: record.updatedAt,
		last_run_at: record.lastRunAt ?? null,
		last_run_status: record.lastRunStatus ?? null,
		next_run_at: record.nextRunAt,
		claim_token: null,
		running_since: null,
		lease_expires_at: null,
		claimed_scheduled_for: null,
		retry_scheduled_for: null,
		retry_count: 0,
		last_completed_scheduled_for: null,
		record,
		callerContextJson: '{}',
		callerContext: null,
		schedulerWakeAt: record.nextRunAt,
	}
}

const packageJobRecord = makeJobRecord({
	id: 'package-job:pkg-1:nightly',
	name: 'Nightly package job',
	params: { topic: 'news' },
	schedule: { type: 'cron', expression: '0 9 * * *' },
})

const missingPackageJobRecord = makeJobRecord({
	id: 'package-job:pkg-missing:hourly',
	name: 'Hourly job from a missing package',
	params: undefined,
	schedule: { type: 'interval', every: '1h' },
	lastRunStatus: 'error',
	lastRunAt: '2026-07-25T01:00:00.000Z',
})

const offPageJobRecord = makeJobRecord({
	id: 'package-job:pkg-2:offpage',
	name: 'Off-page archival job',
	sourceId: 'source-2',
	publishedCommit: 'commit-2',
	storageId: 'storage-2',
	params: { windowDays: 30 },
	schedule: { type: 'cron', expression: '30 2 * * *' },
})

const foreignOrgJobRecord = makeJobRecord({
	id: 'package-job:pkg-foreign:daily',
	userId: otherOrgId,
	name: 'Foreign org job',
})

function makeRunRecord(
	overrides: Partial<RunRecord> & { id: string; jobId: string },
): RunRecord {
	return {
		surface: 'job',
		status: 'success',
		name: 'Nightly package job',
		packageId: null,
		kodyId: null,
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
		storageId: 'storage-1',
		workflowId: null,
		invocationId: null,
		sessionId: null,
		idempotencyKey: null,
		parentRunId: null,
		startedAt: '2026-07-25T09:00:00.000Z',
		finishedAt: '2026-07-25T09:00:00.120Z',
		durationMs: 120,
		errorName: null,
		errorMessage: null,
		errorTriage: null,
		triageNote: null,
		triagedAt: null,
		triagedBy: null,
		startedBy: null,
		metadata: {},
		logCount: 0,
		...overrides,
	}
}

function createHarness(options?: {
	role?: 'owner' | 'member'
	jobs?: Array<JobRecord>
	observability?: Array<JobRunObservabilityRecord>
	runsByJobId?: Record<string, Array<RunRecord>>
	packages?: Array<{
		id: string
		userId?: OwnerId
		name: string
		kodyId: string
		sourceId: string
	}>
}) {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	onTestFinished(() => sqlite.close())
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	const now = '2026-01-01T00:00:00.000Z'
	const role = options?.role ?? 'owner'
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, access_epoch, created_at, updated_at)
			 VALUES (?, 'acme', 'Acme', 0, ?, ?)`,
		)
		.run(orgId, now, now)
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, ?, ?)`,
		)
		.run(orgId, personId, role, now)

	const packages = options?.packages ?? [
		{
			id: 'pkg-1',
			name: '@acme/state-store',
			kodyId: 'state-store',
			sourceId: 'source-pkg-1',
		},
		{
			id: 'pkg-2',
			name: '@acme/archive-runner',
			kodyId: 'archive-runner',
			sourceId: 'source-pkg-2',
		},
	]
	for (const pkg of packages) {
		sqlite
			.prepare(
				`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
				 VALUES (?, ?, ?, ?, '', ?)`,
			)
			.run(pkg.id, pkg.userId ?? orgId, pkg.name, pkg.kodyId, pkg.sourceId)
	}

	const jobRows = (
		options?.jobs ?? [packageJobRecord, missingPackageJobRecord]
	).map(toJobRow)
	const observabilityByJobId = new Map(
		(
			options?.observability ?? [
				{
					jobId: packageJobRecord.id,
					lastRunAt: '2026-07-25T09:00:00.000Z',
					lastRunStatus: 'success',
					lastRunError: null,
					lastDurationMs: 120,
					runCount: 3,
					successCount: 3,
					errorCount: 0,
					updatedAt: '2026-07-25T09:00:00.120Z',
				},
				{
					jobId: missingPackageJobRecord.id,
					lastRunAt: '2026-07-25T01:00:00.000Z',
					lastRunStatus: 'error',
					lastRunError: 'boom',
					lastDurationMs: 50,
					runCount: 2,
					successCount: 1,
					errorCount: 1,
					updatedAt: '2026-07-25T01:00:00.050Z',
				},
			]
		).map((entry) => [entry.jobId, entry] as const),
	)
	const runsByJobId = options?.runsByJobId ?? {
		[packageJobRecord.id]: [
			makeRunRecord({
				id: `${packageJobRecord.id}-run-0`,
				jobId: packageJobRecord.id,
				startedAt: '2026-07-25T09:00:00.000Z',
				finishedAt: '2026-07-25T09:00:00.120Z',
				status: 'success',
				durationMs: 120,
				metadata: { trigger: 'manual' },
			}),
			makeRunRecord({
				id: `${packageJobRecord.id}-run-1`,
				jobId: packageJobRecord.id,
				startedAt: '2026-07-24T09:00:00.000Z',
				finishedAt: '2026-07-24T09:00:00.080Z',
				status: 'success',
				durationMs: 80,
				idempotencyKey: `scheduled-job:${packageJobRecord.id}:2026-07-24T09:00:00.000Z`,
				metadata: { trigger: 'scheduled' },
			}),
		],
		[missingPackageJobRecord.id]: [
			makeRunRecord({
				id: `${missingPackageJobRecord.id}-run-0`,
				jobId: missingPackageJobRecord.id,
				startedAt: '2026-07-25T01:00:00.000Z',
				finishedAt: '2026-07-25T01:00:00.050Z',
				status: 'error',
				durationMs: 50,
				errorName: 'Error',
				errorMessage: 'boom',
			}),
			makeRunRecord({
				id: `${missingPackageJobRecord.id}-run-1`,
				jobId: missingPackageJobRecord.id,
				startedAt: '2026-07-25T02:00:00.000Z',
				finishedAt: null,
				status: 'running',
				durationMs: null,
				metadata: { trigger: 'manual' },
			}),
		],
	}

	const readPage = async (input: {
		userId: string
		packageId?: string
		visibleJobIds?: Array<string>
		limit?: number
		offset?: number
	}) => {
		const matching = jobRows.filter(
			(row) =>
				row.user_id === input.userId &&
				(!input.visibleJobIds || input.visibleJobIds.includes(row.id)) &&
				(!input.packageId || packageIdFromJobId(row.id) === input.packageId),
		)
		const offset = input.offset ?? 0
		const limit = input.limit
		return matching.slice(
			offset,
			limit === undefined ? undefined : offset + limit,
		)
	}
	const jobsDouble = {
		listJobsForUser: vi.fn(readPage),
		listScopedJobsForUser: vi.fn(readPage),
		getJobById: vi.fn(async (input: { userId: string; jobId: string }) => {
			return (
				jobRows.find(
					(row) => row.user_id === input.userId && row.id === input.jobId,
				) ?? null
			)
		}),
	}

	const runLogDouble = {
		listRuns: vi.fn(
			async (input: { jobId?: string | null; limit?: number }) => {
				const jobId = input.jobId ?? ''
				const runs = (runsByJobId[jobId] ?? []).slice(0, input.limit ?? 20)
				return { runs, nextCursor: null }
			},
		),
		getJobRunObservability: vi.fn(async (input: { jobId: string }) => {
			return observabilityByJobId.get(input.jobId) ?? null
		}),
		getJobRunObservabilityBatch: vi.fn(
			async (input: { jobIds: Array<string> }) => {
				return input.jobIds
					.map((jobId) => observabilityByJobId.get(jobId))
					.filter(
						(entry): entry is JobRunObservabilityRecord => entry !== undefined,
					)
			},
		),
	}

	const db = createD1FromSqlite(sqlite)
	const env = {
		APP_DB: db,
		JOBS: jobsDouble,
		RUN_LOG: {
			idFromName: (name: string) => name,
			get: () => runLogDouble,
		},
		COOKIE_SECRET: 'secret',
	} as unknown as Env

	const user: AuthenticatedUser = {
		sessionUserId: '42',
		userId: 42,
		username: 'test-user',
		email: 'user@example.com',
		emailVerified: true,
		emailVerificationDelivery: null,
		displayName: 'user',
		roles: ['user'],
		permissions: [],
		artifactOwnerIds: [],
		mcpUser: {
			userId: personId,
			email: 'user@example.com',
			username: 'test-user',
			displayName: 'user',
		},
		request: deriveRequestContext({
			user: {
				userId: personId,
				username: 'test-user',
			},
			source: { kind: 'session' },
			orgBinding: {
				org: { id: orgId, slug: 'acme' },
				role,
			},
		}),
	}

	function grantJobPermissions(jobId: string, permissions: Array<string>) {
		const grantId = `grant-${jobId}`
		sqlite
			.prepare(
				`INSERT INTO grants (
					id, org_id, resource_type, resource_id, subject_type, subject_id,
					preset, created_by_user_id, created_at, updated_at
				) VALUES (?, ?, 'job', ?, 'user', ?, NULL, ?, ?, ?)`,
			)
			.run(grantId, orgId, jobId, personId, grantorId, now, now)
		for (const permission of permissions) {
			sqlite
				.prepare(
					`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
				)
				.run(grantId, permission)
		}
		sqlite
			.prepare(`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?`)
			.run(orgId)
	}

	return {
		env,
		user,
		jobsDouble,
		runLogDouble,
		grantJobPermissions,
	}
}

beforeEach(() => {
	vi.clearAllMocks()
})

test('loadAccountJobList lists package jobs with hydrated observability and shares on-page selection', async () => {
	const { env, user, jobsDouble, runLogDouble } = createHarness()

	const page = await loadAccountJobList({
		env,
		user,
		jobId: packageJobRecord.id,
	})

	expect(page).toMatchObject({
		ok: true,
		username: 'acme',
		teamOrg: true,
		page: 1,
		pageSize: 100,
		hasNextPage: false,
		jobs: [
			expect.objectContaining({
				id: packageJobRecord.id,
				packageId: 'pkg-1',
				packageName: '@acme/state-store',
				packageKodyId: 'state-store',
				scheduleType: 'cron',
				enabled: true,
				killSwitchEnabled: false,
				expiresAt: null,
				expired: false,
				lastRunStatus: 'success',
				runCount: 3,
				successCount: 3,
				errorCount: 0,
			}),
			expect.objectContaining({
				id: missingPackageJobRecord.id,
				packageId: 'pkg-missing',
				packageName: null,
				packageKodyId: null,
				scheduleType: 'interval',
				lastRunStatus: 'error',
				runCount: 2,
				successCount: 1,
				errorCount: 1,
			}),
		],
		selection: {
			jobId: packageJobRecord.id,
			detail: expect.objectContaining({
				id: packageJobRecord.id,
				packageName: '@acme/state-store',
				hasParams: true,
				recentRuns: [],
				lastDurationMs: 120,
				storageId: 'storage-1',
				sourceId: 'source-1',
				publishedCommit: 'commit-1',
			}),
		},
	})
	expect(jobsDouble.listJobsForUser).toHaveBeenCalledWith({
		userId: orgId,
		limit: 101,
		offset: 0,
	})
	expect(jobsDouble.getJobById).not.toHaveBeenCalled()
	expect(runLogDouble.listRuns).not.toHaveBeenCalled()
})

test('loadAccountJobList resolves off-page and missing selected jobs via storage lookup', async () => {
	const pagedJobs = Array.from({ length: 101 }, (_, index) =>
		makeJobRecord({
			id: `package-job:pkg-1:job-${index}`,
			name: `Job ${index}`,
		}),
	)
	const { env, user, jobsDouble } = createHarness({
		jobs: [...pagedJobs, offPageJobRecord],
	})

	const offPage = await loadAccountJobList({
		env,
		user,
		page: 1,
		jobId: offPageJobRecord.id,
	})
	expect(offPage.jobs).toHaveLength(100)
	expect(offPage.hasNextPage).toBe(true)
	expect(offPage.selection).toMatchObject({
		jobId: offPageJobRecord.id,
		detail: {
			id: offPageJobRecord.id,
			packageId: 'pkg-2',
			packageName: '@acme/archive-runner',
			packageKodyId: 'archive-runner',
			hasParams: true,
			recentRuns: [],
		},
	})
	expect(jobsDouble.getJobById).toHaveBeenCalledWith({
		userId: orgId,
		jobId: offPageJobRecord.id,
	})

	const missing = await loadAccountJobList({
		env,
		user,
		jobId: 'package-job:pkg-1:does-not-exist',
	})
	expect(missing.selection).toEqual({
		jobId: 'package-job:pkg-1:does-not-exist',
		detail: null,
	})
})

test('a Library link scopes jobs before pagination and still respects job grants', async () => {
	const { env, user } = createHarness({
		jobs: [
			...Array.from({ length: 101 }, (_, i) =>
				makeJobRecord({ id: 'package-job:pkg-1:' + i }),
			),
			offPageJobRecord,
		],
	})
	const input = { env, user, work: 'archive-runner' }
	const page = await loadAccountJobList(input)
	expect(page.jobs.map((job) => job.id)).toEqual([offPageJobRecord.id])
	expect(page.hasNextPage).toBe(false)
	expect(
		(await loadAccountJobList({ ...input, work: 'missing' })).jobs,
	).toEqual([])
	expect(
		(
			await loadAccountJobList({
				...input,
				visibleJobIds: new Set([packageJobRecord.id]),
			})
		).jobs,
	).toEqual([])
})

test('loadAccountJobList filters and paginates to visibleJobIds for job-scoped readers', async () => {
	const { env, user } = createHarness({
		jobs: [packageJobRecord, missingPackageJobRecord, offPageJobRecord],
	})

	const page = await loadAccountJobList({
		env,
		user,
		visibleJobIds: new Set([missingPackageJobRecord.id, offPageJobRecord.id]),
	})

	expect(page.jobs.map((job) => job.id)).toEqual([
		missingPackageJobRecord.id,
		offPageJobRecord.id,
	])
	expect(page.hasNextPage).toBe(false)
})

test('loadAccountJobDetail loads existing jobs, missing packages, and returns null for missing or foreign jobs', async () => {
	const { env, user } = createHarness({
		jobs: [packageJobRecord, missingPackageJobRecord, foreignOrgJobRecord],
	})

	const detail = await loadAccountJobDetail({
		env,
		user,
		jobId: packageJobRecord.id,
	})
	expect(detail).toMatchObject({
		id: packageJobRecord.id,
		packageId: 'pkg-1',
		packageName: '@acme/state-store',
		packageKodyId: 'state-store',
		hasParams: true,
		schedule: { type: 'cron', expression: '0 9 * * *' },
		lastRunStatus: 'success',
		lastRunError: null,
		lastDurationMs: 120,
		runCount: 3,
		successCount: 3,
		errorCount: 0,
		recentRuns: [],
		storageId: 'storage-1',
		sourceId: 'source-1',
		publishedCommit: 'commit-1',
	})

	const missingPkgDetail = await loadAccountJobDetail({
		env,
		user,
		jobId: missingPackageJobRecord.id,
	})
	expect(missingPkgDetail).toMatchObject({
		id: missingPackageJobRecord.id,
		packageId: 'pkg-missing',
		packageName: null,
		packageKodyId: null,
		hasParams: false,
		lastRunStatus: 'error',
		lastRunError: 'boom',
		lastDurationMs: 50,
		runCount: 2,
		successCount: 1,
		errorCount: 1,
	})

	expect(
		await loadAccountJobDetail({
			env,
			user,
			jobId: 'package-job:pkg-1:missing',
		}),
	).toBeNull()
	expect(
		await loadAccountJobDetail({
			env,
			user,
			jobId: foreignOrgJobRecord.id,
		}),
	).toBeNull()
})

test('loadAccountJobParams highlights existing params and skips highlighting when params or job are absent', async () => {
	const { env, user } = createHarness()
	const highlight = vi.mocked(highlightJsonValue)

	const loaded = await loadAccountJobParams({
		env,
		user,
		jobId: packageJobRecord.id,
	})
	expect(loaded).toMatchObject({
		params: { topic: 'news' },
		highlighted: {
			code: expect.stringContaining('"topic": "news"'),
		},
	})
	expect(highlight).toHaveBeenCalledExactlyOnceWith(
		env,
		packageJobRecord.params,
	)

	highlight.mockClear()
	expect(
		await loadAccountJobParams({
			env,
			user,
			jobId: missingPackageJobRecord.id,
		}),
	).toBeNull()
	expect(
		await loadAccountJobParams({
			env,
			user,
			jobId: 'package-job:pkg-1:missing',
		}),
	).toBeNull()
	expect(highlight).not.toHaveBeenCalled()
})

test('loadAccountJobRecentRuns maps run history and returns null without querying RunLog for missing jobs', async () => {
	const { env, user, runLogDouble } = createHarness()

	const runs = await loadAccountJobRecentRuns({
		env,
		user,
		jobId: packageJobRecord.id,
	})
	expect(runs).toEqual([
		{
			id: `${packageJobRecord.id}-run-0`,
			startedAt: '2026-07-25T09:00:00.000Z',
			finishedAt: '2026-07-25T09:00:00.120Z',
			status: 'success',
			durationMs: 120,
			error: null,
			trigger: 'manual',
		},
		{
			id: `${packageJobRecord.id}-run-1`,
			startedAt: '2026-07-24T09:00:00.000Z',
			finishedAt: '2026-07-24T09:00:00.080Z',
			status: 'success',
			durationMs: 80,
			error: null,
			trigger: 'scheduled',
		},
	])
	expect(runLogDouble.listRuns).toHaveBeenCalledWith(
		expect.objectContaining({
			jobId: packageJobRecord.id,
			limit: 20,
		}),
	)

	const errorAndRunning = await loadAccountJobRecentRuns({
		env,
		user,
		jobId: missingPackageJobRecord.id,
	})
	expect(errorAndRunning).toEqual([
		expect.objectContaining({
			id: `${missingPackageJobRecord.id}-run-0`,
			status: 'error',
			durationMs: 50,
			error: 'boom',
		}),
		expect.objectContaining({
			id: `${missingPackageJobRecord.id}-run-1`,
			status: 'running',
			startedAt: '2026-07-25T02:00:00.000Z',
			finishedAt: '2026-07-25T02:00:00.000Z',
			durationMs: 0,
			error: null,
			trigger: 'manual',
		}),
	])

	runLogDouble.listRuns.mockClear()
	expect(
		await loadAccountJobRecentRuns({
			env,
			user,
			jobId: 'package-job:pkg-1:missing',
		}),
	).toBeNull()
	expect(runLogDouble.listRuns).not.toHaveBeenCalled()
})

test('detail loaders propagate storage failures', async () => {
	const { env, user, jobsDouble, runLogDouble } = createHarness()

	jobsDouble.getJobById.mockRejectedValueOnce(new Error('jobs store down'))
	await expect(
		loadAccountJobDetail({ env, user, jobId: packageJobRecord.id }),
	).rejects.toThrow('jobs store down')

	jobsDouble.getJobById.mockRejectedValueOnce(new Error('jobs store down'))
	await expect(
		loadAccountJobParams({ env, user, jobId: packageJobRecord.id }),
	).rejects.toThrow('jobs store down')

	runLogDouble.listRuns.mockRejectedValueOnce(new Error('run log down'))
	await expect(
		loadAccountJobRecentRuns({ env, user, jobId: packageJobRecord.id }),
	).rejects.toThrow('run log down')
})

test('kill switch and run now are org-scoped, validate inputs, and do not read job pages', async () => {
	const { env, user, jobsDouble } = createHarness({ role: 'owner' })
	const request = new Request(jobsRequestUrl, { method: 'POST' })
	mockMutations.updateJob.mockResolvedValue({
		...packageJobRecord,
		killSwitchEnabled: true,
	})
	mockMutations.runJobNowViaManager.mockResolvedValue({
		job: packageJobRecord,
		execution: { ok: true, logs: [] },
	})

	await expect(
		setAccountJobKillSwitch({
			env,
			user,
			id: '   ',
			killSwitchEnabled: true,
			request,
		}),
	).rejects.toThrow('Job id is required.')
	await expect(
		setAccountJobKillSwitch({
			env,
			user,
			id: packageJobRecord.id,
			killSwitchEnabled: 'yes' as unknown as boolean,
			request,
		}),
	).rejects.toThrow('killSwitchEnabled must be a boolean.')
	await expect(
		runAccountJobNow({ env, user, id: '', request }),
	).rejects.toThrow('Job id is required.')

	const switched = await setAccountJobKillSwitch({
		env,
		user,
		id: packageJobRecord.id,
		killSwitchEnabled: true,
		request,
	})
	expect(switched).toEqual({
		status: 200,
		data: {
			ok: true,
			jobId: packageJobRecord.id,
			killSwitchEnabled: true,
		},
	})
	expect(mockMutations.updateJob).toHaveBeenLastCalledWith(
		expect.objectContaining({
			env,
			callerContext: expect.objectContaining({
				baseUrl: 'https://example.com',
				user: expect.objectContaining({
					userId: personId,
				}),
				request: expect.objectContaining({
					org: expect.objectContaining({ id: orgId }),
				}),
			}),
			body: { id: packageJobRecord.id, killSwitchEnabled: true },
		}),
	)

	const ran = await runAccountJobNow({
		env,
		user,
		id: packageJobRecord.id,
		request,
	})
	expect(ran).toEqual({
		status: 200,
		data: {
			ok: true,
			jobId: packageJobRecord.id,
			runNow: { ok: true, error: null },
		},
	})
	expect(mockMutations.runJobNowViaManager).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: orgId,
			jobId: packageJobRecord.id,
		}),
	)

	mockMutations.runJobNowViaManager.mockResolvedValueOnce({
		job: packageJobRecord,
		execution: { ok: false, error: 'execution failed', logs: [] },
		recordWarning: 'The job record may be out of date.',
	})
	const failedRun = await runAccountJobNow({
		env,
		user,
		id: packageJobRecord.id,
		request,
	})
	expect(failedRun.data).toEqual({
		ok: true,
		jobId: packageJobRecord.id,
		runNow: {
			ok: false,
			error: 'execution failed',
			recordWarning: 'The job record may be out of date.',
		},
	})

	mockMutations.runJobNowViaManager.mockResolvedValueOnce({
		job: packageJobRecord,
		execution: {
			ok: true,
			result: {
				status: 'queued_for_execution_context',
				context: 'macbook-pro',
				expiresAt: '2026-07-26T09:10:00.000Z',
			},
			logs: [],
		},
	})
	const queuedRun = await runAccountJobNow({
		env,
		user,
		id: packageJobRecord.id,
		request,
	})
	expect(queuedRun.data).toEqual({
		ok: true,
		jobId: packageJobRecord.id,
		runNow: {
			ok: true,
			error: null,
			contextRun: {
				state: 'queued',
				context: 'macbook-pro',
				expiresAt: '2026-07-26T09:10:00.000Z',
			},
		},
	})

	expect(jobsDouble.listJobsForUser).not.toHaveBeenCalled()
	expect(jobsDouble.getJobById).not.toHaveBeenCalled()
})

test('kill switch and run now enforce per-job write and execute permissions', async () => {
	const ungranted = createHarness({ role: 'member' })
	const request = new Request(jobsRequestUrl, { method: 'POST' })
	mockMutations.updateJob.mockResolvedValue(packageJobRecord)
	mockMutations.runJobNowViaManager.mockResolvedValue({
		job: packageJobRecord,
		execution: { ok: true, logs: [] },
	})

	await expect(
		setAccountJobKillSwitch({
			env: ungranted.env,
			user: ungranted.user,
			id: packageJobRecord.id,
			killSwitchEnabled: true,
			request,
		}),
	).rejects.toMatchObject({ name: 'AuthorizationError' })
	await expect(
		runAccountJobNow({
			env: ungranted.env,
			user: ungranted.user,
			id: packageJobRecord.id,
			request,
		}),
	).rejects.toMatchObject({ name: 'AuthorizationError' })
	expect(mockMutations.updateJob).not.toHaveBeenCalled()
	expect(mockMutations.runJobNowViaManager).not.toHaveBeenCalled()

	const granted = createHarness({ role: 'member' })
	granted.grantJobPermissions(packageJobRecord.id, ['job:write', 'job:execute'])

	await expect(
		setAccountJobKillSwitch({
			env: granted.env,
			user: granted.user,
			id: packageJobRecord.id,
			killSwitchEnabled: true,
			request,
		}),
	).resolves.toMatchObject({ status: 200 })
	await expect(
		runAccountJobNow({
			env: granted.env,
			user: granted.user,
			id: packageJobRecord.id,
			request,
		}),
	).resolves.toMatchObject({ status: 200 })

	await expect(
		setAccountJobKillSwitch({
			env: granted.env,
			user: granted.user,
			id: missingPackageJobRecord.id,
			killSwitchEnabled: true,
			request,
		}),
	).rejects.toMatchObject({ name: 'AuthorizationError' })
	await expect(
		runAccountJobNow({
			env: granted.env,
			user: granted.user,
			id: missingPackageJobRecord.id,
			request,
		}),
	).rejects.toMatchObject({ name: 'AuthorizationError' })
})
