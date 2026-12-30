/**
 * Derived usage rollup aggregation.
 *
 * In production/preview, `recordUsage` writes usage events only to Workers
 * Analytics Engine (see `record-usage.ts`); the D1 `usage_rollups` table is a
 * derived aggregate. `aggregateUsageRollups` recomputes the current and prior UTC
 * months’ rows from Analytics Engine via the SQL API and upserts them with
 * absolute values — an idempotent recompute, not an increment — so the hourly
 * cron can run any number of times without drift. The recompute is
 * authoritative only after checking both samples against stored usage.
 * Missing current-month pairs are deleted, so stragglers from
 * direct local-development or recovery D1 upserts cannot linger.
 * Retention covers both months but sampling can still omit or inflate usage.
 *
 * In local dev and tests (no `USAGE_EVENTS` binding or Cloudflare REST
 * credentials) this is a no-op: `recordUsage` upserts `usage_rollups`
 * directly there.
 */

import * as Sentry from '@sentry/cloudflare'
import {
	debitUsageKey,
	type DebitUsage,
} from '#worker/billing/compute-overage-usage.ts'
import {
	coalescedCountUsageEventTypes,
	customerCpuSurfaces,
	customerWriteClass,
} from '#universal/usage-event-types.ts'
import {
	creditAttributionMeterFromRollup,
	creditAttributionMeters,
	creditAttributionUsageEventTypes,
	normalizeCreditAttributionAutomationSource,
} from '#universal/credit-attribution.ts'
import type {
	BudgetSpendAttributionDailyUnit,
	BudgetUnitsByOrg,
} from '#universal/budget-spend-attribution.ts'
import { proCreditsPlanLimits } from '#universal/plans.ts'
import { writeUsageRows } from './write-usage-rows.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { listSystemInboundUsageRows } from '#worker/email/system-inbound-delivery-store.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	liveBillingOwnerSql,
	liveOrgMatchSql,
	liveUserMatchSql,
} from '#worker/usage/live-billing-owner.ts'

export const usageAggregationCronGateMinutes = 5
export const usageAggregationCronIntervalMinutes = 60

/**
 * Hourly gate for the scheduled handler, mirroring `shouldRunRetentionCron`
 * in `packages/worker/src/app/retention.ts`.
 */
export function shouldRunUsageAggregationCron(now: Date) {
	return (
		now.getUTCMinutes() < usageAggregationCronGateMinutes &&
		now.getUTCMinutes() % usageAggregationCronIntervalMinutes === 0
	)
}

export type UsageAggregationEnv = {
	USAGE_EVENTS?: AnalyticsEngineDataset
	APP_DB: D1Database
	CLOUDFLARE_ACCOUNT_ID?: string
	CLOUDFLARE_API_TOKEN?: string
	CLOUDFLARE_API_BASE_URL?: string
	SENTRY_ENVIRONMENT?: string
}

export type UsageAggregationResult =
	| {
			skipped: true
			reason: string
			budgetUnitsByOrg?: BudgetUnitsByOrg
			debitUsage?: never
	  }
	| {
			skipped: false
			month: string
			debitUsage: DebitUsage
			upsertedRows: number
			deletedRows: number
			users: number
			budgetUnitsByOrg: BudgetUnitsByOrg
	  }

/**
 * The Analytics Engine SQL API dataset (= table name) written by the
 * `USAGE_EVENTS` binding; see `packages/worker/wrangler.jsonc`.
 */
export function resolveUsageEventsDataset(env: {
	SENTRY_ENVIRONMENT?: string
}) {
	return env.SENTRY_ENVIRONMENT === 'preview'
		? 'kody_usage_events_preview'
		: 'kody_usage_events'
}

/**
 * Analytics Engine SQL for unique Dynamic Worker days this UTC month,
 * grouped by `blob6` surface. Weight by `_sample_interval`. Empty blob6
 * is historical events recorded before surface tagging.
 */
export function buildUniqueWorkerDayBySurfaceQuery(
	dataset: string,
	bounds: { monthStart: string; nextMonthStart: string },
) {
	return `
SELECT
	if(blob6 = '', 'unknown', blob6) AS surface,
	sum(_sample_interval) AS unique_worker_days
FROM ${dataset}
WHERE timestamp >= toDateTime('${bounds.monthStart}')
	AND timestamp < toDateTime('${bounds.nextMonthStart}')
	AND blob2 = 'dynamic_worker_day'
GROUP BY surface
ORDER BY unique_worker_days DESC
FORMAT JSON
`.trim()
}

/**
 * Analytics Engine SQL for Dynamic Worker invoke reuse this UTC month,
 * grouped by `blob8` cache reuse (`hit` / `miss`) and `blob6` surface.
 * Weight by `_sample_interval`. Empty blob8 is an unset reuse tag.
 */
