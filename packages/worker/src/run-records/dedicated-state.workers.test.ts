import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { RunLog, runLogSchemaVersion } from './run-log-do.ts'
import { buildCheckReporter } from './build-progress.ts'
import { ensurePublishBuildsTestSchema } from '#worker/test-support/publish-builds-test-schema.ts'
import type { BuildOutputBatch } from './build-output.ts'
import { seedRunLogMeta } from './run-log-meta-test-seed.ts'
import {
	beginRunRecord,
	runLogRpc,
	claimPackageInvocationRecord,
	clearRunRecords,
	countActiveWorkflowProjections,
	exportRunRecords,
	findWorkflowProjectionByBindingIdempotencyKey,
	findWorkflowProjectionByIdempotencyKey,
	findCompetingPackagePublishes,
	finishPackageInvocationRecord,
	finishRunRecord,
	getAdminInsightsSnapshot,
	deleteJobRunObservability,
	getJobRunObservability,
	getJobRunObservabilityBatch,
	getSqlBillingStats,
	inspectRunLogSqlBilling,
	getWorkflowProjection,
	listActivationMilestones,
	listPackageRunSuccesses,
	listRunRecords,
	listWorkflowProjections,
	reserveMcpTaskWorkflowSlot,
	releaseMcpTaskWorkflowSlot,
	reserveWorkflowProjectionSlot,
	deleteWorkflowProjectionIfCreating,
	upsertJobRunObservability,
	upsertWorkflowProjection,
	workflowProjectionCreatingTtlMs,
} from './service.ts'
import {
	runRecordRetentionEveryNFinishes,
	type RunRecordContext,
} from './types.ts'
import type { WorkflowProjectionUpsertInput } from './workflow-projection.ts'

const dynamicBinding = 'DYNAMIC_CALLABLE_WORKFLOWS'
const dayMs = 24 * 60 * 60 * 1000
const jobRunObservabilityColumns = [
	'job_id',
	'last_run_at',
	'last_run_status',
	'last_run_error',
	'last_duration_ms',
	'run_count',
	'success_count',
	'error_count',
	'updated_at',
]
const legacyRunsColumnsDdl = `
	id TEXT PRIMARY KEY NOT NULL, surface TEXT NOT NULL, status TEXT NOT NULL,
	name TEXT, package_id TEXT, package_kody_id TEXT, source_id TEXT,
	published_commit TEXT, storage_id TEXT, job_id TEXT, workflow_id TEXT,
	invocation_id TEXT, session_id TEXT, idempotency_key TEXT,
	parent_run_id TEXT, started_at TEXT NOT NULL, finished_at TEXT,
	duration_ms INTEGER, error_name TEXT, error_message TEXT,
	metadata_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL`
const v13WorkflowColumns = `
	id TEXT PRIMARY KEY NOT NULL,
	binding_name TEXT NOT NULL,
	source_type TEXT NOT NULL CHECK (source_type IN ('package', 'inline')),
	package_id TEXT, kody_id TEXT, source_id TEXT,
	workflow_name TEXT NOT NULL, export_name TEXT,
	idempotency_key TEXT NOT NULL, run_at TEXT NOT NULL,
	plan_date TEXT, status TEXT, created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL, completed_at TEXT, last_error TEXT`
const v18WorkflowColumns =
	v13WorkflowColumns + ', enqueued_commit TEXT, source_revision TEXT'

function uniqueUserId(label: string): OwnerId {
	return ownerIdFromStored(`runlog-dedicated-${label}-${crypto.randomUUID()}`)
}

function runLogStub(userId: string) {
	const namespace = env.RUN_LOG as DurableObjectNamespace<RunLog>
	return namespace.get(namespace.idFromName(userId))
}

function workflow(
	id: string,
	overrides: Partial<WorkflowProjectionUpsertInput> = {},
): WorkflowProjectionUpsertInput {
	return {
		id,
		bindingName: dynamicBinding,
		sourceType: 'inline',
		workflowName: 'adhoc',
		idempotencyKey: `idem-${id}`,
		runAt: '2026-07-31T00:00:00.000Z',
		...overrides,
	}
}

function upsertWorkflow(
	userId: string,
	id: string,
	overrides?: Partial<WorkflowProjectionUpsertInput>,
) {
	return upsertWorkflowProjection({
		env,
		userId: ownerIdFromStored(userId),
		projection: workflow(id, overrides),
	})
}

function finishBegunRun(
	userId: string,
	context: RunRecordContext,
	status: 'success' | 'error' = 'success',
) {
	return finishRunRecord({
		env,
		handle: beginRunRecord({ env, userId: ownerIdFromStored(userId), context }),
		status,
	})
}

/** Claims a keyed package invocation and returns a replayable finisher. */
async function claimInvocation(
	userId: string,
	packageId: string,
	idempotencyKey: string,
) {
	const claimed = await claimPackageInvocationRecord({
		env,
		userId: ownerIdFromStored(userId),
		context: { surface: 'export', packageId, name: 'handler', idempotencyKey },
		invocation: {
			id: crypto.randomUUID(),
			tokenId: `token-${packageId}`,
			packageId,
			packageKodyId: `kody-${packageId}`,
			exportName: 'handler',
			idempotencyKey,
			requestHash: `hash-${idempotencyKey}`,
			source: null,
			topic: null,
		},
		staleBefore: new Date(0).toISOString(),
	})
	if (claimed.outcome !== 'claimed') throw new Error('expected claim')
	return () =>
		finishPackageInvocationRecord({
			env,
			userId: ownerIdFromStored(userId),
			handle: claimed.handle,
			invocationId: claimed.invocationId,
			claimUpdatedAt: claimed.claimUpdatedAt,
			ledgerStatus: 'completed',
			responseJson: JSON.stringify({ ok: true }),
			status: 'success',
		})
}

async function armRetentionOnNextFinish(userId: string, runCount?: number) {
	await runInDurableObject(runLogStub(userId), async (instance: RunLog) => {
		expect(instance).toBeInstanceOf(RunLog)
		seedRunLogMeta(instance, {
			finishesSinceRetention: runRecordRetentionEveryNFinishes - 1,
			runCount,
		})
	})
}

function insertAgedRun(
	state: DurableObjectState,
	input: { id: string; startedAt: string },
) {
	state.storage.sql.exec(
		`INSERT INTO runs (
			id, surface, status, name, package_id, package_kody_id, source_id,
			published_commit, storage_id, job_id, workflow_id, invocation_id,
			session_id, idempotency_key, parent_run_id, started_at, finished_at,
			duration_ms, error_name, error_message, metadata_json, created_at,
			updated_at
		) VALUES (?, 'job', 'success', NULL, NULL, NULL, NULL, NULL, NULL, NULL,
			NULL, NULL, NULL, NULL, NULL, ?, ?, 1, NULL, NULL, '{}', ?, ?)`,
		input.id,
		input.startedAt,
		input.startedAt,
		input.startedAt,
		input.startedAt,
	)
}

function columnNames(state: DurableObjectState, table: string) {
	return state.storage.sql
		.exec<{ name: string }>(`PRAGMA table_info(${table})`)
		.toArray()
		.map((row) => String(row.name))
}

function schemaVersion(state: DurableObjectState) {
	return Number(
		state.storage.sql
			.exec<{ value: number }>(
				`SELECT value FROM run_log_meta WHERE key = 'schema_version' LIMIT 1`,
			)
			.toArray()[0]?.value,
	)
}

/** Replace the DO's storage with a legacy schema, run `seed`, then upgrade. */
async function upgradeFromLegacySchema(
	userId: string,
	version: number,
	seed: (state: DurableObjectState) => void,
	verify: (state: DurableObjectState) => void,
) {
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			expect(instance).toBeInstanceOf(RunLog)
			await state.storage.deleteAll()
			state.storage.sql.exec(
				`CREATE TABLE run_log_meta (key TEXT PRIMARY KEY NOT NULL, value INTEGER NOT NULL)`,
			)
			state.storage.sql.exec(
				`INSERT INTO run_log_meta (key, value) VALUES ('schema_version', ?)`,
				version,
			)
			seed(state)
			const proto = Object.getPrototypeOf(instance) as {
				initializeSchema: () => void
			}
			proto.initializeSchema.call(instance)
			expect(schemaVersion(state)).toBe(runLogSchemaVersion)
			expect(runLogSchemaVersion).toBeGreaterThan(version)
			expect(columnNames(state, 'runs')).toContain('stale_after')
			verify(state)
		},
	)
}

test('same-key projection lookups return the latest run for the key', async () => {
	const userId = uniqueUserId('wf-latest-key')
	const now = Date.now()
	await upsertWorkflow(userId, 'wf-errored', {
		idempotencyKey: 'publish-same-commit',
		status: 'errored',
		createdAt: new Date(now - 120_000).toISOString(),
		completedAt: new Date(now - 60_000).toISOString(),
		lastError: 'Durable Object reset because its code was updated.',
	})
	await upsertWorkflow(userId, 'wf-rerun', {
		idempotencyKey: 'publish-same-commit',
		status: 'running',
		createdAt: new Date(now).toISOString(),
	})
	expect(
		await findWorkflowProjectionByIdempotencyKey({
			env,
			userId,
			idempotencyKey: 'publish-same-commit',
		}),
	).toMatchObject({ id: 'wf-rerun', status: 'running' })
	expect(
		await findWorkflowProjectionByBindingIdempotencyKey({
			env,
			userId,
			bindingName: dynamicBinding,
			idempotencyKey: 'publish-same-commit',
		}),
	).toMatchObject({ id: 'wf-rerun' })
	expect(
		await getWorkflowProjection({ env, userId, id: 'wf-errored' }),
	).toMatchObject({
		idempotencyKey: 'publish-same-commit',
		status: 'errored',
	})
})

