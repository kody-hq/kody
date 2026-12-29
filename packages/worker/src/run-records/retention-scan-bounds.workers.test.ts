import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import type { RunLog } from './run-log-do.ts'
import { seedRunLogMeta } from './run-log-meta-test-seed.ts'
import {
	beginRunRecord,
	claimPackageInvocationRecord,
	ensureRunRecordStarted,
	finishPackageInvocationRecord,
	finishRunRecord,
	getSqlBillingStats,
} from './service.ts'
import {
	runRecordMaxRunsPerUser,
	runRecordRetentionMinPassIntervalMs,
} from './types.ts'

const ledgerRows = 20_000
const workflowProjectionRows = 3_000
/** Per-pass budget that does not grow with table size. */
const maxRowsReadPerPass = 500

function runLogStub(userId: string) {
	const namespace = env.RUN_LOG as DurableObjectNamespace<RunLog>
	return namespace.get(namespace.idFromName(userId))
}

/** A busy account: full run cap, months of ledger rows, finished workflows. */
async function seedBusyRunLog(userId: string) {
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			const sql = state.storage.sql
			const now = Date.now()
			const spanMs = 80 * 24 * 60 * 60 * 1000
			for (let index = 0; index < ledgerRows; index += 1) {
				const at = new Date(now - (index / ledgerRows) * spanMs).toISOString()
				sql.exec(
					`INSERT INTO package_invocation_ledger (
					id, token_id, package_id, package_kody_id, export_name,
					idempotency_key, request_hash, status, response_json,
					created_at, updated_at
				) VALUES (?, 'token', 'pkg', 'kody', 'handler', ?, 'hash', ?, '{}', ?, ?)`,
					`ledger-${index}`,
					`key-${index}`,
					index % 50 === 0 ? 'failed' : 'completed',
					at,
					at,
				)
			}
			for (let index = 0; index < runRecordMaxRunsPerUser; index += 1) {
				const at = new Date(now - index * 60_000).toISOString()
				sql.exec(
					`INSERT INTO runs (
					id, surface, status, started_at, finished_at, metadata_json,
					created_at, updated_at
				) VALUES (?, 'execute', 'success', ?, ?, '{}', ?, ?)`,
					`run-${index}`,
					at,
					at,
					at,
					at,
				)
			}
			for (let index = 0; index < workflowProjectionRows; index += 1) {
				const at = new Date(now - index * 600_000).toISOString()
				sql.exec(
					`INSERT INTO workflow_projections (
					id, binding_name, source_type, workflow_name, idempotency_key,
					run_at, status, created_at, updated_at, completed_at
				) VALUES (?, 'BINDING', 'inline', 'flow', ?, ?, 'complete', ?, ?, ?)`,
					`workflow-${index}`,
					`workflow-key-${index}`,
					at,
					at,
					at,
					at,
				)
			}
			seedRunLogMeta(instance, {
				runCount: runRecordMaxRunsPerUser,
				finishesSinceRetention: 0,
			})
		},
	)
}

async function rowsReadDuring(userId: string, work: () => Promise<unknown>) {
	const before = await getSqlBillingStats({
		env,
		userId: ownerIdFromStored(userId),
	})
	await work()
	const after = await getSqlBillingStats({
		env,
		userId: ownerIdFromStored(userId),
	})
	const beforeBySql = new Map(
		before.statements.map((statement) => [statement.sql, statement.rowsRead]),
	)
	const largest = after.statements
		.map((statement) => ({
			sql: statement.sql,
			rowsRead: statement.rowsRead - (beforeBySql.get(statement.sql) ?? 0),
		}))
		.sort((a, b) => b.rowsRead - a.rowsRead)[0]
	return { total: after.rowsReadTotal - before.rowsReadTotal, largest }
}

test('execute at the retention cap keeps indexed filters and bounds write amplification', async () => {
	const userId = 'bounded-execute-writes'
	const owner = ownerIdFromStored(userId)
	const stub = runLogStub(userId)
	await runInDurableObject(stub, (instance: RunLog, state) => {
		const sql = state.storage.sql
		const at = new Date(Date.now() - 60_000).toISOString()
		sql.exec(
			`WITH RECURSIVE seq(n) AS (
			SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < ?
		) INSERT INTO runs (id, surface, status, started_at, finished_at, created_at, updated_at)
			SELECT 'old-' || n, 'execute', 'success', ?, ?, ?, ? FROM seq`,
			runRecordMaxRunsPerUser,
			at,
			at,
			at,
			at,
		)
		seedRunLogMeta(instance, {
			runCount: runRecordMaxRunsPerUser,
			finishesSinceRetention: 0,
		})
		for (const field of [
			'job_id',
			'package_id',
			'started_by_user_id',
			'name',
		]) {
			const query = `SELECT id FROM runs WHERE ${field} = ? ORDER BY started_at DESC, id DESC LIMIT 25`
			const plan = sql
				.exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, 'missing')
				.toArray()
			expect(plan.map((row) => row.detail).join(' ')).toMatch(
				/SEARCH runs USING COVERING INDEX/,
			)
			const cursor = sql.exec(query, 'missing')
			expect(cursor.toArray()).toEqual([])
			expect(cursor.rowsRead).toBeLessThan(3)
		}
	})
	const before = await getSqlBillingStats({ env, userId: owner })
	const runs = 64
	for (let i = 0; i < runs; i++) {
		await finishRunRecord({
			env,
			handle: beginRunRecord({
				env,
				userId: owner,
				context: { surface: 'execute', name: 'bounded' },
			}),
			status: 'success',
		})
	}
	const after = await getSqlBillingStats({ env, userId: owner })
	const writes = (after.rowsWrittenTotal - before.rowsWrittenTotal) / runs
	const reads = (after.rowsReadTotal - before.rowsReadTotal) / runs
	// Previously 34.19 writes and 29.49 reads per run on this fixture.
	expect(writes).toBeLessThan(24)
	expect(reads).toBeLessThan(35)
	const overview = await stub.dashboardBuckets({
		since: new Date(Date.now() - 86_400_000).toISOString(),
		until: new Date().toISOString(),
	})
	expect(overview.buckets.every((bucket) => bucket.status === 'success')).toBe(
		true,
	)
	expect(overview.buckets.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(
		runs,
	)
})

