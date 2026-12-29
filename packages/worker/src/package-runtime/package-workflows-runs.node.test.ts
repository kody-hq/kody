import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { WorkflowEvent, WorkflowStep } from 'cloudflare:workers'
import { NonRetryableError } from 'cloudflare:workflows'
import { expect, test, vi } from 'vitest'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import {
	AuthorizationUnavailableError,
	isAuthorizationUnavailableError,
} from '#worker/authorization/authorization-unavailable.ts'
import { isMcpCallerError } from '#worker/errors/caller-error.ts'
import { filterSentryEvent } from '#worker/sentry-options.ts'
import { sessionRequestLineage } from '#worker/test-support/request-context.ts'
import type * as PackageInvocationsService from '#worker/package-invocations/service.ts'
import type * as RunKodyRegistry from '#mcp/run-kody-registry.ts'
import type * as RunRecordsServiceModule from '#worker/run-records/service.ts'
import type * as ReconciledPushPublishModule from '#worker/jobs/reconciled-push-publish.ts'
import {
	reconcileSourceId,
	reconciledPushPublishWorkflowCode,
	reconciledPushPublishWorkflowName,
} from '#worker/jobs/reconciled-push-publish.constants.ts'
import { publishedCommitMovedDuringPublishMessage } from '#worker/repo/publish-concurrency-caller-error.ts'
import { packageRunResultKey } from '#worker/repo/package-run-staging-keys.ts'
import { updateEntitySource } from '#worker/repo/entity-sources.ts'
import { isEntitlementLimitError } from '#worker/entitlements/errors.ts'
import { planLimits } from '#universal/plans.ts'
import { activeWorkflowStatusValues } from '#worker/package-runtime/workflow-statuses.ts'
import { creatingWorkflowProjectionStatus } from '#worker/run-records/workflow-projection.ts'
import { runRecordMaxResultSnapshotBytes } from '#worker/run-records/types.ts'
import { durablePublishWorkflowCode } from '#worker/package-runtime/durable-publish-result.ts'
import type { WorkflowProjectionUpsertInput } from '#worker/run-records/service.ts'
import {
	DynamicCallableWorkflowBase,
	cancelWorkflowRunForUser,
	createDynamicCallableWorkflow,
	getPackageRunForUser,
	dynamicCallableWorkflowsBindingName,
	listWorkflowRunPageForUser,
	listWorkflowRunsForUser,
	type DynamicCallableWorkflowPayload,
} from './package-workflows.ts'
import {
	packageWorkflowsInvocationMocks as invocationMocks,
	packageWorkflowsRunRecordMocks as runRecordMocks,
	seedActiveWorkflowProjections,
	createWorkflowBinding,
	createStatefulWorkflowBinding,
	createWorkflowRunsDatabase,
} from '#worker/test-support/package-workflows.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

vi.mock('#worker/package-invocations/service.ts', () => ({
	invokePackageExport: (
		...args: Parameters<typeof PackageInvocationsService.invokePackageExport>
	) => invocationMocks.invokePackageExport(...args),
}))

vi.mock('#mcp/run-kody-registry.ts', () => ({
	runModuleWithRegistry: (
		...args: Parameters<typeof RunKodyRegistry.runModuleWithRegistry>
	) => invocationMocks.runModuleWithRegistry(...args),
}))

vi.mock('#worker/identity/background-mcp-user.ts', () => ({
	resolveBackgroundMcpUser: async (_db: D1Database, userId: string) => ({
		userId,
		email: `${userId}@example.com`,
		username: userId,
		displayName: userId,
	}),
}))

vi.mock('#worker/run-records/service.ts', () => ({
	findCompetingPackagePublishes: overlapMocks.findCompeting,
	beginRunRecord: (
		...args: Parameters<typeof RunRecordsServiceModule.beginRunRecord>
	) => runRecordMocks.beginRunRecord(...args),
	finishRunRecord: (
		...args: Parameters<typeof RunRecordsServiceModule.finishRunRecord>
	) => runRecordMocks.finishRunRecord(...args),
	closeStoppedWorkflowAttemptRuns: (
		...args: Parameters<
			typeof RunRecordsServiceModule.closeStoppedWorkflowAttemptRuns
		>
	) => runRecordMocks.closeStoppedWorkflowAttemptRuns(...args),
	ensureRunRecordStarted: () => runRecordMocks.ensureRunRecordStarted(),
	readWorkflowStepExternalWrites: (input: {
		workflowId: string
		runId: string | null
	}) => runRecordMocks.readWorkflowStepExternalWrites(input),
	upsertWorkflowProjection: (...args: Array<unknown>) =>
		runRecordMocks.upsertWorkflowProjection(
			...(args as [
				{
					env: Env
					userId: string
					projection: WorkflowProjectionUpsertInput
				},
			]),
		),
	setWorkflowProjectionProgress: async (input: {
		id: string
		progress: unknown
	}) => {
		reportedRunProgress.push({ id: input.id, progress: input.progress })
	},
	getWorkflowProjection: (...args: Array<unknown>) =>
		runRecordMocks.getWorkflowProjection(
			...(args as [{ env: Env; userId: string; id: string }]),
		),
	findWorkflowProjectionByIdempotencyKey: (...args: Array<unknown>) =>
		runRecordMocks.findWorkflowProjectionByIdempotencyKey(
			...(args as [
				{
					env: Env
					userId: string
					idempotencyKey: string
					bindingName?: string | null
				},
			]),
		),
	listWorkflowProjections: (...args: Array<unknown>) =>
		runRecordMocks.listWorkflowProjections(
			...(args as [
				{
					env: Env
					userId: string
					limit?: number | null
					cursor?: string | null
					status?: string | null
					statuses?: ReadonlyArray<string> | null
					bindingName?: string | null
					id?: string | null
					packageId?: string | null
					since?: string | null
				},
			]),
		),
	countActiveWorkflowProjections: (...args: Array<unknown>) =>
		runRecordMocks.countActiveWorkflowProjections(
			...(args as [{ env: Env; userId: string }]),
		),
	reserveWorkflowProjectionSlot: (...args: Array<unknown>) =>
		runRecordMocks.reserveWorkflowProjectionSlot(
			...(args as [
				{
					env: Env
					userId: string
					projection: WorkflowProjectionUpsertInput
				},
			]),
		),
	deleteWorkflowProjectionIfCreating: (...args: Array<unknown>) =>
		runRecordMocks.deleteWorkflowProjectionIfCreating(
			...(args as [{ env: Env; userId: string; id: string }]),
		),
}))

const overlapMocks = vi.hoisted(() => ({
	findCompeting:
		vi.fn<typeof RunRecordsServiceModule.findCompetingPackagePublishes>(),
	publishReconciled:
		vi.fn<typeof ReconciledPushPublishModule.publishReconciledPush>(),
}))

vi.mock('#worker/jobs/reconciled-push-publish.ts', async (original) => ({
	...(await original<typeof ReconciledPushPublishModule>()),
	publishReconciledPush: overlapMocks.publishReconciled,
}))
vi.mock('#worker/repo/artifact-file.ts', () => ({
	readArtifactFileAtCommit: async () =>
		new TextEncoder().encode(
			'{"kody":{"publish":{"execution":{"context":"cloud"}}}}',
		),
}))

const inlineCode =
	'export default async function main() { return { ok: true } }'
const packageBody = {
	packageId: 'pkg-1',
	exportName: './workflow-run-event',
}

function createWorkflowEnv(
	binding: { workflow: Workflow } = createStatefulWorkflowBinding(),
	db = createWorkflowRunsDatabase(),
) {
	return {
		APP_DB: db,
		DYNAMIC_CALLABLE_WORKFLOWS: binding.workflow,
		APP_BASE_URL: 'https://app.example.com',
		RUN_LOG: {} as DurableObjectNamespace,
		REPO_SESSION_BLOBS: {
			async get(key: string) {
				const stored = storedRunResults.get(key)
				return stored === undefined ? null : { json: () => JSON.parse(stored) }
			},
			async put(key: string, value: string) {
				storedRunResults.set(key, value)
			},
		},
	} as unknown as Env
}

/** Progress runs reported on their workflow projection, in order. */
const reportedRunProgress: Array<{ id: string; progress: unknown }> = []

/** What runs wrote to R2 staging, by object key. */
const storedRunResults = new Map<string, string>()

function createInline(
	env: Env,
	body: Record<string, unknown>,
	userId = 'user-1',
) {
	return createDynamicCallableWorkflow({
		env,
		userId: ownerIdFromStored(userId),
		lineage: sessionRequestLineage(userId),
		body: { code: inlineCode, ...body } as never,
	})
}

const findRun = (id: string) =>
	runRecordMocks.listForUser('user-1').find((row) => row.id === id)