test('workflow projections track binding name, idempotency, and active counts', async () => {
	const userId = uniqueUserId('workflows')
	const now = Date.now()
	const nightly = {
		sourceType: 'package',
		packageId: 'pkg-1',
		workflowName: 'nightly',
		exportName: 'run',
	} as const
	await upsertWorkflow(userId, 'wf-active-1', {
		...nightly,
		kodyId: 'kody-1',
		sourceId: 'src-1',
		idempotencyKey: 'idem-nightly',
		status: 'running',
	})
	await upsertWorkflow(userId, 'wf-creating', {
		idempotencyKey: 'idem-creating',
		runAt: '2026-07-31T01:00:00.000Z',
		status: 'creating',
	})
	await upsertWorkflow(userId, 'wf-done', {
		...nightly,
		runAt: new Date(now - 60_000).toISOString(),
		status: 'complete',
		completedAt: new Date(now).toISOString(),
	})

	expect(
		await getWorkflowProjection({ env, userId, id: 'wf-active-1' }),
	).toMatchObject({
		id: 'wf-active-1',
		bindingName: dynamicBinding,
		workflowName: 'nightly',
		status: 'running',
		packageId: 'pkg-1',
	})

	const findByKey = (idempotencyKey: string, bindingName?: string) =>
		findWorkflowProjectionByIdempotencyKey({
			env,
			userId,
			idempotencyKey,
			bindingName,
		})
	const findByBindingKey = (bindingName: string) =>
		findWorkflowProjectionByBindingIdempotencyKey({
			env,
			userId,
			bindingName,
			idempotencyKey: 'idem-creating',
		})
	expect(await findByKey('idem-nightly')).toMatchObject({ id: 'wf-active-1' })
	expect(await findByKey('idem-creating')).toBeNull()
	expect(await findByKey('idem-creating', dynamicBinding)).toBeNull()
	expect(await findByBindingKey(dynamicBinding)).toMatchObject({
		id: 'wf-creating',
		status: 'creating',
		idempotencyKey: 'idem-creating',
	})
	expect(await findByBindingKey('OTHER_WORKFLOWS')).toBeNull()

	expect(await countActiveWorkflowProjections({ env, userId })).toBe(1)

	await upsertWorkflow(userId, 'wf-active-1', {
		...nightly,
		idempotencyKey: 'idem-nightly',
		status: 'queued',
	})
	await upsertWorkflow(userId, 'wf-active-2', {
		bindingName: 'OTHER_WORKFLOWS',
		workflowName: 'other',
		runAt: '2026-07-31T02:00:00.000Z',
		status: 'waiting',
	})
	expect(await countActiveWorkflowProjections({ env, userId })).toBe(2)

	const listed = await listWorkflowProjections({ env, userId, limit: 10 })
	expect(listed.projections.map((row) => row.id).sort()).toEqual([
		'wf-active-1',
		'wf-active-2',
		'wf-creating',
		'wf-done',
	])
	expect(
		listed.projections.find((row) => row.id === 'wf-active-2')?.bindingName,
	).toBe('OTHER_WORKFLOWS')
})

test('listWorkflowProjections filters by id, packageId, and since', async () => {
	const userId = uniqueUserId('wf-list-filters')
	// Relative to now: terminal rows past the 90-day retention window can be
	// pruned by the retention alarm mid-test.
	const day = 24 * 60 * 60 * 1000
	const at = (daysAgo: number) =>
		new Date(Date.now() - daysAgo * day).toISOString()
	const since = at(10)
	await upsertWorkflow(userId, 'wf-old', {
		sourceType: 'package',
		packageId: 'pkg-a',
		workflowName: 'old',
		createdAt: at(40),
		updatedAt: at(40),
		status: 'complete',
		completedAt: at(39),
	})
	await upsertWorkflow(userId, 'wf-new-a', {
		sourceType: 'package',
		packageId: 'pkg-a',
		workflowName: 'new-a',
		createdAt: at(5),
		updatedAt: at(5),
		status: 'running',
	})
	await upsertWorkflow(userId, 'wf-new-b', {
		sourceType: 'package',
		packageId: 'pkg-b',
		workflowName: 'new-b',
		createdAt: at(4),
		updatedAt: at(4),
		status: 'queued',
	})

	const byId = await listWorkflowProjections({
		env,
		userId,
		id: 'wf-new-a',
		limit: 10,
	})
	expect(byId.projections.map((row) => row.id)).toEqual(['wf-new-a'])

	const byPackage = await listWorkflowProjections({
		env,
		userId,
		packageId: 'pkg-a',
		limit: 10,
	})
	expect(byPackage.projections.map((row) => row.id).sort()).toEqual([
		'wf-new-a',
		'wf-old',
	])

	const bySince = await listWorkflowProjections({
		env,
		userId,
		since,
		limit: 10,
	})
	expect(bySince.projections.map((row) => row.id).sort()).toEqual([
		'wf-new-a',
		'wf-new-b',
	])

	const combined = await listWorkflowProjections({
		env,
		userId,
		packageId: 'pkg-a',
		since,
		status: 'running',
		limit: 10,
	})
	expect(combined.projections.map((row) => row.id)).toEqual(['wf-new-a'])

	const byStatuses = await listWorkflowProjections({
		env,
		userId,
		statuses: ['queued', 'running'],
		limit: 10,
	})
	expect(byStatuses.projections.map((row) => row.id).sort()).toEqual([
		'wf-new-a',
		'wf-new-b',
	])
})

test('reconcile skips an active publish reservation only for the same package source and commit', async () => {
	const userId = uniqueUserId('publish-reserve')
	const scope = {
		packageId: 'pkg-1',
		sourceId: 'source-1',
		commit: 'commit-1',
		bindingName: dynamicBinding,
	}
	const reserve = (id: string, commit: string, reconcile: boolean) =>
		reserveWorkflowProjectionSlot({
			env,
			userId,
			skipActivePackagePublish: reconcile,
			projection: workflow(id, {
				workflowName: reconcile
					? 'packagePublishReconciledPush'
					: 'packagePublishExternalPush',
				idempotencyKey: reconcile
					? `${userId}:packagePublishReconciledPush:v1:${scope.sourceId}:${commit}`
					: `${userId}:packagePublishExternalPush:v3:${JSON.stringify({ packageId: scope.packageId, newCommit: commit })}`,
				packageId: scope.packageId,
				sourceId: scope.sourceId,
				enqueuedCommit: commit,
			}),
		})
	expect(await reserve('manual', scope.commit, false)).toMatchObject({
		reserved: true,
	})
	expect(await reserve('reconcile', scope.commit, true)).toMatchObject({
		reserved: false,
		skippedActivePublish: true,
		projection: { id: 'manual', status: 'creating' },
	})
	expect(
		await getWorkflowProjection({
			env,
			userId,
			id: 'reconcile',
		}),
	).toBeNull()
	expect(await reserve('reconcile-new', 'commit-2', true)).toMatchObject({
		reserved: true,
	})
	expect(await reserve('reconcile-new-again', 'commit-2', true)).toMatchObject({
		reserved: false,
		skippedActivePublish: true,
		projection: { id: 'reconcile-new' },
	})
	await upsertWorkflow(userId, 'manual', { status: 'running' })
	expect(
		await findCompetingPackagePublishes({
			env,
			userId,
			scope: { ...scope, runId: 'reconcile' },
		}),
	).toMatchObject([{ id: 'manual', status: 'running' }])

	const publishedCommit = 'commit-2'
	const now = Date.now()
	for (const [id, status, commit, ageMs] of [
		['current', 'running', scope.commit, 60_000],
		['older-publish', 'complete', publishedCommit, 120_000],
		['later-publish', 'complete', publishedCommit, 0],
	] as const) {
		const at = new Date(now - ageMs).toISOString()
		await upsertWorkflow(userId, id, {
			packageId: scope.packageId,
			sourceId: scope.sourceId,
			enqueuedCommit: commit,
			workflowName: 'packagePublishReconciledPush',
			idempotencyKey: `${userId}:packagePublishReconciledPush:v1:${scope.sourceId}:${commit}`,
			status,
			createdAt: at,
			completedAt: status === 'complete' ? at : null,
		})
	}
	expect(
		await findCompetingPackagePublishes({
			env,
			userId,
			scope: {
				...scope,
				runId: 'current',
				commit: publishedCommit,
				completedOnly: true,
			},
		}),
	).toMatchObject([{ id: 'later-publish' }])
})

test('reconcile ignores expired creating publishes left after bounded pruning', async () => {
	const userId = uniqueUserId('publish-expired')
	const staleAt = new Date(
		Date.now() - workflowProjectionCreatingTtlMs - 60_000,
	)
	const packageId = 'pkg-1'
	const sourceId = 'source-1'
	const commit = 'commit-1'
	await runInDurableObject(runLogStub(userId), async (instance: RunLog) => {
		const older = new Date(staleAt.getTime() - 60_000).toISOString()
		for (let index = 0; index < 100; index++) {
			await instance.upsertWorkflowProjection(
				workflow(`expired-${index}`, {
					status: 'creating',
					updatedAt: older,
				}),
			)
		}
		await instance.upsertWorkflowProjection(
			workflow('expired-publish', {
				packageId,
				sourceId,
				enqueuedCommit: commit,
				status: 'creating',
				updatedAt: staleAt.toISOString(),
				workflowName: 'packagePublishExternalPush',
				idempotencyKey: `${userId}:packagePublishExternalPush:v3:${JSON.stringify({ packageId, newCommit: commit })}`,
			}),
		)
		expect(
			await instance.reserveWorkflowProjectionSlot(
				workflow('reconcile', {
					packageId,
					sourceId,
					enqueuedCommit: commit,
					workflowName: 'packagePublishReconciledPush',
					idempotencyKey: `${userId}:packagePublishReconciledPush:v1:${sourceId}:${commit}`,
				}),
				true,
			),
		).toMatchObject({ reserved: true, countBeforeReservation: 0 })
		expect(
			await instance.getWorkflowProjection({ id: 'expired-publish' }),
		).toMatchObject({ status: 'creating' })
	})
})