test('live dashboard counts coexist with legacy buckets and exclude guest imports', async () => {
	const id = 'live-counts'
	const stub = runLogStub(id)
	const at = new Date().toISOString()
	const row = {
		surface: 'execute',
		status: 'running',
		started_at: at,
		created_at: at,
		updated_at: at,
	}
	await runInDurableObject(stub, (_, state) => {
		const sql = state.storage.sql
		sql.exec(
			`INSERT INTO runs (id,surface,status,started_at,created_at,updated_at) VALUES ('legacy','execute','running',?,?,?)`,
			at,
			at,
			at,
		)
		sql.exec(
			`INSERT INTO run_day_counts VALUES (?, 'execute', 'running', 1)`,
			at.slice(0, 10),
		)
	})
	await stub.importRunHistory({
		runs: [{ ...row, id: 'guest', live_dashboard: 1 }],
		logs: [],
	})
	const handle = beginRunRecord({
		env,
		userId: ownerIdFromStored(id),
		context: { surface: 'execute' },
	})
	if (!handle) throw new Error('Missing handle')
	await ensureRunRecordStarted({ env, handle })
	const running = async () =>
		(
			await stub.dashboardBuckets({
				since: at,
				until: new Date().toISOString(),
			})
		).buckets
			.filter((b) => b.status === 'running')
			.reduce((n, b) => n + b.count, 0)
	expect(await running()).toBe(2)
	await finishRunRecord({ env, handle, status: 'success' })
	expect(await running()).toBe(1)
	await stub.deleteRunIfRunning({ runId: 'legacy' })
	expect(await running()).toBe(0)
})

test('retention passes and hot writes read a bounded number of rows on a busy RunLog', async () => {
	const userId = 'retention-scan-bounds'
	await seedBusyRunLog(userId)
	const owner = ownerIdFromStored(userId)

	const alarmPass = await rowsReadDuring(userId, () =>
		runInDurableObject(runLogStub(userId), (instance: RunLog) =>
			instance.alarm(),
		),
	)
	expect(alarmPass.total).toBeLessThan(maxRowsReadPerPass)

	const finish = await rowsReadDuring(userId, () =>
		finishRunRecord({
			env,
			handle: beginRunRecord({
				env,
				userId: owner,
				context: { surface: 'execute', name: 'bounded' },
			}),
			status: 'success',
		}),
	)
	expect(finish.total).toBeLessThan(maxRowsReadPerPass)

	const invocation = await rowsReadDuring(userId, async () => {
		const claimed = await claimPackageInvocationRecord({
			env,
			userId: owner,
			context: {
				surface: 'export',
				packageId: 'pkg',
				name: 'handler',
				idempotencyKey: 'fresh-key',
			},
			invocation: {
				id: crypto.randomUUID(),
				tokenId: 'token',
				packageId: 'pkg',
				packageKodyId: 'kody',
				exportName: 'handler',
				idempotencyKey: 'fresh-key',
				requestHash: 'hash',
				source: null,
				topic: null,
			},
			staleBefore: new Date(0).toISOString(),
		})
		if (claimed.outcome !== 'claimed') throw new Error('expected a claim')
		await finishPackageInvocationRecord({
			env,
			userId: owner,
			handle: claimed.handle,
			invocationId: claimed.invocationId,
			claimUpdatedAt: claimed.claimUpdatedAt,
			ledgerStatus: 'completed',
			responseJson: '{}',
			status: 'success',
		})
	})
	expect(invocation.total).toBeLessThan(maxRowsReadPerPass)
})

test('a retention pass never schedules the next one sooner than the pass interval', async () => {
	const userId = 'retention-pass-interval'
	await seedBusyRunLog(userId)
	await runInDurableObject(
		runLogStub(userId),
		async (instance: RunLog, state) => {
			const passStartedAt = Date.now()
			await instance.alarm()
			// Over the cap again: the next run wants an immediate eviction pass.
			await finishRunRecord({
				env,
				handle: beginRunRecord({
					env,
					userId: ownerIdFromStored(userId),
					context: { surface: 'execute', name: 'over-cap' },
				}),
				status: 'success',
			})
			const alarmAt = await state.storage.getAlarm()
			expect(alarmAt).not.toBeNull()
			expect(alarmAt!).toBeGreaterThanOrEqual(
				passStartedAt + runRecordRetentionMinPassIntervalMs,
			)
		},
	)
})
