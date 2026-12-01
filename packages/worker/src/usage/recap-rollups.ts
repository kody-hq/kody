/**
 * Long-term monthly recap rollups (`recap_monthly_rollups`) for a future
 * yearly recap. Separate from billing `usage_rollups` (24 months): one
 * compact row per person and per org per UTC month, kept until account
 * deletion. See `docs/contributing/architecture/usage-metering.md#recap-rollups`.
 *
 * Sources, in order of preference:
 * - `events`: usage events (`USAGE_EVENTS`) plus recap-only events
 *   (`RECAP_EVENTS`) read from Analytics Engine, while the month is still
 *   inside its retention window.
 * - `usage_rollups`: billing per-org monthly counts for older months
 *   (counts only, org rows only). Never overwrites an `events` row.
 */

import { runD1WithRetry } from '#worker/d1-retry.ts'
import { recapEventTypes } from '#universal/recap-event-types.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	queryAnalyticsEngineSql,
	resolveUsageEventsDataset,
} from './aggregate-rollups.ts'
import {
	buildRecapMonthlyRollups,
	recapCountColumns,
	recapPackageKey,
	recapUsageEventTypes,
	type RecapActivityRow,
	type RecapActivityType,
	type RecapCountColumn,
	type RecapMonthlyRollup,
	type RecapSubjectKind,
} from './recap-rollups-build.ts'

/**
 * First UTC month with recap-only events (searches, publishes, app opens,
 * credential connects). Earlier months store NULL for those counts because
 * the signal was not recorded, not because it was zero.
 */
export const recapEventsFirstMonth = '2026-12'

const recapEventCountColumns = new Set<RecapCountColumn>([
	'searches',
	'publishes',
	'app_opens',
	'credentials_connected',
])

/**
 * Days a month must sit inside Analytics Engine's ~90 day retention for an
 * `events` rebuild to be complete. A few days of margin under the window.
 */
export const recapAnalyticsCompleteDays = 85

export type RecapRollupsEnv = {
	APP_DB: D1Database
	USAGE_EVENTS?: AnalyticsEngineDataset
	RECAP_EVENTS?: AnalyticsEngineDataset
	CLOUDFLARE_ACCOUNT_ID?: string
	CLOUDFLARE_API_TOKEN?: string
	CLOUDFLARE_API_BASE_URL?: string
	SENTRY_ENVIRONMENT?: string
}

export type RecapRollupSource = 'events' | 'usage_rollups'

export function resolveRecapEventsDataset(env: {
	SENTRY_ENVIRONMENT?: string
}) {
	return env.SENTRY_ENVIRONMENT === 'preview'
		? 'kody_recap_events_preview'
		: 'kody_recap_events'
}

export type RecapAnalyticsWindow = {
	/** Inclusive, `YYYY-MM-DD HH:MM:SS` UTC. */
	start: string
	/** Exclusive, `YYYY-MM-DD HH:MM:SS` UTC. */
	end: string
	grain: 'day' | 'hour'
}

function sqlList(values: ReadonlyArray<string>) {
	return values.map((value) => `'${value}'`).join(', ')
}

function bucketExpression(grain: RecapAnalyticsWindow['grain']) {
	return grain === 'hour'
		? 'toStartOfHour(timestamp)'
		: 'toStartOfDay(timestamp)'
}

/**
 * Recap-counted usage events, grouped by org, actor, type, package, bucket.
 * `package_export` carries its package id in `entityId` (blob3).
 */
export function buildRecapUsageActivityQuery(
	dataset: string,
	window: RecapAnalyticsWindow,
) {
	return `
SELECT
	blob1 AS org_id,
	blob10 AS actor_user_id,
	blob2 AS event_type,
	if(blob2 = 'package_export', blob3, '') AS entity_id,
	${bucketExpression(window.grain)} AS bucket,
	sum(_sample_interval) AS event_count
FROM ${dataset}
WHERE timestamp >= toDateTime('${window.start}')
	AND timestamp < toDateTime('${window.end}')
	AND blob2 IN (${sqlList(recapUsageEventTypes)})
GROUP BY org_id, actor_user_id, event_type, entity_id, bucket
FORMAT JSON
`
}