function createInlineStep() {
	return {
		sleepUntil: vi.fn(),
		do: vi.fn(
			async (_name: string, _config: unknown, callback: () => unknown) =>
				await callback(),
		),
	} as unknown as WorkflowStep
}

function queuedPayload(
	binding: ReturnType<typeof createStatefulWorkflowBinding>,
	id: string,
): WorkflowEvent<DynamicCallableWorkflowPayload> {
	const queued = binding.instances.get(id)
	if (!queued?.params) throw new Error('Expected queued workflow payload.')
	return {
		payload: queued.params as DynamicCallableWorkflowPayload,
		timestamp: new Date(),
		instanceId: id,
		workflowName: 'dynamic-callable-workflow',
	}
}

async function withClock<T>(iso: string, run: () => Promise<T>) {
	vi.setSystemTime(new Date(iso))
	return await run()
}

test('createDynamicCallableWorkflow verifies package ownership before queueing package exports', async () => {
	runRecordMocks.resetProjections()
	const binding = createWorkflowBinding({ existing: null })
	const env = createWorkflowEnv(binding)
	const runAt = '2026-05-03T12:34:56.000Z'

	const created = await createDynamicCallableWorkflow({
		env,
		userId: ownerIdFromStored('user-1'),
		lineage: sessionRequestLineage('user-1'),
		packageContext: null,
		body: {
			...packageBody,
			exportName: './run-event',
			runAt,
			idempotencyKey: 'event-key',
			params: { eventId: 'event-1' },
		},
	})
	expect(created).toMatchObject({
		source_type: 'package',
		package_id: 'pkg-1',
		workflow_name: './run-event',
		export_name: './run-event',
	})
	expect(binding.create).toHaveBeenCalledWith({
		id: created.id,
		params: expect.objectContaining({
			sourceType: 'package',
			packageId: 'pkg-1',
			kodyId: 'shade-automation',
			sourceId: 'source-1',
		}),
		retention: expect.any(Object),
	})

	await expect(
		createDynamicCallableWorkflow({
			env: createWorkflowEnv(
				binding,
				createWorkflowRunsDatabase({ savedPackage: null }),
			),
			userId: ownerIdFromStored('user-1'),
			lineage: sessionRequestLineage('user-1'),
			body: {
				packageId: 'not-owned',
				exportName: './run-event',
				runAt,
				// Distinct key: same-key replay is satisfied from the user-scoped
				// RunLog projection before package ownership is resolved.
				idempotencyKey: 'not-owned-key',
			},
		}),
	).rejects.toThrow(
		'Package "not-owned" was not found or is not owned by the current user.',
	)
	await expect(
		createInline(env, {
			exportName: './run-event',
			runAt,
			idempotencyKey: 'event-key',
		}),
	).rejects.toThrow(
		'workflows.create requires exactly one of exportName or code.',
	)
})

test('createDynamicCallableWorkflow dedupes queued runs by user and idempotency key', async () => {
	runRecordMocks.resetProjections()
	const binding = createStatefulWorkflowBinding()
	const env = createWorkflowEnv(binding)
	const packageRun = (
		runAt: string,
		idempotencyKey = 'idempotency-repro',
		rerunOf?: string,
	) =>
		createDynamicCallableWorkflow({
			env,
			userId: ownerIdFromStored('user-1'),
			lineage: sessionRequestLineage('user-1'),
			rerunOf,
			body: {
				...packageBody,
				runAt,
				idempotencyKey,
				params: { date: '2026-05-08', key: 'noop' },
			},
		})

	const first = await packageRun('2026-05-08T19:30:00.000Z')
	const replay = await packageRun('2026-05-08T19:31:00.000Z')
	expect(replay).toMatchObject({
		ok: true,
		id: first.id,
		source_type: 'package',
		package_id: 'pkg-1',
		export_name: './workflow-run-event',
		run_at: first.run_at,
	})
	expect(binding.create).toHaveBeenCalledTimes(1)
	expect(binding.instances.size).toBe(1)
	expect(runRecordMocks.listForUser('user-1')).toEqual([
		expect.objectContaining({
			idempotencyKey: 'idempotency-repro',
			runAt: '2026-05-08T19:30:00.000Z',
			bindingName: dynamicCallableWorkflowsBindingName,
		}),
	])

	// A terminal (errored) run still satisfies same-key replay until a caller
	// names it in rerunOf; each rerun then gets a fresh engine id and becomes
	// the run the key resolves to.
	runRecordMocks.resetProjections()
	const erroredFirst = await packageRun(
		'2026-05-08T19:30:00.000Z',
		'terminal-key',
	)
	const erroredStored = findRun(erroredFirst.id)
	if (!erroredStored) throw new Error('Expected stored workflow projection.')
	erroredStored.status = 'errored'
	const erroredReplay = await packageRun(
		'2026-05-08T19:31:00.000Z',
		'terminal-key',
	)
	expect(erroredReplay.id).toBe(erroredFirst.id)
	expect(erroredReplay.status).toBe('errored')
	expect(binding.create).toHaveBeenCalledTimes(2)

	// Every rerun of a dead run gets a fresh engine id, however long the chain.
	const seen = new Set([erroredFirst.id])
	let replaced = erroredFirst
	vi.useFakeTimers()
	try {
		for (let attempt = 1; attempt <= 20; attempt += 1) {
			vi.setSystemTime(new Date(Date.UTC(2030, 0, 1, 0, attempt)))
			const rerun = await packageRun(
				`2026-05-08T20:${String(attempt).padStart(2, '0')}:00.000Z`,
				'terminal-key',
				replaced.id,
			)
			expect(seen.has(rerun.id)).toBe(false)
			expect(rerun.status).toBe('queued')
			expect(findRun(rerun.id)?.idempotencyKey).toBe('terminal-key')
			expect(findRun(replaced.id)?.idempotencyKey).toBe('terminal-key')
			await expect(
				packageRun('2026-05-08T21:00:00.000Z', 'terminal-key'),
			).resolves.toMatchObject({ id: rerun.id, status: 'queued' })
			// A racing rerun of the same dead run converges on the same successor.
			await expect(
				packageRun('2026-05-08T21:00:00.000Z', 'terminal-key', replaced.id),
			).resolves.toMatchObject({ id: rerun.id })
			seen.add(rerun.id)
			const stored = findRun(rerun.id)
			if (!stored) throw new Error('Expected rerun workflow projection.')
			stored.status = 'errored'
			replaced = rerun
		}
	} finally {
		vi.useRealTimers()
	}
	expect(binding.create).toHaveBeenCalledTimes(22)

	// The key is scoped per user.
	runRecordMocks.resetProjections()
	const perUserBinding = createStatefulWorkflowBinding()
	const [userOne, userTwo] = await Promise.all(
		['user-1', 'user-2'].map((userId) =>
			createDynamicCallableWorkflow({
				env: createWorkflowEnv(
					perUserBinding,
					createWorkflowRunsDatabase({
						savedPackage: {
							id: 'pkg-1',
							user_id: userId,
							name: 'Shade automation',
							kody_id: 'shade-automation',
							description: 'Shade automation package',
							tags_json: '[]',
							search_text: null,
							source_id: 'source-1',
							has_app: 0,
							created_at: '2026-05-03T00:00:00.000Z',
							updated_at: '2026-05-03T00:00:00.000Z',
						},
					}),
				),
				userId: ownerIdFromStored(userId),
				lineage: sessionRequestLineage(userId),
				body: {
					...packageBody,
					runAt: '2026-05-08T19:30:00.000Z',
					idempotencyKey: 'shared-key',
				},
			}),
		),
	)
	expect(userOne!.id).not.toBe(userTwo!.id)
	expect(perUserBinding.create).toHaveBeenCalledTimes(2)

	// An existing engine instance short-circuits before entitlement checks.
	runRecordMocks.resetProjections()
	const existingOverLimitBinding = createWorkflowBinding({})
	await seedActiveWorkflowProjections({
		userId: ownerIdFromStored('user-1'),
		count: 100,
	})
	await expect(
		createInline(createWorkflowEnv(existingOverLimitBinding), {
			idempotencyKey: 'existing-over-limit-key',
		}),
	).resolves.toMatchObject({ ok: true, status: 'waiting' })
	expect(existingOverLimitBinding.create).not.toHaveBeenCalled()

	vi.useFakeTimers()
	try {
		// Replays during the creating reservation reuse the reserved run.
		runRecordMocks.resetProjections()
		const preProjectionBinding = createStatefulWorkflowBinding()
		const statefulCreate = preProjectionBinding.create.getMockImplementation()!
		preProjectionBinding.create.mockImplementationOnce(async (input) => {
			expect(runRecordMocks.listForUser('user-1')).toEqual([
				expect.objectContaining({
					id: input.id,
					idempotencyKey: 'inline-pre-projection-key',
					runAt: '2026-05-08T19:30:00.000Z',
					status: creatingWorkflowProjectionStatus,
					bindingName: dynamicCallableWorkflowsBindingName,
				}),
			])
			return await statefulCreate(input)
		})
		const preProjectionEnv = createWorkflowEnv(preProjectionBinding)
		const inlineRun = () =>
			createInline(preProjectionEnv, {
				idempotencyKey: 'inline-pre-projection-key',
			})
		const firstPreProjection = await withClock(
			'2026-05-08T19:30:00.000Z',
			inlineRun,
		)
		const replayPreProjection = await withClock(
			'2026-05-08T19:31:00.000Z',
			inlineRun,
		)
		expect(replayPreProjection.id).toBe(firstPreProjection.id)
		expect(replayPreProjection.run_at).toBe(firstPreProjection.run_at)
		expect(preProjectionBinding.create).toHaveBeenCalledTimes(1)
		expect(preProjectionBinding.instances.size).toBe(1)

		// Non-duplicate engine failures release the creating reservation, so a
		// retry creates a fresh run.
		runRecordMocks.resetProjections()
		const retryBinding = createStatefulWorkflowBinding()
		retryBinding.create.mockRejectedValueOnce(
			new Error('transient workflow create failure'),
		)
		const retryEnv = createWorkflowEnv(retryBinding)
		const retryRun = () =>
			createInline(retryEnv, { idempotencyKey: 'failed-create-retry-key' })
		await expect(
			withClock('2026-05-08T19:30:00.000Z', retryRun),
		).rejects.toThrow('transient workflow create failure')
		expect(runRecordMocks.listForUser('user-1')).toEqual([])
		expect(runRecordMocks.deleteWorkflowProjectionIfCreating).toHaveBeenCalled()
		const retryAfterFailure = await withClock(
			'2026-05-08T19:31:00.000Z',
			retryRun,
		)
		expect(retryAfterFailure.run_at).toBe('2026-05-08T19:31:00.000Z')
		expect(retryBinding.create).toHaveBeenCalledTimes(2)
		expect(runRecordMocks.listForUser('user-1')).toEqual([
			expect.objectContaining({
				idempotencyKey: 'failed-create-retry-key',
				runAt: '2026-05-08T19:31:00.000Z',
				status: 'queued',
			}),
		])
	} finally {
		vi.useRealTimers()
	}
})

