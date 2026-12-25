import { runLocationFromMetadata } from './run-location.ts'
import type { RunSurface } from './types.ts'

/**
 * Top-level runtime surfaces included in durable execution counts.
 *
 * Nested/child runs (`parent_run_id IS NOT NULL`) and saved-package `export`
 * invocations are excluded so one logical execution is counted once even when
 * it calls package exports or spawns child runs.
 */
export const durableExecutionCountSurfaces = [
	'execute',
	'job',
	'workflow',
	'webhook',
	'subscription',
	'app_fetch',
	'app_realtime',
] as const

export type DurableExecutionCountSurface =
	(typeof durableExecutionCountSurfaces)[number]

const durableExecutionCountSurfaceSet = new Set<string>(
	durableExecutionCountSurfaces,
)

export type ExecutionLocationKind = 'cloud' | 'context' | 'local'

export type ExecutionCountTotals = {
	total: number
	success: number
	error: number
	totalDurationMs: number
}

type ExecutionCountByRanOn = ExecutionCountTotals & {
	ranOn: string
	kind: ExecutionLocationKind
}

export type ExecutionCountBucket = ExecutionCountTotals & {
	bucket: string
	bySurface: Record<string, ExecutionCountTotals>
	byLocationKind: Record<ExecutionLocationKind, ExecutionCountTotals>
}

export type ExecutionCountsQuery = {
	since?: string | null
	until?: string | null
	granularity?: 'day' | 'month'
	surface?: DurableExecutionCountSurface | null
	ranOn?: string | null
}

export type ExecutionCountsResult = {
	lifetime: ExecutionCountTotals & {
		bySurface: Record<string, ExecutionCountTotals>
		byLocationKind: Record<ExecutionLocationKind, ExecutionCountTotals>
		byRanOn: Array<ExecutionCountByRanOn>
	}
	window: {
		since: string
		until: string
		granularity: 'day' | 'month'
		totals: ExecutionCountTotals
		buckets: Array<ExecutionCountBucket>
	}
	countsSince: string | null
	countedSurfaces: ReadonlyArray<DurableExecutionCountSurface>
}

export type PlatformOrgExecutionCountsSlice = {
	lifetime: Array<{
		surface: string
		locationKind: ExecutionLocationKind
		status: 'success' | 'error'
		count: number
		totalDurationMs: number
	}>
	daily: Array<{
		day: string
		surface: string
		locationKind: ExecutionLocationKind
		status: 'success' | 'error'
		count: number
		totalDurationMs: number
	}>
	monthly: Array<{
		month: string
		surface: string
		locationKind: ExecutionLocationKind
		status: 'success' | 'error'
		count: number
		totalDurationMs: number
	}>
}

/** The stored `runs` values that decide where a run counts. */
export type CountedRun = {
	surface: RunSurface | string
	parentRunId: string | null
	status: string
	startedAt: string
	durationMs: number | null
	metadataJson: string
}

type ExecutionCountKey = {
	day: string
	surface: string
	ranOn: string
	status: 'success' | 'error'
	durationMs: number
}

function executionLocationKind(ranOn: string): ExecutionLocationKind {
	if (ranOn === 'local') return 'local'
	if (ranOn.startsWith('context:')) return 'context'
	return 'cloud'
}

function isDurableExecutionCountSurface(
	surface: string,
): surface is DurableExecutionCountSurface {
	return durableExecutionCountSurfaceSet.has(surface)
}

function countsTowardDurableExecutions(run: {
	surface: RunSurface | string
	parentRunId?: string | null
}): boolean {
	return !run.parentRunId && isDurableExecutionCountSurface(run.surface)
}

export function emptyExecutionCountTotals(): ExecutionCountTotals {
	return { total: 0, success: 0, error: 0, totalDurationMs: 0 }
}

export function emptyByLocationKind(): Record<
	ExecutionLocationKind,
	ExecutionCountTotals
> {
	return {
		cloud: emptyExecutionCountTotals(),
		context: emptyExecutionCountTotals(),
		local: emptyExecutionCountTotals(),
	}
}

export function addToExecutionCountTotals(
	target: ExecutionCountTotals,
	status: 'success' | 'error',
	count: number,
	totalDurationMs: number,
) {
	target.total += count
	if (status === 'success') target.success += count
	else target.error += count
	target.totalDurationMs += totalDurationMs
}

