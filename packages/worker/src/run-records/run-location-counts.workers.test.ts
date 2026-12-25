import {
	ownerIdFromStored,
	personIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { formatRunRecord } from '#mcp/capabilities/runs/shared.ts'
import { localExecuteRunRecordOperationDefinitions } from '#worker/open-api/local-execute-run-record.ts'
import type { ApiInvocationContext } from '#worker/open-api/context.ts'
import type { RunLog } from './run-log-do.ts'
import {
	ensureRunRecordStarted,
	finishRunRecord,
	getRunRecord,
	listRunRecords,
	loadRunLocationCounts,
	readWorkflowStepExternalWrites,
	recordRunExternalWrite,
	updateRunningRunRecordMetadata,
} from './service.ts'
import {
	recordWebhookDelivery,
	startAckWebhookDeliveryAttempt,
	updateAckWebhookDeliveryExecutionContext,
} from '#worker/webhooks/delivery.ts'
import {
	runRecordPlatformInterruptedErrorName,
	runRecordStaleRunningTtlMsShortLived,
	type RunRecordContext,
	type RunRecordHandle,
} from './types.ts'

const dayMs = 24 * 60 * 60 * 1000

function uniqueUserId(label: string): OwnerId {
	return ownerIdFromStored(`run-location-${label}-${crypto.randomUUID()}`)
}

function runLogStub(userId: string) {
	const namespace = env.RUN_LOG as DurableObjectNamespace<RunLog>
	return namespace.get(namespace.idFromName(userId))
}

function handleFor(
	userId: OwnerId,
	context: Partial<RunRecordContext>,
	startedAtMs = Date.now(),
	id: string = crypto.randomUUID(),
): RunRecordHandle {
	return {
		id,
		userId,
		startedAt: new Date(startedAtMs).toISOString(),
		persistence: 'eager',
		context: { surface: 'execute', name: null, ...context },
	}
}

async function finish(
	userId: OwnerId,
	context: Partial<RunRecordContext>,
	status: 'success' | 'error' = 'success',
	startedAtMs?: number,
) {
	const handle = handleFor(userId, context, startedAtMs)
	await finishRunRecord({
		env,
		handle,
		status,
		...(status === 'error' ? { error: new Error('boom') } : {}),
	})
	return handle
}

const onContext = (id: string, name: string) => ({
	executionContext: {
		id,
		name,
		attempts: [{ target: id, name, outcome: 'ran' }],
		fellBackToCloud: false,
	},
})

const fellBack = (
	id: string,
	name: string,
	outcome: 'offline' | 'busy' | 'rejected',
) => ({
	executionContext: {
		id: 'cloud',
		name: 'Kody cloud',
		attempts: [
			{ target: id, name, outcome },
			{ target: 'cloud', outcome: 'ran' },
		],
		fellBackToCloud: true,
	},
})

const local = { ranOn: { kind: 'local', id: 'local', name: 'Local CLI' } }

function byKey(
	counts: Awaited<ReturnType<typeof loadRunLocationCounts>>,
): Record<string, number> {
	return Object.fromEntries(
		counts.map((row) => [
			[row.ranOn, row.status, row.fallbackFrom, row.fallbackReason].join('|'),
			row.count,
		]),
	)
}

test('finished top-level runs count where they finished, with fallback kept on cloud', async () => {
	const userId = uniqueUserId('keys')
	await finish(userId, {})
	await finish(userId, {}, 'error')
	await finish(userId, { metadata: onContext('ctx-a', 'build-box') })
	await finish(userId, { metadata: onContext('ctx-a', 'build-box') }, 'error')
	await finish(userId, { metadata: local })
	await finish(userId, { metadata: fellBack('ctx-b', 'laptop', 'offline') })
	await finish(userId, { metadata: fellBack('ctx-b', 'laptop', 'busy') })
	await finish(userId, { metadata: fellBack('ctx-a', 'build-box', 'rejected') })
	// Excluded, like the Overview execution charts.
	await finish(userId, { surface: 'export', idempotencyKey: 'export-key' })
	await finish(userId, { parentRunId: 'parent-run' })
	await ensureRunRecordStarted({ env, handle: handleFor(userId, {}) })

	const counts = await loadRunLocationCounts({ env, userId })
	expect(byKey(counts)).toEqual({
		'cloud|success||': 1,
		'cloud|error||': 1,
		'cloud|success|ctx-b|offline': 1,
		'cloud|success|ctx-b|busy': 1,
		'cloud|success|ctx-a|rejected': 1,
		'context:ctx-a|success||': 1,
		'context:ctx-a|error||': 1,
		'local|success||': 1,
	})
	expect(counts.find((row) => row.ranOn === 'context:ctx-a')?.name).toBe(
		'build-box',
	)
})

test('a run moves its single contribution when it finishes again', async () => {
	const userId = uniqueUserId('moves')
	const handle = handleFor(userId, { metadata: local })
	await ensureRunRecordStarted({ env, handle })
	expect(await loadRunLocationCounts({ env, userId })).toEqual([])
	await finishRunRecord({ env, handle, status: 'error', error: new Error('x') })
	await finishRunRecord({ env, handle, status: 'success' })
	expect(byKey(await loadRunLocationCounts({ env, userId }))).toEqual({
		'local|success||': 1,
	})
})

test('location counts use the same 7 UTC day window as the Overview charts', async () => {
	const userId = uniqueUserId('window')
	const now = new Date()
	const today = Date.parse(now.toISOString().slice(0, 10) + 'T00:00:00.000Z')
	await finish(userId, {}, 'success', today + 60_000)
	await finish(userId, {}, 'success', today - 6 * dayMs + 60_000)
	await finish(userId, {}, 'success', today - 6 * dayMs - 60_000)
	expect(byKey(await loadRunLocationCounts({ env, userId, now }))).toEqual({
		'cloud|success||': 2,
	})
})

test('the v25 upgrade backfills retained finished runs once', async () => {
	const userId = uniqueUserId('backfill')
	await finish(userId, { metadata: onContext('ctx-a', 'build-box') })
	await finish(userId, { metadata: local }, 'error')
	await finish(userId, { metadata: fellBack('ctx-a', 'build-box', 'offline') })
	await finish(userId, { surface: 'export', idempotencyKey: 'export-key' })
	await runInDurableObject(runLogStub(userId), (instance: RunLog, state) => {
		const sql = state.storage.sql
		sql.exec(`DELETE FROM run_location_day_counts`)
		sql.exec(`UPDATE runs SET counted_location = NULL`)
		sql.exec(`UPDATE run_log_meta SET value = 24 WHERE key = 'schema_version'`)
		const proto = Object.getPrototypeOf(instance) as {
			initializeSchema: () => void
		}
		proto.initializeSchema.call(instance)
		// A second pass must not double count.
		proto.initializeSchema.call(instance)
	})
	expect(byKey(await loadRunLocationCounts({ env, userId }))).toEqual({
		'context:ctx-a|success||': 1,
		'local|error||': 1,
		'cloud|success|ctx-a|offline': 1,
	})
})

test('Activity ranOn filters runs by where they finished', async () => {
	const userId = uniqueUserId('activity')
	const cloud = await finish(userId, {})
	const fallback = await finish(userId, {
		metadata: fellBack('ctx-a', 'build-box', 'offline'),
	})
	const context = await finish(userId, {
		metadata: onContext('ctx-a', 'build-box'),
	})
	const localRun = await finish(userId, { metadata: local })
	const ids = async (ranOn: string) =>
		(await listRunRecords({ env, userId, filter: { ranOn } })).runs
			.map((run) => run.id)
			.sort()
	expect(await ids('cloud')).toEqual([cloud.id, fallback.id].sort())
	expect(await ids('local')).toEqual([localRun.id])
	expect(await ids('ctx-a')).toEqual([context.id])
	expect(await ids('ctx-missing')).toEqual([])
})

function invocationContext(userId: OwnerId): ApiInvocationContext {
	const personId = personIdFromStored(`person-${userId}`)
	return {
		env,
		callerContext: {
			baseUrl: 'https://kody.test',
			user: {
				userId: personId,
				email: 'person@example.com',
				personalOrgId: userId,
			},
			request: {
				org: { id: userId },
				credential: { kind: 'api-token', id: null },
				attribution: { kind: 'user', userId: personId },
				actor: { userId: personId },
			},
		},
		principal: { kind: 'token' },
	} as unknown as ApiInvocationContext
}

test('kody execute begins and finishes a RunLog record that ran on local', async () => {
	const userId = uniqueUserId('cli-local')
	const ctx = invocationContext(userId)
	const ops = localExecuteRunRecordOperationDefinitions
	const begun = (await ops.localExecuteRunBegin.handler({}, ctx)) as {
		runId: string
	}
	const running = await getRunRecord({ env, userId, runId: begun.runId })
	expect(running?.run).toMatchObject({
		surface: 'execute',
		status: 'running',
		metadata: { ranOn: { kind: 'local' } },
	})
	await ops.localExecuteRunFinish.handler(
		{
			runId: begun.runId,
			status: 'error',
			errorName: 'TypeError',
			errorMessage: 'bad input',
		},
		ctx,
	)
	const finished = await getRunRecord({ env, userId, runId: begun.runId })
	expect(finished?.run).toMatchObject({
		status: 'error',
		errorName: 'TypeError',
		errorMessage: 'bad input',
	})
	expect(formatRunRecord(finished!.run).metadata.ranOn).toEqual({
		kind: 'local',
		id: 'local',
		name: 'Local CLI',
	})
	expect(byKey(await loadRunLocationCounts({ env, userId }))).toEqual({
		'local|error||': 1,
	})
	await expect(
		ops.localExecuteRunFinish.handler(
			{ runId: begun.runId, status: 'success' },
			ctx,
		),
	).rejects.toThrow('already finished')
	await expect(
		ops.localExecuteRunHeartbeat.handler({ runId: begun.runId }, ctx),
	).rejects.toThrow('already finished')
	const cloudRun = await finish(userId, {})
	await expect(
		ops.localExecuteRunFinish.handler(
			{ runId: cloudRun.id, status: 'success' },
			ctx,
		),
	).rejects.toThrow('not found')
	await expect(
		ops.localExecuteRunHeartbeat.handler({ runId: cloudRun.id }, ctx),
	).rejects.toThrow('not found')
})

test('local execute heartbeat keeps a live long run running past 3 minutes, and dead CLIs still interrupt', async () => {
	const userId = uniqueUserId('cli-local-heartbeat')
	const ctx = invocationContext(userId)
	const ops = localExecuteRunRecordOperationDefinitions
	const begun = (await ops.localExecuteRunBegin.handler({}, ctx)) as {
		runId: string
	}
	const beat = (await ops.localExecuteRunHeartbeat.handler(
		{ runId: begun.runId },
		ctx,
	)) as { runId: string; staleAfter: string }
	expect(beat.runId).toBe(begun.runId)
	expect(Date.parse(beat.staleAfter)).toBeGreaterThan(Date.now() + 2 * 60_000)

	// Simulate a 4-minute live run whose heartbeat pushed stale_after ahead.
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			state.storage.sql.exec(
				`UPDATE runs SET started_at = ? WHERE id = ?`,
				new Date(
					Date.now() - runRecordStaleRunningTtlMsShortLived - 60_000,
				).toISOString(),
				begun.runId,
			)
			await instance.alarm()
		},
	)
	const stillRunning = await getRunRecord({ env, userId, runId: begun.runId })
	expect(stillRunning?.run).toMatchObject({
		status: 'running',
		finishedAt: null,
		errorName: null,
	})

	await ops.localExecuteRunFinish.handler(
		{ runId: begun.runId, status: 'success' },
		ctx,
	)
	const completed = await getRunRecord({ env, userId, runId: begun.runId })
	expect(completed?.run).toMatchObject({
		status: 'success',
		errorName: null,
	})
	expect(byKey(await loadRunLocationCounts({ env, userId }))).toEqual({
		'local|success||': 1,
	})

	// A dead CLI stops heartbeating and still heals to platform_interrupted.
	const dead = (await ops.localExecuteRunBegin.handler({}, ctx)) as {
		runId: string
	}
	await ops.localExecuteRunHeartbeat.handler({ runId: dead.runId }, ctx)
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			const expired = new Date(
				Date.now() - runRecordStaleRunningTtlMsShortLived - 10_000,
			).toISOString()
			state.storage.sql.exec(
				`UPDATE runs SET started_at = ?, stale_after = ? WHERE id = ?`,
				expired,
				new Date(Date.now() - 1_000).toISOString(),
				dead.runId,
			)
			await instance.alarm()
		},
	)
	const deadRun = await getRunRecord({ env, userId, runId: dead.runId })
	expect(deadRun?.run).toMatchObject({
		status: 'error',
		errorName: runRecordPlatformInterruptedErrorName,
	})
})

