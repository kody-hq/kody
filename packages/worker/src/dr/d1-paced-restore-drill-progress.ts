import {
	IllegalStateTransitionError,
	nextState,
} from '@kody-internal/shared/state-machine.ts'
import type { D1PacedRestoreDrillSourceStatus } from './d1-paced-restore-drill-source-state.ts'
import type { PacedRestoreDrillCheckpoint } from '@kody-internal/shared/backup-d1-paced-drill-alert.ts'
import type { PacedD1EncodedCell } from '@kody-internal/shared/backup-d1-paced-encode.ts'
import {
	d1PacedRestoreDrillRunState,
	type D1PacedRestoreDrillRunStatus,
} from './d1-paced-restore-drill-run-state.ts'

export type D1PacedRestoreDrillTableProgress = {
	table: string
	manifestCount: number
	restoredCount: number
	liveCount: number | null
	ok: boolean
	error?: string
}

export type D1PacedRestoreDrillTableCursor = {
	table: string
	night: number
	part: number
	tail: string
	sum: string
	count: number
	lastKey: Array<PacedD1EncodedCell> | null
	hasDeltas: boolean
	deltaMinKey?: Array<PacedD1EncodedCell> | null
	deltaMaxKey?: Array<PacedD1EncodedCell> | null
	hasExceptions: boolean
	reconciled: boolean
}

export type D1PacedRestoreDrillRunRow = {
	day: string
	status: D1PacedRestoreDrillRunStatus
	sourcesTotal: number
	sourcesOk: number
	reportKey: string | null
	error: string | null
	startedAt: string
	updatedAt: string
	finishedAt: string | null
}

export type D1PacedRestoreDrillSourceRow = {
	day: string
	databaseId: string
	databaseName: string
	status: D1PacedRestoreDrillSourceStatus
	activeTable: string | null
	activePhase: string | null
	interruptedCount: number
	/** Table (or `(chain)`) the most recent dead tick was on. */
	lastInterruptedTable: string | null
	tables: Array<D1PacedRestoreDrillTableProgress>
	tableCursor: D1PacedRestoreDrillTableCursor | null
	/** Final source result JSON (set when the source finishes). */
	result: unknown
	error: string | null
	startedAt: string
	updatedAt: string
	finishedAt: string | null
}

type RunDbRow = {
	day: string
	status: string
	sources_total: number
	sources_ok: number
	report_key: string | null
	error: string | null
	started_at: string
	updated_at: string
	finished_at: string | null
}

type SourceDbRow = {
	day: string
	database_id: string
	database_name: string
	status: string
	active_table: string | null
	active_phase: string | null
	interrupted_count: number
	last_interrupted_table: string | null
	tables_json: string
	table_cursor?: string | null
	result_json: string | null
	error: string | null
	started_at: string
	updated_at: string
	finished_at: string | null
}

function parseTables(text: string): Array<D1PacedRestoreDrillTableProgress> {
	try {
		const parsed = JSON.parse(text) as unknown
		return Array.isArray(parsed)
			? (parsed as Array<D1PacedRestoreDrillTableProgress>)
			: []
	} catch {
		return []
	}
}

function parseResult(text: string | null): unknown {
	if (!text) return null
	try {
		return JSON.parse(text) as unknown
	} catch {
		return null
	}
}

function toRun(row: RunDbRow): D1PacedRestoreDrillRunRow {
	return {
		day: row.day,
		status: row.status as D1PacedRestoreDrillRunStatus,
		sourcesTotal: Number(row.sources_total),
		sourcesOk: Number(row.sources_ok),
		reportKey: row.report_key,
		error: row.error,
		startedAt: row.started_at,
		updatedAt: row.updated_at,
		finishedAt: row.finished_at,
	}
}

function toSource(row: SourceDbRow): D1PacedRestoreDrillSourceRow {
	return {
		day: row.day,
		databaseId: row.database_id,
		databaseName: row.database_name,
		status: row.status as D1PacedRestoreDrillSourceStatus,
		activeTable: row.active_table,
		activePhase: row.active_phase,
		interruptedCount: Number(row.interrupted_count),
		lastInterruptedTable: row.last_interrupted_table,
		tables: parseTables(row.tables_json),
		tableCursor: row.table_cursor
			? (JSON.parse(row.table_cursor) as D1PacedRestoreDrillTableCursor)
			: null,
		result: parseResult(row.result_json),
		error: row.error,
		startedAt: row.started_at,
		updatedAt: row.updated_at,
		finishedAt: row.finished_at,
	}
}

