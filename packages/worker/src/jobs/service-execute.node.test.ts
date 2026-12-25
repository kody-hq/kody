import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	brandPersonKeyedOwner,
} from '@kody-internal/shared/owner-person-ids.ts'
import { inheritRequest } from '#worker/request-context/request-context.ts'
import { expect, test, vi, afterEach } from 'vitest'
import { getJobRowById } from '@kody-internal/shared/jobs/repo.ts'
import { utcDayKey } from '@kody-internal/shared/date-keys.ts'
import * as registry from '#mcp/run-kody-registry.ts'
import { backgroundExecutorTimeoutMs } from '#mcp/executor-budgets.ts'
import { createMcpCallerContext } from '#worker/mcp/context.ts'
import { planLimits } from '#universal/plans.ts'
import { AccountWriteLeaseLostError } from '#worker/account/deletion-state.ts'
import {
	AccountSuspendedError,
	accountSuspendedMessage,
} from '#worker/account/account-suspension.ts'
import { d1NetworkConnectionLostMessage } from '#worker/d1-retry.ts'
import { parseEntitlementLimitMessage } from '#worker/entitlements/errors.ts'
import * as moduleGraph from '#worker/package-runtime/module-graph.ts'
import { persistPublishedBundleArtifact } from '#worker/package-runtime/published-bundle-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import * as repoKodyExecution from '#worker/repo/repo-kody-execution.ts'
import { durableObjectInstanceInactiveCloseMessage } from '#worker/sentry-options.ts'
import { createStorageEstimateReadError } from '#worker/storage-estimate-error.ts'
import { silenceIncidentalRuntimeWarnings } from '#worker/test-support/incidental-runtime-warnings.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import * as usageModule from '#worker/usage/record-usage.ts'
import { getRunRecord } from '#worker/run-records/service.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { applyMigrations } from '#worker/test-support/account-export.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { JobManagerBase } from '../../../jobs-worker/src/manager-do.ts'
import { TransientJobExecutionError } from './execution-safety.ts'
import {
	buildPackageJobId,
	requirePackageIdFromJobId,
} from './package-job-id.ts'
import * as schedule from './schedule.ts'
import { executeJobOnce, runJobNow, updateJob } from './service.ts'
import type { JobRecord, PersistedJobCallerContext } from './types.ts'
import { jobsData } from './jobs-data.ts'
import {
	identityMockModule,
	resetJobServiceMocks,
	mockRepoPersistence,
	createPackageJobManifestText,
	createDatabase,
	createJobServiceTestEnv,
	createStorageRunnerBinding,
	createBundleArtifactsKv,
	insertPublishedEntitySource,
	createBaseCallerContext,
	insertPackageJob,
	withCallerUser,
} from '#worker/test-support/jobs-service.ts'

vi.mock('#worker/repo/source-service.ts', async () =>
	(
		await import('#worker/test-support/jobs-service-mocks.ts')
	).sourceServiceMock(),
)
vi.mock('#worker/repo/source-sync.ts', async () =>
	(await import('#worker/test-support/jobs-service-mocks.ts')).sourceSyncMock(),
)
vi.mock('#worker/repo/artifact-repo-cleanup.ts', async () =>
	(
		await import('#worker/test-support/jobs-service-mocks.ts')
	).artifactRepoCleanupMock(),
)
vi.mock('#worker/repo/repo-sessions.ts', async () =>
	(
		await import('#worker/test-support/jobs-service-mocks.ts')
	).repoSessionsMock(),
)
vi.mock('#worker/repo/repo-session-do.ts', async () =>
	(
		await import('#worker/test-support/jobs-service-mocks.ts')
	).repoSessionDoMock(),
)
vi.mock('./manager-client.ts', async () =>
	(
		await import('#worker/test-support/jobs-service-mocks.ts')
	).managerClientMock(),
)
vi.mock('#worker/identity/background-mcp-user.ts', async () =>
	(
		await import('#worker/test-support/jobs-service-mocks.ts')
	).backgroundMcpUserMock(),
)
vi.mock('#worker/storage-runner.ts', async (importOriginal) =>
	(
		await import('#worker/test-support/jobs-service-mocks.ts')
	).storageRunnerMock((await importOriginal()) as Record<string, unknown>),
)
vi.mock('#worker/worker-bundler-modules.ts', async () =>
	(
		await import('#worker/test-support/jobs-service-mocks.ts')
	).workerBundlerModulesMock(),
)

afterEach(() => {
	resetJobServiceMocks()
})

const recurringSchedule = { type: 'interval', every: '1h' } as const

function createExecuteEnv(
	initialRows: Parameters<typeof createDatabase>[0] = {},
) {
	const db = createDatabase(initialRows)
	const bundleKv = createBundleArtifactsKv()
	const env = createJobServiceTestEnv({
		APP_DB: db,
		CLOUDFLARE_ACCOUNT_ID: 'acct-test',
		CLOUDFLARE_API_TOKEN: 'token-test',
		BUNDLE_ARTIFACTS_KV: bundleKv,
		LOADER: {} as WorkerLoader,
		REPO_SESSION: {} as DurableObjectNamespace,
		STORAGE_RUNNER: createStorageRunnerBinding(),
	})
	return { db, bundleKv, env }
}

function createJob(
	input: Pick<JobRecord, 'id' | 'name' | 'sourceId'> & Partial<JobRecord>,
): JobRecord {
	return {
		version: 1,
		userId: ownerIdFromStored('user-123'),
		publishedCommit: null,
		storageId: `job:${input.id}`,
		schedule: recurringSchedule,
		timezone: 'UTC',
		enabled: true,
		killSwitchEnabled: false,
		expiresAt: null,
		createdAt: '2026-04-16T00:00:00.000Z',
		updatedAt: '2026-04-16T00:00:00.000Z',
		nextRunAt: '2026-04-17T15:00:00.000Z',
		runCount: 0,
		successCount: 0,
		errorCount: 0,
		...input,
	}
}

/** Package job inserted with a published package.json snapshot. */
async function publishInsertedPackageJob(input: {
	env: Env
	callerContext: PersistedJobCallerContext
	name: string
	code: string
	params?: Record<string, unknown>
	schedule?: JobRecord['schedule']
}) {
	mockRepoPersistence()
	const jobView = await insertPackageJob({
		env: input.env,
		callerContext: input.callerContext,
		body: {
			name: input.name,
			code: input.code,
			params: input.params,
			schedule: input.schedule ?? recurringSchedule,
		},
	})
	const row = await getJobRowById(
		input.env.APP_DB,
		input.callerContext.user.userId,
		jobView.id,
	)
	if (!row) throw new Error('Expected created job row.')
	return { jobView, row }
}