test('late localExecuteRunFinish replaces a platform_interrupted local run without double counting', async () => {
	const userId = uniqueUserId('cli-local-late-finish')
	const ctx = invocationContext(userId)
	const ops = localExecuteRunRecordOperationDefinitions
	const begun = (await ops.localExecuteRunBegin.handler({}, ctx)) as {
		runId: string
	}
	const startedAt = new Date(
		Date.now() - runRecordStaleRunningTtlMsShortLived - 40_000,
	).toISOString()
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			state.storage.sql.exec(
				`UPDATE runs SET started_at = ? WHERE id = ?`,
				startedAt,
				begun.runId,
			)
			await instance.alarm()
		},
	)
	const interrupted = await getRunRecord({ env, userId, runId: begun.runId })
	expect(interrupted?.run).toMatchObject({
		status: 'error',
		errorName: runRecordPlatformInterruptedErrorName,
	})
	expect(byKey(await loadRunLocationCounts({ env, userId }))).toEqual({
		'local|error||': 1,
	})

	await ops.localExecuteRunFinish.handler(
		{ runId: begun.runId, status: 'success' },
		ctx,
	)
	const finished = await getRunRecord({ env, userId, runId: begun.runId })
	expect(finished?.run).toMatchObject({
		status: 'success',
		errorName: null,
		errorMessage: null,
	})
	expect(finished?.run.durationMs).toBeGreaterThanOrEqual(
		runRecordStaleRunningTtlMsShortLived + 35_000,
	)
	expect(byKey(await loadRunLocationCounts({ env, userId }))).toEqual({
		'local|success||': 1,
	})

	// Once genuinely finished, another finish is still rejected.
	await expect(
		ops.localExecuteRunFinish.handler(
			{ runId: begun.runId, status: 'error', errorMessage: 'late retry' },
			ctx,
		),
	).rejects.toThrow('already finished')
})

