import { env } from 'cloudflare:workers'
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { expect, test, vi } from 'vitest'
import type { RunLog, RunLogEntryInput, RunLogRowInput } from './run-log-do.ts'
import { seedRunLogMeta } from './run-log-meta-test-seed.ts'
import {
	runRecordMaxRunsPerUser,
	runRecordPlatformInterruptedErrorName,
	runRecordRetentionEveryNFinishes,
} from './types.ts'

/** The `runs` column each run field is stored in, when a finish may change it. */
const changeableColumns = {
	surface: ['surface', 'job'],
	name: ['name', 'other-name'],
	package_id: ['packageId', 'pkg-2'],
	package_kody_id: ['kodyId', 'kody-2'],
	source_id: ['sourceId', 'source-2'],
	published_commit: ['publishedCommit', 'commit-2'],
	storage_id: ['storageId', 'storage-2'],
	job_id: ['jobId', 'job-2'],
	workflow_id: ['workflowId', 'workflow-2'],
	invocation_id: ['invocationId', 'invocation-2'],
	session_id: ['sessionId', 'session-2'],
	idempotency_key: ['idempotencyKey', 'key-2'],
	parent_run_id: ['parentRunId', 'run-parent'],
	started_at: ['startedAt', new Date(Date.now() - 30_000).toISOString()],
	started_by_user_id: [
		'startedBy',
		{ userId: 'user-2', username: 'second', client: 'mcp', label: null },
	],
} as const satisfies Record<string, [keyof RunLogRowInput, unknown]>

function runRow(id: string, overrides: Partial<RunLogRowInput> = {}) {
	const now = new Date().toISOString()
	return {
		id,
		surface: 'execute',
		status: 'running',
		name: 'nightly',
		packageId: 'pkg-1',
		kodyId: 'kody-1',
		sourceId: null,
		publishedCommit: null,
		storageId: null,
		jobId: 'job-1',
		workflowId: null,
		invocationId: null,
		sessionId: null,
		idempotencyKey: null,
		parentRunId: null,
		startedAt: now,
		finishedAt: null,
		durationMs: null,
		errorName: null,
		errorMessage: null,
		startedBy: {
			userId: 'user-1',
			username: 'first',
			client: 'mcp',
			label: null,
		},
		metadataJson: '{}',
		createdAt: now,
		updatedAt: now,
		...overrides,
	} as RunLogRowInput
}

function logLines(count: number): Array<RunLogEntryInput> {
	return Array.from({ length: count }, (_, index) => ({
		sequence: index,
		level: 'info',
		message: `line ${index}`,
		fieldsJson: null,
	}))
}

function runLogStub(name: string) {
	const namespace = env.RUN_LOG as DurableObjectNamespace<RunLog>
	return namespace.get(namespace.idFromName(name))
}

async function withRunLog(
	name: string,
	work: (runLog: RunLog, sql: SqlStorage) => Promise<void>,
) {
	await runInDurableObject(runLogStub(name), (instance: RunLog, state) =>
		work(instance, state.storage.sql),
	)
}

/** One run's stored count columns next to the tables they must agree with. */
function countState(sql: SqlStorage, runId: string) {
	return {
		run: sql
			.exec(
				`SELECT status, log_count AS logCount,
					(SELECT COUNT(*) FROM run_logs WHERE run_id = runs.id) AS logRows,
					json_extract(counted_location, '$[2]') AS location,
					json_extract(counted_execution, '$[3]') AS execution
				FROM runs WHERE id = ?`,
				runId,
			)
			.toArray()[0],
		...Object.fromEntries(
			[
				'run_day_counts',
				'run_location_day_counts',
				'execution_counts_lifetime',
				'execution_day_counts',
			].map((table) => [
				table,
				sql
					.exec<{ status: string; count: number }>(
						`SELECT status, count FROM ${table}`,
					)
					.toArray()
					.map((row) => `${row.count} ${row.status}`),
			]),
		),
	}
}