test('reserveWorkflowProjectionSlot serializes concurrent creating, prunes stale, and never overwrites terminal', async () => {
	const userId = uniqueUserId('wf-reserve')
	const reserve = (
		reserveUserId: string,
		id: string,
		overrides?: Partial<WorkflowProjectionUpsertInput>,
	) =>
		reserveWorkflowProjectionSlot({
			env,
			userId: ownerIdFromStored(reserveUserId),
			projection: workflow(id, { status: 'creating', ...overrides }),
		})
	const results = await Promise.all(
		Array.from({ length: 5 }, (_, index) =>
			reserve(userId, `wf-reserve-${index}`),
		),
	)
	expect(
		results
			.map((result) => result.countBeforeReservation)
			.sort((left, right) => left - right),
	).toEqual([0, 1, 2, 3, 4])
	expect(results.every((result) => result.reserved && result.inserted)).toBe(
		true,
	)

	const oneSlotLimit = 1
	await Promise.all(
		results.map(async (result) => {
			if (result.countBeforeReservation + 1 > oneSlotLimit) {
				await deleteWorkflowProjectionIfCreating({
					env,
					userId,
					id: result.projection.id,
				})
			}
		}),
	)
	const remaining = await listWorkflowProjections({
		env,
		userId,
		status: 'creating',
		limit: 10,
	})
	expect(remaining.projections.map((row) => row.id)).toEqual([
		results.find((result) => result.countBeforeReservation === 0)?.projection
			.id,
	])

	const ttlUserId = uniqueUserId('wf-reserve-ttl')
	const staleAt = new Date(
		Date.now() - workflowProjectionCreatingTtlMs - 60_000,
	).toISOString()
	const terminalAt = new Date().toISOString()
	await upsertWorkflow(ttlUserId, 'wf-stale-creating', {
		workflowName: 'stale',
		runAt: staleAt,
		status: 'creating',
		createdAt: staleAt,
		updatedAt: staleAt,
	})
	await upsertWorkflow(ttlUserId, 'wf-terminal', {
		workflowName: 'done',
		status: 'complete',
		createdAt: terminalAt,
		updatedAt: terminalAt,
		completedAt: terminalAt,
	})

	const fresh = { workflowName: 'fresh', runAt: '2026-07-31T01:00:00.000Z' }
	const recovered = await reserve(ttlUserId, 'wf-fresh', fresh)
	// Stale creating pruned before count, so the fresh reserve sees an empty slot.
	expect(recovered).toMatchObject({
		countBeforeReservation: 0,
		reserved: true,
		inserted: true,
	})
	expect(
		await getWorkflowProjection({
			env,
			userId: ttlUserId,
			id: 'wf-stale-creating',
		}),
	).toBeNull()

	expect(
		await reserve(ttlUserId, 'wf-terminal', {
			workflowName: 'should-not-clobber',
			runAt: '2026-07-31T02:00:00.000Z',
		}),
	).toMatchObject({
		reserved: false,
		inserted: false,
		projection: expect.objectContaining({
			id: 'wf-terminal',
			status: 'complete',
			workflowName: 'done',
		}),
	})

	expect(await reserve(ttlUserId, 'wf-fresh', fresh)).toMatchObject({
		countBeforeReservation: 0,
		reserved: true,
		inserted: false,
	})
})

test('MCP tasks and package workflows share reservation capacity', async () => {
	const userId = uniqueUserId('mcp-task-reserve')
	const reserveWorkflow = (id: string) =>
		reserveWorkflowProjectionSlot({
			env,
			userId,
			projection: workflow(id, { status: 'creating' }),
		})
	const reserveTask = (id: string) =>
		reserveMcpTaskWorkflowSlot({
			env,
			userId,
			id,
			expiresAt: Date.now() + dayMs,
		})

	expect(await reserveTask('task')).toEqual({
		countBeforeReservation: 0,
		inserted: true,
	})
	expect((await reserveWorkflow('workflow')).countBeforeReservation).toBe(1)
	await releaseMcpTaskWorkflowSlot({ env, userId, id: 'task' })
	expect((await reserveTask('next-task')).countBeforeReservation).toBe(1)
})

test('workflow projection upsert keeps terminal status sticky against newer active/creating', async () => {
	const userId = uniqueUserId('wf-terminal-sticky')
	const now = Date.now()
	const terminalAt = new Date(now - 1_000).toISOString()
	const newerAt = new Date(now).toISOString()
	const write = (
		id: string,
		status: string,
		updatedAt: string,
		completedAt: string | null,
	) =>
		upsertWorkflow(userId, id, {
			idempotencyKey: `${id}-key`,
			runAt: updatedAt,
			status,
			createdAt: terminalAt,
			updatedAt,
			completedAt,
		})

	for (const terminalStatus of ['cancelled', 'complete'] as const) {
		const id = `wf-${terminalStatus}`
		await write(id, terminalStatus, terminalAt, terminalAt)
		for (const regressStatus of ['queued', 'running', 'creating'] as const) {
			await write(id, regressStatus, newerAt, null)
			expect(await getWorkflowProjection({ env, userId, id })).toMatchObject({
				status: terminalStatus,
				updatedAt: terminalAt,
				completedAt: terminalAt,
			})
		}
	}

	// A workflow's own finish can still supersede the cancellation.
	await write('wf-cancelled', 'complete', newerAt, newerAt)
	expect(
		await getWorkflowProjection({ env, userId, id: 'wf-cancelled' }),
	).toMatchObject({
		status: 'complete',
		updatedAt: newerAt,
		completedAt: newerAt,
	})
})

test('a cancellation upsert cannot replace an existing workflow outcome even on a timestamp tie', async () => {
	const userId = uniqueUserId('wf-cancel-after-finish')
	const now = Date.now()
	const completedAt = new Date(now).toISOString()
	for (const status of ['complete', 'errored', 'terminated']) {
		const id = `wf-${status}`
		const lastError = status === 'complete' ? null : 'Workflow stopped.'
		await upsertWorkflow(userId, id, {
			status,
			completedAt,
			updatedAt: completedAt,
			lastError,
		})
		for (const cancellationAt of [
			completedAt,
			new Date(now + 1).toISOString(),
		]) {
			await upsertWorkflow(userId, id, {
				status: 'cancelled',
				completedAt: cancellationAt,
				updatedAt: cancellationAt,
				lastError: 'Cancellation requested.',
			})
			expect(await getWorkflowProjection({ env, userId, id })).toMatchObject({
				status,
				completedAt,
				updatedAt: completedAt,
				lastError,
			})
		}
	}
})

test('a dead run keeps its first recorded failure against a later terminal write', async () => {
	const userId = uniqueUserId('wf-first-failure')
	const id = 'wf-first-failure'
	const now = Date.now()
	const terminalAt = new Date(now - 1_000).toISOString()
	const newerAt = new Date(now).toISOString()
	await upsertWorkflow(userId, id, {
		status: 'errored',
		updatedAt: terminalAt,
		completedAt: terminalAt,
		lastError: 'Publish refused: checks failed.',
		retryHint: null,
	})
	await upsertWorkflow(userId, id, {
		status: 'errored',
		updatedAt: newerAt,
		completedAt: newerAt,
		lastError: "Kody's workflow engine stopped the run: Publish refused.",
		retryHint: 'Safe to retry: start the workflow run again.',
	})
	expect(await getWorkflowProjection({ env, userId, id })).toMatchObject({
		status: 'errored',
		lastError: 'Publish refused: checks failed.',
		retryHint: null,
	})
})

test('job run observability upserts terminal outcomes and supports batch reads', async () => {
	const userId = uniqueUserId('jobs')
	const upsert = (outcome: {
		jobId: string
		status: 'success' | 'error'
		ranAt: string
		durationMs: number
		error?: string
	}) => upsertJobRunObservability({ env, userId, outcome })
	expect(
		await upsert({
			jobId: 'job-a',
			status: 'success',
			ranAt: '2026-07-31T10:00:00.000Z',
			durationMs: 120,
		}),
	).toMatchObject({
		jobId: 'job-a',
		lastRunAt: '2026-07-31T10:00:00.000Z',
		lastRunStatus: 'success',
		lastRunError: null,
		lastDurationMs: 120,
		runCount: 1,
		successCount: 1,
		errorCount: 0,
	})
	expect(
		await upsert({
			jobId: 'job-a',
			status: 'error',
			ranAt: '2026-07-31T11:00:00.000Z',
			error: 'boom',
			durationMs: 40,
		}),
	).toMatchObject({
		jobId: 'job-a',
		lastRunAt: '2026-07-31T11:00:00.000Z',
		lastRunStatus: 'error',
		lastRunError: 'boom',
		lastDurationMs: 40,
		runCount: 2,
		successCount: 1,
		errorCount: 1,
	})
	await upsert({
		jobId: 'job-b',
		status: 'success',
		ranAt: '2026-07-31T12:00:00.000Z',
		durationMs: 10,
	})

	expect(
		await getJobRunObservability({ env, userId, jobId: 'job-a' }),
	).toMatchObject({ runCount: 2, errorCount: 1 })
	const batch = await getJobRunObservabilityBatch({
		env,
		userId,
		jobIds: ['job-b', 'job-a', 'missing'],
	})
	expect(batch.map((row) => row.jobId)).toEqual(['job-a', 'job-b'])

	const obsA = await getJobRunObservability({ env, userId, jobId: 'job-a' })
	expect(
		await deleteJobRunObservability({
			env,
			userId,
			jobId: 'job-a',
			expectedUpdatedAt: obsA?.updatedAt,
			expectedRunCount: (obsA?.runCount ?? 0) + 1,
		}),
	).toEqual({ deleted: false })
	expect(
		await deleteJobRunObservability({
			env,
			userId,
			jobId: 'job-a',
			expectedUpdatedAt: obsA?.updatedAt,
			expectedRunCount: obsA?.runCount,
		}),
	).toEqual({ deleted: true })
	expect(
		await deleteJobRunObservability({ env, userId, jobId: 'job-a' }),
	).toEqual({ deleted: false })
	expect(
		await getJobRunObservability({ env, userId, jobId: 'job-a' }),
	).toBeNull()
	expect(
		await getJobRunObservability({ env, userId, jobId: 'job-b' }),
	).toMatchObject({ runCount: 1, successCount: 1 })
})

test('finishRun updates job observability for success/error and ignores replay', async () => {
	const userId = uniqueUserId('jobs-finish')
	const context: RunRecordContext = {
		surface: 'job',
		name: 'daily',
		jobId: 'job-finish',
		packageId: 'pkg-job',
	}
	const observed = () =>
		getJobRunObservability({ env, userId, jobId: 'job-finish' })

	const successHandle = beginRunRecord({ env, userId, context })
	expect(successHandle).not.toBeNull()
	await finishRunRecord({
		env,
		handle: successHandle,
		status: 'success',
		logs: ['ok'],
	})
	const afterSuccess = await observed()
	expect(afterSuccess).toMatchObject({
		jobId: 'job-finish',
		lastRunStatus: 'success',
		lastRunError: null,
		runCount: 1,
		successCount: 1,
		errorCount: 0,
	})
	expect(afterSuccess?.lastDurationMs).toBeGreaterThanOrEqual(0)
	expect(afterSuccess?.lastRunAt).toEqual(expect.any(String))

	// Replayed terminal finish of the same run must not double-count.
	await finishRunRecord({
		env,
		handle: successHandle,
		status: 'success',
		logs: ['replay'],
	})
	expect(await observed()).toMatchObject({
		runCount: 1,
		successCount: 1,
		errorCount: 0,
		lastRunStatus: 'success',
	})

	const errorHandle = beginRunRecord({ env, userId, context })
	const errorAt = new Date(Date.now() + 1).toISOString()
	const finishError = (message: string) =>
		finishRunRecord({
			env,
			handle: errorHandle,
			status: 'error',
			finishedAt: errorAt,
			error: new Error(message),
		})
	await finishError('job blew up')
	expect(await observed()).toMatchObject({
		jobId: 'job-finish',
		lastRunStatus: 'error',
		lastRunError: 'job blew up',
		runCount: 2,
		successCount: 1,
		errorCount: 1,
	})

	await finishError('job blew up again')
	expect(await observed()).toMatchObject({
		runCount: 2,
		successCount: 1,
		errorCount: 1,
		// Replay keeps the first terminal error message.
		lastRunError: 'job blew up',
	})

	// Without jobId, finish must not invent observability rows.
	await finishBegunRun(userId, {
		surface: 'job',
		name: 'no-job-id',
		packageId: 'pkg-job',
	})
	expect(
		await getJobRunObservabilityBatch({
			env,
			userId,
			jobIds: ['job-finish'],
		}),
	).toHaveLength(1)
})