/** Package-backed job whose published package.json declares `jobName`. */
async function publishPackageJob(input: {
	id: string
	sourceId: string
	commit: string
	kodyId: string
	jobName: string
	files: Record<string, string>
	manifest?: { entry?: string; exportPath?: string }
	job?: Partial<JobRecord>
}) {
	const { db, bundleKv, env } = createExecuteEnv()
	await insertPublishedEntitySource({
		db,
		userId: ownerIdFromStored('user-123'),
		sourceId: input.sourceId,
		entityKind: 'package',
		entityId: input.id,
		publishedCommit: input.commit,
		manifestPath: 'package.json',
		kv: bundleKv,
		files: {
			'package.json': createPackageJobManifestText({
				packageName: `@kody/${input.kodyId}`,
				kodyId: input.kodyId,
				description: 'Runs from repo',
				jobName: input.jobName,
				...input.manifest,
			}),
			...input.files,
		},
	})
	const job = createJob({
		id: input.id,
		name: input.jobName,
		sourceId: input.sourceId,
		publishedCommit: input.commit,
		...input.job,
	})
	return { db, env, job }
}

test('executeJobOnce gates entitlement, identity blips, and suspension before sandbox work', async () => {
	// Usage rollup writes are best-effort and fail against this fake env.
	silenceIncidentalRuntimeWarnings()
	const recordUsageSpy = vi
		.spyOn(usageModule, 'recordUsage')
		.mockResolvedValue(undefined)
	const executeSpy = vi.spyOn(registry, 'runBundledModuleWithRegistry')
	const callerContext = createBaseCallerContext()
	const userId = callerContext.user.userId
	const intervalJob = (id: string) =>
		createJob({
			id,
			name: id,
			sourceId: `source-${id}`,
			schedule: { type: 'interval', every: '1h' },
		})

	// job_runs_per_day entitlement. Email matches the module-level
	// resolveBackgroundMcpUser mock.
	const meter = createInMemoryUserMeterEnv()
	const quotaEnv = createJobServiceTestEnv(
		{
			APP_DB: createDatabase({
				users: [
					{
						email: `${userId}@example.com`,
						plan: 'free',
						stable_user_id: userId,
					},
				],
			}),
		},
		meter,
	)
	const limit = planLimits.free.maxJobRunsPerDay
	await meter.seed({
		userId,
		resource: 'job_runs_per_day',
		day: utcDayKey(),
		count: limit,
	})
	const quota = await executeJobOnce({
		source: { kind: 'schedule', jobId: 'test-job' },
		env: quotaEnv,
		job: intervalJob('job-run-quota'),
		callerContext,
	})
	if (quota.execution.ok) throw new Error('Expected job_runs_per_day denial.')
	expect(parseEntitlementLimitMessage(quota.execution.error)).toMatchObject({
		code: 'entitlement_limit_exceeded',
		resource: 'job_runs_per_day',
		plan: 'free',
		limit,
		current: limit,
	})

	// Transient background identity lookup failures are retried by the caller.
	const env = createJobServiceTestEnv({ APP_DB: createDatabase() })
	identityMockModule.resolveBackgroundMcpUser.mockRejectedValueOnce(
		new Error('D1_ERROR: Network connection lost.'),
	)
	await expect(
		executeJobOnce({
			source: { kind: 'schedule', jobId: 'test-job' },
			env,
			job: intervalJob('job-identity-retry'),
			callerContext,
		}),
	).rejects.toBeInstanceOf(TransientJobExecutionError)

	// A suspended owner halts the job.
	identityMockModule.resolveBackgroundMcpUser.mockRejectedValueOnce(
		new AccountSuspendedError(),
	)
	const suspended = await executeJobOnce({
		source: { kind: 'schedule', jobId: 'test-job' },
		env,
		job: intervalJob('job-suspended'),
		callerContext,
	})
	expect(suspended.execution).toMatchObject({
		ok: false,
		error: accountSuspendedMessage,
	})

	expect(executeSpy).not.toHaveBeenCalled()
	expect(recordUsageSpy).not.toHaveBeenCalled()
})

test('interactive-origin package jobs run in the background with writable storage and execute-style invoke tools', async () => {
	// Usage rollup writes are best-effort and fail against this fake env.
	silenceIncidentalRuntimeWarnings()
	const { env } = createExecuteEnv()
	const callerContext = {
		...createBaseCallerContext(),
		executionOrigin: 'interactive' as const,
	}
	const code =
		'export default async (params) => { await storage.set("count", params.stepCount); return await storage.sql("select 2 as value") }'
	const { jobView, row } = await publishInsertedPackageJob({
		env,
		callerContext,
		name: 'storage-bridge',
		code,
		params: { stepCount: 2 },
	})
	const executeSpy = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({
			result: { value: 2 },
			logs: ['storage helper executed'],
		})

	expect(row.record.storageId).toBe(`job:${jobView.id}`)
	expect(row.callerContext?.executionOrigin).toBe('interactive')
	const outcome = await executeJobOnce({
		source: { kind: 'schedule', jobId: 'test-job' },
		env,
		job: row.record,
		callerContext: row.callerContext,
	})

	expect(outcome.execution).toEqual({
		ok: true,
		result: { value: 2 },
		logs: ['storage helper executed'],
	})
	expect(executeSpy).toHaveBeenCalledWith(
		env,
		expect.objectContaining({
			executionOrigin: 'background',
			user: expect.objectContaining({
				userId: callerContext.user.userId,
				email: 'user-123@example.com',
			}),
		}),
		expect.any(Object),
		expect.any(Object),
		expect.not.objectContaining({
			packageInvokeTools: expect.anything(),
		}),
	)
	expect(executeSpy.mock.calls[0]?.[4]).toMatchObject({
		executorTimeoutMs: backgroundExecutorTimeoutMs,
	})
})