/** What `countState` returns when the only run finished and counts once. */
function countedOnce(status: 'success' | 'error', logs: number) {
	return {
		run: {
			status,
			logCount: logs,
			logRows: logs,
			location: status,
			execution: status,
		},
		run_day_counts: [`1 ${status}`],
		run_location_day_counts: [`1 ${status}`],
		execution_counts_lifetime: [`1 ${status}`],
		execution_day_counts: [`1 ${status}`],
	}
}

function seedFinishedRuns(sql: SqlStorage, count: number) {
	const now = Date.now()
	for (let index = 0; index < count; index += 1) {
		const at = new Date(now - (index + 1) * 1000).toISOString()
		sql.exec(
			`INSERT INTO runs (
				id, surface, status, started_at, finished_at, created_at, updated_at
			) VALUES (?, 'execute', 'success', ?, ?, ?, ?)`,
			`seed-${index}`,
			at,
			at,
			at,
			at,
		)
	}
}

function storedRuns(sql: SqlStorage) {
	return sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM runs`).one().n
}

/** Rows written so far by statements that begin with `prefix`. */
async function rowsWrittenBy(runLog: RunLog, prefix: string) {
	const { statements } = await runLog.getSqlBillingStats()
	return statements
		.filter(({ sql }) => sql.startsWith(prefix))
		.reduce((total, { rowsWritten }) => total + rowsWritten, 0)
}

test('finishing a run writes its row and one index entry, not every index', async () => {
	await withRunLog('finish-row-writes', async (runLog) => {
		const run = runRow('run-writes')
		await runLog.startRun({ run })
		const before = await rowsWrittenBy(runLog, 'INSERT INTO runs')
		await runLog.finishRun({ run: { ...run, status: 'success' }, logs: [] })
		// Rows written cost 1,000 times as much as rows read.
		expect(await rowsWrittenBy(runLog, 'INSERT INTO runs')).toBe(before + 2)
	})
})

test('an empty retention backoff is not rewritten on every run', async () => {
	await withRunLog('backoff-row-writes', async (runLog, sql) => {
		const backoff = () =>
			sql
				.exec<{ value: number }>(
					`SELECT value FROM run_log_meta WHERE key = 'retention_empty_backoff_ms'`,
				)
				.toArray()[0]?.value ?? 0
		const runOnce = async (id: string) => {
			const run = runRow(id)
			await runLog.startRun({ run })
			await runLog.finishRun({ run: { ...run, status: 'success' }, logs: [] })
		}
		const reset = 'UPDATE run_log_meta SET value = 0'
		await runOnce('run-empty')
		expect(await rowsWrittenBy(runLog, reset)).toBe(0)

		sql.exec(
			`INSERT OR REPLACE INTO run_log_meta (key, value)
			VALUES ('retention_empty_backoff_ms', 15000)`,
		)
		await runOnce('run-reset')
		expect(backoff()).toBe(0)
		expect(await rowsWrittenBy(runLog, reset)).toBe(1)
	})
})

test('a finish stores every changed column, indexed or not', async () => {
	await withRunLog('finish-changed-columns', async (runLog, sql) => {
		const indexed = new Set(
			sql
				.exec<{ name: string }>(
					`SELECT DISTINCT info.name AS name
					FROM pragma_index_list('runs') AS list, pragma_index_info(list.name) AS info`,
				)
				.toArray()
				.map((row) => row.name),
		)
		// Covered by the assertions below: `id` never changes, `status` always may.
		indexed.delete('id')
		indexed.delete('status')
		expect(Object.keys(changeableColumns)).toEqual(
			expect.arrayContaining([...indexed]),
		)

		for (const [column, [field, value]] of Object.entries(changeableColumns)) {
			const run = runRow(`run-${column}`)
			await runLog.startRun({ run })
			await runLog.finishRun({
				run: { ...run, status: 'success', [field]: value },
				logs: [],
			})
			const stored = sql
				.exec(
					`SELECT status, ${column} AS value FROM runs WHERE id = ?`,
					run.id,
				)
				.one()
			expect({ column, ...stored }).toEqual({
				column,
				status: 'success',
				value: typeof value === 'object' ? value.userId : (value as string),
			})
		}
	})
})

test('a finish without a starter keeps the one recorded at the start', async () => {
	await withRunLog('finish-keeps-starter', async (runLog, sql) => {
		const run = runRow('run-starter')
		await runLog.startRun({ run })
		await runLog.finishRun({
			run: { ...run, status: 'success', startedBy: null },
			logs: [],
		})
		expect(
			sql
				.exec(
					`SELECT started_by_user_id AS id, started_by_username AS name FROM runs`,
				)
				.one(),
		).toEqual({ id: 'user-1', name: 'first' })
	})
})

test('a finish writes no row twice: exact rows with and without logs', async () => {
	await withRunLog('finish-exact-rows', async (runLog) => {
		const finishRows = async (id: string, logs: number) => {
			// A package or job would add its own success and history rows.
			const run = runRow(id, { packageId: null, jobId: null })
			await runLog.startRun({ run })
			const before = await runLog.getSqlBillingStats()
			await runLog.finishRun({
				run: { ...run, status: 'success' },
				logs: logLines(logs),
			})
			const after = await runLog.getSqlBillingStats()
			return after.rowsWrittenTotal - before.rowsWrittenTotal
		}
		// The first run of the day also creates the day's count rows.
		await finishRows('run-first', 0)
		// The run and its status index (2), one row in each of the location,
		// lifetime and daily execution counts (3), and the dashboard day count
		// moving from running to success: add one, subtract one, delete the empty row (3).
		expect(await finishRows('run-no-logs', 0)).toBe(8)
		// Each log line adds its row and its index entry.
		expect(await finishRows('run-logs', 3)).toBe(8 + 3 * 2)
	})
})

test('a run counts once however often it finishes', async () => {
	await withRunLog('finish-repeat', async (runLog, sql) => {
		const run = runRow('run-repeat')
		await runLog.startRun({ run })
		const success = { ...run, status: 'success' as const, durationMs: 5 }
		await runLog.finishRun({ run: success, logs: logLines(3) })
		expect(countState(sql, run.id)).toEqual(countedOnce('success', 3))
		await runLog.finishRun({ run: success, logs: logLines(3) })
		expect(countState(sql, run.id)).toEqual(countedOnce('success', 3))
		await runLog.finishRun({
			run: { ...success, status: 'error' },
			logs: logLines(1),
		})
		expect(countState(sql, run.id)).toEqual(countedOnce('error', 1))
	})
})

test('a finish without a start stores its logs and counts', async () => {
	await withRunLog('finish-without-start', async (runLog, sql) => {
		const run = runRow('run-unstarted', { status: 'success' })
		await runLog.finishRun({ run, logs: logLines(2) })
		expect(countState(sql, run.id)).toEqual(countedOnce('success', 2))
	})
})

test('a late finish moves the count of a healed run', async () => {
	await withRunLog('finish-after-heal', async (runLog, sql) => {
		const run = runRow('run-healed', {
			startedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
		})
		await runLog.startRun({ run })
		await runLog.getRun({ runId: run.id })
		expect(countState(sql, run.id)).toEqual(countedOnce('error', 0))
		await runLog.finishRun({
			run: { ...run, status: 'success' },
			logs: logLines(2),
		})
		expect(countState(sql, run.id)).toEqual(countedOnce('success', 2))
	})
})

test('reviving a healed webhook delivery keeps its logs and uncounts it until it finishes', async () => {
	await withRunLog('webhook-revival', async (runLog, sql) => {
		const run = runRow('run-webhook', {
			surface: 'webhook',
			metadataJson: '{"state":"started"}',
		})
		await runLog.finishRun({
			run: {
				...run,
				status: 'error',
				errorName: runRecordPlatformInterruptedErrorName,
			},
			logs: logLines(2),
		})
		expect(countState(sql, run.id)).toEqual(countedOnce('error', 2))

		const attempt = await runLog.startWebhookDeliveryAttempt({
			run,
			staleAfter: new Date(Date.now() + 60_000).toISOString(),
			limit: 1,
		})
		expect(attempt.started).toBe(true)
		expect(countState(sql, run.id)).toEqual({
			run: {
				status: 'running',
				logCount: 2,
				logRows: 2,
				location: null,
				execution: null,
			},
			run_day_counts: ['1 running'],
			run_location_day_counts: [],
			execution_counts_lifetime: [],
			execution_day_counts: [],
		})

		await runLog.finishRun({
			run: { ...run, status: 'success' },
			logs: logLines(1),
		})
		expect(countState(sql, run.id)).toEqual(countedOnce('success', 1))
	})
})

test('a finish that fails leaves the counts as they were, and its retry counts once', async () => {
	await withRunLog('finish-rollback', async (runLog, sql) => {
		const run = runRow('run-rollback')
		await runLog.startRun({ run })
		const before = countState(sql, run.id)
		const finish = () =>
			runLog.finishRun({
				run: { ...run, status: 'success' },
				logs: logLines(2),
			})
		// Shadows the prototype method for this instance only.
		const target = runLog as unknown as {
			recordTerminalRunSideEffects?: () => void
		}
		Object.defineProperty(target, 'recordTerminalRunSideEffects', {
			configurable: true,
			value: () => {
				throw new Error('forced-finish-rollback')
			},
		})
		await expect(finish()).rejects.toThrow('forced-finish-rollback')
		expect(countState(sql, run.id)).toEqual(before)

		delete target.recordTerminalRunSideEffects
		await finish()
		expect(countState(sql, run.id)).toEqual(countedOnce('success', 2))
	})
})

test('every 32nd finish in one life prunes to the cap without the alarm', async () => {
	await withRunLog('finish-prunes-in-life', async (runLog, sql) => {
		seedFinishedRuns(sql, runRecordMaxRunsPerUser)
		seedRunLogMeta(runLog, { runCount: runRecordMaxRunsPerUser })
		// Keeps the alarm out of the way: it waits for the pass interval.
		Object.assign(runLog, { lastRetentionPassAtMs: Date.now() + 60 * 60_000 })
		const finishNext = (index: number) =>
			runLog.finishRun({
				run: runRow(`run-${index}`, { status: 'success' }),
				logs: [],
			})
		for (let index = 1; index < runRecordRetentionEveryNFinishes; index += 1) {
			await finishNext(index)
		}
		expect(storedRuns(sql)).toBe(
			runRecordMaxRunsPerUser + runRecordRetentionEveryNFinishes - 1,
		)
		await finishNext(runRecordRetentionEveryNFinishes)
		expect(storedRuns(sql)).toBe(runRecordMaxRunsPerUser)
	})
})

test('the alarm holds the cap when every run is in its own life', async () => {
	const name = 'finish-evicted-between-runs'
	await withRunLog(name, async (runLog, sql) => {
		seedFinishedRuns(sql, runRecordMaxRunsPerUser)
		seedRunLogMeta(runLog, { runCount: runRecordMaxRunsPerUser })
	})
	for (let index = 0; index < 5; index += 1) {
		await evictDurableObject(runLogStub(name))
		await withRunLog(name, async (runLog) => {
			const run = runRow(`run-${index}`)
			await runLog.startRun({ run })
			await runLog.finishRun({ run: { ...run, status: 'success' }, logs: [] })
		})
	}
	// Nothing here runs a pass: the alarm each life armed must do it, at most
	// one pass interval (15 seconds) after an earlier pass.
	await vi.waitFor(
		() =>
			withRunLog(name, async (_runLog, sql) => {
				expect(storedRuns(sql)).toBe(runRecordMaxRunsPerUser)
			}),
		{ timeout: 30_000, interval: 250 },
	)
})