test('activation counts same-package successes, excludes HTTP surfaces, and is idempotent on replay', async () => {
	const userId = uniqueUserId('activation')

	async function finishSuccess(
		packageId: string,
		surface: RunRecordContext['surface'],
	) {
		const handle = beginRunRecord({
			env,
			userId,
			context: { surface, name: `${surface}-${packageId}`, packageId },
		})
		expect(handle).not.toBeNull()
		await finishRunRecord({ env, handle, status: 'success', logs: ['ok'] })
		return handle!
	}
	const expectSuccesses = async (
		counts: Array<[packageId: string, successCount: number]>,
		forUserId = userId,
	) =>
		expect(await listPackageRunSuccesses({ env, userId: forUserId })).toEqual(
			counts.map(([packageId, successCount]) =>
				expect.objectContaining({ packageId, successCount }),
			),
		)
	const expectMilestones = async (milestones: Array<string>) =>
		expect(await listActivationMilestones({ env, userId })).toEqual(
			milestones.map((milestone) =>
				expect.objectContaining({ milestone, packageId: 'pkg-a' }),
			),
		)

	const first = await finishSuccess('pkg-a', 'job')
	await expectSuccesses([['pkg-a', 1]])
	await expectMilestones(['package_run_succeeded'])

	// Replay/replacement of the same terminal success must not re-count.
	await finishRunRecord({
		env,
		handle: first,
		status: 'success',
		logs: ['replay'],
	})
	await expectSuccesses([['pkg-a', 1]])

	await finishSuccess('pkg-b', 'subscription')
	await expectSuccesses([
		['pkg-a', 1],
		['pkg-b', 1],
	])
	await expectMilestones(['package_run_succeeded'])

	await finishSuccess('pkg-a', 'webhook')
	await finishSuccess('pkg-a', 'app_fetch')
	await expectSuccesses([
		['pkg-a', 1],
		['pkg-b', 1],
	])

	await finishSuccess('pkg-a', 'workflow')
	await expectSuccesses([
		['pkg-a', 2],
		['pkg-b', 1],
	])
	await expectMilestones(['package_activated', 'package_run_succeeded'])

	// Global package_activated latch: further successes must not change counters.
	await finishSuccess('pkg-a', 'job')
	await finishSuccess('pkg-b', 'job')
	await finishSuccess('pkg-c', 'workflow')
	await expectSuccesses([
		['pkg-a', 2],
		['pkg-b', 1],
	])
	await expectMilestones(['package_activated', 'package_run_succeeded'])

	// Keyed package invocation finish also activates once, and fencing stays intact.
	const claimUser = uniqueUserId('activation-invoke')
	const finishInvocation = await claimInvocation(
		claimUser,
		'pkg-invoke',
		'evt-1',
	)
	expect((await finishInvocation()).ledgerUpdated).toBe(true)
	await expectSuccesses([['pkg-invoke', 1]], claimUser)
	await finishInvocation()
	await expectSuccesses([['pkg-invoke', 1]], claimUser)
})

test('retention prunes runs but never dedicated workflow/job/activation state', async () => {
	const userId = uniqueUserId('retention')

	// Recent terminal projection (within the 90-day workflow lane) plus job /
	// activation counters: run age/excess prune must not remove them.
	const recentWorkflowAt = new Date(Date.now() - 2 * dayMs).toISOString()
	await upsertWorkflow(userId, 'wf-keep', {
		workflowName: 'keep',
		runAt: recentWorkflowAt,
		status: 'complete',
		createdAt: recentWorkflowAt,
		updatedAt: recentWorkflowAt,
		completedAt: recentWorkflowAt,
	})
	await upsertJobRunObservability({
		env,
		userId,
		outcome: {
			jobId: 'job-keep',
			status: 'success',
			ranAt: recentWorkflowAt,
			durationMs: 5,
		},
	})

	// One retention pass runs both lanes: after the 5 aged rows are age-pruned,
	// the fresh rows still exceed the cap, so excess prune runs too.
	const agedStartedAt = new Date(Date.now() - 40 * dayMs).toISOString()
	const freshStartedAt = new Date().toISOString()
	const excessCount = 2_000 + 10
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			expect(instance).toBeInstanceOf(RunLog)
			for (let i = 0; i < 5; i += 1) {
				insertAgedRun(state, { id: `aged-${i}`, startedAt: agedStartedAt })
			}
			for (let i = 0; i < excessCount; i += 1) {
				insertAgedRun(state, {
					id: `excess-${String(i).padStart(4, '0')}`,
					startedAt: freshStartedAt,
				})
			}
		},
	)
	await armRetentionOnNextFinish(userId, 5 + excessCount)
	await finishBegunRun(userId, {
		surface: 'job',
		name: 'trigger-retention',
		packageId: 'pkg-keep',
	})

	const countRuns = (where: string) =>
		runInDurableObject(
			runLogStub(userId),
			async (_instance: RunLog, state) =>
				state.storage.sql
					.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM runs WHERE ${where}`)
					.one().n,
		)
	expect(await countRuns(`id LIKE 'aged-%'`)).toBe(0)
	expect(await countRuns('1 = 1')).toBe(2_000)
	expect(
		await getWorkflowProjection({ env, userId, id: 'wf-keep' }),
	).toMatchObject({ id: 'wf-keep', bindingName: dynamicBinding })
	expect(
		await getJobRunObservability({ env, userId, jobId: 'job-keep' }),
	).toMatchObject({ jobId: 'job-keep', successCount: 1 })
	expect(await listPackageRunSuccesses({ env, userId })).toEqual([
		expect.objectContaining({ packageId: 'pkg-keep', successCount: 1 }),
	])
	expect(await listActivationMilestones({ env, userId })).toEqual([
		expect.objectContaining({ milestone: 'package_run_succeeded' }),
	])
})

const emptyExport = {
	runs: [],
	packageInvocations: [],
	workflowProjections: [],
	jobRunObservability: [],
	packageRunSuccesses: [],
	activationMilestones: [],
	truncated: false,
	nextStartAfter: null,
}

test('export pages dedicated state after runs and ledger; clearAll purges and reinitializes it', async () => {
	const userId = uniqueUserId('export')

	for (const name of ['export-run', 'export-run-2']) {
		await finishBegunRun(userId, {
			surface: 'job',
			name,
			packageId: 'pkg-export',
		})
	}
	await (
		await claimInvocation(userId, 'pkg-export', 'export-evt')
	)()
	await upsertWorkflow(userId, 'wf-export', {
		workflowName: 'export-wf',
		status: 'complete',
	})
	await upsertJobRunObservability({
		env,
		userId,
		outcome: {
			jobId: 'job-export',
			status: 'success',
			ranAt: '2026-07-31T00:00:00.000Z',
			durationMs: 3,
		},
	})

	const seen = {
		runs: new Set<string>(),
		ledger: new Set<string>(),
		workflows: new Set<string>(),
		jobs: new Set<string>(),
		successes: new Set<string>(),
		milestones: new Set<string>(),
	}
	let startAfter: string | null = null
	for (let page = 0; page < 20; page += 1) {
		const exported = await exportRunRecords({
			env,
			userId,
			pageSize: 2,
			startAfter,
		})
		for (const run of exported.runs) seen.runs.add(run.id)
		for (const row of exported.packageInvocations) seen.ledger.add(row.id)
		for (const row of exported.workflowProjections) seen.workflows.add(row.id)
		for (const row of exported.jobRunObservability) seen.jobs.add(row.jobId)
		for (const row of exported.packageRunSuccesses) {
			seen.successes.add(row.packageId)
		}
		for (const row of exported.activationMilestones) {
			seen.milestones.add(row.milestone)
		}
		if (!exported.truncated) break
		startAfter = exported.nextStartAfter
	}

	expect(seen.runs.size).toBeGreaterThanOrEqual(3)
	expect(seen.ledger.size).toBe(1)
	expect([...seen.workflows]).toContain('wf-export')
	expect([...seen.jobs]).toContain('job-export')
	expect([...seen.successes]).toContain('pkg-export')
	expect([...seen.milestones]).toEqual(
		expect.arrayContaining(['package_run_succeeded', 'package_activated']),
	)

	// Old raw run-id cursor remains valid (resumes runs phase).
	const firstRunId = [...seen.runs].sort()[0]!
	const fromRunCursor = await exportRunRecords({
		env,
		userId,
		pageSize: 50,
		startAfter: firstRunId,
	})
	expect(fromRunCursor.runs.every((run) => run.id > firstRunId)).toBe(true)

	await clearRunRecords({ env, userId })
	expect(await exportRunRecords({ env, userId, pageSize: 50 })).toMatchObject(
		emptyExport,
	)
	expect(
		await getWorkflowProjection({ env, userId, id: 'wf-export' }),
	).toBeNull()
	expect(
		await getJobRunObservability({ env, userId, jobId: 'job-export' }),
	).toBeNull()
	expect(await listPackageRunSuccesses({ env, userId })).toEqual([])
	expect(await listActivationMilestones({ env, userId })).toEqual([])
	expect(await countActiveWorkflowProjections({ env, userId })).toBe(0)

	// Reinitialized schema accepts new dedicated writes after clearAll.
	await upsertWorkflow(userId, 'wf-after-clear', {
		workflowName: 'fresh',
		runAt: '2026-07-31T03:00:00.000Z',
		status: 'queued',
	})
	expect(
		await getWorkflowProjection({ env, userId, id: 'wf-after-clear' }),
	).toMatchObject({ id: 'wf-after-clear', status: 'queued' })
})

test('export cursors always make progress across phase handoffs and empty tails', async () => {
	const userId = uniqueUserId('export-progress')

	// Exactly pageSize runs so the first page hands off with remaining=0.
	for (let i = 0; i < 2; i += 1) {
		await finishBegunRun(userId, {
			surface: 'job',
			name: `run-${i}`,
			jobId: `job-progress-${i}`,
			packageId: 'pkg-progress',
		})
	}
	await upsertWorkflow(userId, 'wf-progress', {
		workflowName: 'progress',
		status: 'complete',
	})

	const cursors: Array<string> = []
	let startAfter: string | null = null
	let sawWorkflow = false
	let sawJob = false
	for (let page = 0; page < 12; page += 1) {
		const exported = await exportRunRecords({
			env,
			userId,
			pageSize: 2,
			startAfter,
		})
		if (exported.workflowProjections.length > 0) sawWorkflow = true
		if (exported.jobRunObservability.length > 0) sawJob = true
		// Truncated pages must advance the cursor; repeating one spins clients.
		if (exported.truncated) {
			expect(exported.nextStartAfter).not.toBeNull()
			expect(exported.nextStartAfter).not.toBe(startAfter)
			startAfter = exported.nextStartAfter
			cursors.push(startAfter!)
			continue
		}
		expect(exported.nextStartAfter).toBeNull()
		break
	}
	expect(sawWorkflow).toBe(true)
	expect(sawJob).toBe(true)
	expect(new Set(cursors).size).toBe(cursors.length)

	// Prefixed cursors past all remaining rows must terminate (not re-emit).
	const emptyUser = uniqueUserId('export-empty-tail')
	for (const emptyTail of [
		'invocation-ledger:',
		'workflow-projections:',
		'job-run-observability:',
		'package-run-successes:',
		'activation-milestones:',
		'activation-milestones:zzz',
	]) {
		expect(
			await exportRunRecords({
				env,
				userId: emptyUser,
				pageSize: 2,
				startAfter: emptyTail,
			}),
		).toMatchObject(emptyExport)
	}
})

test('warm schema v7 and v8 objects upgrade to v16 without losing job data', async () => {
	const retiredColumn = ['legacy', 'seeded'].join('_')
	for (const installedVersion of [7, 8]) {
		const userId = uniqueUserId(`schema-v${installedVersion}-warm`)
		const jobId = `job-warm-v${installedVersion}`
		await upgradeFromLegacySchema(
			userId,
			installedVersion,
			(state) => {
				state.storage.sql.exec(`
					CREATE TABLE job_run_observability (
						job_id TEXT PRIMARY KEY NOT NULL,
						last_run_at TEXT,
						last_run_status TEXT,
						last_run_error TEXT,
						last_duration_ms INTEGER,
						run_count INTEGER NOT NULL DEFAULT 0,
						success_count INTEGER NOT NULL DEFAULT 0,
						error_count INTEGER NOT NULL DEFAULT 0,
						updated_at TEXT NOT NULL,
						${retiredColumn} INTEGER NOT NULL DEFAULT 0
					)
				`)
				state.storage.sql.exec(
					`INSERT INTO job_run_observability (
						job_id, last_run_at, last_run_status, last_run_error,
						last_duration_ms, run_count, success_count, error_count,
						updated_at, ${retiredColumn}
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
					jobId,
					'2026-07-01T00:00:00.000Z',
					'error',
					'preserved error',
					57,
					9,
					6,
					3,
					'2026-07-01T00:00:01.000Z',
				)
			},
			(state) => {
				expect(columnNames(state, 'job_run_observability')).toEqual(
					jobRunObservabilityColumns,
				)
				expect(
					state.storage.sql
						.exec<Record<string, SqlStorageValue>>(
							`SELECT * FROM job_run_observability WHERE job_id = ?`,
							jobId,
						)
						.one(),
				).toEqual({
					job_id: jobId,
					last_run_at: '2026-07-01T00:00:00.000Z',
					last_run_status: 'error',
					last_run_error: 'preserved error',
					last_duration_ms: 57,
					run_count: 9,
					success_count: 6,
					error_count: 3,
					updated_at: '2026-07-01T00:00:01.000Z',
				})
			},
		)

		await expect(
			getJobRunObservability({ env, userId, jobId }),
		).resolves.toMatchObject({
			jobId,
			runCount: 9,
			successCount: 6,
			errorCount: 3,
			lastRunStatus: 'error',
			lastRunError: 'preserved error',
		})
	}
})