test('imported runs count on the destination once, even when imported again', async () => {
	const source = uniqueUserId('import-source')
	const destination = uniqueUserId('import-destination')
	await finish(source, { metadata: local })
	const runs = await runInDurableObject(
		runLogStub(source),
		(_instance: RunLog, state) =>
			state.storage.sql.exec(`SELECT * FROM runs`).toArray(),
	)
	await runInDurableObject(
		runLogStub(destination),
		async (instance: RunLog, state) => {
			expect(await state.storage.getAlarm()).toBeNull()
			expect(await instance.importRunHistory({ runs, logs: [] })).toEqual({
				imported: 1,
			})
			expect(await state.storage.getAlarm()).toBeTypeOf('number')
			expect(await instance.importRunHistory({ runs, logs: [] })).toEqual({
				imported: 0,
			})
		},
	)
	expect(
		byKey(await loadRunLocationCounts({ env, userId: destination })),
	).toEqual({ 'local|success||': 1 })
})

test('running and queued jobs report execution context ranOn before finishing and update on cloud fallback', async () => {
	const userId = uniqueUserId('running-job-ran-on')
	const handle = handleFor(userId, { surface: 'job', name: 'sync-job' })
	await ensureRunRecordStarted({ env, handle })

	const tookContext = {
		id: 'ec_studio',
		name: 'Studio Mac',
		attempts: [
			{ target: 'ec_studio', name: 'Studio Mac', outcome: 'ran' as const },
		],
		fellBackToCloud: false,
	}
	handle.context.metadata = {
		...handle.context.metadata,
		executionContext: tookContext,
	}
	expect(await updateRunningRunRecordMetadata({ env, handle })).toBe(true)

	const whileRunning = await listRunRecords({
		env,
		userId,
		filter: {
			surface: 'job',
			status: 'running',
			executionContextId: 'ec_studio',
		},
	})
	expect(whileRunning.runs).toHaveLength(1)
	expect(
		formatRunRecord(whileRunning.runs[0]!).metadata?.['ranOn'],
	).toMatchObject({
		kind: 'context',
		id: 'ec_studio',
		name: 'Studio Mac',
	})

	// If the machine drops the run unstarted and routing moves to Kody cloud,
	// the running record updates to cloud with fellBackToCloud: true.
	handle.context.metadata = {
		...handle.context.metadata,
		executionContext: {
			id: 'ec_studio',
			name: 'Studio Mac',
			attempts: [
				{ target: 'ec_studio', name: 'Studio Mac', outcome: 'lost' as const },
			],
			fellBackToCloud: true,
		},
	}
	expect(await updateRunningRunRecordMetadata({ env, handle })).toBe(true)
	const afterFallback = await getRunRecord({ env, userId, runId: handle.id })
	expect(formatRunRecord(afterFallback!.run).metadata?.['ranOn']).toMatchObject(
		{
			kind: 'cloud',
			id: 'cloud',
			name: 'Kody cloud',
			fellBackToCloud: true,
		},
	)

	// A queued job (whenOffline: 'queue') also reports its target context while waiting.
	const queuedHandle = handleFor(userId, { surface: 'job', name: 'queued-job' })
	await ensureRunRecordStarted({ env, handle: queuedHandle })
	queuedHandle.context.metadata = {
		...queuedHandle.context.metadata,
		executionContext: {
			id: 'ec_studio',
			name: 'Studio Mac',
			attempts: [
				{
					target: 'ec_studio',
					name: 'Studio Mac',
					outcome: 'offline' as const,
				},
				{
					target: 'ec_studio',
					name: 'Studio Mac',
					outcome: 'queued' as const,
				},
			],
			fellBackToCloud: false,
		},
	}
	expect(
		await updateRunningRunRecordMetadata({ env, handle: queuedHandle }),
	).toBe(true)
	const queuedRecord = await getRunRecord({
		env,
		userId,
		runId: queuedHandle.id,
	})
	expect(formatRunRecord(queuedRecord!.run).metadata?.['ranOn']).toMatchObject({
		kind: 'context',
		id: 'ec_studio',
		name: 'Studio Mac',
	})
})