function encodeExecutionCountKey(key: ExecutionCountKey): string {
	return JSON.stringify([
		key.day,
		key.surface,
		key.ranOn,
		key.status,
		key.durationMs,
	])
}

function decodeExecutionCountKey(value: string): ExecutionCountKey | null {
	try {
		const parsed: unknown = JSON.parse(value)
		if (!Array.isArray(parsed) || parsed.length !== 5) return null
		const [day, surface, ranOn, status, durationMs] = parsed as [
			unknown,
			unknown,
			unknown,
			unknown,
			unknown,
		]
		if (
			typeof day !== 'string' ||
			typeof surface !== 'string' ||
			typeof ranOn !== 'string' ||
			(status !== 'success' && status !== 'error') ||
			typeof durationMs !== 'number' ||
			!Number.isFinite(durationMs) ||
			durationMs < 0
		) {
			return null
		}
		return {
			day,
			surface,
			ranOn,
			status,
			durationMs: Math.trunc(durationMs),
		}
	} catch {
		return null
	}
}

function parseMetadataRecord(value: unknown): Record<string, unknown> {
	if (typeof value !== 'string' || value.length === 0) return {}
	try {
		const parsed: unknown = JSON.parse(value)
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return {}
		}
		return parsed as Record<string, unknown>
	} catch {
		return {}
	}
}

function sanitizeDurationMs(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
		return 0
	}
	return Math.trunc(value)
}

export function initializeExecutionCountTables(sql: SqlStorage) {
	sql.exec(`
		CREATE TABLE IF NOT EXISTS execution_counts_lifetime (
			surface TEXT NOT NULL,
			ran_on TEXT NOT NULL,
			status TEXT NOT NULL CHECK (status IN ('success', 'error')),
			count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
			total_duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (total_duration_ms >= 0),
			PRIMARY KEY (surface, ran_on, status)
		)
	`)
	sql.exec(`
		CREATE TABLE IF NOT EXISTS execution_day_counts (
			day TEXT NOT NULL,
			surface TEXT NOT NULL,
			ran_on TEXT NOT NULL,
			status TEXT NOT NULL CHECK (status IN ('success', 'error')),
			count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
			total_duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (total_duration_ms >= 0),
			PRIMARY KEY (day, surface, ran_on, status)
		)
	`)
	sql.exec(
		`CREATE INDEX IF NOT EXISTS idx_execution_day_counts_day ON execution_day_counts(day)`,
	)
}

export function migrateRunsCountedExecutionForV28(sql: SqlStorage) {
	try {
		sql.exec(`ALTER TABLE runs ADD COLUMN counted_execution TEXT`)
	} catch {
		// Column already present on a partially migrated object.
	}
}

function applyExecutionCountDelta(
	sql: SqlStorage,
	key: ExecutionCountKey,
	countDelta: 1 | -1,
	durationDelta: number,
) {
	if (countDelta > 0) {
		sql.exec(
			`INSERT INTO execution_counts_lifetime (
				surface, ran_on, status, count, total_duration_ms
			) VALUES (?, ?, ?, ?, ?)
			ON CONFLICT(surface, ran_on, status) DO UPDATE SET
				count = count + excluded.count,
				total_duration_ms = total_duration_ms + excluded.total_duration_ms`,
			key.surface,
			key.ranOn,
			key.status,
			countDelta,
			durationDelta,
		)
		sql.exec(
			`INSERT INTO execution_day_counts (
				day, surface, ran_on, status, count, total_duration_ms
			) VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT(day, surface, ran_on, status) DO UPDATE SET
				count = count + excluded.count,
				total_duration_ms = total_duration_ms + excluded.total_duration_ms`,
			key.day,
			key.surface,
			key.ranOn,
			key.status,
			countDelta,
			durationDelta,
		)
		return
	}

	sql.exec(
		`UPDATE execution_counts_lifetime
		SET count = MAX(0, count - 1),
			total_duration_ms = MAX(0, total_duration_ms - ?)
		WHERE surface = ? AND ran_on = ? AND status = ?`,
		durationDelta,
		key.surface,
		key.ranOn,
		key.status,
	)
	sql.exec(
		`DELETE FROM execution_counts_lifetime
		WHERE surface = ? AND ran_on = ? AND status = ? AND count <= 0`,
		key.surface,
		key.ranOn,
		key.status,
	)
	sql.exec(
		`UPDATE execution_day_counts
		SET count = MAX(0, count - 1),
			total_duration_ms = MAX(0, total_duration_ms - ?)
		WHERE day = ? AND surface = ? AND ran_on = ? AND status = ?`,
		durationDelta,
		key.day,
		key.surface,
		key.ranOn,
		key.status,
	)
	sql.exec(
		`DELETE FROM execution_day_counts
		WHERE day = ? AND surface = ? AND ran_on = ? AND status = ? AND count <= 0`,
		key.day,
		key.surface,
		key.ranOn,
		key.status,
	)
}