test('warm schema v10 objects backfill denormalized log_count on upgrade to v16', async () => {
	const userId = uniqueUserId('schema-v10-warm-log-count')
	await upgradeFromLegacySchema(
		userId,
		10,
		(state) => {
			state.storage.sql.exec(`
				CREATE TABLE runs (${legacyRunsColumnsDdl},
					error_triage TEXT, triage_note TEXT, triaged_at TEXT, triaged_by TEXT)
			`)
			state.storage.sql.exec(`
				CREATE TABLE run_logs (
					run_id TEXT NOT NULL,
					sequence INTEGER NOT NULL,
					level TEXT NOT NULL,
					message TEXT NOT NULL,
					fields_json TEXT,
					PRIMARY KEY (run_id, sequence)
				)
			`)
			state.storage.sql.exec(
				`INSERT INTO runs (
					id, surface, status, name, started_at, finished_at, duration_ms,
					error_name, error_message, metadata_json, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, '{}', ?, ?)`,
				'run-warm-v10',
				'execute',
				'success',
				'warm-v10',
				'2026-07-01T00:00:00.000Z',
				'2026-07-01T00:00:01.000Z',
				1000,
				'2026-07-01T00:00:00.000Z',
				'2026-07-01T00:00:01.000Z',
			)
			state.storage.sql.exec(
				`INSERT INTO run_logs (run_id, sequence, level, message, fields_json)
				VALUES (?, 0, 'info', 'a', NULL), (?, 1, 'info', 'b', NULL), (?, 2, 'info', 'c', NULL)`,
				'run-warm-v10',
				'run-warm-v10',
				'run-warm-v10',
			)
		},
		(state) => {
			expect(
				state.storage.sql
					.exec<{ log_count: number }>(
						`SELECT log_count FROM runs WHERE id = ?`,
						'run-warm-v10',
					)
					.one(),
			).toEqual({ log_count: 3 })
		},
	)

	expect((await listRunRecords({ env, userId })).runs).toEqual([
		expect.objectContaining({ logCount: 3 }),
	])
})

test('warm schema v16 removes retriever runs, logs, and day counts', async () => {
	const userId = uniqueUserId('schema-v16-warm-retriever-runs')
	await upgradeFromLegacySchema(
		userId,
		15,
		(state) => {
			state.storage.sql.exec(
				`CREATE TABLE runs (${legacyRunsColumnsDdl},
					error_triage TEXT, triage_note TEXT, triaged_at TEXT, triaged_by TEXT,
					started_by_user_id TEXT, started_by_username TEXT,
					started_by_client TEXT, started_by_label TEXT,
					log_count INTEGER NOT NULL DEFAULT 0)`,
			)
			state.storage.sql.exec(`
				CREATE TABLE run_logs (
					run_id TEXT NOT NULL,
					sequence INTEGER NOT NULL,
					level TEXT NOT NULL,
					message TEXT NOT NULL,
					fields_json TEXT,
					PRIMARY KEY (run_id, sequence)
				)
			`)
			state.storage.sql.exec(`
				CREATE TABLE run_day_counts (
					day TEXT NOT NULL,
					surface TEXT NOT NULL,
					status TEXT NOT NULL,
					count INTEGER NOT NULL DEFAULT 0,
					PRIMARY KEY (day, surface, status)
				)
			`)
			for (const [id, surface] of [
				['run-retriever-a', 'retriever'],
				['run-retriever-b', 'retriever'],
				['run-keep', 'execute'],
			] as const) {
				state.storage.sql.exec(
					`INSERT INTO runs (
						id, surface, status, started_at, created_at, updated_at,
						started_by_user_id, started_by_username,
						started_by_client, started_by_label
					) VALUES (?, ?, 'success', ?, ?, ?, 'person-v15', 'alice', 'mcp', 'work')`,
					id,
					surface,
					'2026-07-01T00:00:00.000Z',
					'2026-07-01T00:00:00.000Z',
					'2026-07-01T00:00:00.000Z',
				)
				state.storage.sql.exec(
					`INSERT INTO run_logs (run_id, sequence, level, message)
					VALUES (?, 0, 'info', 'log')`,
					id,
				)
			}
			state.storage.sql.exec(
				`INSERT INTO run_day_counts (day, surface, status, count)
				VALUES ('2026-07-01', 'retriever', 'success', 2),
					('2026-07-01', 'execute', 'success', 1)`,
			)
			state.storage.sql.exec(
				`INSERT INTO run_log_meta (key, value) VALUES ('run_count', 3)`,
			)
		},
		(state) => {
			expect(
				state.storage.sql
					.exec<{ id: string }>(`SELECT id FROM runs ORDER BY id`)
					.toArray(),
			).toEqual([{ id: 'run-keep' }])
			expect(
				state.storage.sql
					.exec<{ run_id: string }>(
						`SELECT run_id FROM run_logs ORDER BY run_id`,
					)
					.toArray(),
			).toEqual([{ run_id: 'run-keep' }])
			expect(
				state.storage.sql
					.exec<{ surface: string; count: number }>(
						`SELECT surface, count FROM run_day_counts ORDER BY surface`,
					)
					.toArray(),
			).toEqual([{ surface: 'execute', count: 1 }])
			expect(
				state.storage.sql
					.exec<{
						started_by_user_id: string
						started_by_username: string
						started_by_client: string
						started_by_label: string
					}>(
						`SELECT started_by_user_id, started_by_username,
							started_by_client, started_by_label
						FROM runs WHERE id = 'run-keep'`,
					)
					.one(),
			).toEqual({
				started_by_user_id: 'person-v15',
				started_by_username: 'alice',
				started_by_client: 'mcp',
				started_by_label: 'work',
			})
			expect(
				state.storage.sql
					.exec<{ value: number }>(
						`SELECT value FROM run_log_meta WHERE key = 'run_count'`,
					)
					.one(),
			).toEqual({ value: 1 })
		},
	)
})