/** Recap-only events (`RECAP_EVENTS`), same output columns. */
export function buildRecapEventActivityQuery(
	dataset: string,
	window: RecapAnalyticsWindow,
) {
	return `
SELECT
	blob1 AS org_id,
	blob3 AS actor_user_id,
	blob2 AS event_type,
	blob4 AS entity_id,
	${bucketExpression(window.grain)} AS bucket,
	sum(_sample_interval) AS event_count
FROM ${dataset}
WHERE timestamp >= toDateTime('${window.start}')
	AND timestamp < toDateTime('${window.end}')
	AND blob2 IN (${sqlList(recapEventTypes)})
GROUP BY org_id, actor_user_id, event_type, entity_id, bucket
FORMAT JSON
`
}

type RecapAnalyticsRow = {
	org_id: string
	actor_user_id: string
	event_type: string
	entity_id: string
	bucket: string
	event_count: number | string
}

const recapActivityTypes = new Set<string>([
	...recapUsageEventTypes,
	...recapEventTypes,
])

const packageEntityTypes = new Set<string>([
	'package_export',
	'package_publish',
	'app_open',
])

/** `2026-12-01 13:00:00` (AE) or ISO -> `2026-12-01T13`. */
function hourFromBucket(bucket: string) {
	const normalized = bucket.replace(' ', 'T')
	return `${normalized.slice(0, 10)}T${normalized.slice(11, 13) || '00'}`
}

export function parseRecapAnalyticsRows(
	rows: ReadonlyArray<RecapAnalyticsRow>,
): Array<RecapActivityRow> {
	const parsed: Array<RecapActivityRow> = []
	for (const row of rows) {
		if (!row.org_id || !recapActivityTypes.has(row.event_type)) continue
		const count = Number(row.event_count)
		if (!Number.isFinite(count) || count <= 0) continue
		const entity = row.entity_id ?? ''
		parsed.push({
			orgId: row.org_id,
			actorUserId: row.actor_user_id ?? '',
			eventType: row.event_type as RecapActivityType,
			hour: hourFromBucket(String(row.bucket)),
			packageId: packageEntityTypes.has(row.event_type) ? entity : '',
			entityId: row.event_type === 'credential_connect' ? entity : '',
			count,
		})
	}
	return parsed
}

export async function queryRecapActivity(
	env: RecapRollupsEnv,
	window: RecapAnalyticsWindow,
): Promise<Array<RecapActivityRow> | null> {
	const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = env.CLOUDFLARE_API_TOKEN?.trim()
	if (!env.USAGE_EVENTS || !accountId || !apiToken) return null
	const baseUrl =
		env.CLOUDFLARE_API_BASE_URL?.trim() || 'https://api.cloudflare.com'
	const [usageRows, recapRows] = await Promise.all([
		queryAnalyticsEngineSql<RecapAnalyticsRow>({
			accountId,
			apiToken,
			baseUrl,
			query: buildRecapUsageActivityQuery(
				resolveUsageEventsDataset(env),
				window,
			),
		}),
		env.RECAP_EVENTS
			? queryAnalyticsEngineSql<RecapAnalyticsRow>({
					accountId,
					apiToken,
					baseUrl,
					query: buildRecapEventActivityQuery(
						resolveRecapEventsDataset(env),
						window,
					),
				})
			: Promise.resolve([]),
	])
	return parseRecapAnalyticsRows([...usageRows, ...recapRows])
}

/**
 * Names of packages each event's own org owns. A package id another org
 * owns (a public package someone ran) is never named.
 */
export async function loadOwnPackageNames(
	db: D1Database,
	rows: ReadonlyArray<RecapActivityRow>,
): Promise<Map<string, string>> {
	const packageIds = [
		...new Set(
			rows
				.filter((row) => row.eventType === 'package_export' && row.packageId)
				.map((row) => row.packageId),
		),
	]
	const names = new Map<string, string>()
	for (let index = 0; index < packageIds.length; index += 80) {
		const chunk = packageIds.slice(index, index + 80)
		const result = await runD1WithRetry(() =>
			db
				.prepare(
					`SELECT id, user_id, name FROM saved_packages
					WHERE deleted_at IS NULL
						AND id IN (${chunk.map(() => '?').join(', ')})`,
				)
				.bind(...chunk)
				.all<{ id: string; user_id: string; name: string }>(),
		)
		for (const row of result.results ?? []) {
			names.set(recapPackageKey(row.user_id, row.id), row.name)
		}
	}
	return names
}

export function monthBounds(month: string) {
	const [year, monthNumber] = month.split('-').map(Number)
	const start = new Date(Date.UTC(year ?? 1970, (monthNumber ?? 1) - 1, 1))
	const end = new Date(Date.UTC(year ?? 1970, monthNumber ?? 1, 1))
	return { start, end }
}