test('RunLog-only list, cancel, idempotency, and concurrency stay D1-free', async () => {
	runRecordMocks.resetProjections()
	const freeLimit = planLimits.free.maxConcurrentWorkflows
	const binding = createStatefulWorkflowBinding()
	const env = createWorkflowEnv(binding)
	const now = '2026-05-08T18:00:00.000Z'
	const seed = (id: string, idempotencyKey: string, status: string) =>
		runRecordMocks.upsertWorkflowProjection({
			env,
			userId: ownerIdFromStored('user-1'),
			projection: {
				id,
				bindingName: dynamicCallableWorkflowsBindingName,
				sourceType: 'inline',
				workflowName: 'inline-code',
				idempotencyKey,
				runAt: now,
				planDate: '2026-05-08',
				status,
				createdAt: now,
				updatedAt: now,
				...(status === 'complete' ? { completedAt: now } : {}),
			},
		})
	const activeIds = Array.from(
		{ length: freeLimit },
		(_, index) => `dynwf-active-${index}`,
	)
	for (const [index, id] of activeIds.entries()) {
		await seed(id, `active-${index}`, 'running')
		binding.instances.set(id, { id } as WorkflowInstanceCreateOptions)
	}
	await seed('dynwf-done', 'done-key', 'complete')
	await seed('dynwf-idem', 'idem-key', 'complete')

	const listed = await listWorkflowRunsForUser({
		env,
		userId: ownerIdFromStored('user-1'),
		limit: 25,
	})
	const seededIds = new Set([...activeIds, 'dynwf-done', 'dynwf-idem'])
	expect(listed).toHaveLength(25)
	expect(listed.every((row) => seededIds.has(row.id))).toBe(true)

	const byId = await listWorkflowRunsForUser({
		env,
		userId: ownerIdFromStored('user-1'),
		filter: { workflowId: 'dynwf-done' },
	})
	expect(byId.map((row) => row.id)).toEqual(['dynwf-done'])

	const byStatus = await listWorkflowRunsForUser({
		env,
		userId: ownerIdFromStored('user-1'),
		limit: 100,
		filter: { status: 'complete' },
	})
	expect(byStatus.map((row) => row.id).sort()).toEqual(
		['dynwf-done', 'dynwf-idem'].sort(),
	)

	const runAt = '2026-05-08T19:30:00.000Z'
	const replay = await createInline(env, { idempotencyKey: 'idem-key', runAt })
	expect(replay.id).toBe('dynwf-idem')
	expect(replay.status).toBe('complete')
	expect(binding.create).not.toHaveBeenCalled()

	await expect(
		createInline(env, { idempotencyKey: 'blocked-by-active', runAt }),
	).rejects.toSatisfy((error: unknown) => isEntitlementLimitError(error))
	expect(binding.create).not.toHaveBeenCalled()

	const cancelled = await cancelWorkflowRunForUser({
		env,
		userId: ownerIdFromStored('user-1'),
		workflowRunId: activeIds[0]!,
	})
	expect(cancelled).toMatchObject({
		outcome: 'cancelled',
		run: { id: activeIds[0], status: 'cancelled' },
	})
	expect(findRun(activeIds[0]!)).toMatchObject({ status: 'cancelled' })
})

test('listWorkflowRunsForUser refreshes before applying status filter', async () => {
	runRecordMocks.resetProjections()
	const binding = createWorkflowBinding({
		existing: { id: 'dynwf-stale', status: 'complete' },
	})
	const env = createWorkflowEnv(binding)
	await runRecordMocks.upsertWorkflowProjection({
		env,
		userId: 'user-1',
		projection: {
			id: 'dynwf-stale',
			bindingName: dynamicCallableWorkflowsBindingName,
			sourceType: 'inline',
			workflowName: 'stale-status',
			idempotencyKey: 'stale-status-key',
			runAt: '2026-05-08T19:30:00.000Z',
			status: 'running',
			createdAt: '2026-05-08T19:30:00.000Z',
			updatedAt: '2026-05-08T19:30:00.000Z',
		},
	})

	const complete = await listWorkflowRunsForUser({
		env,
		userId: ownerIdFromStored('user-1'),
		filter: { status: 'complete' },
	})
	expect(complete.map((row) => row.id)).toEqual(['dynwf-stale'])
	expect(complete[0]?.status).toBe('complete')

	const stillRunning = await listWorkflowRunsForUser({
		env,
		userId: ownerIdFromStored('user-1'),
		filter: { status: 'running' },
	})
	expect(stillRunning).toEqual([])
})

test('a run the engine ended before it wrote its own end keeps the engine reason and a retry hint', async () => {
	runRecordMocks.resetProjections()
	const userId = ownerIdFromStored('user-1')
	const seedRunning = (env: Env, id: string, workflowName: string) =>
		runRecordMocks.upsertWorkflowProjection({
			env,
			userId,
			projection: {
				id,
				bindingName: dynamicCallableWorkflowsBindingName,
				sourceType: 'inline',
				workflowName,
				idempotencyKey: `${id}-key`,
				runAt: '2026-12-04T19:38:15.000Z',
				status: 'running',
				createdAt: '2026-12-04T19:38:15.000Z',
				updatedAt: '2026-12-04T19:38:15.000Z',
			},
		})

	// Dec 4: the payload check threw before the run's own error handling, so
	// only the engine knew why.
	const lineageEnv = createWorkflowEnv(
		createWorkflowBinding({
			existing: {
				id: 'dynwf-no-lineage',
				status: 'errored',
				error: 'Dynamic callable workflow payload has no request lineage.',
			},
		}),
	)
	await seedRunning(
		lineageEnv,
		'dynwf-no-lineage',
		'packagePublishExternalPush',
	)
	const lineageRun = await getPackageRunForUser({
		env: lineageEnv,
		userId,
		id: 'dynwf-no-lineage',
	})
	expect(lineageRun).toMatchObject({
		status: 'errored',
		lastError:
			"Kody's workflow engine stopped the run: Dynamic callable workflow payload has no request lineage.",
		retryHint: expect.stringContaining('Safe to retry'),
	})
	await expect(
		runRecordMocks.getWorkflowProjection({
			env: lineageEnv,
			userId,
			id: 'dynwf-no-lineage',
		}),
	).resolves.toMatchObject({
		status: 'errored',
		lastError: lineageRun?.lastError,
		retryHint: lineageRun?.retryHint,
	})

	// An out-of-memory or evicted Worker leaves no engine error at all.
	const evictedEnv = createWorkflowEnv(
		createWorkflowBinding({
			existing: { id: 'dynwf-evicted', status: 'errored' },
		}),
	)
	await seedRunning(evictedEnv, 'dynwf-evicted', 'packageCheck')
	const evictedRuns = await listWorkflowRunsForUser({
		env: evictedEnv,
		userId,
	})
	expect(evictedRuns.find((row) => row.id === 'dynwf-evicted')).toMatchObject({
		status: 'errored',
		lastError: expect.stringContaining('ran out of memory or was evicted'),
		retryHint: expect.stringContaining('run the check again'),
	})
})