export function buildDynamicWorkerInvokeReuseQuery(
	dataset: string,
	bounds: { monthStart: string; nextMonthStart: string },
) {
	return `
SELECT
	if(blob8 = '', 'unknown', blob8) AS cache_reuse,
	if(blob6 = '', 'unknown', blob6) AS surface,
	sum(_sample_interval) AS invokes,
	sum(double1 * _sample_interval) / sum(_sample_interval) AS avg_duration_ms,
	sum(double4 * _sample_interval) / sum(_sample_interval) AS avg_code_chars,
	sum(double5 * _sample_interval) / sum(_sample_interval) AS avg_params_chars
FROM ${dataset}
WHERE timestamp >= toDateTime('${bounds.monthStart}')
	AND timestamp < toDateTime('${bounds.nextMonthStart}')
	AND blob2 = 'dynamic_worker_invoke'
GROUP BY cache_reuse, surface
ORDER BY invokes DESC
FORMAT JSON
`.trim()
}

/**
 * Analytics Engine SQL for fleet reuse ratios this UTC month: unique
 * worker days over invokes and over execute calls, plus invoke hit/miss
 * counts. Weight by `_sample_interval`.
 */
export function buildDynamicWorkerReuseRatioQuery(
	dataset: string,
	bounds: { monthStart: string; nextMonthStart: string },
) {
	return `
SELECT
	sumIf(_sample_interval, blob2 = 'dynamic_worker_day') AS unique_worker_days,
	sumIf(_sample_interval, blob2 = 'dynamic_worker_invoke') AS invokes,
	sumIf(_sample_interval, blob2 = 'execute') AS execute_calls,
	sumIf(_sample_interval, blob2 = 'dynamic_worker_invoke' AND blob8 = 'hit') AS invoke_hits,
	sumIf(_sample_interval, blob2 = 'dynamic_worker_invoke' AND blob8 = 'miss') AS invoke_misses
FROM ${dataset}
WHERE timestamp >= toDateTime('${bounds.monthStart}')
	AND timestamp < toDateTime('${bounds.nextMonthStart}')
	AND blob2 IN ('dynamic_worker_day', 'dynamic_worker_invoke', 'execute')
FORMAT JSON
`.trim()
}

/**
 * Pairs per DELETE statement. Each pair binds two parameters plus one for
 * the month, so 49 pairs keeps every statement under D1's ~100
 * bind-parameter cap.
 */
const deleteStatementPairLimit = 49

/**
 * Upper bound for one Analytics Engine SQL API round trip so a hung API can
 * never stall the scheduled lane; a timeout aborts the fetch and surfaces
 * through the same error path as a failed query.
 */
export const analyticsEngineSqlTimeoutMs = 30_000

/**
 * Transient Cloudflare Analytics Engine SQL API failures (5xx / 429) are
 * retried with exponential backoff. The hourly aggregation is already
 * idempotent, but absorbing a single blip avoids a missed rollup hour and
 * Sentry noise from `scheduled_lane_failed`.
 */
export const analyticsEngineSqlRetryMaxAttempts = 3
export const analyticsEngineSqlRetryBaseDelayMs = 200

