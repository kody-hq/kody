import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { expect, test } from 'vitest'
import type { RunLog, RunLogRowInput } from './run-log-do.ts'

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

async function withRunLog(
	name: string,
	work: (runLog: RunLog, sql: SqlStorage) => Promise<void>,
) {
	const namespace = env.RUN_LOG as DurableObjectNamespace<RunLog>
	await runInDurableObject(
		namespace.get(namespace.idFromName(name)),
		(instance: RunLog, state) => work(instance, state.storage.sql),
	)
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