test('getPackageRunForUser follows check and publish runs only, refreshed from the engine', async () => {
	runRecordMocks.resetProjections()
	const binding = createWorkflowBinding({
		existing: { id: 'dynwf-stopped', status: 'errored' },
	})
	const env = createWorkflowEnv(binding)
	const userId = ownerIdFromStored('user-1')
	const seed = (id: string, workflowName: string, status: string) =>
		runRecordMocks.upsertWorkflowProjection({
			env,
			userId,
			projection: {
				id,
				bindingName: dynamicCallableWorkflowsBindingName,
				sourceType: 'inline',
				workflowName,
				idempotencyKey: `${id}-key`,
				runAt: '2026-05-08T19:30:00.000Z',
				status,
				createdAt: '2026-05-08T19:30:00.000Z',
				updatedAt: '2026-05-08T19:30:00.000Z',
			},
		})
	// The engine stopped this run; its projection still says running.
	await seed('dynwf-stopped', 'packageCheck', 'running')
	// A duplicate dispatch can hand back a run that is still being created.
	await seed('dynwf-creating', 'packagePublishExternalPush', 'creating')
	await seed('dynwf-other', 'nightly-sync', 'errored')

	await expect(
		getPackageRunForUser({ env, userId, id: 'dynwf-stopped' }),
	).resolves.toMatchObject({ status: 'errored' })
	await expect(
		getPackageRunForUser({ env, userId, id: 'dynwf-creating' }),
	).resolves.toMatchObject({ status: 'queued' })
	await expect(
		getPackageRunForUser({ env, userId, id: 'dynwf-other' }),
	).resolves.toBeNull()
	await expect(
		getPackageRunForUser({ env, userId, id: 'dynwf-missing' }),
	).resolves.toBeNull()
})

test('listWorkflowRunsForUser status filter keeps older exact matches beyond the active window', async () => {
	runRecordMocks.resetProjections()
	const env = createWorkflowEnv()
	for (let index = 0; index < 5; index += 1) {
		await runRecordMocks.upsertWorkflowProjection({
			env,
			userId: 'user-1',
			projection: {
				id: `dynwf-active-${index}`,
				bindingName: dynamicCallableWorkflowsBindingName,
				sourceType: 'inline',
				workflowName: `active-${index}`,
				idempotencyKey: `active-key-${index}`,
				runAt: '2026-05-08T20:00:00.000Z',
				status: 'running',
				createdAt: `2026-05-08T20:00:0${index}.000Z`,
				updatedAt: `2026-05-08T20:00:0${index}.000Z`,
			},
		})
	}
	await runRecordMocks.upsertWorkflowProjection({
		env,
		userId: 'user-1',
		projection: {
			id: 'dynwf-old-complete',
			bindingName: dynamicCallableWorkflowsBindingName,
			sourceType: 'inline',
			workflowName: 'old-complete',
			idempotencyKey: 'old-complete-key',
			runAt: '2026-05-01T00:00:00.000Z',
			status: 'complete',
			createdAt: '2026-05-01T00:00:00.000Z',
			updatedAt: '2026-05-01T00:00:00.000Z',
			completedAt: '2026-05-01T00:01:00.000Z',
		},
	})

	const complete = await listWorkflowRunsForUser({
		env,
		userId: ownerIdFromStored('user-1'),
		limit: 3,
		filter: { status: 'complete' },
	})
	expect(complete.map((row) => row.id)).toEqual(['dynwf-old-complete'])
})

test('RunLog terminal stickiness blocks later active regression after cancel', async () => {
	runRecordMocks.resetProjections()
	const env = createWorkflowEnv()
	vi.useFakeTimers()
	try {
		const created = await withClock('2026-05-08T19:30:00.000Z', () =>
			createInline(env, {
				idempotencyKey: 'terminal-sticky-key',
				runAt: '2026-05-08T19:30:00.000Z',
			}),
		)
		await withClock('2026-05-08T19:31:00.000Z', () =>
			cancelWorkflowRunForUser({
				env,
				userId: ownerIdFromStored('user-1'),
				workflowRunId: created.id,
			}),
		)
		const cancelled = findRun(created.id)
		const cancelledShape = {
			status: 'cancelled',
			updatedAt: '2026-05-08T19:31:00.000Z',
		}
		expect(cancelled).toMatchObject(cancelledShape)
		if (!cancelled) throw new Error('Expected cancelled projection.')

		// A later queued write must not regress the terminal projection.
		await runRecordMocks.upsertWorkflowProjection({
			env,
			userId: ownerIdFromStored('user-1'),
			projection: {
				...cancelled,
				status: 'queued',
				completedAt: null,
				updatedAt: '2026-05-08T19:32:00.000Z',
			},
		})
		expect(findRun(created.id)).toMatchObject(cancelledShape)
	} finally {
		vi.useRealTimers()
	}
})

test('createDynamicCallableWorkflow enforces concurrent workflow entitlements across free, pro, and max plans', async () => {
	const freeLimit = planLimits.free.maxConcurrentWorkflows
	const proLimit = planLimits.pro.maxConcurrentWorkflows
	if (proLimit == null) throw new Error('Expected pro plan workflow limit.')
	const runAt = '2026-05-03T12:34:56.000Z'
	const countWhere = (predicate: (status: string | null) => boolean) =>
		runRecordMocks.listForUser('user-1').filter((row) => predicate(row.status))
			.length

	// Two racing creates for the last free slot: exactly one wins.
	runRecordMocks.resetProjections()
	await seedActiveWorkflowProjections({
		userId: ownerIdFromStored('user-1'),
		count: freeLimit - 1,
	})
	const concurrentBinding = createStatefulWorkflowBinding()
	const concurrentEnv = createWorkflowEnv(concurrentBinding)
	const results = await Promise.allSettled(
		['concurrent-slot-a', 'concurrent-slot-b'].map((idempotencyKey) =>
			createInline(concurrentEnv, {
				idempotencyKey,
				runAt: '2026-05-08T19:30:00.000Z',
			}),
		),
	)
	const rejected = results.filter((result) => result.status === 'rejected')
	expect(
		results.filter((result) => result.status === 'fulfilled'),
	).toHaveLength(1)
	expect(rejected).toHaveLength(1)
	expect(isEntitlementLimitError(rejected[0]?.reason)).toBe(true)
	expect(concurrentBinding.create).toHaveBeenCalledTimes(1)
	expect(
		countWhere(
			(status) =>
				status != null &&
				(activeWorkflowStatusValues as ReadonlyArray<string>).includes(status),
		),
	).toBe(freeLimit)
	expect(
		countWhere((status) => status === creatingWorkflowProjectionStatus),
	).toBe(0)

	async function expectDenied(
		promise: Promise<unknown>,
		input: { plan: string; limit: number; userId: string },
	) {
		const error = await promise.catch((caught: unknown) => caught)
		if (!isEntitlementLimitError(error)) {
			throw new Error(
				'Expected an EntitlementLimitError from createDynamicCallableWorkflow.',
			)
		}
		expect(error.message).toContain(
			`your "${input.plan}" plan allows at most ${input.limit} concurrent workflows`,
		)
		expect(error.details).toMatchObject({
			code: 'entitlement_limit_exceeded',
			resource: 'concurrent_workflows',
			plan: input.plan,
			limit: input.limit,
			current: input.limit,
		})
		expect(runRecordMocks.reserveWorkflowProjectionSlot).toHaveBeenCalledWith(
			expect.objectContaining({ userId: input.userId }),
		)
		expect(runRecordMocks.deleteWorkflowProjectionIfCreating).toHaveBeenCalled()
	}

	// A full free plan is denied from RunLog capacity alone and leaves no
	// reservation behind.
	runRecordMocks.resetProjections()
	await seedActiveWorkflowProjections({
		userId: ownerIdFromStored('user-1'),
		count: freeLimit,
	})
	runRecordMocks.upsertWorkflowProjection.mockClear()
	runRecordMocks.reserveWorkflowProjectionSlot.mockClear()
	runRecordMocks.deleteWorkflowProjectionIfCreating.mockClear()
	const fullFreeBinding = createStatefulWorkflowBinding()
	await expectDenied(
		createInline(createWorkflowEnv(fullFreeBinding), {
			runAt,
			idempotencyKey: 'inline-key',
		}),
		{ plan: 'free', limit: freeLimit, userId: ownerIdFromStored('user-1') },
	)
	expect(fullFreeBinding.create).not.toHaveBeenCalled()
	expect(countWhere((status) => status === 'queued')).toBe(freeLimit)
	expect(activeWorkflowStatusValues).toContain('queued')

	const email = 'plan-user@example.com'
	const userId = testStableUserIdFromEmail(email)
	const planEnv = (plan: string) =>
		createWorkflowEnv(
			createStatefulWorkflowBinding(),
			createWorkflowRunsDatabase({
				users: [{ email, plan, stable_user_id: userId }],
			}),
		)
	const planRun = (plan: string, idempotencyKey: string) =>
		createDynamicCallableWorkflow({
			env: planEnv(plan),
			userId: ownerIdFromStored(userId),
			lineage: sessionRequestLineage(userId),
			userEmail: email,
			body: { code: inlineCode, runAt, idempotencyKey },
		})

	runRecordMocks.resetProjections()
	await seedActiveWorkflowProjections({ userId, count: proLimit })
	runRecordMocks.reserveWorkflowProjectionSlot.mockClear()
	runRecordMocks.deleteWorkflowProjectionIfCreating.mockClear()
	await expectDenied(planRun('pro', 'plan-limit-key'), {
		plan: 'pro',
		limit: proLimit,
		userId,
	})

	runRecordMocks.resetProjections()
	await seedActiveWorkflowProjections({ userId, count: proLimit - 1 })
	expect((await planRun('pro', 'plan-limit-allowed-key')).ok).toBe(true)

	// Background workflow callers carry the real account email, so a max-plan
	// account resolves its own plan.
	runRecordMocks.resetProjections()
	await seedActiveWorkflowProjections({ userId, count: freeLimit - 1 })
	expect((await planRun('max', 'plan-limit-blank-email-max-key')).ok).toBe(true)
})