export async function ensureD1PacedRestoreDrillRun(
	db: D1Database,
	input: {
		day: string
		sources: Array<{ id: string; name: string }>
		nowIso: string
	},
) {
	await db.batch([
		db
			.prepare(
				`INSERT OR IGNORE INTO dr_paced_restore_drill_runs
				(day, status, sources_total, started_at, updated_at)
				VALUES (?, 'running', ?, ?, ?)`,
			)
			.bind(input.day, input.sources.length, input.nowIso, input.nowIso),
		...input.sources.map((source) =>
			db
				.prepare(
					`INSERT OR IGNORE INTO dr_paced_restore_drill_sources
					(day, database_id, database_name, status, started_at, updated_at)
					VALUES (?, ?, ?, 'pending', ?, ?)`,
				)
				.bind(input.day, source.id, source.name, input.nowIso, input.nowIso),
		),
	])
}

/** Claim the single-writer lease for a running drill day. */
export async function claimD1PacedRestoreDrillLease(
	db: D1Database,
	input: { day: string; token: string; nowMs: number; leaseMs: number },
) {
	const result = await db
		.prepare(
			`UPDATE dr_paced_restore_drill_runs
			SET lease_token = ?, lease_until = ?
			WHERE day = ? AND status = 'running'
				AND (lease_token = ? OR lease_until IS NULL OR lease_until < ?)`,
		)
		.bind(
			input.token,
			input.nowMs + input.leaseMs,
			input.day,
			input.token,
			input.nowMs,
		)
		.run()
	return (result.meta.changes ?? 0) === 1
}

export class D1PacedRestoreDrillLeaseLostError extends Error {
	constructor() {
		super('Paced D1 restore drill lost its lease to a newer tick.')
		this.name = 'D1PacedRestoreDrillLeaseLostError'
	}
}

function requireDrillWrite(result: D1Result) {
	if (result.meta.changes !== 1) throw new D1PacedRestoreDrillLeaseLostError()
}

// Renew only the token we started with. A replacement may already have
// released its lease, but its checkpoints still supersede this tick's copy.
export async function renewD1PacedRestoreDrillLease(
	db: D1Database,
	input: { day: string; token: string; nowMs: number; leaseMs: number },
) {
	const result = await db
		.prepare(
			`UPDATE dr_paced_restore_drill_runs SET lease_until = ?
			WHERE day = ? AND status = 'running' AND lease_token = ?`,
		)
		.bind(input.nowMs + input.leaseMs, input.day, input.token)
		.run()
	requireDrillWrite(result)
}

export async function releaseD1PacedRestoreDrillLease(
	db: D1Database,
	input: { day: string; token: string },
) {
	await db
		.prepare(
			`UPDATE dr_paced_restore_drill_runs
			SET lease_token = NULL, lease_until = NULL
			WHERE day = ? AND lease_token = ?`,
		)
		.bind(input.day, input.token)
		.run()
}

export async function readD1PacedRestoreDrillRun(
	db: D1Database,
	day: string,
): Promise<D1PacedRestoreDrillRunRow | null> {
	const row = await db
		.prepare(`SELECT * FROM dr_paced_restore_drill_runs WHERE day = ?`)
		.bind(day)
		.first<RunDbRow>()
	return row ? toRun(row) : null
}

export async function readD1PacedRestoreDrillSources(
	db: D1Database,
	day: string,
): Promise<Array<D1PacedRestoreDrillSourceRow>> {
	const result = await db
		.prepare(
			`SELECT * FROM dr_paced_restore_drill_sources WHERE day = ?
			ORDER BY started_at, database_name`,
		)
		.bind(day)
		.all<SourceDbRow>()
	return result.results.map(toSource)
}

// Keep the ownership check and each source write in one D1 statement. An
// earlier renewal cannot protect a write that resumes after takeover.
const sourceLeaseGuard = `EXISTS (
	SELECT 1 FROM dr_paced_restore_drill_runs AS r
	WHERE r.day = dr_paced_restore_drill_sources.day
		AND r.status = 'running' AND r.lease_token = ?
)`

export async function setD1PacedRestoreDrillSourceActive(
	db: D1Database,
	input: {
		day: string
		token: string
		databaseId: string
		table: string | null
		phase: string
		nowIso: string
	},
) {
	const result = await db
		.prepare(
			`UPDATE dr_paced_restore_drill_sources
			SET status = 'running', active_table = ?, active_phase = ?, updated_at = ?
			WHERE day = ? AND database_id = ? AND ${sourceLeaseGuard}`,
		)
		.bind(
			input.table,
			input.phase,
			input.nowIso,
			input.day,
			input.databaseId,
			input.token,
		)
		.run()
	requireDrillWrite(result)
}