test('executeJobOnce records job_run usage for success and failure', async () => {
	const recordUsageSpy = vi
		.spyOn(usageModule, 'recordUsage')
		.mockResolvedValue(undefined)
	const { env } = createExecuteEnv()
	const callerContext = createBaseCallerContext()
	const { jobView, row } = await publishInsertedPackageJob({
		env,
		callerContext,
		name: 'usage-metered-job',
		code: 'export default async () => ({ ok: true, metered: true })',
	})
	vi.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValueOnce({
			result: { ok: true, metered: true },
			logs: ['metered job executed'],
		})
		.mockResolvedValueOnce({
			error: 'metered job failed',
			result: null,
			logs: ['metered job error'],
		})

	const cases = [
		[
			'success',
			{
				ok: true,
				result: { ok: true, metered: true },
				logs: ['metered job executed'],
			},
		],
		[
			'error',
			{ ok: false, error: 'metered job failed', logs: ['metered job error'] },
		],
	] as const
	for (const [usageOutcome, execution] of cases) {
		recordUsageSpy.mockClear()
		const outcome = await executeJobOnce({
			source: { kind: 'schedule', jobId: 'test-job' },
			env,
			job: row.record,
			callerContext,
		})
		expect(outcome.execution).toEqual(execution)
		expect(outcome.durationMs).toBeGreaterThanOrEqual(0)
		expect(recordUsageSpy).toHaveBeenCalledTimes(1)
		expect(recordUsageSpy).toHaveBeenCalledWith(env, {
			userId: row.record.userId,
			actorUserId: '',
			automationSource: 'schedule',
			eventType: 'job_run',
			entityId: jobView.id,
			durationMs: outcome.durationMs,
			outcome: usageOutcome,
		})
	}
})

test('package-backed jobs execute from published package.json manifests', async () => {
	silenceIncidentalRuntimeWarnings()
	const executeSpy = vi.spyOn(registry, 'runBundledModuleWithRegistry')
	const policyError =
		'Secret "apiToken" is not allowed for host "api.example.com".'
	const cases: Array<{
		id: string
		kodyId: string
		jobName: string
		manifest: { entry?: string; exportPath?: string }
		files: Record<string, string>
		run: Awaited<ReturnType<typeof registry.runBundledModuleWithRegistry>>
		expected: unknown
	}> = [
		{
			id: 'job-repo-1',
			kodyId: 'repo-backed-job',
			jobName: 'Repo-backed job',
			manifest: { entry: './src/job.ts' },
			files: {
				'src/job.ts':
					'export default async () => ({ ok: true, repoBacked: true })',
			},
			run: { result: { ok: true, repoBacked: true }, logs: ['ran'] },
			expected: {
				ok: true,
				result: { ok: true, repoBacked: true },
				logs: ['ran'],
			},
		},
		{
			// Custom job entry file outside the default src/job.ts.
			id: 'job-repo-typecheck-strict',
			kodyId: 'repo-typecheck-strict',
			jobName: 'Repo-backed strict typecheck job',
			manifest: { entry: './src/custom-job.ts' },
			files: {
				'src/custom-job.ts': 'export default async () => ({ ok: true })',
			},
			run: { result: { ok: true }, logs: ['ran'] },
			expected: { ok: true, result: { ok: true }, logs: ['ran'] },
		},
		{
			// Package export path distinct from the job entry.
			id: 'job-repo-absolute-paths',
			kodyId: 'repo-absolute-path-job',
			jobName: 'Repo-backed absolute path job',
			manifest: { exportPath: './src/job.ts' },
			files: {
				'src/job.ts':
					'export default async () => ({ ok: true, normalized: true })',
			},
			run: { result: { ok: true, normalized: true }, logs: ['ran'] },
			expected: {
				ok: true,
				result: { ok: true, normalized: true },
				logs: ['ran'],
			},
		},
		{
			// Sandbox policy errors surface as job failures without logs.
			id: 'job-1',
			kodyId: 'forbidden-secret-access',
			jobName: 'Forbidden secret access',
			manifest: {},
			files: { 'src/job.ts': 'export default async () => ({ ok: true })' },
			run: { result: undefined, error: policyError, logs: [] },
			expected: { ok: false, error: policyError, logs: [] },
		},
	]

	const outcomes = []
	for (const row of cases) {
		const { env, job } = await publishPackageJob({
			id: row.id,
			sourceId: `source-${row.id}`,
			commit: `commit-${row.id}`,
			kodyId: row.kodyId,
			jobName: row.jobName,
			manifest: row.manifest,
			files: row.files,
		})
		executeSpy.mockResolvedValueOnce(row.run)
		const outcome = await executeJobOnce({
			source: { kind: 'schedule', jobId: 'test-job' },
			env,
			job,
			callerContext: createBaseCallerContext(),
		})
		outcomes.push([row.id, outcome.execution])
	}
	expect(outcomes).toEqual(cases.map((row) => [row.id, row.expected]))
	expect(executeSpy).toHaveBeenCalledTimes(cases.length)
})

test('package-backed jobs with a stored typecheck bypass policy still surface executor failures', async () => {
	silenceIncidentalRuntimeWarnings()
	const { env, job } = await publishPackageJob({
		id: 'job-repo-typecheck-bypass',
		sourceId: 'source-bypass',
		commit: 'commit-bypass',
		kodyId: 'repo-typecheck-bypass',
		jobName: 'Repo-backed bypass typecheck job',
		files: {
			'src/job.ts': 'export default async () => ({ ok: true, bypassed: true })',
		},
		job: { repoCheckPolicy: { allowTypecheckFailures: true } },
	})
	const callerContext = createBaseCallerContext()
	const executeSpy = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({
			result: { ok: true, bypassed: true },
			logs: ['repo-backed kody executed'],
		})
	const formatJobErrorSpy = vi.spyOn(schedule, 'formatJobError')

	expect(
		(
			await executeJobOnce({
				env,
				job,
				callerContext,
				source: { kind: 'schedule', jobId: 'test-job' },
			})
		).execution,
	).toEqual({
		ok: true,
		result: { ok: true, bypassed: true },
		logs: ['repo-backed kody executed'],
	})
	expect(executeSpy).toHaveBeenCalledTimes(1)

	executeSpy.mockRejectedValueOnce(new Error('Executor import failed'))
	expect(
		(
			await executeJobOnce({
				env,
				job,
				callerContext,
				source: { kind: 'schedule', jobId: 'test-job' },
			})
		).execution,
	).toEqual({
		ok: false,
		error: 'Executor import failed',
		logs: [],
	})
	expect(formatJobErrorSpy).toHaveBeenCalled()
})