/** Moves one stored run's execution count and saves its new marker. */
export function syncExecutionCount(sql: SqlStorage, runId: string) {
	const row = sql
		.exec<Record<string, SqlStorageValue>>(
			`SELECT surface, parent_run_id, status, started_at, duration_ms,
				metadata_json, counted_execution
			FROM runs WHERE id = ? LIMIT 1`,
			runId,
		)
		.toArray()[0]
	if (!row) return

	const previous =
		row.counted_execution == null ? null : String(row.counted_execution)
	const next = moveExecutionCount(
		sql,
		{
			surface: String(row.surface),
			parentRunId: row.parent_run_id == null ? null : String(row.parent_run_id),
			status: String(row.status),
			startedAt: String(row.started_at),
			durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
			metadataJson: String(row.metadata_json),
		},
		previous,
	)
	if (next === previous) return
	sql.exec(`UPDATE runs SET counted_execution = ? WHERE id = ?`, next, runId)
}

/**
 * Idempotently moves one run's contribution in `execution_counts_lifetime` and
 * `execution_day_counts` from its `previous` marker to where `run` counts now.
 * Returns the new `counted_execution`, which the caller must store.
 *
 * Finished top-level executions count exactly once at the context where they
 * finished, on their started UTC day, with their terminal status and duration.
 * Subsequent retries, replays, fallback hops, or late finishes update the same
 * contribution in place without double counting.
 */
export function moveExecutionCount(
	sql: SqlStorage,
	run: CountedRun,
	previous: string | null,
): string | null {
	const { status, surface } = run
	let next: ExecutionCountKey | null = null
	if (
		(status === 'success' || status === 'error') &&
		countsTowardDurableExecutions(run)
	) {
		const resolved = runLocationFromMetadata(
			parseMetadataRecord(run.metadataJson),
		)
		const ranOn =
			resolved.location.kind === 'context'
				? `context:${resolved.location.id}`
				: resolved.location.kind
		next = {
			day: run.startedAt.slice(0, 10),
			surface,
			ranOn,
			status,
			durationMs: sanitizeDurationMs(run.durationMs),
		}
	}

	const nextEncoded = next ? encodeExecutionCountKey(next) : null
	if (nextEncoded === previous) return previous

	if (previous) {
		const prior = decodeExecutionCountKey(previous)
		if (prior) {
			applyExecutionCountDelta(sql, prior, -1, prior.durationMs)
		}
	}
	if (next) {
		applyExecutionCountDelta(sql, next, 1, next.durationMs)
	}
	return nextEncoded
}

/**
 * One-time v28 backfill: seeds durable execution counts from all currently
 * retained finished eligible runs and returns the earliest backfilled UTC day
 * (or null if no runs existed).
 */
export function backfillExecutionCounts(sql: SqlStorage): string | null {
	const rows = sql
		.exec<{
			id: string
			surface: string
			parent_run_id: string | null
			started_at: string
		}>(
			`SELECT id, surface, parent_run_id, started_at FROM runs
			WHERE counted_execution IS NULL AND status IN ('success', 'error')`,
		)
		.toArray()
	let earliestDay: string | null = null
	for (const row of rows) {
		if (
			!countsTowardDurableExecutions({
				surface: String(row.surface),
				parentRunId:
					row.parent_run_id == null ? null : String(row.parent_run_id),
			})
		) {
			continue
		}
		const day = String(row.started_at).slice(0, 10)
		if (earliestDay === null || day < earliestDay) earliestDay = day
		syncExecutionCount(sql, String(row.id))
	}
	return earliestDay
}

function matchesRanOnFilter(ranOn: string, filter: string | null): boolean {
	if (!filter) return true
	if (filter === 'context') return ranOn.startsWith('context:')
	return ranOn === filter
}