function sleep(ms: number) {
	return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

export function isRetryableAnalyticsEngineSqlStatus(status: number) {
	return status === 429 || (status >= 500 && status <= 599)
}

const usageRollupAbsoluteUpsertStatement = `
INSERT INTO usage_rollups (
	user_id, metric, month,
	event_count, error_count, caught_count,
	total_duration_ms, total_cpu_ms, total_bytes,
	updated_at
)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
WHERE ${liveBillingOwnerSql('?1')}
ON CONFLICT (user_id, metric, month) DO UPDATE SET
	event_count = excluded.event_count,
	error_count = excluded.error_count,
	caught_count = excluded.caught_count,
	total_duration_ms = excluded.total_duration_ms,
	total_cpu_ms = excluded.total_cpu_ms,
	total_bytes = excluded.total_bytes,
	updated_at = excluded.updated_at
WHERE event_count IS NOT excluded.event_count
  OR error_count IS NOT excluded.error_count
  OR caught_count IS NOT excluded.caught_count
  OR total_duration_ms IS NOT excluded.total_duration_ms
  OR total_cpu_ms IS NOT excluded.total_cpu_ms
  OR total_bytes IS NOT excluded.total_bytes
`.trim()

/**
 * Half-open [current month start, next month start) UTC bounds for the SQL
 * time filter, formatted for `toDateTime`. The explicit upper bound keeps
 * events stamped into a later month (clock skew, backdated writes) from
 * inflating the current month's rollups.
 */
function utcMonthBounds(now: Date) {
	const toDateTimeArgument = (date: Date) =>
		`${date.toISOString().slice(0, 'YYYY-MM-DD'.length)} 00:00:00`
	return {
		monthStart: toDateTimeArgument(
			new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
		),
		nextMonthStart: toDateTimeArgument(
			new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
		),
	}
}

// Match usageRollupMetric on local writes. A positive allowlist keeps
// unclassified historical CPU out of the wallet even on recomputation.
export const customerCpuSql = `blob2 = 'dynamic_worker_cpu' AND blob6 IN (${customerCpuSurfaces.map((source) => `'${source}'`).join(', ')})`
export const usageRollupMetricSql = `if(${customerCpuSql}, 'customer_code_cpu_ms', blob2)`

// CPU uses measured milliseconds, never tail deliveries or wall time. Keep
// every if() branch a Float for Analytics Engine.
export const attributionUnitsSql = `sum(
	if(blob2 = 'dynamic_worker_cpu', double2,
		if(blob2 = 'durable_object_rows_read' AND double3 > 0, double3, 1.0)
	) * _sample_interval
)`

export const billableEventsSql = creditAttributionUsageEventTypes
	.map((type) =>
		type === 'dynamic_worker_cpu' ? `(${customerCpuSql})` : `blob2 = '${type}'`,
	)
	.join(' OR ')

// Keep hours for meters with progress or published overage. A top-up
// can still forgive a published rollup before this sweep reads progress.
// Retain the hourly split in the same weighted AE query, without
// adding a D1 row per actor, hour or payment. Bound the SQL text even if
// the number of past-include wallets grows beyond the inline list.
const maxHourlyBudgetPairs = 200

type BudgetProgress = { user_id: string; meter: string }

export function budgetMeterEventSql(
	meter: (typeof creditAttributionMeters)[number],
) {
	return meter === 'customer_code_cpu_ms'
		? customerCpuSql
		: `blob2 = '${meter === 'unique_worker_days' ? 'dynamic_worker_day' : meter}'`
}

function budgetHourSql(progress: ReadonlyArray<BudgetProgress>) {
	const allHours = `if(${billableEventsSql}, toHour(timestamp), 0)`
	if (progress.length > maxHourlyBudgetPairs) return allHours
	const conditions: Array<string> = []
	for (const meter of creditAttributionMeters) {
		const owners = progress
			.filter((row) => row.meter === meter)
			.map((row) => row.user_id)
		if (!owners.length) continue
		if (owners.some((id) => !/^[A-Za-z0-9:._-]{1,128}$/.test(id)))
			return allHours
		const event = budgetMeterEventSql(meter)
		conditions.push(
			`(${event} AND blob1 IN (${owners.map((id) => `'${id}'`).join(', ')}))`,
		)
	}
	return conditions.length
		? `if(${conditions.join(' OR ')}, toHour(timestamp), 0)`
		: '0'
}

/**
 * Analytics Engine samples data under load, so every aggregate must weight
 * by `_sample_interval`: counts are `sum(_sample_interval)` and value sums
 * are `sum(doubleN * _sample_interval)`. Coalesced points
 * (`coalescedCountUsageEventTypes`) store the unit count in `double3`, so
 * those metrics' counts use `double3` when it is set. Blob/double positions match the data point layout in
 * `record-usage.ts`. Analytics Engine `blob1` is the org billing id (same as
 * the rollup `user_id` for personal orgs). Actor and automation attribution
 * live in `blob10` and `blob11` when present.
 *
 * For `doubleN`, both `if()` branches must be floats. Analytics Engine
 * rejects an integer fallback (HTTP 422). Day and hour use integer branches.
 */
export function buildMonthToDateAggregateQuery(
	dataset: string,
	bounds: { monthStart: string; nextMonthStart: string },
	progress?: ReadonlyArray<BudgetProgress>,
) {
	// Only the live budget month needs member shares. Group non-billable
	// events once per org and metric, even on the full-hour fallback.
	const subjects = progress
		? `
	if(${billableEventsSql}, toDayOfMonth(timestamp), 0) AS budget_day,
	${budgetHourSql(progress)} AS budget_hour,
	min(toUnixTimestamp(timestamp)) AS first_second,
	max(toUnixTimestamp(timestamp)) AS last_second,
	if(${billableEventsSql}, blob10, '') AS actor_user_id,
	if(${billableEventsSql}, blob11, '') AS automation_source,`
		: ''
	const coalescedMetrics = `blob2 IN (${coalescedCountUsageEventTypes
		.map((eventType) => `'${eventType}'`)
		.join(', ')})`
	return `
SELECT
	blob1 AS user_id,
	${usageRollupMetricSql} AS metric,${subjects}
	max(_sample_interval) AS max_interval,
	sum(if(blob2 = 'dynamic_worker_cpu', double2,
		if(blob2 = 'durable_object_rows_read' AND double3 > 0, double3, 1.0)
	)) AS observed_units,
	sum(if(blob2 = 'durable_object_rows_written' AND blob3 != '${customerWriteClass}',
		if(double3 > 0, double3, 1.0), 0.0) * _sample_interval) AS platform_writes,
	sum(
		if(${coalescedMetrics} AND double3 > 0, double3, 1.0) * _sample_interval
	) AS event_count,
	sum(
		if(
			blob4 = 'error',
			if(${coalescedMetrics} AND double3 > 0, double3, 1.0),
			0.0
		) * _sample_interval
	) AS error_count,
	sum(
		if(
			blob4 = 'caught',
			if(${coalescedMetrics} AND double3 > 0, double3, 1.0),
			0.0
		) * _sample_interval
	) AS caught_count,
	sum(double1 * _sample_interval) AS total_duration_ms,
	sum(double2 * _sample_interval) AS total_cpu_ms,
	sum(if(${coalescedMetrics}, 0.0, double3) * _sample_interval) AS total_bytes
FROM ${dataset}
WHERE timestamp >= toDateTime('${bounds.monthStart}')
	AND timestamp < toDateTime('${bounds.nextMonthStart}')
GROUP BY blob1, metric${progress ? ', budget_day, budget_hour, actor_user_id, automation_source\nORDER BY user_id, metric, budget_day, budget_hour, actor_user_id, automation_source' : ''}
FORMAT JSON
`.trim()
}

type AnalyticsEngineSqlRow = {
	max_interval?: number | string
	observed_units?: number | string
	platform_writes?: number | string
	budget_day?: number | string
	budget_hour?: number | string
	first_second?: number | string
	last_second?: number | string
	actor_user_id?: string | null
	automation_source?: string | null
	user_id: string
	metric: string
	month?: string
	event_count: number | string
	error_count: number | string
	caught_count?: number | string
	total_duration_ms: number | string
	total_cpu_ms: number | string
	total_bytes: number | string
}

export async function readIdempotentInboundEmailUsage(input: {
	db: D1Database
	months: [string, string]
}) {
	return await listSystemInboundUsageRows(input)
}

/**
 * Run one Analytics Engine SQL API query (with timeout + retry on transient
 * failures) and return the parsed rows. Shared with the feature-flag
 * success-metric readout, which queries the same API against the usage and
 * flag-exposure datasets.
 */
export async function queryAnalyticsEngineSql<
	Row = AnalyticsEngineSqlRow,
>(input: {
	accountId: string
	apiToken: string
	baseUrl: string
	query: string
}): Promise<Array<Row>> {
	const url = `${input.baseUrl.replace(/\/$/, '')}/client/v4/accounts/${input.accountId}/analytics_engine/sql`
	let lastError: Error | undefined
	for (
		let attempt = 1;
		attempt <= analyticsEngineSqlRetryMaxAttempts;
		attempt++
	) {
		const response = await fetch(url, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${input.apiToken}`,
			},
			body: input.query,
			signal: AbortSignal.timeout(analyticsEngineSqlTimeoutMs),
		})
		const text = await response.text()
		if (response.ok) {
			const parsed = JSON.parse(text) as {
				data?: Array<Row>
			}
			return parsed.data ?? []
		}
		lastError = new Error(
			`Analytics Engine SQL query failed (${response.status}): ${text.slice(0, 500)}`,
		)
		if (
			!isRetryableAnalyticsEngineSqlStatus(response.status) ||
			attempt === analyticsEngineSqlRetryMaxAttempts
		) {
			throw lastError
		}
		await sleep(analyticsEngineSqlRetryBaseDelayMs * 2 ** (attempt - 1))
	}
	throw lastError ?? new Error('Analytics Engine SQL query failed')
}

function finiteValue(value: number | string | undefined) {
	const parsed = Number(value)
	return Number.isFinite(parsed) ? parsed : 0
}

function toCount(value: number | string | undefined) {
	return Math.round(finiteValue(value))
}

/**
 * Keep Analytics Engine rows whose billing id is still a live user or a live
 * org. Team org ids have no `users` row. Personal orgs share
 * `stable_user_id`. Soft-deleted owners stay out so the hourly recompute
 * cannot rebuild their rollups.
 */
export async function filterLiveUsageRows<T extends { user_id: string }>(
	db: D1Database,
	rows: Array<T>,
) {
	const systemRows = rows.filter((row) => row.user_id === 'system:email')
	const ownerIds = [
		...new Set(
			rows
				.map((row) => row.user_id)
				.filter((userId) => userId && userId !== 'system:email'),
		),
	]
	const live = new Set<string>()
	for (let index = 0; index < ownerIds.length; index += 80) {
		const chunk = ownerIds.slice(index, index + 80)
		const placeholders = chunk.map(() => '?').join(', ')
		const [users, orgs] = await Promise.all([
			runD1WithRetry(() =>
				db
					.prepare(
						`SELECT stable_user_id FROM users
						WHERE deleting_at IS NULL${andLiveDeletedAtSql()}
							AND stable_user_id IN (${placeholders})`,
					)
					.bind(...chunk)
					.all<{ stable_user_id: string }>(),
			),
			runD1WithRetry(() =>
				db
					.prepare(
						`SELECT id FROM orgs
						WHERE deleting_at IS NULL${andLiveDeletedAtSql()}
							AND id IN (${placeholders})`,
					)
					.bind(...chunk)
					.all<{ id: string }>(),
			),
		])
		for (const row of users.results ?? []) live.add(row.stable_user_id)
		for (const row of orgs.results ?? []) live.add(row.id)
	}
	return [...systemRows, ...rows.filter((row) => live.has(row.user_id))]
}

function rollupPairKey(row: { user_id: string; metric: string }) {
	return `${row.user_id}\n${row.metric}`
}

function previousMonth(month: string) {
	const [year, monthNumber] = month.split('-').map(Number)
	return new Date(Date.UTC(year ?? 1970, (monthNumber ?? 1) - 2, 1))
		.toISOString()
		.slice(0, 7)
}

type StoredRollup = Pick<
	AnalyticsEngineSqlRow,
	'user_id' | 'metric' | 'event_count' | 'total_cpu_ms'
>

// Finish the comparison before the first write, including all pages. Reuse
// those exact keys for cleanup so a later insert cannot join the delete set.
async function readStoredRollups(db: D1Database, month: string) {
	const stored: Array<StoredRollup> = []
	const pageSize = 500
	let after = 0
	while (true) {
		const { results } = await runD1WithRetry(() =>
			db
				.prepare(
					`SELECT rowid,user_id,metric,event_count,total_cpu_ms FROM usage_rollups
 WHERE month=? AND rowid>? AND (${liveUserMatchSql('usage_rollups.user_id')} OR ${liveOrgMatchSql('usage_rollups.user_id')} OR user_id='system:email')
 ORDER BY rowid LIMIT ?`,
				)
				.bind(month, after, pageSize)
				.all<StoredRollup & { rowid: number }>(),
		)
		stored.push(...results)
		if (results.length < pageSize) return stored
		after = results[results.length - 1]!.rowid
	}
}

async function deleteStaleCurrentMonthRollups(input: {
	db: D1Database
	month: string
	stalePairs: Array<StoredRollup>
}) {
	const { stalePairs } = input
	let deleted = 0
	for (
		let index = 0;
		index < stalePairs.length;
		index += deleteStatementPairLimit
	) {
		const chunk = stalePairs.slice(index, index + deleteStatementPairLimit)
		const pairPredicates = chunk
			.map(() => '(user_id = ? AND metric = ?)')
			.join(' OR ')
		const result = await runD1WithRetry(() =>
			input.db
				.prepare(
					`DELETE FROM usage_rollups WHERE month = ? AND (${pairPredicates})`,
				)
				.bind(
					input.month,
					...chunk.flatMap((pair) => [pair.user_id, pair.metric]),
				)
				.run(),
		)
		deleted += result.meta.changes ?? 0
	}
	return deleted
}

async function deleteNonLiveUserRollups(input: {
	db: D1Database
	months: [string, string]
}) {
	const result = await runD1WithRetry(() =>
		input.db
			.prepare(
				`DELETE FROM usage_rollups
				WHERE month IN (?, ?)
					AND user_id != 'system:email'
					AND NOT ${liveUserMatchSql('usage_rollups.user_id')}
					AND NOT ${liveOrgMatchSql('usage_rollups.user_id')}`,
			)
			.bind(...input.months)
			.run(),
	)
	return Number(result.meta.changes ?? 0)
}

/**
 * Recompute the current UTC month's `usage_rollups` rows from Analytics
 * Engine: upsert absolute values for every (user, metric) pair in the result
 * and delete current-month rows absent from it. No-op (with a debug log)
 * when the Analytics Engine binding or the Cloudflare REST credentials are
 * unavailable.
 */
export async function aggregateUsageRollups(
	env: UsageAggregationEnv,
	now: Date = new Date(),
): Promise<UsageAggregationResult> {
	const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = env.CLOUDFLARE_API_TOKEN?.trim()
	if (!env.USAGE_EVENTS || !accountId || !apiToken) {
		console.debug(
			'usage-rollup-aggregation-skipped',
			'missing USAGE_EVENTS binding or Cloudflare REST credentials',
		)
		return {
			skipped: true,
			reason: 'missing-analytics-config',
			budgetUnitsByOrg: env.USAGE_EVENTS ? new Map() : undefined,
		}
	}

	const month = now.toISOString().slice(0, 'YYYY-MM'.length)
	const priorMonth = previousMonth(month)
	const priorMonthDate = new Date(
		Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15),
	)
	const baseUrl =
		env.CLOUDFLARE_API_BASE_URL?.trim() || 'https://api.cloudflare.com'
	const dataset = resolveUsageEventsDataset(env)
	const progress = await runD1WithRetry(() =>
		env.APP_DB.prepare(
			`SELECT user_id, meter FROM credit_debit_progress
			 WHERE month = ? AND accounted_units > 0
			 UNION
			 SELECT user_id, CASE metric WHEN 'dynamic_worker_day' THEN 'unique_worker_days' ELSE metric END
			 FROM usage_rollups
			 WHERE month = ? AND (
				(metric = 'dynamic_worker_day' AND event_count > ?)
				OR (metric = 'durable_object_rows_read' AND event_count > ?)
				OR (metric = 'customer_code_cpu_ms' AND total_cpu_ms > ?)
			 )
			 LIMIT ?`,
		)
			.bind(
				month,
				month,
				proCreditsPlanLimits.maxUniqueWorkerDaysPerMonth,
				proCreditsPlanLimits.maxDurableObjectRowsReadPerMonth,
				proCreditsPlanLimits.maxDynamicWorkerCpuMsPerMonth,
				maxHourlyBudgetPairs + 1,
			)
			.all<BudgetProgress>(),
	)
	const [currentAnalyticsRows, previousAnalyticsRows] = await Promise.all([
		queryAnalyticsEngineSql({
			accountId,
			apiToken,
			baseUrl,
			query: buildMonthToDateAggregateQuery(
				dataset,
				utcMonthBounds(now),
				progress.results,
			),
		}),
		queryAnalyticsEngineSql({
			accountId,
			apiToken,
			baseUrl,
			query: buildMonthToDateAggregateQuery(
				dataset,
				utcMonthBounds(priorMonthDate),
			),
		}),
	])
	const [liveCurrentAnalyticsRows, livePreviousAnalyticsRows] =
		await Promise.all([
			filterLiveUsageRows(env.APP_DB, currentAnalyticsRows),
			filterLiveUsageRows(env.APP_DB, previousAnalyticsRows),
		])
	const rows = [
		...liveCurrentAnalyticsRows.map((row) => ({ ...row, month })),
		...livePreviousAnalyticsRows.map((row) => ({
			...row,
			month: priorMonth,
		})),
	]
	const analyticsMonthsWithRows = new Set<string>()
	if (liveCurrentAnalyticsRows.some((row) => row.user_id && row.metric)) {
		analyticsMonthsWithRows.add(month)
	}
	if (livePreviousAnalyticsRows.some((row) => row.user_id && row.metric)) {
		analyticsMonthsWithRows.add(priorMonth)
	}

	const updatedAt = now.toISOString()
	const emailRows = await readIdempotentInboundEmailUsage({
		db: env.APP_DB,
		months: [month, priorMonth],
	})
	const liveEmailRows = await filterLiveUsageRows(env.APP_DB, emailRows)
	// Derive the subject split and the debit totals from one sample.
	// A separate attribution query can lag a debit or include newer work.
	const budgetUnitsByOrg = new Map<
		string,
		Array<BudgetSpendAttributionDailyUnit>
	>()
	const mergedRows = new Map<string, AnalyticsEngineSqlRow>()
	const allRows: Array<AnalyticsEngineSqlRow> = [
		...rows,
		...liveEmailRows.filter(
			(row) => row.month && analyticsMonthsWithRows.has(row.month),
		),
	]
	// Keep the historical write total. Expose the internal share from the
	// same sample without another Analytics Engine point or query.
	for (const row of rows) {
		if (
			row.metric !== 'durable_object_rows_written' ||
			!Number(row.platform_writes)
		)
			continue
		allRows.push({
			...row,
			metric: 'durable_object_platform_rows_written',
			event_count: Number(row.platform_writes),
		})
	}
	for (const row of allRows) {
		if (!row.user_id || !row.metric) continue
		const rowMonth = row.month ?? month
		const key = `${rowMonth}\n${rollupPairKey(row)}`
		const existing = mergedRows.get(key)
		const merged = {
			max_interval: Math.max(
				finiteValue(existing?.max_interval),
				finiteValue(row.max_interval),
			),
			observed_units:
				finiteValue(existing?.observed_units) + finiteValue(row.observed_units),
			user_id: row.user_id,
			metric: row.metric,
			month: rowMonth,
			event_count:
				finiteValue(existing?.event_count) + finiteValue(row.event_count),
			error_count:
				finiteValue(existing?.error_count) + finiteValue(row.error_count),
			caught_count:
				finiteValue(existing?.caught_count) + finiteValue(row.caught_count),
			total_duration_ms:
				finiteValue(existing?.total_duration_ms) +
				finiteValue(row.total_duration_ms),
			total_cpu_ms:
				finiteValue(existing?.total_cpu_ms) + finiteValue(row.total_cpu_ms),
			total_bytes:
				finiteValue(existing?.total_bytes) + finiteValue(row.total_bytes),
		}
		mergedRows.set(key, merged)
		if (rowMonth !== month) continue
		const meter = creditAttributionMeterFromRollup(row.metric)
		const day = Number(row.budget_day)
		if (!meter || !Number.isInteger(day) || day < 1 || day > 31) continue
		// Round the cumulative total, never individual subjects. This carries
		// fractional CPU-ms across buckets without changing the org's bill.
		const field =
			meter === 'customer_code_cpu_ms' ? 'total_cpu_ms' : 'event_count'
		const units = toCount(merged[field]) - toCount(existing?.[field])
		if (units <= 0) continue
		const automationSource =
			normalizeCreditAttributionAutomationSource(row.automation_source) ?? ''
		const budget = budgetUnitsByOrg.get(row.user_id) ?? []
		budget.push({
			day: month + '-' + String(day).padStart(2, '0'),
			hour: Number(row.budget_hour ?? 0),
			...(row.first_second != null && row.last_second != null
				? {
						firstMs: Number(row.first_second) * 1000,
						lastMs: Number(row.last_second) * 1000 + 999,
					}
				: {}),
			meter,
			actorUserId: automationSource
				? ''
				: row.actor_user_id?.trim() || row.user_id,
			automationSource,
			units,
		})
		budgetUnitsByOrg.set(row.user_id, budget)
	}
	const presentRows = [...mergedRows.values()]
	const currentRows = presentRows.filter(
		(row) => (row.month ?? month) === month,
	)
	const current = await checkSample(env.APP_DB, month, currentRows)
	if (current.skipped) return current
	const priorRows = presentRows.filter((row) => row.month === priorMonth)
	const prior = await checkSample(env.APP_DB, priorMonth, priorRows)
	if (prior.skipped) return prior
	const creditRollups = current.creditRollups
	const debitUsage: DebitUsage = new Map()
	for (const row of presentRows) {
		const meter = creditAttributionMeterFromRollup(row.metric)
		if (!meter) continue
		const key = debitUsageKey(row.month ?? month, row.user_id)
		const usage = debitUsage.get(key) ?? {
			unique_worker_days: 0,
			durable_object_rows_read: 0,
			customer_code_cpu_ms: 0,
		}
		usage[meter] = Math.max(0, creditUnits(row))
		debitUsage.set(key, usage)
	}
	const upsertedRows = await writeUsageRows(env.APP_DB, presentRows, (row) =>
		env.APP_DB.prepare(usageRollupAbsoluteUpsertStatement).bind(
			row.user_id,
			row.metric,
			row.month ?? month,
			toCount(row.event_count),
			toCount(row.error_count),
			toCount(row.caught_count ?? 0),
			toCount(row.total_duration_ms),
			toCount(row.total_cpu_ms),
			toCount(row.total_bytes),
			updatedAt,
		),
	)
	const users = new Set(presentRows.map((row) => row.user_id)).size
	const deletedStaleRows = await deleteStaleCurrentMonthRollups({
		db: env.APP_DB,
		month,
		stalePairs: current.stalePairs,
	})
	const deletedNonLiveRows = await deleteNonLiveUserRollups({
		db: env.APP_DB,
		months: [month, priorMonth],
	})
	const deletedRows = deletedStaleRows + deletedNonLiveRows

	const result = {
		skipped: false as const,
		month,
		upsertedRows,
		deletedRows,
		users,
	}
	console.info(
		'usage-rollup-aggregation',
		JSON.stringify({ ...result, creditRollups }),
	)
	for (const [meter, summary] of Object.entries(creditRollups)) {
		if (summary.deltaUnits < 0) {
			console.warn(
				'usage-rollup-credit-sample-decreased',
				JSON.stringify({ month, meter, ...summary }),
			)
		}
	}
	return { ...result, budgetUnitsByOrg, debitUsage }
}

const creditRollupMetrics = [
	'dynamic_worker_day',
	'durable_object_rows_read',
	'customer_code_cpu_ms',
] as const

type CreditRollupMetric = (typeof creditRollupMetrics)[number]

export type CreditRollupAuditSummary = Record<
	CreditRollupMetric,
	{
		orgs: number
		totalUnits: number
		previousOrgs: number
		previousTotalUnits: number
		deltaUnits: number
	}
>

function creditUnits(row: StoredRollup) {
	return toCount(
		row.metric === 'customer_code_cpu_ms' ? row.total_cpu_ms : row.event_count,
	)
}

const growthFloors = {
	dynamic_worker_day: 1000,
	durable_object_rows_read:
		proCreditsPlanLimits.maxDurableObjectRowsReadPerMonth,
	customer_code_cpu_ms: proCreditsPlanLimits.maxDynamicWorkerCpuMsPerMonth,
}

// Allow small corrections and a sparse start to a month. A mature month
// should retain at least 75% of its keys and most owners on each meter.
function lostCoverage(before: number, after: number) {
	return before >= 10 && after < before * 0.75
}

async function checkSample(
	db: D1Database,
	month: string,
	rows: Array<AnalyticsEngineSqlRow>,
) {
	const stored = await readStoredRollups(db, month)
	const keys = new Set(rows.map(rollupPairKey))
	const stalePairs = stored.filter((row) => !keys.has(rollupPairKey(row)))
	const previousOrgs = new Set(stored.map((row) => row.user_id)).size
	const orgs = new Set(rows.map((row) => row.user_id)).size
	const creditRollups = summarizeCreditRollups(rows, creditTotals(stored))
	function skip(reason: string) {
		console.warn(
			'usage-rollup-aggregation-skipped',
			JSON.stringify({
				month,
				reason,
				orgs,
				previousOrgs,
				previousRows: stored.length,
				missingRows: stalePairs.length,
				creditRollups,
			}),
		)
		Sentry.metrics?.count('usage.rollup.skipped', 1, { attributes: { reason } })
		return { skipped: true as const, reason }
	}
	if (!rows.length && stored.length) return skip('empty-sample')
	if (lostCoverage(previousOrgs, orgs)) return skip('org-coverage')
	if (lostCoverage(stored.length, stored.length - stalePairs.length))
		return skip('row-coverage')
	for (const metric of creditRollupMetrics) {
		const summary = creditRollups[metric]
		if (lostCoverage(summary.previousOrgs, summary.orgs))
			return skip('meter-coverage')
		const meterRows = rows.filter((row) => row.metric === metric)
		const rounded = meterRows.filter(
			(row) => creditUnits(row) > 0 && creditUnits(row) % 1000 === 0,
		).length
		if (rounded >= 3 && rounded * 2 >= summary.orgs)
			return skip('rounded-units')
		if (
			summary.previousTotalUnits >= growthFloors[metric] &&
			summary.totalUnits >= summary.previousTotalUnits * 3
		)
			return skip('total-spike')
		// Normal sampling weights historical events too. Compare the increase
		// against the unweighted units, never the entire weighted balance.
		const previous = new Map(
			stored
				.filter((row) => row.metric === metric)
				.map((row) => [row.user_id, creditUnits(row)]),
		)
		for (const row of meterRows) {
			if (toCount(row.max_interval) >= 1000) return skip('coarse-sample')
			const units = creditUnits(row)
			const growth = units - (previous.get(row.user_id) ?? 0)
			if (units >= growthFloors[metric] && growth > toCount(row.observed_units))
				return skip('unsupported-growth')
		}
	}
	return { skipped: false as const, creditRollups, stalePairs }
}

function creditTotals(currentRows: Array<StoredRollup>) {
	const current = new Map<
		CreditRollupMetric,
		{ orgs: number; totalUnits: number }
	>()
	for (const metric of creditRollupMetrics) {
		current.set(metric, { orgs: 0, totalUnits: 0 })
	}
	for (const row of currentRows) {
		if (!creditRollupMetrics.includes(row.metric as CreditRollupMetric)) {
			continue
		}
		const metric = row.metric as CreditRollupMetric
		const units = creditUnits(row)
		const entry = current.get(metric)!
		if (units > 0) entry.orgs += 1
		entry.totalUnits += units
	}
	return current
}

function summarizeCreditRollups(
	rows: Array<StoredRollup>,
	previous: ReturnType<typeof creditTotals>,
): CreditRollupAuditSummary {
	const current = creditTotals(rows)
	return {
		dynamic_worker_day: buildCreditRollupMetricAudit(
			current.get('dynamic_worker_day')!,
			previous.get('dynamic_worker_day'),
		),
		durable_object_rows_read: buildCreditRollupMetricAudit(
			current.get('durable_object_rows_read')!,
			previous.get('durable_object_rows_read'),
		),
		customer_code_cpu_ms: buildCreditRollupMetricAudit(
			current.get('customer_code_cpu_ms')!,
			previous.get('customer_code_cpu_ms'),
		),
	}
}

function buildCreditRollupMetricAudit(
	current: { orgs: number; totalUnits: number },
	previous: { orgs: number; totalUnits: number } | undefined,
) {
	const previousOrgs = previous?.orgs ?? 0
	const previousTotalUnits = previous?.totalUnits ?? 0
	return {
		orgs: current.orgs,
		totalUnits: current.totalUnits,
		previousOrgs,
		previousTotalUnits,
		deltaUnits: current.totalUnits - previousTotalUnits,
	}
}