test('package-backed ESM jobs bundle the package entry and use runtime invoke tools', async () => {
	silenceIncidentalRuntimeWarnings()
	const moduleSource =
		'export default async () => ({ ok: true, repoBacked: "module" })'
	const { env, job } = await publishPackageJob({
		id: 'job-repo-module',
		sourceId: 'source-job-repo-module',
		commit: 'commit-abc',
		kodyId: 'repo-module-job',
		jobName: 'Repo-backed module job',
		files: {
			'src/job.ts': moduleSource,
			'src/lib.ts': 'export const value = 1',
		},
	})
	const executeSpy = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({
			result: { ok: true, repoBacked: 'module' },
			logs: ['repo-backed kody executed'],
		})
	vi.spyOn(
		repoKodyExecution,
		'loadRepoSourceFilesFromSession',
	).mockResolvedValue({
		'package.json': JSON.stringify({ name: 'repo-module-job', private: true }),
		'src/job.ts': moduleSource,
		'src/lib.ts': 'export const value = 1',
	})
	vi.spyOn(moduleGraph, 'buildKodyModuleBundle').mockResolvedValue({
		mainModule: 'dist/job.js',
		modules: { 'dist/job.js': moduleSource },
		dependencies: [],
	})

	const outcome = await executeJobOnce({
		source: { kind: 'schedule', jobId: 'test-job' },
		env,
		job,
		callerContext: createBaseCallerContext(),
	})

	expect(outcome.execution).toEqual({
		ok: true,
		result: { ok: true, repoBacked: 'module' },
		logs: ['repo-backed kody executed'],
	})
	expect(executeSpy).toHaveBeenCalledTimes(1)
	expect(executeSpy.mock.calls[0]?.[4]).toMatchObject({
		packageContext: { packageId: 'job-repo-module', kodyId: 'repo-module-job' },
	})
	expect(executeSpy.mock.calls[0]?.[4]).not.toHaveProperty('packageInvokeTools')
})

test('stale published job bundles rebuild after the source commit changes', async () => {
	silenceIncidentalRuntimeWarnings()
	const { db, bundleKv, env } = createExecuteEnv()
	const publish = (commit: string, jobSource: string) =>
		insertPublishedEntitySource({
			db,
			userId: ownerIdFromStored('user-123'),
			sourceId: 'source-stale-bundle',
			entityKind: 'package',
			entityId: 'pkg-stale-bundle',
			publishedCommit: commit,
			manifestPath: 'package.json',
			kv: bundleKv,
			files: {
				'package.json': createPackageJobManifestText({
					packageName: '@kody/stale-bundle',
					kodyId: 'stale-bundle',
					description: 'Runs stale bundle test',
					jobName: 'stale-bundle-job',
					exportPath: './src/job.ts',
				}),
				'src/job.ts': jobSource,
			},
		})
	await publish('commit-1', 'export default async () => ({ version: "old" })')
	const source = await getEntitySourceById(db, 'source-stale-bundle')
	if (!source) throw new Error('Expected source row.')
	await persistPublishedBundleArtifact({
		env: { APP_DB: db, BUNDLE_ARTIFACTS_KV: bundleKv } as Env,
		userId: ownerIdFromStored('user-123'),
		source,
		kind: 'job',
		artifactName: 'stale-bundle-job',
		entryPoint: 'src/job.ts',
		mainModule: 'dist/bundled-entry.js',
		modules: {
			'dist/bundled-entry.js':
				'export default async () => ({ version: "old-bundle" })',
		},
		dependencies: [],
		packageContext: {
			packageId: 'pkg-stale-bundle',
			kodyId: 'stale-bundle',
			sourceId: 'source-stale-bundle',
		},
	})
	await publish(
		'commit-2',
		'export default async () => { console.log("canary"); return { version: "new" } }',
	)
	const executeSpy = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({
			result: { ok: true, version: 'new' },
			logs: ['canary'],
		})

	const outcome = await executeJobOnce({
		source: { kind: 'schedule', jobId: 'test-job' },
		env,
		job: createJob({
			id: buildPackageJobId('pkg-stale-bundle', 'stale-bundle-job'),
			name: 'stale-bundle-job',
			sourceId: 'source-stale-bundle',
			publishedCommit: 'commit-2',
		}),
		callerContext: createBaseCallerContext(),
	})

	expect(outcome.execution).toEqual({
		ok: true,
		result: { ok: true, version: 'new' },
		logs: ['canary'],
	})
	expect(executeSpy).toHaveBeenCalledTimes(1)
	const executedModules = Object.values(
		executeSpy.mock.calls[0]?.[2]?.modules ?? {},
	).join('\n')
	expect(executedModules).toContain('userEntrypoint')
	expect(executedModules).not.toContain('old-bundle')
})

test('executeJobOnce reports a missing published snapshot without running the sandbox', async () => {
	silenceIncidentalRuntimeWarnings()
	const { db, env } = createExecuteEnv()
	await insertPublishedEntitySource({
		db,
		userId: ownerIdFromStored('user-123'),
		sourceId: 'source-1',
		entityKind: 'package',
		entityId: 'job-repo-discard-failure',
		publishedCommit: 'commit-1',
		manifestPath: 'package.json',
	})
	const formatJobErrorSpy = vi.spyOn(schedule, 'formatJobError')
	const executeSpy = vi.spyOn(registry, 'runBundledModuleWithRegistry')

	const outcome = await executeJobOnce({
		source: { kind: 'schedule', jobId: 'test-job' },
		env,
		job: createJob({
			id: 'job-repo-discard-failure',
			name: 'Repo-backed job discard failure',
			sourceId: 'source-1',
			publishedCommit: 'commit-1',
		}),
		callerContext: createBaseCallerContext(),
	})

	expect(outcome.execution).toEqual({
		ok: false,
		error:
			'Published snapshot for package "job-repo-discard-failure" at commit "commit-1" is missing and could not be recovered from the artifact repo. Republish the package to restore it.',
		logs: [],
	})
	expect(executeSpy).not.toHaveBeenCalled()
	expect(formatJobErrorSpy).toHaveBeenCalled()
})

test('executeJobOnce loads the published source by job owner id, not the caller person', async () => {
	silenceIncidentalRuntimeWarnings()
	const orgId = ownerIdFromStored('org-owner')
	const { db, env } = createExecuteEnv({
		orgs: [{ id: orgId, slug: 'org-owner', plan: 'free' }],
	})
	await insertPublishedEntitySource({
		db,
		userId: orgId,
		sourceId: 'source-org',
		entityKind: 'package',
		entityId: 'pkg-org',
		publishedCommit: 'commit-1',
		manifestPath: 'package.json',
	})

	const outcome = await executeJobOnce({
		source: { kind: 'schedule', jobId: 'job-org' },
		env,
		job: createJob({
			id: 'job-org',
			name: 'Org job',
			sourceId: 'source-org',
			publishedCommit: 'commit-1',
			userId: orgId,
		}),
		callerContext: createBaseCallerContext(),
	})

	expect(outcome.execution).toEqual({
		ok: false,
		error:
			'Published snapshot for package "pkg-org" at commit "commit-1" is missing and could not be recovered from the artifact repo. Republish the package to restore it.',
		logs: [],
	})
})