test('DynamicCallableWorkflowBase records workflow_run usage on terminal transitions', async () => {
	const usageModule = await import('#worker/usage/record-usage.ts')
	const recordUsageSpy = vi
		.spyOn(usageModule, 'recordUsage')
		.mockResolvedValue(undefined)
	const cases = [
		{
			key: 'usage-metering-success',
			code: 'export default async function main(p){ return { ok: true, p }; }',
			outcome: 'success',
		},
		{
			key: 'usage-metering-failure',
			code: 'export default async function main(){ throw new Error("workflow failed"); }',
			outcome: 'error',
		},
	] as const

	vi.useFakeTimers()
	try {
		for (const { key, code, outcome } of cases) {
			recordUsageSpy.mockClear()
			runRecordMocks.resetProjections()
			const binding = createStatefulWorkflowBinding()
			const env = createWorkflowEnv(binding)
			vi.setSystemTime(new Date('2026-05-03T12:34:00.000Z'))
			const created = await createDynamicCallableWorkflow({
				env,
				userId: ownerIdFromStored('user-1'),
				lineage: sessionRequestLineage('user-1'),
				packageContext: null,
				body: {
					code,
					runAt: '2026-05-03T12:34:56.000Z',
					idempotencyKey: key,
					params: { greeting: 'hello' },
				},
			})
			if (outcome === 'success') {
				invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
					result: { ok: true, p: { greeting: 'hello' } },
					logs: [],
				})
			} else {
				invocationMocks.runModuleWithRegistry.mockRejectedValueOnce(
					new Error('workflow failed'),
				)
			}
			vi.setSystemTime(new Date('2026-05-03T12:35:00.000Z'))
			const run = new DynamicCallableWorkflowBase(
				{} as ExecutionContext,
				env,
			).run(queuedPayload(binding, created.id), createInlineStep())
			if (outcome === 'success') {
				await expect(run).resolves.toEqual({
					ok: true,
					p: { greeting: 'hello' },
				})
			} else {
				await expect(run).rejects.toThrow('workflow failed')
				expect(findRun(created.id)).toMatchObject({
					status: 'errored',
					lastError: 'workflow failed',
				})
			}
			expect(recordUsageSpy).toHaveBeenCalledTimes(1)
			expect(recordUsageSpy).toHaveBeenCalledWith(env, {
				userId: ownerIdFromStored('user-1'),
				actorUserId: '',
				automationSource: 'schedule',
				eventType: 'workflow_run',
				entityId: created.id,
				durationMs: expect.any(Number),
				outcome,
				...(outcome === 'error' ? { errorName: 'Error' } : {}),
			})
			expect(
				recordUsageSpy.mock.calls[0]?.[1]?.durationMs,
			).toBeGreaterThanOrEqual(0)
		}
	} finally {
		vi.useRealTimers()
		recordUsageSpy.mockRestore()
	}
})

test('workflow_run usage is recorded once across replays and never on failed terminal status writes', async () => {
	runRecordMocks.resetProjections()
	const usageModule = await import('#worker/usage/record-usage.ts')
	const recordUsageSpy = vi
		.spyOn(usageModule, 'recordUsage')
		.mockResolvedValue(undefined)
	function createReplayableStep() {
		const cachedResults = new Map<string, unknown>()
		return {
			sleepUntil: vi.fn(),
			do: vi.fn(
				async (name: string, _config: unknown, callback: () => unknown) => {
					if (cachedResults.has(name)) return cachedResults.get(name)
					const value = await callback()
					cachedResults.set(name, value)
					return value
				},
			),
		} as unknown as WorkflowStep
	}
	const binding = createStatefulWorkflowBinding()
	const env = createWorkflowEnv(binding)
	const queueInline = async (idempotencyKey: string) => {
		const created = await createDynamicCallableWorkflow({
			env,
			userId: ownerIdFromStored('user-1'),
			lineage: sessionRequestLineage('user-1'),
			packageContext: null,
			body: {
				code: 'export default async function main(){ return { ok: true }; }',
				runAt: '2026-05-03T12:34:56.000Z',
				idempotencyKey,
			},
		})
		return { created, event: queuedPayload(binding, created.id) }
	}
	invocationMocks.runModuleWithRegistry.mockResolvedValue({
		result: { ok: true },
		logs: [],
	})
	const workflow = new DynamicCallableWorkflowBase({} as ExecutionContext, env)

	try {
		// First entry plus a replay: completed steps return cached results, so the
		// usage event is recorded exactly once.
		const { created, event } = await queueInline('usage-metering-replay')
		const replayableStep = createReplayableStep()
		await workflow.run(event, replayableStep)
		await workflow.run(event, replayableStep)
		expect(recordUsageSpy).toHaveBeenCalledTimes(1)
		expect(recordUsageSpy).toHaveBeenCalledWith(
			env,
			expect.objectContaining({
				eventType: 'workflow_run',
				entityId: created.id,
				outcome: 'success',
			}),
		)

		// A successful execution whose authoritative RunLog terminal projection
		// write fails must not be recorded as usage (and is not recorded at all
		// until the terminal transition succeeds on a later replay).
		recordUsageSpy.mockClear()
		runRecordMocks.resetProjections()
		const statusFailure = await queueInline(
			'usage-metering-status-write-failure',
		)
		const applyUpsert =
			runRecordMocks.upsertWorkflowProjection.getMockImplementation()!
		runRecordMocks.upsertWorkflowProjection.mockImplementation(
			async (input) => {
				if (input.projection.status === 'complete') {
					throw new Error('terminal status write failed')
				}
				return await applyUpsert(input)
			},
		)
		await expect(
			workflow.run(statusFailure.event, createReplayableStep()),
		).rejects.toThrow('terminal status write failed')
		expect(recordUsageSpy).not.toHaveBeenCalled()
	} finally {
		recordUsageSpy.mockRestore()
	}
})

const syntheticPublishContext = {
	packageId: 'pkg-synthetic-publish',
	kodyId: 'synthetic-publish',
	sourceId: 'source-synthetic-publish',
}
const syntheticPublishCommit = 'a'.repeat(40)

function createPublishRun(env: Env, idempotencyKey: string, code = inlineCode) {
	return createDynamicCallableWorkflow({
		env,
		userId: ownerIdFromStored('user-1'),
		lineage: sessionRequestLineage('user-1'),
		packageContext: syntheticPublishContext,
		enqueuedCommit: syntheticPublishCommit,
		body: {
			workflowName: 'packagePublishExternalPush',
			idempotencyKey,
			code,
		},
	})
}

test('package-launched inline runs record package and commit provenance at enqueue', async () => {
	runRecordMocks.resetProjections()
	const env = createWorkflowEnv()
	const created = await createPublishRun(env, 'user-1:publish-synthetic')

	expect(findRun(created.id)).toMatchObject({
		sourceType: 'inline',
		packageId: syntheticPublishContext.packageId,
		kodyId: syntheticPublishContext.kodyId,
		sourceId: syntheticPublishContext.sourceId,
		enqueuedCommit: syntheticPublishCommit,
		sourceRevision: null,
	})

	const byPackage = await listWorkflowRunsForUser({
		env,
		userId: ownerIdFromStored('user-1'),
		filter: { packageId: syntheticPublishContext.packageId },
	})
	expect(byPackage.map((row) => row.id)).toEqual([created.id])
	expect(byPackage[0]).toMatchObject({
		packageId: syntheticPublishContext.packageId,
		enqueuedCommit: syntheticPublishCommit,
	})
})