/** Persist finished tables and clear the active marker (clean checkpoint). */
export async function checkpointD1PacedRestoreDrillSource(
	db: D1Database,
	input: {
		day: string
		token: string
		databaseId: string
		tables: Array<D1PacedRestoreDrillTableProgress>
		nowIso: string
	},
) {
	const result = await db
		.prepare(
			`UPDATE dr_paced_restore_drill_sources
		SET tables_json = ?, table_cursor = NULL, active_table = NULL, active_phase = NULL, updated_at = ?
			WHERE day = ? AND database_id = ? AND ${sourceLeaseGuard}`,
		)
		.bind(
			JSON.stringify(input.tables),
			input.nowIso,
			input.day,
			input.databaseId,
			input.token,
		)
		.run()
	requireDrillWrite(result)
}

type DrillTableLease = { day: string; databaseId: string; token: string }

export async function checkpointD1PacedRestoreDrillPart(
	db: D1Database,
	input: DrillTableLease & {
		cursor: D1PacedRestoreDrillTableCursor
		nowIso: string
		continuePhase?: 'deltas' | 'base' | 'reconcile' | 'checksum'
		keys?: { kind: 'delta' | 'base'; batches: Array<string> }
		drainPage?: boolean
	},
) {
	const { day, databaseId, token, cursor } = input
	const guard = `EXISTS (
		SELECT 1 FROM dr_paced_restore_drill_runs
		WHERE day = ? AND status = 'running' AND lease_token = ?
	)`
	const changes = (input.keys?.batches ?? []).map((batch) =>
		db
			.prepare(
				`INSERT INTO dr_paced_restore_drill_keys (day, database_id, table_name, key, kind, hash)
			SELECT ?, ?, ?, json_extract(value, '$[0]'), ?, json_extract(value, '$[1]')
			FROM json_each(?) WHERE ${guard}
			ON CONFLICT (day, database_id, table_name, key) DO UPDATE
			SET hash = excluded.hash
			WHERE dr_paced_restore_drill_keys.kind = excluded.kind
			  AND dr_paced_restore_drill_keys.hash IS NOT excluded.hash`,
			)
			.bind(day, databaseId, cursor.table, input.keys!.kind, batch, day, token),
	)
	if (input.drainPage) {
		changes.push(
			db
				.prepare(
					`DELETE FROM dr_paced_restore_drill_keys
			WHERE day = ? AND database_id = ? AND table_name = ? AND ${guard}
				AND key IN (
					SELECT key FROM dr_paced_restore_drill_keys
					WHERE day = ? AND database_id = ? AND table_name = ?
					ORDER BY key LIMIT ?
				)`,
				)
				.bind(
					day,
					databaseId,
					cursor.table,
					day,
					token,
					day,
					databaseId,
					cursor.table,
					d1PacedRestoreDrillChecksumPage,
				),
		)
	}
	changes.push(
		db
			.prepare(
				`UPDATE dr_paced_restore_drill_sources
		SET table_cursor = ?, active_table = ?, active_phase = ?, updated_at = ?
		WHERE day = ? AND database_id = ? AND ${sourceLeaseGuard}`,
			)
			.bind(
				JSON.stringify(cursor),
				input.continuePhase ? cursor.table : null,
				input.continuePhase ?? null,
				input.nowIso,
				day,
				databaseId,
				token,
			),
	)
	const results = await db.batch(changes)
	requireDrillWrite(results.at(-1)!)
}

const d1PacedRestoreDrillChecksumPage = 2_000

export async function readD1PacedRestoreDrillKeyMatches(
	db: D1Database,
	input: DrillTableLease & {
		table: string
		kind: 'delta' | 'base'
		batches: Array<string>
	},
) {
	const matches = new Set<string>()
	if (input.batches.length === 0) return matches
	const results = await db.batch<{ key: string }>(
		input.batches.map((batch) =>
			db
				.prepare(
					`SELECT k.key FROM json_each(?) AS candidate
					CROSS JOIN dr_paced_restore_drill_keys AS k
					WHERE k.day = ? AND k.database_id = ? AND k.table_name = ?
					  AND k.key = candidate.value AND k.kind = ?`,
				)
				.bind(batch, input.day, input.databaseId, input.table, input.kind),
		),
	)
	for (const result of results) {
		for (const { key } of result.results) matches.add(key)
	}
	return matches
}