test('executeJobOnce forwards waitUntil to the registry for claimed scheduled runs', async () => {
	silenceIncidentalRuntimeWarnings()
	const { env } = createExecuteEnv()
	const callerContext = createBaseCallerContext()
	const { row } = await publishInsertedPackageJob({
		env,
		callerContext,
		name: 'claimed-waituntil-job',
		code: 'export default async () => ({ ok: true })',
		schedule: { type: 'interval', every: '15m' },
	})
	const claimedHandle = {
		id: 'run-claimed-waituntil',
		userId: brandPersonKeyedOwner(callerContext.user.userId),
		startedAt: '2026-08-21T14:40:00.000Z',
		persistence: 'eager' as const,
		context: {
			surface: 'job' as const,
			name: row.record.name,
			jobId: row.record.id,
			storageId: row.record.storageId,
		},
	}
	const waitUntil = vi.fn<(promise: Promise<unknown>) => void>()
	const executeSpy = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({ result: { ok: true }, logs: [] })

	const outcome = await executeJobOnce({
		env,
		job: row.record,
		callerContext,
		runRecordHandle: claimedHandle,
		waitUntil,
		source: { kind: 'schedule', jobId: row.record.id },
	})

	expect(outcome.execution).toEqual({
		ok: true,
		result: { ok: true },
		logs: [],
	})
	expect(executeSpy).toHaveBeenCalledTimes(1)
	expect(executeSpy.mock.calls[0]?.[4]).toMatchObject({
		runRecordHandle: claimedHandle,
		waitUntil,
	})
})

test('executeJobOnce retries claimed platform blips and surfaces them on run-now', async () => {
	silenceIncidentalRuntimeWarnings()
	const { env } = createExecuteEnv()
	const callerContext = createBaseCallerContext()
	const { row } = await publishInsertedPackageJob({
		env,
		callerContext,
		name: 'platform-blip-retry-job',
		code: 'export default async () => ({ ok: true })',
		schedule: { type: 'interval', every: '15m' },
	})
	const estimateError = createStorageEstimateReadError({
		storageId: 'package:estimate-target',
		attempts: 4,
		cause: new Error('Storage estimate read timed out after 2000ms.'),
	})
	const executeSpy = vi.spyOn(registry, 'runBundledModuleWithRegistry')
	const claimedHandle = {
		id: 'run-platform-blip-claimed',
		userId: brandPersonKeyedOwner(callerContext.user.userId),
		startedAt: '2026-08-21T14:40:00.000Z',
		persistence: 'eager' as const,
		context: {
			surface: 'job' as const,
			name: row.record.name,
			jobId: row.record.id,
			storageId: row.record.storageId,
		},
	}
	const run = (runRecordHandle?: typeof claimedHandle) =>
		executeJobOnce({
			env,
			job: row.record,
			callerContext,
			runRecordHandle,
			source: { kind: 'schedule', jobId: 'test-job' },
		})

	for (const error of [
		estimateError.message,
		durableObjectInstanceInactiveCloseMessage,
		`D1_ERROR: ${d1NetworkConnectionLostMessage}.`,
	]) {
		executeSpy.mockResolvedValue({ result: undefined, error, logs: [] })
		expect((await run()).execution).toEqual({ ok: false, error, logs: [] })
		await expect(run(claimedHandle)).rejects.toBeInstanceOf(
			TransientJobExecutionError,
		)
	}

	executeSpy.mockResolvedValue({
		result: undefined,
		error: 'user code failed',
		logs: [],
	})
	expect((await run(claimedHandle)).execution).toEqual({
		ok: false,
		error: 'user code failed',
		logs: [],
	})
})

test('runJobNow refuses a run that has no person', async () => {
	silenceIncidentalRuntimeWarnings()
	const { env } = createExecuteEnv()
	mockRepoPersistence()
	const callerContext = createBaseCallerContext()
	const jobView = await insertPackageJob({
		env,
		callerContext,
		body: { name: 'runs-as-nobody', schedule: recurringSchedule },
	})
	const executeSpy = vi.spyOn(registry, 'runBundledModuleWithRegistry')
	const actorless = {
		...callerContext,
		request: {
			...callerContext.request!,
			actor: null,
			attribution: {
				kind: 'automation' as const,
				source: 'schedule' as const,
				sourceId: jobView.id,
			},
		},
	}

	await expect(
		runJobNow({
			env,
			userId: brandPersonKeyedOwner(callerContext.user.userId),
			jobId: jobView.id,
			callerContext: actorless as never,
		}),
	).rejects.toThrow('can only be run now by a signed-in person')
	await expect(
		runJobNow({
			env,
			userId: brandPersonKeyedOwner(callerContext.user.userId),
			jobId: jobView.id,
		}),
	).rejects.toThrow('can only be run now by a signed-in person')
	expect(executeSpy).not.toHaveBeenCalled()
})