test('the queued inline payload carries the enqueued commit through validation', async () => {
	runRecordMocks.resetProjections()
	const binding = createStatefulWorkflowBinding()
	const env = createWorkflowEnv(binding)
	const created = await createPublishRun(env, 'user-1:publish-payload')
	const payload = queuedPayload(binding, created.id).payload
	expect(payload).toMatchObject({
		sourceType: 'inline',
		packageContext: syntheticPublishContext,
		enqueuedCommit: syntheticPublishCommit,
	})
})

test('listWorkflowRunPageForUser pages past one page with next_cursor', async () => {
	runRecordMocks.resetProjections()
	const env = createWorkflowEnv()
	const ids: Array<string> = []
	for (let index = 0; index < 5; index += 1) {
		const id = `dynwf-page-${index}`
		ids.push(id)
		const at = `2026-05-08T19:0${index}:00.000Z`
		await runRecordMocks.upsertWorkflowProjection({
			env,
			userId: 'user-1',
			projection: {
				id,
				bindingName: dynamicCallableWorkflowsBindingName,
				sourceType: 'inline',
				workflowName: 'inline-code',
				idempotencyKey: `page-${index}`,
				runAt: at,
				status: 'complete',
				createdAt: at,
				updatedAt: at,
				completedAt: at,
			},
		})
	}
	const newestFirst = [...ids].reverse()
	for (const filter of [{}, { status: 'complete' }]) {
		const seen: Array<string> = []
		let cursor: string | null = null
		let pages = 0
		do {
			const page: Awaited<ReturnType<typeof listWorkflowRunPageForUser>> =
				await listWorkflowRunPageForUser({
					env,
					userId: ownerIdFromStored('user-1'),
					limit: 2,
					cursor,
					filter,
				})
			seen.push(...page.workflows.map((row) => row.id))
			cursor = page.nextCursor
			pages += 1
		} while (cursor && pages < 10)
		expect(seen).toEqual(newestFirst)
		expect(pages).toBe(3)
	}
})

test('reconcile refreshes a stopped manual publish before reserving the same commit', async () => {
	runRecordMocks.resetProjections()
	const binding = createWorkflowBinding({
		existing: { id: 'dynwf-manual-stopped', status: 'terminated' },
	})
	const env = createWorkflowEnv(binding)
	const userId = ownerIdFromStored('user-1')
	const manualId = 'dynwf-manual-stopped'
	const runAt = '2026-05-08T19:30:00.000Z'
	await runRecordMocks.upsertWorkflowProjection({
		env,
		userId,
		projection: {
			...syntheticPublishContext,
			id: manualId,
			bindingName: dynamicCallableWorkflowsBindingName,
			sourceType: 'inline',
			workflowName: 'packagePublishExternalPush',
			enqueuedCommit: syntheticPublishCommit,
			status: 'running',
			idempotencyKey: 'manual-key',
			runAt,
		},
	})
	const projection = findRun(manualId)
	if (!projection) throw new Error('Expected manual publish projection.')
	const skipped = {
		reserved: false,
		inserted: false,
		countBeforeReservation: 1,
		projection,
		skippedActivePublish: true,
	}
	runRecordMocks.reserveWorkflowProjectionSlot.mockResolvedValueOnce(skipped)
	binding.get.mockRejectedValueOnce(
		new Error('workflow instance does not exist'),
	)
	const created = await createDynamicCallableWorkflow({
		env,
		userId,
		packageContext: syntheticPublishContext,
		enqueuedCommit: syntheticPublishCommit,
		lineage: {
			actor: null,
			attribution: {
				kind: 'automation',
				source: 'event',
				sourceId: reconcileSourceId,
			},
			credential: {
				kind: 'platform-event',
				id: reconcileSourceId,
				orgId: userId,
				scopes: null,
			},
			membership: null,
		},
		body: {
			workflowName: reconciledPushPublishWorkflowName,
			code: reconciledPushPublishWorkflowCode,
			idempotencyKey: 'reconcile-stale-publish',
		},
	})
	expect(findRun(manualId)?.status).toBe('terminated')
	expect(binding.create).toHaveBeenCalledTimes(1)
	expect(created.id).not.toBe(manualId)
	expect(created.skippedActivePublish).toBeUndefined()
})

test.each([
	'manual',
	'reconcile',
	'lookup failed',
	'different commit',
] as const)(
	'publish overlap classifies the %s case using the available winner evidence',
	async (loser) => {
		runRecordMocks.resetProjections()
		overlapMocks.findCompeting.mockClear()
		const binding = createStatefulWorkflowBinding()
		const reconcileLoses = loser === 'reconcile'
		const publishedCommit =
			loser === 'manual'
				? syntheticPublishCommit
				: loser === 'different commit'
					? 'commit-newer'
					: 'commit-old'
		const userEmail = 'overlap-owner@example.com'
		const userId = ownerIdFromStored(testStableUserIdFromEmail(userEmail))
		const env = createWorkflowEnv(
			binding,
			createWorkflowRunsDatabase({
				users: [{ email: userEmail, plan: 'pro', stable_user_id: userId }],
				savedPackage: {
					id: syntheticPublishContext.packageId,
					user_id: userId,
					kody_id: syntheticPublishContext.kodyId,
					source_id: syntheticPublishContext.sourceId,
				},
				publishedCommit: 'commit-old',
			}),
		)
		const publishScope = {
			env,
			userId,
			userEmail,
			packageContext: syntheticPublishContext,
			enqueuedCommit: syntheticPublishCommit,
		}
		const manual = await createDynamicCallableWorkflow({
			...publishScope,
			lineage: sessionRequestLineage(userId),
			body: {
				workflowName: 'packagePublishExternalPush',
				idempotencyKey: 'manual-overlap',
				code: durablePublishWorkflowCode,
			},
		})
		const reconcile = await createDynamicCallableWorkflow({
			...publishScope,
			lineage: {
				actor: null,
				attribution: {
					kind: 'automation',
					source: 'event',
					sourceId: reconcileSourceId,
				},
				credential: {
					kind: 'platform-event',
					id: reconcileSourceId,
					orgId: userId,
					scopes: null,
				},
				membership: null,
			},
			body: {
				workflowName: reconciledPushPublishWorkflowName,
				code: reconciledPushPublishWorkflowCode,
				idempotencyKey: 'reconcile-overlap',
				params: {
					source_id: syntheticPublishContext.sourceId,
					package_id: syntheticPublishContext.packageId,
					commit: syntheticPublishCommit,
					base_url: 'https://app.example.com',
					pusher: null,
				},
			},
		})
		const workflow = new DynamicCallableWorkflowBase(
			{} as ExecutionContext,
			env,
		)
		const run = (id: string) =>
			workflow.run(queuedPayload(binding, id), createInlineStep())
		const movePublishedCommit = () =>
			updateEntitySource(env.APP_DB, {
				id: syntheticPublishContext.sourceId,
				userId,
				publishedCommit,
			})
		if (loser === 'manual') {
			await expect(
				getPackageRunForUser({ env, userId, id: reconcile.id }),
			).resolves.toMatchObject({ status: 'queued' })
			overlapMocks.publishReconciled.mockResolvedValueOnce({
				status: 'published',
				commit: syntheticPublishCommit,
			})
		}
		if (reconcileLoses) {
			overlapMocks.publishReconciled.mockResolvedValueOnce({
				status: 'superseded',
				commit: syntheticPublishCommit,
				message: publishedCommitMovedDuringPublishMessage,
			})
		} else {
			invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
				result: null,
				error: `Failed while checking and recording the source commit: ${publishedCommitMovedDuringPublishMessage}`,
			})
		}
		const losingId = reconcileLoses ? reconcile.id : manual.id
		const winningId = reconcileLoses ? manual.id : reconcile.id
		const findOverlapRun = (id: string) =>
			runRecordMocks.listForUser(userId).find((row) => row.id === id)
		expect(findOverlapRun(reconcile.id)).toMatchObject({
			...syntheticPublishContext,
			enqueuedCommit: syntheticPublishCommit,
		})
		const candidate = findOverlapRun(winningId)
		if (!candidate) throw new Error('Expected competing publish projection.')
		if (loser === 'lookup failed' || loser === 'different commit') {
			if (loser === 'lookup failed') {
				overlapMocks.findCompeting.mockRejectedValueOnce(
					new Error('RunLog unavailable'),
				)
			} else {
				const newerId = 'dynwf-newer'
				storedRunResults.set(
					packageRunResultKey(userId, newerId),
					JSON.stringify({
						kind: 'packagePublishExternalPush',
						result: { status: 'published', published_commit: publishedCommit },
					}),
				)
				overlapMocks.findCompeting
					.mockImplementationOnce(async () => {
						await movePublishedCommit()
						return [candidate]
					})
					.mockResolvedValueOnce([
						{
							...candidate,
							id: newerId,
							status: 'complete',
							workflowName: 'packagePublishExternalPush',
							enqueuedCommit: publishedCommit,
						},
					])
			}
			await expect(run(losingId)).rejects.toBeInstanceOf(NonRetryableError)
			expect(findOverlapRun(losingId)).toMatchObject({
				status: 'errored',
				lastError: expect.stringContaining(
					'The published commit moved while this publish was running.',
				),
				retryHint: null,
			})
			expect(findOverlapRun(losingId)?.lastError).not.toContain(
				'Retry the publish',
			)
			expect(runRecordMocks.finishRunRecord).toHaveBeenLastCalledWith(
				expect.objectContaining({
					status: 'error',
					skipErrorSubscriptions: false,
				}),
			)
			if (loser === 'different commit') {
				expect(overlapMocks.findCompeting).toHaveBeenNthCalledWith(
					2,
					expect.objectContaining({
						scope: expect.objectContaining({
							commit: publishedCommit,
							completedOnly: true,
						}),
					}),
				)
			}
			return
		}
		if (loser === 'manual') {
			overlapMocks.findCompeting.mockImplementationOnce(async () => {
				await movePublishedCommit()
				await run(reconcile.id)
				const completed = findOverlapRun(reconcile.id)
				if (!completed)
					throw new Error('Expected completed reconcile projection.')
				return [completed]
			})
		} else {
			overlapMocks.findCompeting
				.mockResolvedValueOnce([candidate])
				.mockResolvedValueOnce([])
		}
		const expected = {
			status: 'deduped',
			commit: syntheticPublishCommit,
			winning_workflow_id: winningId,
			message: `Publish of commit ${syntheticPublishCommit} is handled by workflow ${winningId}.`,
		}
		await expect(run(losingId)).resolves.toEqual(expected)
		expect(findOverlapRun(losingId)).toMatchObject({
			status: 'complete',
			lastError: null,
			retryHint: null,
		})
		expect(overlapMocks.findCompeting).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				userId,
				scope: {
					bindingName: dynamicCallableWorkflowsBindingName,
					packageId: syntheticPublishContext.packageId,
					sourceId: syntheticPublishContext.sourceId,
					commit: syntheticPublishCommit,
					runId: losingId,
				},
			}),
		)
		if (loser === 'manual') {
			await expect(
				getPackageRunForUser({ env, userId, id: reconcile.id }),
			).resolves.toMatchObject({ status: 'complete', lastError: null })
			await expect(
				getPackageRunForUser({
					env,
					userId: ownerIdFromStored('user-1'),
					id: reconcile.id,
				}),
			).resolves.toBeNull()
			expect(
				JSON.parse(
					storedRunResults.get(packageRunResultKey(userId, losingId))!,
				),
			).toMatchObject({ kind: 'packagePublishExternalPush', result: expected })
		}
	},
)

