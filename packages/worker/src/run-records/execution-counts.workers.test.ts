import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { RunLog } from './run-log-do.ts'
import {
	beginRunRecord,
	finishRunRecord,
	loadExecutionCounts,
	loadPlatformOrgExecutionCountsSlice,
} from './service.ts'

function runLogStub(userId: string) {
	const namespace = env.RUN_LOG as DurableObjectNamespace<RunLog>
	return namespace.get(namespace.idFromName(userId))
}

async function finishOne(input: {
	userId: string
	surface:
		| 'execute'
		| 'job'
		| 'workflow'
		| 'webhook'
		| 'subscription'
		| 'app_fetch'
		| 'app_realtime'
		| 'export'
	status: 'success' | 'error'
	startedAt: string
	finishedAt: string
	parentRunId?: string | null
	metadata?: Record<string, unknown>
}) {
	const handle = await beginRunRecord({
		env,
		userId: ownerIdFromStored(input.userId),
		context: {
			surface: input.surface,
			parentRunId: input.parentRunId ?? null,
			metadata: input.metadata,
		},
		startedAt: input.startedAt,
	})
	expect(handle).not.toBeNull()
	await finishRunRecord({
		env,
		handle,
		status: input.status,
		finishedAt: input.finishedAt,
	})
	return handle!
}

test('counts cloud, connected machine, and CLI local executions durably without double counting child runs or exports', async () => {
	const userId = 'exec-counts-locations'
	const owner = ownerIdFromStored(userId)
	const day = '2026-09-10'

	// Cloud execute (100ms)
	const cloudHandle = await finishOne({
		userId,
		surface: 'execute',
		status: 'success',
		startedAt: `${day}T10:00:00.000Z`,
		finishedAt: `${day}T10:00:00.100Z`,
	})

	// Connected machine execute (250ms)
	await finishOne({
		userId,
		surface: 'execute',
		status: 'success',
		startedAt: `${day}T11:00:00.000Z`,
		finishedAt: `${day}T11:00:00.250Z`,
		metadata: {
			executionContext: {
				id: 'ctx-laptop',
				name: 'Kent Laptop',
				attempts: [
					{ target: 'ctx-laptop', name: 'Kent Laptop', outcome: 'ran' },
				],
				fellBackToCloud: false,
			},
		},
	})

	// Connected machine fallback to cloud (300ms): counts ONCE as cloud
	await finishOne({
		userId,
		surface: 'execute',
		status: 'error',
		startedAt: `${day}T12:00:00.000Z`,
		finishedAt: `${day}T12:00:00.300Z`,
		metadata: {
			executionContext: {
				id: 'cloud',
				name: 'Kody cloud',
				attempts: [
					{ target: 'ctx-laptop', name: 'Kent Laptop', outcome: 'offline' },
					{ target: 'cloud', outcome: 'ran' },
				],
				fellBackToCloud: true,
			},
		},
	})

	// CLI local execute (150ms)
	await finishOne({
		userId,
		surface: 'execute',
		status: 'success',
		startedAt: `${day}T13:00:00.000Z`,
		finishedAt: `${day}T13:00:00.150Z`,
		metadata: {
			ranOn: { kind: 'local' },
		},
	})

	// Top-level job on cloud (400ms)
	await finishOne({
		userId,
		surface: 'job',
		status: 'success',
		startedAt: `${day}T14:00:00.000Z`,
		finishedAt: `${day}T14:00:00.400Z`,
	})

	// Nested child run and saved-package export: must NOT be counted
	await finishOne({
		userId,
		surface: 'execute',
		status: 'success',
		startedAt: `${day}T10:00:00.010Z`,
		finishedAt: `${day}T10:00:00.050Z`,
		parentRunId: cloudHandle.id,
	})
	await finishOne({
		userId,
		surface: 'export',
		status: 'success',
		startedAt: `${day}T10:00:00.020Z`,
		finishedAt: `${day}T10:00:00.060Z`,
	})

	const counts = await loadExecutionCounts({
		env,
		userId: owner,
		query: { since: day, until: day, granularity: 'day' },
	})

	expect(counts.countsSince).toBeNull()
	expect(counts.lifetime.total).toBe(5)
	expect(counts.lifetime.success).toBe(4)
	expect(counts.lifetime.error).toBe(1)
	expect(counts.lifetime.totalDurationMs).toBe(1200)

	expect(counts.lifetime.byLocationKind.cloud).toEqual({
		total: 3,
		success: 2,
		error: 1,
		totalDurationMs: 800,
	})
	expect(counts.lifetime.byLocationKind.context).toEqual({
		total: 1,
		success: 1,
		error: 0,
		totalDurationMs: 250,
	})
	expect(counts.lifetime.byLocationKind.local).toEqual({
		total: 1,
		success: 1,
		error: 0,
		totalDurationMs: 150,
	})
	expect(counts.lifetime.bySurface.execute?.total).toBe(4)
	expect(counts.lifetime.bySurface.job?.total).toBe(1)

	// Filtering by ranOn='context' isolates connected machines
	const contextOnly = await loadExecutionCounts({
		env,
		userId: owner,
		query: { since: day, until: day, ranOn: 'context' },
	})
	expect(contextOnly.lifetime.total).toBe(1)
	expect(contextOnly.lifetime.byRanOn).toEqual([
		{
			ranOn: 'context:ctx-laptop',
			kind: 'context',
			total: 1,
			success: 1,
			error: 0,
			totalDurationMs: 250,
		},
	])

	// Platform slice strips per-org context IDs
	const slice = await loadPlatformOrgExecutionCountsSlice({
		env,
		userId: owner,
		sinceDay: day,
		sinceMonthDay: '2026-09-01',
	})
	expect(slice).not.toBeNull()
	expect(JSON.stringify(slice)).not.toContain('ctx-laptop')
	expect(slice!.lifetime.reduce((sum, r) => sum + r.count, 0)).toBe(5)
})