test.each([
	{ mode: 'bounded wait', waitForCompletion: false },
	{ mode: 'full wait', waitForCompletion: true },
])(
	'JobManager owns long run completion and audit with $mode',
	async ({ waitForCompletion }) => {
		silenceIncidentalRuntimeWarnings()
		const { env } = createExecuteEnv()
		mockRepoPersistence()
		const callerContext = createBaseCallerContext()
		const userId = brandPersonKeyedOwner(callerContext.user.userId)
		const job = await insertPackageJob({
			env,
			callerContext,
			body: {
				name: 'long-job',
				schedule: recurringSchedule,
				code: 'export default async () => ({ done: true })',
			},
		})
		const runRows = new Map<string, { id: string; status: string }>()
		const runLog = {
			async startRun({ run }: { run: { id: string; status: string } }) {
				runRows.set(run.id, run)
			},
			async finishRun({ run }: { run: { id: string; status: string } }) {
				runRows.set(run.id, run)
				return { wrote: true }
			},
			async getRun({ runId }: { runId: string }) {
				const run = runRows.get(runId)
				return run ? { run, logs: [] } : null
			},
			async getJobRunObservability() {
				return null
			},
		}
		const auditDb = createAuditTestDb()
		using auditOutboxSqlite = new DatabaseSync(':memory:')
		applyMigrations(auditOutboxSqlite)
		const auditOutbox = createD1FromSqlite(auditOutboxSqlite)
		const hostEnv = {
			...env,
			APP_DB: {
				...env.APP_DB,
				prepare: (query: string) =>
					query.includes('org_audit_outbox')
						? auditOutbox.prepare(query)
						: env.APP_DB.prepare(query),
			} as D1Database,
			AUDIT_DB: auditDb,
			RUN_LOG: {
				idFromName: (name: string) => name,
				get: () => runLog,
			} as unknown as Env['RUN_LOG'],
		}
		const held: Array<Promise<unknown>> = []
		const manager = new JobManagerBase(
			{
				waitUntil: (work: Promise<unknown>) => held.push(work),
			} as unknown as DurableObjectState,
			{
				HOST: {
					runJobNow: (args: Parameters<typeof runJobNow>[0]) =>
						runJobNow({ ...args, env: hostEnv }),
				},
			} as never,
		)
		const synced = vi.spyOn(manager, 'syncAlarm').mockResolvedValue({
			ok: true,
			userId,
			nextRunAt: null,
		})
		const ran = Promise.withResolvers<void>()
		vi.useFakeTimers()
		try {
			vi.spyOn(registry, 'runBundledModuleWithRegistry').mockImplementation(
				async () => {
					const work = new Promise((resolve) => setTimeout(resolve, 65_000))
					ran.resolve()
					await work
					return { result: { done: true }, logs: ['done'] }
				},
			)
			const audit = async () =>
				(
					await auditDb
						.prepare('SELECT action, details_json FROM org_audit_events')
						.all()
				).results
			const responded = vi.fn()
			const request = manager
				.runNowFollow({
					userId,
					jobId: job.id,
					callerContext,
					wait: true,
					waitForCompletion,
				})
				.then((result) => {
					responded(result)
					return result
				})
			await Promise.race([ran.promise, request])
			await vi.advanceTimersByTimeAsync(45_000)
			if (waitForCompletion) {
				expect(responded).not.toHaveBeenCalled()
			}
			const runId = [...runRows.keys()][0]!
			if (!waitForCompletion) {
				expect(await request).toEqual({ status: 'in_progress', run_id: runId })
			}
			const poll = () => getRunRecord({ env: hostEnv, userId, runId })
			expect(await poll()).toMatchObject({ run: { status: 'running' } })
			expect(await audit()).toEqual([])
			expect(synced).not.toHaveBeenCalled()
			expect(held).toHaveLength(1)

			await vi.advanceTimersByTimeAsync(20_000)
			if (waitForCompletion) {
				expect(await request).toMatchObject({
					status: 'completed',
					run_id: runId,
					execution: { ok: true, result: { done: true } },
					job: { lastRunStatus: 'success' },
				})
			} else {
				await Promise.all(held)
			}
			expect(await poll()).toMatchObject({ run: { status: 'success' } })
			expect(synced).toHaveBeenCalledOnce()
			expect(await audit()).toEqual([
				expect.objectContaining({
					action: 'job.ran',
					details_json: expect.stringContaining('"ok":true'),
				}),
			])
		} finally {
			vi.useRealTimers()
		}
	},
)

test('runJobNow keeps the job row package storage context so later scheduled runs can fill package secrets', async () => {
	silenceIncidentalRuntimeWarnings()
	const { db, env } = createExecuteEnv()
	mockRepoPersistence()
	const clickerContext = createBaseCallerContext()
	const ownerId = brandPersonKeyedOwner(clickerContext.user.userId)
	const jobView = await insertPackageJob({
		env,
		callerContext: clickerContext,
		body: {
			name: 'preserve-package-context',
			schedule: { type: 'interval', every: '15m' },
			code: 'export default async () => ({ filled: "{{secret:PKG_TOKEN}}" })',
		},
	})
	const packageId = requirePackageIdFromJobId(jobView.id)
	const inserted = await getJobRowById(db, ownerId, jobView.id)
	if (!inserted) throw new Error('expected inserted job')
	const packageCallerContextJson = JSON.stringify({
		...clickerContext,
		executionOrigin: 'background',
		storageContext: {
			sessionId: null,
			appId: packageId,
			packageId,
			storageId: null,
		},
	})
	await jobsData(env).updateJobIfCurrent({
		expected: inserted,
		userId: ownerId,
		job: inserted.record,
		callerContextJson: packageCallerContextJson,
	})
	const before = await getJobRowById(db, ownerId, jobView.id)
	expect(before?.callerContext?.storageContext?.packageId).toBe(packageId)

	const executeSpy = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({
			result: { ok: true },
			logs: [],
		})

	await runJobNow({
		env,
		userId: ownerId,
		jobId: jobView.id,
		// Clicker has no packageId — the old bug persisted this onto the row.
		callerContext: clickerContext,
	})

	const afterRunNow = await getJobRowById(db, ownerId, jobView.id)
	expect(afterRunNow?.callerContext?.storageContext?.packageId).toBe(packageId)
	expect(afterRunNow?.callerContextJson).toBe(packageCallerContextJson)
	expect(executeSpy.mock.lastCall?.[1].storageContext?.packageId).toBe(
		packageId,
	)

	executeSpy.mockClear()
	const scheduled = await executeJobOnce({
		env,
		job: afterRunNow!.record,
		callerContext: afterRunNow!.callerContext,
		source: { kind: 'schedule', jobId: jobView.id },
	})
	expect(scheduled.execution.ok).toBe(true)
	expect(executeSpy.mock.lastCall?.[1].storageContext?.packageId).toBe(
		packageId,
	)
})

test('runJobNow can use a one-off repo check policy override without changing the stored job', async () => {
	silenceIncidentalRuntimeWarnings()
	const { db, env } = createExecuteEnv()
	const callerContext = createBaseCallerContext()
	mockRepoPersistence()
	const jobView = await insertPackageJob({
		env,
		callerContext,
		body: {
			name: 'run-now-override',
			code: 'export default async function run() { return { ok: true, override: true } }',
			schedule: { type: 'interval', every: '15m' },
		},
	})
	const executeSpy = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({
			result: { ok: true, override: true },
			logs: ['repo-backed kody executed'],
		})

	const result = await runJobNow({
		env,
		userId: brandPersonKeyedOwner(callerContext.user.userId),
		jobId: jobView.id,
		callerContext,
		repoCheckPolicyOverride: { allowTypecheckFailures: true },
	})

	expect(result.execution).toEqual({
		ok: true,
		result: { ok: true, override: true },
		logs: ['repo-backed kody executed'],
	})
	const row = await getJobRowById(db, callerContext.user.userId, jobView.id)
	expect(row?.record.repoCheckPolicy).toBeUndefined()
	expect(executeSpy).toHaveBeenCalledTimes(1)
})