function resolveDefaultWindow(
	query: ExecutionCountsQuery,
	now: Date,
): { since: string; until: string; granularity: 'day' | 'month' } {
	const granularity = query.granularity === 'month' ? 'month' : 'day'
	const until = query.until ?? now.toISOString().slice(0, 10)
	if (query.since) {
		return { since: query.since, until, granularity }
	}
	const untilDate = new Date(`${until}T00:00:00.000Z`)
	if (granularity === 'month') {
		untilDate.setUTCMonth(untilDate.getUTCMonth() - 11, 1)
		return {
			since: untilDate.toISOString().slice(0, 10),
			until,
			granularity,
		}
	}
	untilDate.setUTCDate(untilDate.getUTCDate() - 29)
	return {
		since: untilDate.toISOString().slice(0, 10),
		until,
		granularity,
	}
}

export function queryExecutionCounts(
	sql: SqlStorage,
	query: ExecutionCountsQuery,
	countsSince: string | null,
	now: Date = new Date(),
): ExecutionCountsResult {
	const surfaceFilter = query.surface ?? null
	const ranOnFilter = query.ranOn ?? null
	const { since, until, granularity } = resolveDefaultWindow(query, now)

	const lifetimeRows = sql
		.exec<{
			surface: string
			ran_on: string
			status: string
			count: number
			total_duration_ms: number
		}>(
			`SELECT surface, ran_on, status, count, total_duration_ms
			FROM execution_counts_lifetime`,
		)
		.toArray()

	const lifetimeTotals = emptyExecutionCountTotals()
	const lifetimeBySurface: Record<string, ExecutionCountTotals> = {}
	const lifetimeByLocationKind = emptyByLocationKind()
	const lifetimeByRanOnMap = new Map<string, ExecutionCountByRanOn>()

	for (const row of lifetimeRows) {
		const surface = String(row.surface)
		const ranOn = String(row.ran_on)
		if (surfaceFilter && surface !== surfaceFilter) continue
		if (!matchesRanOnFilter(ranOn, ranOnFilter)) continue
		const status = row.status === 'success' ? 'success' : 'error'
		const count = Number(row.count)
		const durationMs = Number(row.total_duration_ms)
		const kind = executionLocationKind(ranOn)

		addToExecutionCountTotals(lifetimeTotals, status, count, durationMs)
		lifetimeBySurface[surface] ??= emptyExecutionCountTotals()
		addToExecutionCountTotals(
			lifetimeBySurface[surface],
			status,
			count,
			durationMs,
		)
		addToExecutionCountTotals(
			lifetimeByLocationKind[kind],
			status,
			count,
			durationMs,
		)
		let ranOnEntry = lifetimeByRanOnMap.get(ranOn)
		if (!ranOnEntry) {
			ranOnEntry = { ranOn, kind, ...emptyExecutionCountTotals() }
			lifetimeByRanOnMap.set(ranOn, ranOnEntry)
		}
		addToExecutionCountTotals(ranOnEntry, status, count, durationMs)
	}

	const dayRows = sql
		.exec<{
			day: string
			surface: string
			ran_on: string
			status: string
			count: number
			total_duration_ms: number
		}>(
			`SELECT day, surface, ran_on, status, count, total_duration_ms
			FROM execution_day_counts
			WHERE day >= ? AND day <= ?
			ORDER BY day ASC`,
			since,
			until,
		)
		.toArray()

	const windowTotals = emptyExecutionCountTotals()
	const bucketMap = new Map<string, ExecutionCountBucket>()

	for (const row of dayRows) {
		const surface = String(row.surface)
		const ranOn = String(row.ran_on)
		if (surfaceFilter && surface !== surfaceFilter) continue
		if (!matchesRanOnFilter(ranOn, ranOnFilter)) continue
		const day = String(row.day)
		const bucketKey = granularity === 'month' ? day.slice(0, 7) : day
		const status = row.status === 'success' ? 'success' : 'error'
		const count = Number(row.count)
		const durationMs = Number(row.total_duration_ms)
		const kind = executionLocationKind(ranOn)

		addToExecutionCountTotals(windowTotals, status, count, durationMs)
		let bucket = bucketMap.get(bucketKey)
		if (!bucket) {
			bucket = {
				bucket: bucketKey,
				...emptyExecutionCountTotals(),
				bySurface: {},
				byLocationKind: emptyByLocationKind(),
			}
			bucketMap.set(bucketKey, bucket)
		}
		addToExecutionCountTotals(bucket, status, count, durationMs)
		bucket.bySurface[surface] ??= emptyExecutionCountTotals()
		addToExecutionCountTotals(
			bucket.bySurface[surface],
			status,
			count,
			durationMs,
		)
		addToExecutionCountTotals(
			bucket.byLocationKind[kind],
			status,
			count,
			durationMs,
		)
	}

	const byRanOn = [...lifetimeByRanOnMap.values()].sort(
		(a, b) => b.total - a.total || a.ranOn.localeCompare(b.ranOn),
	)
	const buckets = [...bucketMap.values()].sort((a, b) =>
		a.bucket.localeCompare(b.bucket),
	)

	return {
		lifetime: {
			...lifetimeTotals,
			bySurface: lifetimeBySurface,
			byLocationKind: lifetimeByLocationKind,
			byRanOn,
		},
		window: {
			since,
			until,
			granularity,
			totals: windowTotals,
			buckets,
		},
		countsSince,
		countedSurfaces: durableExecutionCountSurfaces,
	}
}