export function toAnalyticsDateTime(date: Date) {
	return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 19)}`
}

export function addMonths(month: string, delta: number) {
	const { start } = monthBounds(month)
	return new Date(
		Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + delta, 1),
	)
		.toISOString()
		.slice(0, 7)
}

export function isRecapMonthAnalyticsComplete(month: string, now: Date) {
	const windowStart = now.getTime() - recapAnalyticsCompleteDays * 86_400_000
	return monthBounds(month).start.getTime() >= windowStart
}

function storedCount(
	rollup: RecapMonthlyRollup,
	column: RecapCountColumn,
): number | null {
	if (
		recapEventCountColumns.has(column) &&
		rollup.month < recapEventsFirstMonth
	) {
		return null
	}
	return rollup.counts[column]
}

const upsertColumns = [
	'user_id',
	'subject_kind',
	'month',
	'source',
	...recapCountColumns,
	'active_days',
	'busiest_day',
	'busiest_day_events',
	'longest_streak_days',
	'top_json',
] as const

/**
 * Upsert rollups. An `events` row replaces anything; a `usage_rollups` row
 * only replaces another `usage_rollups` row, so a backfill never clobbers
 * a richer rebuild. Idempotent: rerunning with the same input writes the
 * same values.
 */
export async function upsertRecapRollups(input: {
	db: D1Database
	rollups: ReadonlyArray<RecapMonthlyRollup>
	source: RecapRollupSource
	now?: Date
}) {
	const updatedAt = (input.now ?? new Date()).toISOString()
	const updates = upsertColumns
		.filter(
			(column) =>
				column !== 'user_id' && column !== 'subject_kind' && column !== 'month',
		)
		.map((column) => `${column} = excluded.${column}`)
		.join(',\n\t\t')
	const sql = `INSERT INTO recap_monthly_rollups (${upsertColumns.join(', ')}, updated_at)
	SELECT ${upsertColumns.map(() => '?').join(', ')}, ?
	WHERE (? = 'user' AND EXISTS (
			SELECT 1 FROM users
			WHERE stable_user_id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}
		))
		OR (? = 'org' AND EXISTS (
			SELECT 1 FROM orgs
			WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}
		))
	ON CONFLICT(user_id, subject_kind, month) DO UPDATE SET
		${updates},
		updated_at = excluded.updated_at
	WHERE excluded.source = 'events'
		OR recap_monthly_rollups.source = 'usage_rollups'`
	let written = 0
	for (let index = 0; index < input.rollups.length; index += 50) {
		const statements = input.rollups
			.slice(index, index + 50)
			.map((rollup) =>
				input.db
					.prepare(sql)
					.bind(
						rollup.subjectId,
						rollup.subjectKind,
						rollup.month,
						input.source,
						...recapCountColumns.map((column) => storedCount(rollup, column)),
						rollup.activeDays,
						rollup.busiestDay,
						rollup.busiestDayEvents,
						rollup.longestStreakDays,
						rollup.top ? JSON.stringify(rollup.top) : null,
						updatedAt,
						rollup.subjectKind,
						rollup.subjectId,
						rollup.subjectKind,
						rollup.subjectId,
					),
			)
		await runD1WithRetry(() => input.db.batch(statements))
		written += statements.length
	}
	return written
}

export function recapSubjectKey(kind: RecapSubjectKind, id: string) {
	return `${kind}:${id}`
}

const liveRecapSubjectSql = {
	user: `SELECT stable_user_id AS id FROM users
		WHERE deleting_at IS NULL${andLiveDeletedAtSql()}
			AND stable_user_id IN `,
	org: `SELECT id FROM orgs
		WHERE deleting_at IS NULL${andLiveDeletedAtSql()}
			AND id IN `,
} as const

/**
 * Live recap subjects as `recapSubjectKey` values. A person subject must be a
 * live user and an org subject a live org, so a team org id in an actor field
 * never becomes a person row and deleted subjects are never written back.
 */
export async function filterLiveRecapSubjects(
	db: D1Database,
	subjects: ReadonlyArray<{ kind: RecapSubjectKind; id: string }>,
) {
	const live = new Set<string>()
	for (const kind of ['user', 'org'] as const) {
		const ids = [
			...new Set(
				subjects
					.filter((subject) => subject.kind === kind && subject.id)
					.map((subject) => subject.id),
			),
		]
		for (let index = 0; index < ids.length; index += 80) {
			const chunk = ids.slice(index, index + 80)
			const rows = await runD1WithRetry(() =>
				db
					.prepare(
						`${liveRecapSubjectSql[kind]}(${chunk.map(() => '?').join(', ')})`,
					)
					.bind(...chunk)
					.all<{ id: string }>(),
			)
			for (const row of rows.results ?? []) {
				live.add(recapSubjectKey(kind, row.id))
			}
		}
	}
	return live
}

async function liveRollups(
	db: D1Database,
	rollups: ReadonlyArray<RecapMonthlyRollup>,
) {
	const live = await filterLiveRecapSubjects(
		db,
		rollups.map((rollup) => ({
			kind: rollup.subjectKind,
			id: rollup.subjectId,
		})),
	)
	return rollups.filter((rollup) =>
		live.has(recapSubjectKey(rollup.subjectKind, rollup.subjectId)),
	)
}

export type RecapMonthResult = {
	month: string
	source: RecapRollupSource
	users: number
	orgs: number
	rows: number
}

function summarize(
	month: string,
	source: RecapRollupSource,
	rollups: ReadonlyArray<RecapMonthlyRollup>,
	rows: number,
): RecapMonthResult {
	return {
		month,
		source,
		users: rollups.filter((rollup) => rollup.subjectKind === 'user').length,
		orgs: rollups.filter((rollup) => rollup.subjectKind === 'org').length,
		rows,
	}
}

/** Rebuild one month from Analytics Engine. Null when AE is not configured. */
export async function rebuildRecapMonthFromEvents(input: {
	env: RecapRollupsEnv
	month: string
	now?: Date
}): Promise<RecapMonthResult | null> {
	const { start, end } = monthBounds(input.month)
	const rows = await queryRecapActivity(input.env, {
		start: toAnalyticsDateTime(start),
		end: toAnalyticsDateTime(end),
		grain: 'day',
	})
	if (!rows) return null
	const rollups = await liveRollups(
		input.env.APP_DB,
		buildRecapMonthlyRollups({
			month: input.month,
			rows,
			ownPackageNames: await loadOwnPackageNames(input.env.APP_DB, rows),
		}),
	)
	const written = await upsertRecapRollups({
		db: input.env.APP_DB,
		rollups,
		source: 'events',
		now: input.now,
	})
	return summarize(input.month, 'events', rollups, written)
}

const usageRollupMetricColumns: Record<string, RecapCountColumn> = {
	execute: 'executes',
	package_export: 'package_runs',
	job_run: 'job_runs',
	workflow_run: 'workflow_runs',
	git_push: 'git_pushes',
	email_send: 'emails_sent',
}

/**
 * Backfill one month from billing `usage_rollups`: per-org counts only.
 * Person rows, active days, streaks, and top lists are not recoverable
 * from it and stay NULL.
 */
export async function backfillRecapMonthFromUsageRollups(input: {
	db: D1Database
	month: string
	now?: Date
}): Promise<RecapMonthResult> {
	const metrics = Object.keys(usageRollupMetricColumns)
	const result = await runD1WithRetry(() =>
		input.db
			.prepare(
				`SELECT user_id, metric, SUM(event_count) AS event_count
				FROM usage_rollups
				WHERE month = ? AND metric IN (${metrics.map(() => '?').join(', ')})
				GROUP BY user_id, metric`,
			)
			.bind(input.month, ...metrics)
			.all<{ user_id: string; metric: string; event_count: number }>(),
	)
	const byOrg = new Map<string, RecapMonthlyRollup>()
	for (const row of result.results ?? []) {
		const column = usageRollupMetricColumns[row.metric]
		if (!column || !row.user_id) continue
		let rollup = byOrg.get(row.user_id)
		if (!rollup) {
			rollup = {
				subjectKind: 'org',
				subjectId: row.user_id,
				month: input.month,
				counts: Object.fromEntries(
					recapCountColumns.map((name) => [name, null]),
				) as Record<RecapCountColumn, number | null>,
				activeDays: null,
				busiestDay: null,
				busiestDayEvents: null,
				longestStreakDays: null,
				top: null,
			}
			for (const name of Object.values(usageRollupMetricColumns)) {
				rollup.counts[name] = 0
			}
			byOrg.set(row.user_id, rollup)
		}
		rollup.counts[column] = Number(row.event_count) || 0
	}
	const rollups = await liveRollups(input.db, [...byOrg.values()])
	const written = await upsertRecapRollups({
		db: input.db,
		rollups,
		source: 'usage_rollups',
		now: input.now,
	})
	return summarize(input.month, 'usage_rollups', rollups, written)
}