test('a durable publish run keeps a compact result and records its published commit', async () => {
	runRecordMocks.resetProjections()
	runRecordMocks.finishRunRecord.mockClear()
	const binding = createStatefulWorkflowBinding()
	const env = createWorkflowEnv(binding)
	const created = await createPublishRun(
		env,
		'user-1:publish-compact',
		durablePublishWorkflowCode,
	)
	const exports = Object.fromEntries(
		Array.from({ length: 30 }, (_, index) => [
			`./export-${index}`,
			{ description: 'x'.repeat(200), source: `./src/export-${index}.ts` },
		]),
	)
	invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
		result: {
			status: 'already_published',
			published_commit: syntheticPublishCommit,
			checks_rerun: true,
			manifest: { name: '@user/many-exports', exports },
			static_dependents: { total: 0, dependents: [] },
			phase_timings: { checks_typecheck_ms: 1200, total_ms: 41_000 },
		},
		logs: [],
	})
	const expected = {
		status: 'already_published',
		previous_commit: null,
		published_commit: syntheticPublishCommit,
		enqueued_commit: syntheticPublishCommit,
		checks_rerun: true,
		phase_timings: { checks_typecheck_ms: 1200, total_ms: 41_000 },
	}

	await expect(
		new DynamicCallableWorkflowBase({} as ExecutionContext, env).run(
			queuedPayload(binding, created.id),
			createInlineStep(),
		),
	).resolves.toEqual(expected)
	expect(invocationMocks.runModuleWithRegistry).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.anything(),
		durablePublishWorkflowCode,
		expect.objectContaining({ expected_head: syntheticPublishCommit }),
		expect.objectContaining({ platformCode: true }),
	)
	const finish = runRecordMocks.finishRunRecord.mock.calls.at(-1)?.[0]
	expect(finish).toMatchObject({ status: 'success', result: expected })
	expect(finish?.handle?.context.publishedCommit).toBe(syntheticPublishCommit)
	expect(
		new TextEncoder().encode(JSON.stringify(finish?.result)).length,
	).toBeLessThan(runRecordMaxResultSnapshotBytes)
	// The full answer is stored under the run id for packageRunResult.
	const stored = JSON.parse(
		storedRunResults.get(`package-runs/results/user-1/${created.id}.json`)!,
	)
	expect(stored.kind).toBe('packagePublishExternalPush')
	expect(stored.result.manifest.exports).toEqual(exports)
})

test('a durable publish run that did not publish fails once and still stores the full refusal', async () => {
	runRecordMocks.resetProjections()
	runRecordMocks.finishRunRecord.mockClear()
	const binding = createStatefulWorkflowBinding()
	const env = createWorkflowEnv(binding)
	const created = await createPublishRun(
		env,
		'user-1:publish-refused',
		durablePublishWorkflowCode,
	)
	const refusal = {
		status: 'checks_failed',
		failed_checks: [{ kind: 'typecheck', ok: false, message: 'TS2345' }],
		manifest: null,
	}
	// The publish reports a phase while it runs, as the capability would.
	reportedRunProgress.length = 0
	invocationMocks.runModuleWithRegistry.mockImplementationOnce(
		async (...args: Array<unknown>) => {
			const options = args[4] as {
				reportProgress?: (update: {
					progress: number
					message?: string
				}) => Promise<void>
			}
			await options.reportProgress?.({
				progress: 1,
				message: 'Running publish checks.',
			})
			return { result: refusal, logs: [] }
		},
	)
	await expect(
		new DynamicCallableWorkflowBase({} as ExecutionContext, env).run(
			queuedPayload(binding, created.id),
			createInlineStep(),
		),
	).rejects.toThrow(
		'packagePublishExternalPush returned checks_failed: typecheck: TS2345',
	)
	expect(reportedRunProgress).toEqual([
		{
			id: created.id,
			progress: { phase: 'publish', message: 'Running publish checks.' },
		},
	])
	expect(
		JSON.parse(
			storedRunResults.get(`package-runs/results/user-1/${created.id}.json`)!,
		),
	).toEqual({ kind: 'packagePublishExternalPush', result: refusal })
})

test('a custom inline workflow that reuses the publish name keeps its own result', async () => {
	runRecordMocks.resetProjections()
	const binding = createStatefulWorkflowBinding()
	const env = createWorkflowEnv(binding)
	const created = await createPublishRun(env, 'user-1:publish-name-reused')
	const custom = { ok: true, items: [1, 2, 3] }
	invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
		result: custom,
		logs: [],
	})
	await expect(
		new DynamicCallableWorkflowBase({} as ExecutionContext, env).run(
			queuedPayload(binding, created.id),
			createInlineStep(),
		),
	).resolves.toEqual(custom)
	expect(
		invocationMocks.runModuleWithRegistry.mock.calls.at(-1)?.[4],
	).not.toHaveProperty('platformCode', true)
	expect(runRecordMocks.finishRunRecord.mock.calls.at(-1)?.[0]).toMatchObject({
		status: 'success',
		result: custom,
	})
})