test('retries and late finishes update a single run contribution in place without double counting', async () => {
	const userId = 'exec-counts-idempotent'
	const owner = ownerIdFromStored(userId)
	const day = '2026-09-11'

	const handle = await beginRunRecord({
		env,
		userId: owner,
		context: {
			surface: 'execute',
			metadata: {
				executionContext: {
					id: 'ctx-box',
					name: 'Box',
					attempts: [{ target: 'ctx-box', name: 'Box', outcome: 'ran' }],
					fellBackToCloud: false,
				},
			},
		},
		startedAt: `${day}T09:00:00.000Z`,
	})
	expect(handle).not.toBeNull()

	// First finish: error after 500ms
	await finishRunRecord({
		env,
		handle,
		status: 'error',
		finishedAt: `${day}T09:00:00.500Z`,
	})
	// Duplicate / late finish on the same runId: success after 700ms
	await finishRunRecord({
		env,
		handle,
		status: 'success',
		finishedAt: `${day}T09:00:00.700Z`,
	})

	const counts = await loadExecutionCounts({
		env,
		userId: owner,
		query: { since: day, until: day },
	})
	expect(counts.lifetime.total).toBe(1)
	expect(counts.lifetime.success).toBe(1)
	expect(counts.lifetime.error).toBe(0)
	expect(counts.lifetime.totalDurationMs).toBe(700)
})

test('durable execution counts survive 30-day run history retention pruning', async () => {
	const userId = 'exec-counts-survives-retention'
	const owner = ownerIdFromStored(userId)
	const oldDay = '2025-01-15'

	await finishOne({
		userId,
		surface: 'execute',
		status: 'success',
		startedAt: `${oldDay}T12:00:00.000Z`,
		finishedAt: `${oldDay}T12:00:00.200Z`,
		metadata: {
			executionContext: {
				id: 'ctx-old',
				name: 'Old Box',
				attempts: [{ target: 'ctx-old', name: 'Old Box', outcome: 'ran' }],
				fellBackToCloud: false,
			},
		},
	})

	// Run retention alarm, which evicts the >30d old run row and prunes run_day_counts
	await runInDurableObject(runLogStub(userId), async (instance: RunLog) => {
		await instance.alarm()
	})

	// Confirm the raw run row was evicted, yet durable lifetime + monthly counts remain
	const remainingRuns = await runInDurableObject(
		runLogStub(userId),
		(_instance: RunLog, state) =>
			state.storage.sql
				.exec<{ c: number }>(`SELECT COUNT(*) AS c FROM runs`)
				.one().c,
	)
	expect(remainingRuns).toBe(0)

	const counts = await loadExecutionCounts({
		env,
		userId: owner,
		query: { since: '2025-01-01', until: '2025-01-31', granularity: 'month' },
	})
	expect(counts.lifetime.total).toBe(1)
	expect(counts.lifetime.byLocationKind.context.total).toBe(1)
	expect(counts.lifetime.totalDurationMs).toBe(200)
	expect(counts.window.buckets).toHaveLength(1)
	expect(counts.window.buckets[0]?.bucket).toBe('2025-01')
	expect(counts.window.buckets[0]?.total).toBe(1)
})

test('warm v27 to v28 migration backfills durable execution counts from retained runs and sets countsSince', async () => {
	const userId = 'exec-counts-v28-backfill'
	const owner = ownerIdFromStored(userId)

	// Simulate a warm v27 RunLog with retained finished runs and no counted_execution yet
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			const sql = state.storage.sql
			sql.exec(`DELETE FROM execution_counts_lifetime`)
			sql.exec(`DELETE FROM execution_day_counts`)
			sql.exec(`DELETE FROM run_log_meta WHERE key = 'execution_counts_since'`)
			sql.exec(
				`INSERT INTO runs (
					id, surface, status, started_at, finished_at, duration_ms,
					metadata_json, created_at, updated_at, counted_execution
				) VALUES (
					'legacy-export-0', 'export', 'success',
					'2026-08-01T10:00:00.000Z', '2026-08-01T10:00:00.100Z', 100,
					'{}',
					'2026-08-01T10:00:00.000Z', '2026-08-01T10:00:00.100Z', NULL
				)`,
			)
			sql.exec(
				`INSERT INTO runs (
					id, surface, status, started_at, finished_at, duration_ms,
					metadata_json, created_at, updated_at, counted_execution
				) VALUES (
					'legacy-run-1', 'execute', 'success',
					'2026-08-20T10:00:00.000Z', '2026-08-20T10:00:00.350Z', 350,
					'{"ranOn":{"kind":"local"}}',
					'2026-08-20T10:00:00.000Z', '2026-08-20T10:00:00.350Z', NULL
				)`,
			)
			sql.exec(
				`INSERT OR REPLACE INTO run_log_meta (key, value) VALUES ('schema_version', 27)`,
			)
			;(
				instance as unknown as { initializeSchema: () => void }
			).initializeSchema()
		},
	)

	const counts = await loadExecutionCounts({
		env,
		userId: owner,
		query: { since: '2026-08-01', until: '2026-08-31' },
	})
	expect(counts.countsSince).toBe('2026-08-20')
	expect(counts.lifetime.total).toBe(1)
	expect(counts.lifetime.byLocationKind.local.total).toBe(1)
	expect(counts.lifetime.totalDurationMs).toBe(350)
})