test('executeJobOnce re-resolves the org binding at run time instead of trusting the stored one', async () => {
	silenceIncidentalRuntimeWarnings()
	const recordUsageSpy = vi
		.spyOn(usageModule, 'recordUsage')
		.mockResolvedValue(undefined)
	const executeSpy = vi.spyOn(registry, 'runBundledModuleWithRegistry')
	const callerContext = createBaseCallerContext()
	if (!callerContext.request) throw new Error('Expected a request context.')
	const orgId = 'org-gone'
	// Blobs persisted before this change still carry a binding and role.
	const legacyBlob = (orgBinding: unknown) =>
		({ ...callerContext, orgBinding }) as PersistedJobCallerContext
	const job = (id: string, owner: string) =>
		createJob({
			id,
			name: id,
			sourceId: `source-${id}`,
			schedule: { type: 'interval', every: '1h' },
			userId: ownerIdFromStored(owner),
		})

	// The stored blob still names the org, but the org was soft-deleted.
	const { env } = createExecuteEnv({
		orgs: [{ id: orgId, slug: 'gone', plan: 'free', deleted_at: '2026-01-01' }],
	})
	const missingOrg = await executeJobOnce({
		source: { kind: 'schedule', jobId: 'job-org-gone' },
		env,
		job: job('job-org-gone', orgId),
		callerContext: legacyBlob({
			org: { id: orgId, slug: 'gone' },
			role: 'owner',
		}),
	})
	expect(missingOrg.execution).toMatchObject({
		ok: false,
		error: expect.stringContaining('no longer active'),
	})

	// Run-now by a person who no longer holds the org fails closed.
	const { env: orgEnv } = createExecuteEnv({
		orgs: [{ id: 'org-live', slug: 'live', plan: 'free' }],
	})
	const lostAccess = await executeJobOnce({
		source: inheritRequest(callerContext.request),
		env: orgEnv,
		job: job('job-lost-access', 'org-live'),
		callerContext: legacyBlob({
			org: { id: 'org-live', slug: 'live' },
			role: 'owner',
		}),
	})
	expect(lostAccess.execution).toMatchObject({
		ok: false,
		error: expect.stringContaining('no longer has access'),
	})

	expect(executeSpy).not.toHaveBeenCalled()
	expect(recordUsageSpy).not.toHaveBeenCalled()
})

test("a team-org job runs for an active member and a run-now uses the member's current role", async () => {
	silenceIncidentalRuntimeWarnings()
	vi.spyOn(usageModule, 'recordUsage').mockResolvedValue(undefined)
	const base = createBaseCallerContext()
	const teamOrgId = ownerIdFromStored('org-team')
	const { db, env } = createExecuteEnv({
		orgs: [{ id: teamOrgId, slug: 'team', plan: 'free' }],
		org_memberships: [
			{ org_id: teamOrgId, user_id: base.user.userId, role: 'member' },
		],
	})
	// The request is bound to the team org; the stored blob (pre-change) still
	// carries the Owner role the member held when the job was created.
	const teamContext = withCallerUser(
		createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: base.baseUrl,
			user: base.user,
			storageContext: base.storageContext,
			orgBinding: { org: { id: teamOrgId, slug: 'team' }, role: 'owner' },
		}),
	)
	if (!teamContext.request) throw new Error('Expected a request context.')
	mockRepoPersistence()
	const jobView = await insertPackageJob({
		env,
		callerContext: teamContext,
		ownerId: teamOrgId,
		body: { name: 'team-job', schedule: { type: 'interval', every: '1h' } },
	})
	const row = await getJobRowById(db, teamOrgId, jobView.id)
	if (!row) throw new Error('Expected the job under the team org.')

	const executeSpy = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({ result: { ok: true }, error: undefined, logs: [] })
	const legacyBlob = {
		...row.callerContext,
		orgBinding: { org: { id: teamOrgId, slug: 'team' }, role: 'owner' },
	} as PersistedJobCallerContext

	// Scheduled tick: team automation with no actor keeps running.
	const scheduled = await executeJobOnce({
		source: { kind: 'schedule', jobId: row.record.id },
		env,
		job: row.record,
		callerContext: legacyBlob,
	})
	expect(scheduled.execution).toMatchObject({ ok: true })
	expect(executeSpy).toHaveBeenCalledTimes(1)
	expect(executeSpy.mock.calls[0]?.[1]).toMatchObject({
		orgBinding: { org: { id: teamOrgId }, role: null },
	})

	// Run-now by the (now demoted) member runs with the role they hold today.
	const runNow = await executeJobOnce({
		source: inheritRequest(teamContext.request),
		env,
		job: row.record,
		callerContext: legacyBlob,
	})
	expect(runNow.execution).toMatchObject({ ok: true })
	expect(executeSpy).toHaveBeenCalledTimes(2)
	expect(executeSpy.mock.calls[1]?.[1]).toMatchObject({
		orgBinding: { org: { id: teamOrgId }, role: 'member' },
	})

	// A member's update targets the team's job, not a personal one.
	await updateJob({
		env,
		callerContext: teamContext,
		body: { id: jobView.id, enabled: false },
	})
	const updated = await getJobRowById(db, teamOrgId, jobView.id)
	expect(updated?.record.enabled).toBe(false)
})

test('runJobNow keeps a turn-off and a publish that land while it runs', async () => {
	silenceIncidentalRuntimeWarnings()
	const { db, env } = createExecuteEnv()
	mockRepoPersistence()
	const callerContext = createBaseCallerContext()
	const ownerId = brandPersonKeyedOwner(callerContext.user.userId)
	const jobView = await insertPackageJob({
		env,
		callerContext,
		body: {
			name: 'run-now-concurrent-edits',
			schedule: { type: 'interval', every: '15m' },
			code: 'export default async () => ({ ok: true })',
		},
	})
	const before = await getJobRowById(db, ownerId, jobView.id)
	if (!before) throw new Error('expected inserted job')
	const publishedCallerContextJson = JSON.stringify({
		...before.callerContext,
		executionOrigin: 'background',
	})

	vi.spyOn(registry, 'runBundledModuleWithRegistry').mockImplementation(
		async () => {
			// Another request turns the job off and a publish refreshes its
			// package identity while Run now is still executing.
			const current = await getJobRowById(db, ownerId, jobView.id)
			if (!current) throw new Error('expected job during run')
			await jobsData(env).updateJobIfCurrent({
				expected: current,
				userId: ownerId,
				job: {
					...current.record,
					enabled: false,
					disabledReason: 'Turned off by the owner.',
				},
				callerContextJson: current.callerContextJson,
			})
			const paused = await getJobRowById(db, ownerId, jobView.id)
			if (!paused) throw new Error('expected paused job')
			await jobsData(env).refreshPackageJobIdentityIfCurrent({
				expected: paused,
				userId: ownerId,
				jobId: jobView.id,
				sourceId: current.record.sourceId,
				publishedCommit: 'published-during-run',
				callerContextJson: publishedCallerContextJson,
				updatedAt: new Date().toISOString(),
			})
			return { result: { ok: true }, logs: [] }
		},
	)

	const result = await runJobNow({
		env,
		userId: ownerId,
		jobId: jobView.id,
		callerContext,
	})
	expect(result.execution.ok).toBe(true)

	const after = await getJobRowById(db, ownerId, jobView.id)
	expect(after?.record.enabled).toBe(false)
	expect(after?.record.disabledReason).toBe('Turned off by the owner.')
	expect(after?.record.publishedCommit).toBe('published-during-run')
	expect(after?.callerContextJson).toBe(publishedCallerContextJson)
	expect(after?.record.lastRunStatus).toBe('success')
	expect(result.job.enabled).toBe(false)
})