test('warm schema v14 objects run v15 and v16 migrations', async () => {
	const userId = uniqueUserId('schema-v14-warm-v15-v16')
	await upgradeFromLegacySchema(
		userId,
		14,
		(state) => {
			state.storage.sql.exec(`
				CREATE TABLE runs (${legacyRunsColumnsDdl},
					error_triage TEXT, triage_note TEXT, triaged_at TEXT, triaged_by TEXT,
					log_count INTEGER NOT NULL DEFAULT 0)
			`)
			state.storage.sql.exec(
				`INSERT INTO runs (
					id, surface, status, started_at, created_at, updated_at
				) VALUES ('run-retriever-v14', 'retriever', 'success', ?, ?, ?)`,
				'2026-07-01T00:00:00.000Z',
				'2026-07-01T00:00:00.000Z',
				'2026-07-01T00:00:00.000Z',
			)
		},
		(state) => {
			expect(columnNames(state, 'runs')).toEqual(
				expect.arrayContaining([
					'started_by_user_id',
					'started_by_username',
					'started_by_client',
					'started_by_label',
				]),
			)
			expect(
				state.storage.sql
					.exec<{ id: string }>(
						`SELECT id FROM runs WHERE surface = 'retriever'`,
					)
					.toArray(),
			).toEqual([])
		},
	)
})

test('warm schema v13 workflow projections gain insert-only source revision columns', async () => {
	const userId = uniqueUserId('schema-v13-warm-wf-revision')
	await upgradeFromLegacySchema(
		userId,
		13,
		(state) => {
			state.storage.sql.exec(`
				CREATE TABLE workflow_projections (${v13WorkflowColumns})
			`)
			state.storage.sql.exec(
				`INSERT INTO workflow_projections (
					id, binding_name, source_type, workflow_name, idempotency_key,
					run_at, status, created_at, updated_at
				) VALUES (?, ?, 'package', 'legacy', 'idem-legacy', ?, 'queued', ?, ?)`,
				'wf-legacy',
				dynamicBinding,
				'2026-07-31T00:00:00.000Z',
				'2026-07-31T00:00:00.000Z',
				'2026-07-31T00:00:00.000Z',
			)
		},
		(state) => {
			expect(columnNames(state, 'workflow_projections')).toEqual(
				expect.arrayContaining([
					'enqueued_commit',
					'source_revision',
					'is_package_build',
				]),
			)
		},
	)
	expect(
		await getWorkflowProjection({
			env,
			userId,
			id: 'wf-legacy',
		}),
	).toMatchObject({ enqueuedCommit: null, sourceRevision: null })

	await upsertWorkflow(userId, 'wf-pinned', {
		sourceType: 'package',
		status: 'queued',
		enqueuedCommit: 'commit-a',
		sourceRevision: 'pinned',
		updatedAt: '2026-07-31T00:00:00.000Z',
	})
	// Later status writes carry no provenance and must not erase it.
	await upsertWorkflow(userId, 'wf-pinned', {
		sourceType: 'package',
		status: 'running',
		enqueuedCommit: null,
		sourceRevision: null,
		updatedAt: '2026-07-31T00:00:01.000Z',
	})
	expect(
		await getWorkflowProjection({
			env,
			userId,
			id: 'wf-pinned',
		}),
	).toMatchObject({
		status: 'running',
		enqueuedCommit: 'commit-a',
		sourceRevision: 'pinned',
	})
})

test('warm schema v18 publish workflow projections backfill package and commit from the key', async () => {
	const userId = uniqueUserId('schema-v18-publish-backfill')
	const at = '2026-11-01T00:00:00.000Z'
	const commit = 'c'.repeat(40)
	const json = (packageId: string) =>
		JSON.stringify({
			allowForce: false,
			destructiveOverwriteConfirmed: false,
			newCommit: commit,
			ownerUserId: 'owner-synthetic',
			packageId,
		})
	const rows: Array<[string, string, string, string | null]> = [
		[
			'wf-v2',
			'packagePublishExternalPush',
			`u:packagePublishExternalPush:v2:${json('pkg-v2')}`,
			null,
		],
		[
			'wf-v1',
			'packagePublishExternalPush',
			`u:packagePublishExternalPush:${json('pkg-v1')}`,
			null,
		],
		['wf-released', 'packagePublishExternalPush', 'released:wf-released', null],
		[
			'wf-filled',
			'packagePublishExternalPush',
			`u:packagePublishExternalPush:v2:${json('pkg-key')}`,
			'pkg-existing',
		],
		[
			'wf-other',
			'inline-code',
			`u:packagePublishExternalPush:v2:${json('pkg-other')}`,
			null,
		],
	]
	await upgradeFromLegacySchema(
		userId,
		18,
		(state) => {
			state.storage.sql.exec(`
				CREATE TABLE workflow_projections (${v18WorkflowColumns})
			`)
			for (const [id, workflowName, key, packageId] of rows) {
				state.storage.sql.exec(
					`INSERT INTO workflow_projections (
						id, binding_name, source_type, package_id, workflow_name,
						idempotency_key, run_at, status, created_at, updated_at
					) VALUES (?, ?, 'inline', ?, ?, ?, ?, 'complete', ?, ?)`,
					id,
					dynamicBinding,
					packageId,
					workflowName,
					key,
					at,
					at,
					at,
				)
			}
		},
		(state) => {
			const byId = new Map(
				state.storage.sql
					.exec<{
						id: string
						package_id: string | null
						enqueued_commit: string | null
						idempotency_key: string
						updated_at: string
					}>(
						`SELECT id, package_id, enqueued_commit, idempotency_key, updated_at
						FROM workflow_projections`,
					)
					.toArray()
					.map((row) => [row.id, row]),
			)
			expect(byId.get('wf-v2')).toMatchObject({
				package_id: 'pkg-v2',
				enqueued_commit: commit,
				updated_at: at,
			})
			expect(byId.get('wf-v1')).toMatchObject({
				package_id: 'pkg-v1',
				enqueued_commit: commit,
			})
			expect(byId.get('wf-released')).toMatchObject({
				package_id: null,
				enqueued_commit: null,
				idempotency_key: 'released:wf-released',
			})
			expect(byId.get('wf-filled')).toMatchObject({
				package_id: 'pkg-existing',
				enqueued_commit: null,
			})
			expect(byId.get('wf-other')).toMatchObject({
				package_id: null,
				enqueued_commit: null,
			})
			for (const [id, , key] of rows) {
				expect(byId.get(id)?.idempotency_key).toBe(key)
			}
		},
	)
})

test('getAdminInsightsSnapshot returns content-free workflow, job, and activation aggregates', async () => {
	const userId = uniqueUserId('admin-insights')
	const reachedAt = new Date().toISOString()
	const at = { runAt: reachedAt, createdAt: reachedAt, updatedAt: reachedAt }

	await upsertWorkflow(userId, 'wf-running-1', {
		...at,
		workflowName: 'secret-name-must-not-leak',
		status: 'running',
		lastError: 'secret-error-must-not-leak',
	})
	await upsertWorkflow(userId, 'wf-running-2', {
		...at,
		workflowName: 'other',
		status: 'running',
	})
	await upsertWorkflow(userId, 'wf-complete', {
		...at,
		workflowName: 'done',
		status: 'complete',
		completedAt: reachedAt,
	})
	await finishBegunRun(userId, {
		surface: 'job',
		name: 'activate',
		packageId: 'pkg-admin',
		jobId: 'job-admin',
	})
	await finishBegunRun(userId, {
		surface: 'job',
		name: 'activate-2',
		packageId: 'pkg-admin',
	})
	await upsertJobRunObservability({
		env,
		userId,
		outcome: {
			jobId: 'secret-job-must-not-leak',
			status: 'error',
			ranAt: reachedAt,
			error: 'secret-job-error-must-not-leak',
		},
	})

	const snapshot = await getAdminInsightsSnapshot({ env, userId })
	expect(Object.keys(snapshot).sort()).toEqual([
		'activationMilestones',
		'jobRunCounts',
		'workflowStatusCounts',
	])
	expect(snapshot.workflowStatusCounts).toEqual([
		{ status: 'running', count: 2 },
		{ status: 'complete', count: 1 },
	])
	expect(snapshot.activationMilestones).toEqual(
		['package_activated', 'package_run_succeeded'].map((milestone) => ({
			milestone,
			packageId: 'pkg-admin',
			reachedAt: expect.any(String),
		})),
	)
	expect(snapshot.jobRunCounts).toEqual({ success: 1, error: 1 })
	expect(JSON.stringify(snapshot)).not.toMatch(
		/secret-name-must-not-leak|secret-error-must-not-leak|secret-job-must-not-leak|secret-job-error-must-not-leak|job-admin|"name"|lastError|errorMessage|workflowName|"logs"/,
	)
})

test('getSqlBillingStats and inspectRunLogSqlBilling report listRuns/finishRun cost without leaking run content', async () => {
	const userId = uniqueUserId('sql-billing')
	const pending: Array<Promise<unknown>> = []
	const secretLog = 'secret-log-line-must-not-appear'
	const handle = beginRunRecord({
		env,
		userId,
		context: { surface: 'job', name: 'inspect-job', jobId: 'job-inspect' },
		waitUntil: (promise) => {
			pending.push(promise)
		},
	})
	expect(handle).not.toBeNull()
	await Promise.all(pending)
	await finishRunRecord({
		env,
		handle,
		status: 'success',
		logs: [secretLog, 'second-line'],
	})
	await listRunRecords({ env, userId })

	const stats = await getSqlBillingStats({ env, userId })
	expect(stats.databaseSize).toBeGreaterThan(0)
	expect(stats.rowsReadTotal).toBeGreaterThan(0)
	expect(
		stats.statements.some(
			(statement) =>
				statement.sql.includes('ORDER BY r.started_at DESC, r.id DESC') &&
				statement.calls >= 1,
		),
	).toBe(true)
	expect(
		stats.statements.some(
			(statement) =>
				statement.sql.startsWith('INSERT INTO run_logs') &&
				statement.rowsWritten >= 2,
		),
	).toBe(true)

	const inspection = await inspectRunLogSqlBilling({ env, userId })
	expect(inspection.schemaVersion).toBeGreaterThan(0)
	expect(inspection.tableCounts.runs).toBeGreaterThanOrEqual(1)
	expect(inspection.tableCounts.runLogs).toBeGreaterThanOrEqual(1)
	expect(inspection.runCount.actual).toBe(inspection.tableCounts.runs)
	expect(inspection.runCount.matches).toBe(true)
	expect(
		inspection.runLogsColumns.some(
			(column) => column.name === 'run_id' && column.pk >= 1,
		),
	).toBe(true)
	expect(inspection.runLogsIndexes.length).toBeGreaterThan(0)
	for (const plan of [
		inspection.explainRunLogsSelectByRunId,
		inspection.explainRunLogsDeleteByRunId,
	]) {
		expect(
			plan.some((step) => step.detail.toLowerCase().includes('run_logs')),
		).toBe(true)
	}
	const serialized = JSON.stringify(inspection)
	expect(serialized).not.toContain(secretLog)
	expect(serialized).not.toContain('inspect-job')
})