test('webhook delivery stores executionContext while running and on completion and matches executionContextId filter', async () => {
	const userId = uniqueUserId('webhook-ec-ran-on')
	const endpoint = {
		id: 'wh_ep_1',
		userId,
		packageId: 'pkg_wh_1',
		webhookName: 'github',
	}
	const deliveryId = `wh_del_${crypto.randomUUID()}`
	const receivedAt = new Date().toISOString()
	const delivery = {
		endpoint,
		kodyId: 'demo/webhook',
		deliveryId,
		payloadBytes: 42,
		receivedAt,
	}
	const executionContext = {
		id: 'ec_studio',
		name: 'Studio Mac',
		attempts: [
			{ target: 'ec_studio', name: 'Studio Mac', outcome: 'ran' as const },
		],
		fellBackToCloud: false,
	}

	expect(
		await startAckWebhookDeliveryAttempt({ env, delivery, attempts: 1 }),
	).toBe(true)
	expect(
		await updateAckWebhookDeliveryExecutionContext({
			env,
			delivery,
			attempts: 1,
			executionContext,
		}),
	).toBe(true)

	const runningList = await listRunRecords({
		env,
		userId,
		filter: { surface: 'webhook', executionContextId: 'ec_studio' },
	})
	expect(runningList.runs).toHaveLength(1)
	expect(
		formatRunRecord(runningList.runs[0]!).metadata?.['ranOn'],
	).toMatchObject({
		kind: 'context',
		id: 'ec_studio',
		name: 'Studio Mac',
	})

	await recordWebhookDelivery({
		env,
		endpoint,
		kodyId: 'demo/webhook',
		outcome: 'delivered',
		httpStatus: 202,
		payloadBytes: 42,
		invocationId: deliveryId,
		attempts: 1,
		startedAt: receivedAt,
		receivedAt,
		executionContext,
		requirePersistence: true,
	})

	const finishedList = await listRunRecords({
		env,
		userId,
		filter: { surface: 'webhook', executionContextId: 'ec_studio' },
	})
	expect(finishedList.runs).toHaveLength(1)
	expect(finishedList.runs[0]!.status).toBe('success')
	expect(
		formatRunRecord(finishedList.runs[0]!).metadata?.['ranOn'],
	).toMatchObject({
		kind: 'context',
		id: 'ec_studio',
		name: 'Studio Mac',
	})
	const finishedGet = await getRunRecord({ env, userId, runId: deliveryId })
	expect(formatRunRecord(finishedGet!.run).metadata?.['ranOn']).toMatchObject({
		kind: 'context',
		id: 'ec_studio',
		name: 'Studio Mac',
	})
})