/**
 * Content-free org slice for the platform-wide admin snapshot.
 * Strips individual context IDs (`context:<id>` -> `'context'`) so platform
 * aggregates never carry per-org machine identifiers.
 */
export function readExecutionCountsForPlatformSnapshot(
	sql: SqlStorage,
	input: { sinceDay: string; sinceMonthDay: string },
): PlatformOrgExecutionCountsSlice {
	const lifetimeRows = sql
		.exec<{
			surface: string
			ran_on: string
			status: string
			count: number
			total_duration_ms: number
		}>(
			`SELECT surface, ran_on, status, count, total_duration_ms
			FROM execution_counts_lifetime`,
		)
		.toArray()

	const lifetimeMap = new Map<
		string,
		PlatformOrgExecutionCountsSlice['lifetime'][number]
	>()
	for (const row of lifetimeRows) {
		const surface = String(row.surface)
		const locationKind = executionLocationKind(String(row.ran_on))
		const status = row.status === 'success' ? 'success' : 'error'
		const key = `${surface}\0${locationKind}\0${status}`
		const existing = lifetimeMap.get(key)
		if (existing) {
			existing.count += Number(row.count)
			existing.totalDurationMs += Number(row.total_duration_ms)
		} else {
			lifetimeMap.set(key, {
				surface,
				locationKind,
				status,
				count: Number(row.count),
				totalDurationMs: Number(row.total_duration_ms),
			})
		}
	}

	const dayRows = sql
		.exec<{
			day: string
			surface: string
			ran_on: string
			status: string
			count: number
			total_duration_ms: number
		}>(
			`SELECT day, surface, ran_on, status, count, total_duration_ms
			FROM execution_day_counts
			WHERE day >= ?`,
			input.sinceMonthDay < input.sinceDay
				? input.sinceMonthDay
				: input.sinceDay,
		)
		.toArray()

	const dailyMap = new Map<
		string,
		PlatformOrgExecutionCountsSlice['daily'][number]
	>()
	const monthlyMap = new Map<
		string,
		PlatformOrgExecutionCountsSlice['monthly'][number]
	>()

	for (const row of dayRows) {
		const day = String(row.day)
		const month = day.slice(0, 7)
		const surface = String(row.surface)
		const locationKind = executionLocationKind(String(row.ran_on))
		const status = row.status === 'success' ? 'success' : 'error'
		const count = Number(row.count)
		const totalDurationMs = Number(row.total_duration_ms)

		if (day >= input.sinceDay) {
			const dailyKey = `${day}\0${surface}\0${locationKind}\0${status}`
			const existing = dailyMap.get(dailyKey)
			if (existing) {
				existing.count += count
				existing.totalDurationMs += totalDurationMs
			} else {
				dailyMap.set(dailyKey, {
					day,
					surface,
					locationKind,
					status,
					count,
					totalDurationMs,
				})
			}
		}

		if (day >= input.sinceMonthDay) {
			const monthKey = `${month}\0${surface}\0${locationKind}\0${status}`
			const existing = monthlyMap.get(monthKey)
			if (existing) {
				existing.count += count
				existing.totalDurationMs += totalDurationMs
			} else {
				monthlyMap.set(monthKey, {
					month,
					surface,
					locationKind,
					status,
					count,
					totalDurationMs,
				})
			}
		}
	}

	return {
		lifetime: [...lifetimeMap.values()],
		daily: [...dailyMap.values()],
		monthly: [...monthlyMap.values()],
	}
}