test('build history isolates package workflows, streams new events and resumes by sequence', async () => {
	const userId = uniqueUserId('builds')
	const rpc = runLogRpc({ env, userId })
	const build = {
		workflowName: 'packagePublishExternalPush',
		idempotencyKey: userId + ':packagePublishExternalPush:v3:example',
		kodyId: 'example',
		status: 'running',
	}
	await upsertWorkflow(userId, 'build', build)
	await upsertWorkflow(userId, 'unrelated', {
		workflowName: build.workflowName,
	})
	await upsertWorkflow(userId, 'export', { ...build, sourceType: 'package' })
	await upsertWorkflow(userId, 'custom', { ...build, isPackageBuild: false })
	expect(
		await rpc.readBuildSnapshot({ owner: userId, id: 'custom' }),
	).toBeNull()
	const list = await rpc.listBuilds({ limit: 10, owner: userId })
	expect(list.records.map(({ run }) => run.id)).toEqual(['build'])
	expect(
		(await rpc.listBuilds({ limit: 10, owner: userId, repo: 'other' })).records,
	).toEqual([])
	expect(
		await rpc.readBuildSnapshot({ owner: userId, id: 'unrelated' }),
	).toBeNull()
	const write = async (phase: string) =>
		rpc.setWorkflowProjectionProgress({
			id: 'build',
			progress: { phase, message: phase },
		})
	await write('checks')
	const read = { owner: userId, id: 'build' }
	const first = await rpc.readBuildSnapshot(read)
	expect(first?.events).toMatchObject([{ phase: 'checks' }])
	const pending = rpc.readBuildSnapshot({
		...read,
		after: first!.events[0]!.seq,
		wait: true,
	})
	await write('artifact_build')
	const next = await pending
	expect(next?.events).toMatchObject([{ phase: 'artifact_build' }])
	const terminal = rpc.readBuildSnapshot({
		...read,
		after: next!.events[0]!.seq,
		wait: true,
	})
	await upsertWorkflow(userId, 'build', {
		...build,
		status: 'complete',
		completedAt: new Date().toISOString(),
	})
	expect(await terminal).toMatchObject({ run: { active: false }, events: [] })
	expect(
		(await rpc.readBuildSnapshot(read))?.events.map((line) => line.phase),
	).toEqual(['checks', 'artifact_build'])
	expect(
		await runLogRpc({ env, userId: uniqueUserId('other') }).readBuildSnapshot(
			read,
		),
	).toBeNull()
})

test('build filters search the entire retained history and paginate tied timestamps both ways', async () => {
	const owner = uniqueUserId('pages')
	const rpc = runLogRpc({ env, userId: owner })
	const at = '2026-12-30T10:00:00.000Z'
	for (let i = 0; i < 65; i++) {
		const id = 'build-' + String(i).padStart(2, '0')
		await upsertWorkflow(owner, id, {
			workflowName: 'packagePublishExternalPush',
			idempotencyKey: owner + ':packagePublishExternalPush:v3:' + id,
			createdAt: at,
			updatedAt: at,
			completedAt: at,
			kodyId: i === 1 ? 'older-repo' : 'newest',
			enqueuedCommit: i === 1 ? 'abbcfdef' : '000ff',
			status: i % 2 === 0 ? 'complete' : 'errored',
		})
	}
	await upsertWorkflow(owner, 'same-name', {
		workflowName: 'packagePublishExternalPush',
		idempotencyKey: owner + ':packagePublishExternalPush:user-workflow',
		createdAt: at,
		status: 'running',
	})
	const list = { owner, limit: 30 }
	const first = await rpc.listBuilds(list)
	expect(first.previousCursor).toBeNull()
	const middle = await rpc.listBuilds({ ...list, before: first.nextCursor! })
	const last = await rpc.listBuilds({ ...list, before: middle.nextCursor! })
	expect(last.nextCursor).toBeNull()
	expect(last.records.length).toBe(5)
	expect(
		new Set(
			[...first.records, ...middle.records, ...last.records].map(
				(r) => r.run.id,
			),
		).size,
	).toBe(65)
	expect(
		await rpc.listBuilds({ ...list, after: last.previousCursor! }),
	).toEqual(middle)
	expect(
		await rpc.listBuilds({ ...list, after: middle.previousCursor! }),
	).toEqual(first)
	for (const q of ['OLDER-RE', 'BCFDE', 'build-01']) {
		expect(
			(await rpc.listBuilds({ ...list, q, kind: 'Publish', state: 'failed' }))
				.records,
		).toMatchObject([{ run: { id: 'build-01' } }])
	}
	for (const filter of [
		{ q: '%' },
		{ q: '_' },
		{ kind: 'Check' as const },
		{ repo: 'older-repo', state: 'passed' as const },
		{ since: '2026-12-31' },
	]) {
		expect((await rpc.listBuilds({ ...list, ...filter })).records).toEqual([])
	}
	expect(
		(await rpc.readBuildSnapshot({ owner, id: 'build-64' }))?.previous?.id,
	).toBe('build-62')
})

test('approval, supersession and cancellation remain distinct after results expire', async () => {
	const owner = uniqueUserId('outcomes')
	const rpc = runLogRpc({ env, userId: owner })
	for (const [phase, status, state] of [
		['held_for_approval', 'errored', 'approval'],
		['approval_required', 'errored', 'approval'],
		['superseded', 'errored', 'skipped'],
		['deduped', 'complete', 'skipped'],
		['checks_failed', 'cancelled', 'cancelled'],
		['protected', 'errored', 'failed'],
	] as const) {
		const input = {
			workflowName: 'packagePublishExternalPush',
			idempotencyKey: owner + ':packagePublishExternalPush:v2:' + phase,
		}
		await upsertWorkflow(owner, phase, { ...input, status: 'running' })
		await rpc.setWorkflowProjectionProgress({
			id: phase,
			progress: { phase, message: phase },
		})
		await upsertWorkflow(owner, phase, {
			...input,
			status,
			completedAt: new Date().toISOString(),
		})
		const data = await rpc.listBuilds({ owner, state, id: phase, limit: 10 })
		expect(data.records[0]?.run).toMatchObject({ state, active: false })
	}
})

test('build events page separately on export and expire with their workflow', async () => {
	const userId = uniqueUserId('build-export')
	const rpc = runLogRpc({ env, userId })
	const id = 'build-export'
	await upsertWorkflow(userId, id, {
		workflowName: 'packageCheck',
		isPackageBuild: true,
		status: 'running',
	})
	for (const phase of ['source', 'metadata', 'checks']) {
		await rpc.setWorkflowProjectionProgress({
			id,
			progress: { phase, message: phase },
		})
	}
	const first = await exportRunRecords({ env, userId, pageSize: 2 })
	expect(first.workflowProjections).toHaveLength(1)
	expect(first.buildEvents).toMatchObject([{ workflowId: id, phase: 'source' }])
	expect(first.nextStartAfter).toBe('build-events:' + first.buildEvents[0]!.seq)
	const next = await exportRunRecords({
		env,
		userId,
		pageSize: 2,
		startAfter: first.nextStartAfter,
	})
	expect(next.buildEvents.map((e) => e.phase)).toEqual(['metadata', 'checks'])
	expect(next.truncated).toBe(false)
	await runInDurableObject(
		runLogStub(userId),
		async (_instance: RunLog, state) => {
			state.storage.sql.exec(
				'DELETE FROM workflow_projections WHERE id = ?',
				id,
			)
			expect(
				state.storage.sql.exec('SELECT seq FROM build_events').toArray(),
			).toHaveLength(0)
		},
	)
})

test('builder output is bounded, expires independently and never changes the cursor of a public event', async () => {
	await ensurePublishBuildsTestSchema()
	const userId = uniqueUserId('build-output')
	const rpc = runLogRpc({ env, userId })
	const id = 'pb_00112233445566778899aabb'
	const upload = {
		type: 'start' as const,
		id,
		packageId: 'p',
		sourceId: 's',
		origin: 'context' as const,
		commit: 'c'.repeat(40),
		repo: 'book',
		gitRef: 'refs/heads/main',
		expiresAt: new Date(Date.now() + 60_000).toISOString(),
	}
	await rpc.updateBuildUpload(upload)
	const input = { id, owner: userId, includeAttempts: true }
	const log = {
		message: 'private data\n'.repeat(1024),
		level: 'log' as const,
		source: 'builder' as const,
	}
	const entries = Array.from({ length: 6 }, () => log)
	await rpc.appendBuildOutput({ id, entries })
	await rpc.appendBuildOutput({ id, entries })
	await rpc.appendBuildOutput({
		id,
		entries: [log],
		upload: { done: 17, total: 20 },
	})
	await rpc.updateBuildUpload({ id, type: 'sealed' })
	const before = (await rpc.readBuildSnapshot(input))!
	expect(before.events.map((e) => e.phase)).toEqual([
		'context_build',
		'output',
		'builder_upload',
		'upload_sealed',
	])
	expect(before.events[2]!.message).toBe('17 of 20 chunks uploaded.')
	expect(before.events[2]!.output).toBeUndefined()
	expect(before.events[1]!.output?.at(-1)).toMatchObject({
		level: 'warn',
		message: expect.stringContaining('limit'),
	})
	expect(before.events[1]!.output?.length).toBeLessThan(entries.length)
	expect(
		(await rpc.readBuildSnapshot({ ...input, includeAttempts: false }))!
			.events[1]?.output,
	).toBeUndefined()
	const exported = await exportRunRecords({ env, userId })
	expect(exported.buildEvents[0]).toMatchObject({
		uploadId: id,
		upload: {
			repo: 'book',
			commit: upload.commit,
			origin: 'context',
			status: 'complete',
		},
	})
	expect(exported.buildEvents[1]!.output?.[0]).toEqual(log)
	const cutoff = new Date(Date.now() - 2 * 86_400_000).toISOString()
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			const sql = state.storage.sql
			sql.exec("UPDATE build_events SET at = ? WHERE phase='output'", cutoff)
			await instance.alarm()
			expect(
				sql
					.exec('SELECT seq FROM build_events WHERE output_json IS NOT NULL')
					.toArray(),
			).toEqual([])
		},
	)
	const after = (await rpc.readBuildSnapshot(input))!
	expect(after.events[1]).toMatchObject({
		seq: before.events[1]!.seq,
		outputLines: before.events[1]!.outputLines,
	})
	expect(after.events[1]!.output).toBeUndefined()
	expect(after.events[2]).toEqual(before.events[2])
	expect(JSON.stringify(await exportRunRecords({ env, userId }))).not.toContain(
		'private data',
	)
	await rpc.updateBuildUpload({
		...upload,
		id: 'pb_expired',
		expiresAt: cutoff,
	})
	await runInDurableObject(
		runLogStub(userId),
		async (_instance: RunLog, state) => {
			state.storage.sql.exec(
				"UPDATE build_uploads SET created_at = ? WHERE id = 'pb_expired'",
				new Date(Date.now() - 3 * 86_400_000).toISOString(),
			)
		},
	)
	const expired = await rpc.readBuildSnapshot({ ...input, id: 'pb_expired' })
	expect(expired?.events.at(-1)?.at).toBe(cutoff)
	expect(expired?.run).toMatchObject({
		ended: cutoff,
		state: 'failed',
		active: false,
		error: expect.stringContaining('expired'),
	})
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			const sql = state.storage.sql
			sql.exec(
				"UPDATE build_uploads SET completed_at = '2000-01-01T00:00:00.000Z'",
			)
			await instance.alarm()
			expect(sql.exec('SELECT seq FROM build_events').toArray()).toEqual([])
		},
	)
})