export async function readD1PacedRestoreDrillChecksumPage(
	db: D1Database,
	input: DrillTableLease & { table: string },
) {
	const result = await db
		.prepare(
			`SELECT hash FROM dr_paced_restore_drill_keys
		WHERE day = ? AND database_id = ? AND table_name = ?
		ORDER BY key LIMIT ?`,
		)
		.bind(
			input.day,
			input.databaseId,
			input.table,
			d1PacedRestoreDrillChecksumPage,
		)
		.all<{ hash: string | null }>()
	return result.results
}

export async function pruneD1PacedRestoreDrillKeys(
	db: D1Database,
	input: { day: string; expiredBefore: string; nowMs: number; nowIso: string },
) {
	const abandonedDay = `SELECT MIN(day) FROM dr_paced_restore_drill_runs
		INDEXED BY dr_paced_restore_drill_running_expiry
		WHERE day < ? AND status = 'running'
		  AND COALESCE(lease_until, -1) < ?`
	await db.batch([
		db
			.prepare(
				`UPDATE dr_paced_restore_drill_sources
			SET status = 'failed', error = 'deadline-exceeded', finished_at = ?,
				updated_at = ?, table_cursor = NULL, active_table = NULL, active_phase = NULL
			WHERE day = (${abandonedDay}) AND status IN ('pending', 'running')`,
			)
			.bind(input.nowIso, input.nowIso, input.expiredBefore, input.nowMs),
		db
			.prepare(
				`UPDATE dr_paced_restore_drill_runs
			SET status = 'failed', error = 'deadline-exceeded', finished_at = ?,
				updated_at = ?, lease_token = NULL, lease_until = NULL
			WHERE day = (${abandonedDay})`,
			)
			.bind(input.nowIso, input.nowIso, input.expiredBefore, input.nowMs),
		db
			.prepare(
				`WITH candidates AS MATERIALIZED (
				WITH sources AS (
					SELECT s.day, s.database_id,
						CASE WHEN r.status = 'running' AND s.status = 'running'
							THEN json_extract(s.table_cursor, '$.table') END AS active
					FROM dr_paced_restore_drill_sources AS s
					JOIN dr_paced_restore_drill_runs AS r ON r.day = s.day
					WHERE s.day <= ?
				)
				SELECT k.day, k.database_id, k.table_name, k.key
				FROM sources AS s CROSS JOIN dr_paced_restore_drill_keys AS k
				WHERE k.day = s.day AND k.database_id = s.database_id AND s.active IS NULL
				UNION ALL
				SELECT k.day, k.database_id, k.table_name, k.key
				FROM sources AS s CROSS JOIN dr_paced_restore_drill_keys AS k
				WHERE k.day = s.day AND k.database_id = s.database_id AND k.table_name < s.active
				UNION ALL
				SELECT k.day, k.database_id, k.table_name, k.key
				FROM sources AS s CROSS JOIN dr_paced_restore_drill_keys AS k
				WHERE k.day = s.day AND k.database_id = s.database_id AND k.table_name > s.active
				LIMIT ?
			)
			DELETE FROM dr_paced_restore_drill_keys WHERE (day, database_id, table_name, key) IN (
				SELECT day, database_id, table_name, key FROM candidates
			)`,
			)
			.bind(input.day, d1PacedRestoreDrillChecksumPage),
	])
}

export async function clearD1PacedRestoreDrillSourceActive(
	db: D1Database,
	input: DrillTableLease & { nowIso: string },
) {
	const result = await db
		.prepare(
			`UPDATE dr_paced_restore_drill_sources
		SET active_table = NULL, active_phase = NULL, updated_at = ?
		WHERE day = ? AND database_id = ? AND ${sourceLeaseGuard}`,
		)
		.bind(input.nowIso, input.day, input.databaseId, input.token)
		.run()
	requireDrillWrite(result)
}

// Consume the marker and, for a repeated interruption, record the verdict
// in one statement. A reset must leave either the marker or the failure.
export async function recordD1PacedRestoreDrillInterruption(
	db: D1Database,
	input: { row: D1PacedRestoreDrillSourceRow; token: string; nowIso: string },
) {
	const { row } = input
	const repeat = row.lastInterruptedTable === (row.activeTable ?? '(chain)')
	const failedChain = repeat && row.activeTable === null
	const error = `interrupted-${row.activePhase}`
	const tables = [...row.tables]
	if (repeat && row.activeTable !== null) {
		tables.push({
			table: row.activeTable,
			manifestCount: 0,
			restoredCount: 0,
			liveCount: null,
			ok: false,
			error,
		})
	}
	const result = await db
		.prepare(
			`UPDATE dr_paced_restore_drill_sources
			SET interrupted_count = interrupted_count + 1,
				last_interrupted_table = COALESCE(active_table, '(chain)'),
				active_table = NULL, active_phase = NULL, updated_at = ?,
				table_cursor = CASE WHEN ? THEN NULL ELSE table_cursor END,
				tables_json = ?, status = ?, error = ?, finished_at = ?
			WHERE day = ? AND database_id = ? AND status = 'running'
				AND active_table IS ? AND active_phase = ? AND interrupted_count = ?
				AND ${sourceLeaseGuard}`,
		)
		.bind(
			input.nowIso,
			repeat && row.activeTable === row.tableCursor?.table ? 1 : 0,
			JSON.stringify(tables),
			failedChain ? 'failed' : 'running',
			failedChain ? error : null,
			failedChain ? input.nowIso : null,
			row.day,
			row.databaseId,
			row.activeTable,
			row.activePhase,
			row.interruptedCount,
			input.token,
		)
		.run()
	requireDrillWrite(result)
}