async function runNowBookkeepingFixture() {
	silenceIncidentalRuntimeWarnings()
	const db = createDatabase()
	const meter = createInMemoryUserMeterEnv()
	const env = createJobServiceTestEnv(
		{
			APP_DB: db,
			BUNDLE_ARTIFACTS_KV: createBundleArtifactsKv(),
			LOADER: {} as WorkerLoader,
			REPO_SESSION: {} as DurableObjectNamespace,
			STORAGE_RUNNER: createStorageRunnerBinding(),
		},
		meter,
	)
	mockRepoPersistence()
	const callerContext = createBaseCallerContext()
	const userId = brandPersonKeyedOwner(callerContext.user.userId)
	const { id: jobId } = await insertPackageJob({
		env,
		callerContext,
		body: {
			name: 'run-now-bookkeeping',
			schedule: { type: 'interval', every: '15m' },
			code: 'export default async () => ({ ok: true })',
		},
	})
	const execute = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({ result: { sent: 1 }, logs: ['sent'] })
	const info = vi.spyOn(console, 'info').mockImplementation(() => {})
	/** Fails matching jobs statements once user code has run. */
	const failAfterRun = (statement: RegExp) => {
		const prepare = db.prepare.bind(db)
		vi.spyOn(db, 'prepare').mockImplementation((query: string) => {
			if (execute.mock.calls.length > 0 && statement.test(query)) {
				throw new Error('jobs database unavailable')
			}
			return prepare(query)
		})
	}
	const run = () => runJobNow({ env, userId, jobId, callerContext })
	const readRow = () => getJobRowById(db, userId, jobId)
	return { meter, userId, execute, info, failAfterRun, run, readRow }
}

test('runJobNow returns the run result when its outcome write fails', async () => {
	const f = await runNowBookkeepingFixture()
	const before = await f.readRow()
	f.failAfterRun(/UPDATE jobs SET/)

	for (const [reply, execution] of [
		[
			{ result: { sent: 1 }, logs: ['sent'] },
			{ ok: true, result: { sent: 1 }, logs: ['sent'] },
		],
		[
			{ result: null, error: 'user code failed', logs: [] },
			{ ok: false, error: 'user code failed' },
		],
	] as const) {
		f.execute.mockResolvedValueOnce({ ...reply, logs: [...reply.logs] })
		const result = await f.run()
		expect(result.execution).toMatchObject(execution)
		expect(result.recordWarning).toContain('do not run the job again')
		// The caller sees the stored row, not the values that failed to save.
		expect(result.job.nextRunAt).toBe(before!.record.nextRunAt)
		expect(result.job.lastRunAt).toBeUndefined()
	}
	expect(f.execute).toHaveBeenCalledTimes(2)
	expect(f.info).toHaveBeenCalledWith(
		expect.stringMatching(
			/"label":"run-job-now-record-outcome".*jobs database unavailable/,
		),
	)
	// Unclaimed and still due at its old time, so the scheduler picks it up.
	expect(await f.readRow()).toEqual(before)
})

test('runJobNow returns the run result when only the re-read fails', async () => {
	const f = await runNowBookkeepingFixture()
	f.failAfterRun(/SELECT[^]*FROM jobs/)
	const result = await f.run()
	expect(result).toMatchObject({
		execution: { ok: true, result: { sent: 1 } },
		job: { lastRunStatus: 'success' },
		recordWarning: expect.any(String),
	})
	vi.mocked(f.execute).mockClear()
	expect((await f.readRow())?.record).toMatchObject({
		lastRunStatus: 'success',
		nextRunAt: result.job.nextRunAt,
	})
})

test('runJobNow still fails when the run lost its account lease', async () => {
	const f = await runNowBookkeepingFixture()
	f.failAfterRun(/UPDATE jobs SET/)
	f.execute.mockImplementationOnce(async () => {
		f.meter.deletionByUser.get(f.userId)?.leases.clear()
		return { result: { sent: 1 }, logs: [] }
	})
	await expect(f.run()).rejects.toThrow(AccountWriteLeaseLostError)
})

test('package job runs pass params set with jobUpdate to the entry', async () => {
	silenceIncidentalRuntimeWarnings()
	const { db, env } = createExecuteEnv()
	const callerContext = createBaseCallerContext()
	const ownerId = brandPersonKeyedOwner(callerContext.user.userId)
	const { jobView } = await publishInsertedPackageJob({
		env,
		callerContext,
		name: 'params-entry',
		code: 'export default async (params) => params',
	})
	const executeSpy = vi
		.spyOn(registry, 'runBundledModuleWithRegistry')
		.mockResolvedValue({ result: { ok: true }, logs: [] })
	const runScheduled = async () => {
		const row = await getJobRowById(db, ownerId, jobView.id)
		if (!row) throw new Error('Expected job row.')
		await executeJobOnce({
			source: { kind: 'schedule', jobId: jobView.id },
			env,
			job: row.record,
			callerContext: row.callerContext,
		})
		return executeSpy.mock.lastCall?.[3]
	}

	await updateJob({
		env,
		callerContext,
		// Off keeps the update off the cron enablement path this fake DB lacks.
		body: { id: jobView.id, enabled: false, params: { budgetMinutes: 3 } },
	})
	expect(await runScheduled()).toEqual({ budgetMinutes: 3 })

	await updateJob({
		env,
		callerContext,
		body: { id: jobView.id, enabled: false, params: null },
	})
	expect(await runScheduled()).toBeUndefined()
})