test('a context replay resumes at the committed line even when frames overlap or a response was lost', async () => {
	const owner = uniqueUserId('context-replay')
	const rpc = runLogRpc({ env, userId: owner })
	const workflow = 'dynwf-publish'
	const upload = 'pb_context'
	await upsertWorkflow(owner, workflow, {
		workflowName: 'packagePublishExternalPush',
		isPackageBuild: true,
		status: 'running',
	})
	await rpc.updateBuildUpload({
		type: 'start',
		id: upload,
		packageId: 'package',
		sourceId: 'source',
		origin: 'context',
		commit: 'c'.repeat(40),
		repo: 'book',
		gitRef: 'refs/heads/main',
		expiresAt: new Date(Date.now() + 60_000).toISOString(),
	})
	for (const id of [workflow, upload]) {
		const write = (
			offset: number,
			lines: Array<string>,
			contextRunId = 'lease-' + id,
		) =>
			rpc.appendBuildOutput({
				id,
				contextRunId,
				offset,
				entries: lines.map((message) => ({
					source: 'builder',
					level: 'log',
					message,
				})),
			})
		expect(await write(1, ['out of order'])).toBe(false)
		expect(await write(0, ['one', 'two'])).toBe(true)
		expect(await write(0, ['one', 'two'])).toBe(true)
		expect(await write(1, ['two', 'three'])).toBe(true)
		expect(await write(3, ['four'])).toBe(true)
		expect(await write(0, ['other attempt'], 'other-' + id)).toBe(true)
		const snapshot = await rpc.readBuildSnapshot({
			id,
			owner,
			includeAttempts: true,
		})
		expect(
			snapshot?.events.flatMap(
				(e) => e.output?.map((line) => line.message) ?? [],
			),
		).toEqual(['one', 'two', 'three', 'four', 'other attempt'])
	}
})

test('a lost reply only records a check once, even when the summary regroups results', async () => {
	const owner = uniqueUserId('check-delivery')
	const id = 'dynwf-retry-checks'
	await upsertWorkflow(owner, id, {
		workflowName: 'packageCheck',
		isPackageBuild: true,
		status: 'running',
	})
	const rpc = runLogRpc({ env, userId: owner })
	let deliveries = 0
	const receiver = {
		async appendBuildOutput(batch: BuildOutputBatch) {
			const result = await rpc.appendBuildOutput(batch)
			if (++deliveries === 1) throw new Error('Response lost after commit')
			return result
		},
	}
	const report = buildCheckReporter(
		{
			...env,
			RUN_LOG: {
				idFromName: () => ({}),
				get: () => receiver,
			} as unknown as Env['RUN_LOG'],
		},
		owner,
		{ id },
	)
	const lint = { kind: 'lint', ok: true, message: 'Lint passed' }
	const bundle = { kind: 'bundle', ok: true, message: 'Bundle passed' }
	await report.results([lint])
	await report.results([bundle, lint])
	await report.results([lint, bundle])
	expect(deliveries).toBe(2)
	// Identical text from a real retry belongs to the new attempt.
	const retry = buildCheckReporter(env, owner, { id })
	await retry.results([lint])
	await retry.results([{ ...lint, message: 'More complete diagnostics' }])
	const snapshot = await rpc.readBuildSnapshot({
		id,
		owner,
		includeAttempts: true,
	})
	expect(
		snapshot?.events.flatMap(
			(e) => e.output?.map((line) => line.message) ?? [],
		),
	).toEqual([
		'Lint passed',
		'Bundle passed',
		'Lint passed',
		'More complete diagnostics',
	])
	expect(JSON.stringify(snapshot)).not.toContain('checkDeliveryId')
})

test('upgrading v30 keeps historical checks and separates matching user workflow names', async () => {
	const owner = uniqueUserId('build-history-v30')
	const at = new Date().toISOString()
	const progress = JSON.stringify({
		phase: 'checks_passed',
		checkRepo: 'demo',
		message: 'Checks passed.',
	})
	await upgradeFromLegacySchema(
		owner,
		30,
		({ storage: { sql } }) => {
			sql.exec(`CREATE TABLE workflow_projections (
				${v18WorkflowColumns}, progress_json TEXT, retry_hint TEXT
			)`)
			for (const [id, key] of [
				['built-in', owner + ':packageCheck:v1:demo'],
				['user', 'custom-key'],
			] as const) {
				sql.exec(
					`INSERT INTO workflow_projections (
					id, binding_name, source_type, workflow_name, idempotency_key, run_at,
					status, created_at, updated_at, completed_at, progress_json
				) VALUES (?, ?, 'inline', 'packageCheck', ?, ?, 'complete', ?, ?, ?, ?)`,
					id,
					dynamicBinding,
					key,
					at,
					at,
					at,
					at,
					progress,
				)
			}
		},
		(state) => {
			expect(columnNames(state, 'workflow_projections')).toContain(
				'is_package_build',
			)
			expect(columnNames(state, 'build_check_deliveries')).toContain(
				'delivery_id',
			)
		},
	)
	const rpc = runLogRpc({ env, userId: owner })
	const read = (id: string) =>
		rpc.readBuildSnapshot({ owner, id, includeAttempts: true })
	expect((await read('built-in'))?.run).toMatchObject({
		state: 'passed',
		repo: 'demo',
		ended: at,
	})
	expect(await read('user')).toBeNull()
	expect(await rpc.getWorkflowProjection({ id: 'user' })).toMatchObject({
		idempotencyKey: 'custom-key',
		status: 'complete',
	})
})

test.each([33, 36])(
	'upgrading build history from v%i preserves workflow cursors and accepts check receipts',
	async (version) => {
		const owner = uniqueUserId('build-upgrade')
		const id = 'build-upgrade'
		await upsertWorkflow(owner, id, {
			workflowName: 'packageCheck',
			isPackageBuild: true,
			status: 'running',
		})
		const rpc = runLogRpc({ env, userId: owner })
		await rpc.appendBuildOutput({
			id,
			entries: [{ source: 'check', level: 'info', message: 'Existing line' }],
		})
		const input = { owner, id, includeAttempts: true }
		const before = await rpc.readBuildSnapshot(input)
		await runInDurableObject(
			runLogStub(owner),
			async (instance: RunLog, state) => {
				const sql = state.storage.sql
				sql.exec('DROP TABLE build_check_deliveries')
				sql.exec(
					"UPDATE run_log_meta SET value = ? WHERE key = 'schema_version'",
					version,
				)
				const prototype = Object.getPrototypeOf(instance) as {
					initializeSchema: () => void
				}
				prototype.initializeSchema.call(instance)
				expect(schemaVersion(state)).toBe(runLogSchemaVersion)
				expect(
					sql.exec('SELECT * FROM build_check_deliveries').toArray(),
				).toEqual([])
			},
		)
		const after = await rpc.readBuildSnapshot(input)
		expect(after?.events).toEqual(before?.events)
		expect(after?.events[0]?.output?.[0]?.message).toBe('Existing line')
	},
)

test('a provider ticket follows only its assigned publish and wakes the waiter on seal', async () => {
	const owner = uniqueUserId('provider')
	const rpc = runLogRpc({ env, userId: owner })
	const workflowId = 'provider-workflow'
	const id = 'pb_123456789012345678901234'
	const commit = 'c'.repeat(40)
	const route = {
		type: 'provider' as const,
		id,
		workflowId,
		packageId: 'pkg',
		sourceId: 'src',
		commit,
	}
	await upsertWorkflow(owner, workflowId, {
		workflowName: 'packagePublishExternalPush',
		isPackageBuild: true,
		status: 'running',
		packageId: route.packageId,
		sourceId: route.sourceId,
		enqueuedCommit: commit,
	})
	const write = {
		id,
		offset: 0,
		entries: [
			{
				source: 'builder' as const,
				level: 'log' as const,
				message: 'built release.js',
			},
		],
	}
	expect(
		await rpc.updateBuildUpload({ ...route, commit: 'a'.repeat(40) }),
	).toBe(false)
	await rpc.appendBuildOutput(write)
	const read = () =>
		rpc.readBuildSnapshot({ id: workflowId, owner, includeAttempts: true })
	expect((await read())!.events).toEqual([])
	expect(await rpc.updateBuildUpload(route)).toBe(true)
	await rpc.appendBuildOutput(write)
	await rpc.appendBuildOutput(write)
	expect((await read())!.events).toMatchObject([{ output: write.entries }])
	expect((await rpc.listBuilds({ owner, limit: 30 })).records).toHaveLength(1)
	const waiting = rpc.waitForProviderUpload({ id })
	await rpc.updateBuildUpload({ type: 'provider_done', id })
	expect(await waiting).toBe(true)
	expect(await rpc.waitForProviderUpload({ id })).toBe(false)
	await rpc.appendBuildOutput({ ...write, offset: 1 })
	expect((await read())!.events).toHaveLength(1)
})