test('durable publish failures keep platform attribution and report current publish and job state', async () => {
	runRecordMocks.resetProjections()
	const binding = createStatefulWorkflowBinding()
	const db = createWorkflowRunsDatabase({
		users: [
			{ email: 'publisher@example.com', plan: 'pro', stable_user_id: 'user-1' },
		],
		savedPackage: {
			id: syntheticPublishContext.packageId,
			user_id: 'user-1',
			kody_id: syntheticPublishContext.kodyId,
			source_id: syntheticPublishContext.sourceId,
		},
		publishedCommit: syntheticPublishCommit,
	})
	const env = createWorkflowEnv(binding, db)
	env.JOBS = {
		listJobsForUser: async () => [
			{
				source_id: syntheticPublishContext.sourceId,
				published_commit: 'old',
			},
			{
				source_id: syntheticPublishContext.sourceId,
				published_commit: syntheticPublishCommit,
			},
			{ source_id: 'unrelated-source', published_commit: 'old' },
		],
	} as unknown as Env['JOBS']
	const created = await createPublishRun(
		env,
		'user-1:publish-platform-error',
		durablePublishWorkflowCode,
	)
	const detail =
		"Failed while finalizing the uploaded build: Cannot read properties of undefined (reading 'get')"
	invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
		result: null,
		error: detail,
		logs: [],
	})

	const message = `Publish workflow: ${detail} Package state: this commit is recorded, not serving yet. Job rebind: 1 of 2 existing jobs pinned to this commit.`
	await expect(
		new DynamicCallableWorkflowBase({} as ExecutionContext, env).run(
			queuedPayload(binding, created.id),
			createInlineStep(),
		),
	).rejects.toMatchObject({ name: 'Error', message })
	expect(runRecordMocks.finishRunRecord.mock.calls.at(-1)?.[0]).toMatchObject({
		status: 'error',
		error: { name: 'Error', message },
	})
})

async function failDurablePublishWithCapabilityError(
	key: string,
	capabilityError: Error,
) {
	runRecordMocks.resetProjections()
	const binding = createStatefulWorkflowBinding()
	const db = createWorkflowRunsDatabase({
		users: [
			{ email: 'publisher@example.com', plan: 'pro', stable_user_id: 'user-1' },
		],
		savedPackage: {
			id: syntheticPublishContext.packageId,
			user_id: 'user-1',
			kody_id: syntheticPublishContext.kodyId,
			source_id: syntheticPublishContext.sourceId,
		},
		publishedCommit: syntheticPublishCommit,
	})
	const env = createWorkflowEnv(binding, db)
	env.JOBS = {
		listJobsForUser: async () => [],
	} as unknown as Env['JOBS']
	const created = await createPublishRun(env, key, durablePublishWorkflowCode)
	// The sandbox only carries the message; the run keeps the host error.
	invocationMocks.runModuleWithRegistry.mockResolvedValueOnce({
		result: null,
		error: capabilityError.message,
		logs: [],
		capabilityError,
	})
	const failure: unknown = await new DynamicCallableWorkflowBase(
		{} as ExecutionContext,
		env,
	)
		.run(queuedPayload(binding, created.id), createInlineStep())
		.then(
			() => {
				throw new Error('Expected the publish run to fail.')
			},
			(error: unknown) => error,
		)
	return failure as Error
}

function sentryEventFor(error: Error) {
	return filterSentryEvent(
		{
			exception: { values: [{ type: error.name, value: error.message }] },
		} as Parameters<typeof filterSentryEvent>[0],
		{ originalException: error },
	)
}

const durablePublishStateSuffix =
	'Package state: this commit is recorded, not serving yet. Job rebind: no existing package jobs.'

const rpcFailure = (name: string) =>
	new Error('Failed while checking and recording the source commit: denied', {
		cause: Object.assign(new Error('denied'), { name }),
	})

test.each([
	[
		'missing-grant',
		new AuthorizationError({
			code: 'missing_permission',
			permission: 'package:write',
			orgId: null,
			resource: null,
			message:
				'Missing package:write. An org Owner can grant it org-wide on the Grants page or with accessGrant resource_type org.',
		}),
	],
	['rpc-auth', rpcFailure('AuthorizationError')],
	['rpc-grants', rpcFailure('PackageAppProfileGrantsMissingError')],
] as const)(
	'a durable publish with %s fails once as a caller error off Sentry',
	async (key, capabilityError) => {
		const failure = await failDurablePublishWithCapabilityError(
			`user-1:publish-${key}`,
			capabilityError,
		)
		expect(failure.message).toBe(
			`Publish workflow: ${capabilityError.message} ${durablePublishStateSuffix}`,
		)
		expect(failure).toBeInstanceOf(NonRetryableError)
		expect(isMcpCallerError(failure)).toBe(true)
		expect(sentryEventFor(failure)).toBeNull()
		expect(runRecordMocks.finishRunRecord.mock.calls.at(-1)?.[0]).toMatchObject(
			{ status: 'error', error: { message: failure.message } },
		)
	},
)

test('a durable publish that could not read permissions stays a reported, retryable platform error', async () => {
	const unavailable = new AuthorizationUnavailableError({
		cause: new Error('permission store read failed'),
	})
	const failure = await failDurablePublishWithCapabilityError(
		'user-1:publish-authorization-unavailable',
		unavailable,
	)

	expect(failure.message).toBe(
		`Publish workflow: ${unavailable.message} ${durablePublishStateSuffix}`,
	)
	expect(failure).not.toBeInstanceOf(NonRetryableError)
	expect(isMcpCallerError(failure)).toBe(false)
	expect(isAuthorizationUnavailableError(failure)).toBe(true)
	expect(sentryEventFor(failure)).not.toBeNull()
})

test('createDynamicCallableWorkflow reclaims a stale errored workflow projection before rejecting on concurrent_workflows', async () => {
	runRecordMocks.resetProjections()
	const staleId = 'dynwf-stale-errored-publish'
	const workflowBinding = {
		get: vi.fn(async (id: string) => {
			if (id === staleId) {
				return {
					id,
					status: async () => ({
						status: 'errored',
						error: {
							message: 'Publish failed before projecting terminal status',
						},
					}),
					terminate: vi.fn(async () => {}),
				}
			}
			throw new Error('workflow instance does not exist')
		}),
		create: vi.fn(async (input: { id?: string }) => ({
			id: input.id ?? 'dynwf-new',
			status: async () => ({ status: 'queued' }),
			terminate: vi.fn(async () => {}),
		})),
	} as unknown as Workflow
	const env = createWorkflowEnv(
		{ workflow: workflowBinding },
		createWorkflowRunsDatabase({
			users: [{ email: 'free-stale@example.com', plan: 'free' }],
		}),
	)
	await runRecordMocks.upsertWorkflowProjection({
		env,
		userId: 'user-1',
		projection: {
			id: staleId,
			bindingName: dynamicCallableWorkflowsBindingName,
			sourceType: 'inline',
			workflowName: 'packagePublishExternalPush',
			idempotencyKey: 'stale-publish-key',
			runAt: '2026-05-08T19:00:00.000Z',
			status: 'running',
			createdAt: '2026-05-08T19:00:00.000Z',
			updatedAt: '2026-05-08T19:00:00.000Z',
		},
	})
	await seedActiveWorkflowProjections({
		userId: 'user-1',
		count: planLimits.free.maxConcurrentWorkflows - 1,
	})

	const created = await createInline(env, {
		userEmail: 'free-stale@example.com',
		workflowName: 'packagePublishExternalPush',
		idempotencyKey: 'retry-after-stale-errored',
	})

	expect(created.status).toBe('queued')
	expect(findRun(staleId)?.status).toBe('errored')
	expect(findRun(created.id)?.status).toBe('queued')
})

test('createDynamicCallableWorkflow reclaims an old missing workflow instance slot on concurrent_workflows limit', async () => {
	runRecordMocks.resetProjections()
	const orphanId = 'dynwf-orphan-missing-publish'
	const workflowBinding = {
		get: vi.fn(async () => {
			throw new Error('workflow instance does not exist')
		}),
		create: vi.fn(async (input: { id?: string }) => ({
			id: input.id ?? 'dynwf-new',
			status: async () => ({ status: 'queued' }),
			terminate: vi.fn(async () => {}),
		})),
	} as unknown as Workflow
	const env = createWorkflowEnv(
		{ workflow: workflowBinding },
		createWorkflowRunsDatabase({
			users: [{ email: 'free-orphan@example.com', plan: 'free' }],
		}),
	)
	const oldTimestamp = new Date(Date.now() - 10 * 60_000).toISOString()
	await runRecordMocks.upsertWorkflowProjection({
		env,
		userId: 'user-1',
		projection: {
			id: orphanId,
			bindingName: dynamicCallableWorkflowsBindingName,
			sourceType: 'inline',
			workflowName: 'packagePublishExternalPush',
			idempotencyKey: 'orphan-publish-key',
			runAt: oldTimestamp,
			status: 'running',
			createdAt: oldTimestamp,
			updatedAt: oldTimestamp,
		},
	})
	await seedActiveWorkflowProjections({
		userId: 'user-1',
		count: planLimits.free.maxConcurrentWorkflows - 1,
	})

	const created = await createInline(env, {
		userEmail: 'free-orphan@example.com',
		workflowName: 'packagePublishExternalPush',
		idempotencyKey: 'retry-after-orphan-reclaim',
	})

	expect(created.status).toBe('queued')
	expect(findRun(orphanId)?.status).toBe('terminated')
	expect(findRun(created.id)?.status).toBe('queued')
})