export async function finishD1PacedRestoreDrillSource(
	db: D1Database,
	input: {
		day: string
		token: string
		databaseId: string
		status: 'passed' | 'failed'
		tables: Array<D1PacedRestoreDrillTableProgress>
		result: unknown
		error: string | null
		nowIso: string
	},
) {
	const result = await db
		.prepare(
			`UPDATE dr_paced_restore_drill_sources
			SET status = ?, tables_json = ?, result_json = ?, error = ?, table_cursor = NULL, active_table = NULL,
				active_phase = NULL, updated_at = ?, finished_at = ?
			WHERE day = ? AND database_id = ? AND ${sourceLeaseGuard}`,
		)
		.bind(
			input.status,
			JSON.stringify(input.tables),
			JSON.stringify(input.result),
			input.error,
			input.nowIso,
			input.nowIso,
			input.day,
			input.databaseId,
			input.token,
		)
		.run()
	requireDrillWrite(result)
}

export async function finishD1PacedRestoreDrillRun(
	db: D1Database,
	input: {
		day: string
		token: string
		status: 'passed' | 'failed'
		sourcesTotal: number
		sourcesOk: number
		reportKey: string | null
		error: string | null
		nowIso: string
	},
) {
	nextState(d1PacedRestoreDrillRunState, 'running', {
		type: (() => {
			switch (input.status as string) {
				case 'passed':
					return 'PASS' as const
				case 'failed':
					return 'FAIL' as const
				default:
					throw new IllegalStateTransitionError(
						d1PacedRestoreDrillRunState.id,
						'running',
						{ type: String(input.status) },
					)
			}
		})(),
	})
	const result = await db
		.prepare(
			`UPDATE dr_paced_restore_drill_runs
			SET status = ?, sources_total = ?, sources_ok = ?, report_key = ?,
				error = ?, lease_token = NULL, lease_until = NULL, updated_at = ?,
				finished_at = ?
			WHERE day = ? AND status = 'running' AND lease_token = ?`,
		)
		.bind(
			input.status,
			input.sourcesTotal,
			input.sourcesOk,
			input.reportKey,
			input.error,
			input.nowIso,
			input.nowIso,
			input.day,
			input.token,
		)
		.run()
	requireDrillWrite(result)
}

export type D1PacedRestoreDrillProgress = {
	run: D1PacedRestoreDrillRunRow
	sources: Array<Omit<D1PacedRestoreDrillSourceRow, 'tableCursor'>>
}

/** Most recent drill day with its per-source rows (admin status + Sentry). */
export async function readLatestD1PacedRestoreDrill(
	db: D1Database,
): Promise<D1PacedRestoreDrillProgress | null> {
	const row = await db
		.prepare(
			`SELECT * FROM dr_paced_restore_drill_runs ORDER BY day DESC LIMIT 1`,
		)
		.first<RunDbRow>()
	if (!row) return null
	return {
		run: toRun(row),
		sources: (await readD1PacedRestoreDrillSources(db, row.day)).map(
			({ tableCursor: _tableCursor, ...source }) => source,
		),
	}
}

/**
 * Where the latest drill is (or died): the source with an active marker, else
 * the first unfinished source. Used to tag platform OOM/timeout events that
 * the drill itself cannot report.
 */
export function pacedRestoreDrillCheckpointFromProgress(
	progress: D1PacedRestoreDrillProgress | null,
): PacedRestoreDrillCheckpoint | null {
	if (!progress) return null
	const active =
		progress.sources.find((source) => source.activePhase !== null) ??
		progress.sources.find(
			(source) => source.status === 'running' || source.status === 'pending',
		) ??
		null
	return {
		day: progress.run.day,
		source: active?.databaseName ?? null,
		table: active?.activeTable ?? null,
		phase: active?.activePhase ?? null,
	}
}