test('updateRunningRunRecordMetadata preserves recorded external writes on running workflow rows', async () => {
	const userId = uniqueUserId('running-external-writes')
	const workflowId = 'wf-preserve-writes'
	const handle = handleFor(userId, {
		surface: 'workflow',
		workflowId,
		name: 'deploy',
		metadata: { workflowName: 'deploy', step: 'publish' },
	})
	await ensureRunRecordStarted({ env, handle })
	const write = {
		method: 'POST',
		target: 'https://hooks.example.test/notify',
		status: 200,
		at: '2026-12-25T00:00:00.000Z',
	}
	await recordRunExternalWrite({ env, userId, runId: handle.id, write })

	handle.context.metadata = {
		...handle.context.metadata,
		executionContext: {
			id: 'ec_studio',
			name: 'Studio Mac',
			attempts: [{ target: 'ec_studio', name: 'Studio Mac', outcome: 'ran' }],
			fellBackToCloud: false,
		},
	}
	await updateRunningRunRecordMetadata({ env, handle })

	expect(
		await readWorkflowStepExternalWrites({
			env,
			userId,
			workflowId,
			runId: handle.id,
		}),
	).toEqual({ count: 1, writes: [write] })
	const row = await getRunRecord({ env, userId, runId: handle.id })
	expect(formatRunRecord(row!.run).metadata?.['ranOn']).toMatchObject({
		kind: 'context',
		id: 'ec_studio',
		name: 'Studio Mac',
	})
})
