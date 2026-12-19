/**
 * Load and (in production) recompute daily credit-attribution units from
 * Analytics Engine into `usage_attribution_daily`. Local/dev upserts on
 * each billable `recordUsage` write instead.
 */
import { utcDayKey, utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { connectionUsageRetentionDays } from '#worker/usage/connection-usage-rollup.ts'
import { createDailyCreditCost } from '#universal/credits.ts'
import type { BudgetSpendAttributionDailyUnit } from '#universal/budget-spend-attribution.ts'
import { computeOverageWarningResourceLabels } from '#universal/compute-overage.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	summarizeAdHocConnectionUsage,
	buildCreditAttributionBreakdown,
	creditAttributionMeters,
	creditAttributionMeterFromComputeResource,
	creditAttributionMeterFromRollup,
	creditAttributionUsageEventTypes,
	normalizeCreditAttributionAutomationSource,
	type CreditAttributionBreakdown,
	type CreditAttributionDailyUnit,
	type CreditAttributionMeter,
	type CreditAttributionVisitorRow,
} from '#universal/credit-attribution.ts'
import type { AccountUsageComputeOverage } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import {
	customerCpuSql,
	usageRollupMetricSql,
	filterLiveUsageRows,
	queryAnalyticsEngineSql,
	resolveUsageEventsDataset,
	type UsageAggregationEnv,
} from '#worker/usage/aggregate-rollups.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { writeUsageRows } from './write-usage-rows.ts'
import { liveBillingOwnerSql } from './live-billing-owner.ts'

const attributionUpsertStatement = `
INSERT INTO usage_attribution_daily (
	user_id, day, package_id, meter, units, updated_at,
	actor_user_id, automation_source
) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE ${liveBillingOwnerSql('?1')}
ON CONFLICT (user_id, day, package_id, meter) DO UPDATE SET
	units = excluded.units,
	updated_at = excluded.updated_at,
	actor_user_id = excluded.actor_user_id,
	automation_source = excluded.automation_source
WHERE units IS NOT excluded.units
  OR actor_user_id IS NOT excluded.actor_user_id
  OR automation_source IS NOT excluded.automation_source
`.trim()

const visitorAttributionUpsertStatement = `
INSERT INTO package_app_visitor_attribution_daily (
	user_id, day, package_id, visitor_user_id, meter, units, updated_at,
	billed_org_id, visitor_profile_id
) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE ${liveBillingOwnerSql('?1')}
ON CONFLICT (
	user_id, day, package_id, visitor_user_id, visitor_profile_id,
	billed_org_id, meter
) DO UPDATE SET
	units = excluded.units,
	updated_at = excluded.updated_at
WHERE units IS NOT excluded.units
`.trim()

const billableEventsSql = creditAttributionUsageEventTypes
	.map((type) =>
		type === 'dynamic_worker_cpu' ? `(${customerCpuSql})` : `blob2 = '${type}'`,
	)
	.join(' OR ')

// CPU uses measured milliseconds, never tail deliveries or wall time. Keep
// every if() branch a Float for Analytics Engine.
const attributionUnitsSql = `sum(
	if(blob2 = 'dynamic_worker_cpu', double2,
		if(blob2 = 'durable_object_rows_read' AND double3 > 0, double3, 1.0)
	) * _sample_interval
)`

// A debit starts at the previous progress for its meter. Only those
// org/meter pairs can have a paid interval after forgiven usage in this
// snapshot. Retain the hourly split in the same weighted AE query, without
// adding a D1 row per actor, hour or payment. Bound the SQL text even if
// the number of past-include wallets grows beyond the inline list.
const maxHourlyBudgetPairs = 200

type BudgetProgress = { user_id: string; meter: string }

function budgetHourSql(progress: ReadonlyArray<BudgetProgress>) {
	if (progress.length > maxHourlyBudgetPairs) return 'toHour(timestamp)'
	const conditions: Array<string> = []
	for (const meter of creditAttributionMeters) {
		const owners = progress
			.filter((row) => row.meter === meter)
			.map((row) => row.user_id)
		if (!owners.length) continue
		if (owners.some((id) => !/^[A-Za-z0-9:._-]{1,128}$/.test(id)))
			return 'toHour(timestamp)'
		const event =
			meter === 'unique_worker_days'
				? 'dynamic_worker_day'
				: meter === 'customer_code_cpu_ms'
					? 'dynamic_worker_cpu'
					: meter
		conditions.push(
			`(blob2 = '${event}' AND blob1 IN (${owners.map((id) => `'${id}'`).join(', ')}))`,
		)
	}
	return conditions.length
		? `if(${conditions.join(' OR ')}, toHour(timestamp), 0)`
		: '0'
}

/**
 * Group by both package and budget subject. Several members and automations
 * can run the same package on one day. Selecting the latest actor would give
 * that actor the entire package's spend.
 */
export function buildCreditAttributionDailyQuery(
	dataset: string,
	bounds: { monthStart: string; nextMonthStart: string },
	progress: ReadonlyArray<BudgetProgress> = [],
) {
	return `
SELECT
	blob1 AS user_id,
	toDate(timestamp) AS day,
	blob9 AS package_id,
	${usageRollupMetricSql} AS event_type,
	blob10 AS actor_user_id,
	blob11 AS automation_source,
	${budgetHourSql(progress)} AS budget_hour,
	${attributionUnitsSql} AS units
FROM ${dataset}
WHERE timestamp >= toDateTime('${bounds.monthStart}')
	AND timestamp < toDateTime('${bounds.nextMonthStart}')
	AND (${billableEventsSql})
GROUP BY user_id, day, package_id, event_type, actor_user_id, automation_source, budget_hour
ORDER BY user_id, day, event_type, budget_hour, actor_user_id, automation_source
FORMAT JSON
`.trim()
}

/**
 * Visitor attribution stays under the app's owning org. `blob16` is that org
 * when a visiting org was billed (`blob1`, ADR 0095); then `billed_org_id`
 * names the visiting org. Empty `billed_org_id` means the owner paid.
 * `blob17` is the agent profile that visited for the person; empty means the
 * person visited themselves.
 */
export function buildPackageAppVisitorAttributionDailyQuery(
	dataset: string,
	bounds: { monthStart: string; nextMonthStart: string },
) {
	return `
SELECT
	if(blob16 != '', blob16, blob1) AS user_id,
	if(blob16 != '', blob1, '') AS billed_org_id,
	toDate(timestamp) AS day,
	blob9 AS package_id,
	blob14 AS visitor_user_id,
	blob17 AS visitor_profile_id,
	${usageRollupMetricSql} AS event_type,
	${attributionUnitsSql} AS units
FROM ${dataset}
WHERE timestamp >= toDateTime('${bounds.monthStart}')
	AND timestamp < toDateTime('${bounds.nextMonthStart}')
	AND blob15 = 'package-app'
	AND (${billableEventsSql})
	AND blob9 != ''
GROUP BY user_id, billed_org_id, day, package_id, visitor_user_id, visitor_profile_id, event_type
FORMAT JSON
`.trim()
}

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

type AttributionAnalyticsRow = {
	user_id: string
	day: string
	package_id: string | null
	event_type: string
	actor_user_id?: string | null
	automation_source?: string | null
	budget_hour?: number | string
	units: number | string
}

type VisitorAttributionAnalyticsRow = AttributionAnalyticsRow & {
	visitor_user_id?: string | null
	visitor_profile_id?: string | null
	billed_org_id?: string | null
}

// Order by the complete day-leading key so pages cannot skip rows on a
// busy day. The table names and column names are fixed here, never inputs.
const attributionKeys = {
	usage_attribution_daily: ['day', 'user_id', 'package_id', 'meter'],
	package_app_visitor_attribution_daily: [
		'day',
		'user_id',
		'package_id',
		'visitor_user_id',
		'visitor_profile_id',
		'billed_org_id',
		'meter',
	],
} as const

async function deleteMissingAttribution(
	db: D1Database,
	table: keyof typeof attributionKeys,
	month: string,
	nextMonth: string,
	present: Pick<ReadonlySet<string>, 'has'>,
) {
	const keys = attributionKeys[table]
	const columns = keys.join(', ')
	const placeholders = keys.map(() => '?').join(',')
	const values = (row: Record<string, string>) => keys.map((key) => row[key]!)
	const pageSize = 250
	const query = `SELECT ${columns} FROM ${table}
    WHERE (${columns}) > (${placeholders}) AND day < ?
    ORDER BY ${columns} LIMIT ?`
	const remove = `DELETE FROM ${table} WHERE (${columns}) = (${placeholders})`
	let cursor = keys.map((key) => (key === 'day' ? month + '-01' : ''))
	while (true) {
		const { results } = await runD1WithRetry(() =>
			db
				.prepare(query)
				.bind(...cursor, nextMonth, pageSize)
				.all<Record<string, string>>(),
		)
		await writeUsageRows(db, results, (row) => {
			const key = values(row)
			if (present.has(JSON.stringify(key))) return
			return db.prepare(remove).bind(...key)
		})
		if (results.length < pageSize) break
		cursor = values(results[results.length - 1]!)
	}
}

/** D1 bind budget: one for user_id plus package ids per IN chunk. */
const attributionPackageLabelChunkSize = 80

/**
 * Recompute the current UTC month's attribution daily rows from Analytics
 * Engine. Called from the same hourly lane as `usage_rollups`. No-op when
 * AE credentials are missing (local path already upserts on write).
 */
export async function aggregateCreditAttributionDaily(
	env: UsageAggregationEnv,
	now: Date = new Date(),
): Promise<
	| { skipped: true; reason: string }
	| {
			skipped: false
			upserted: number
			budgetUnitsByOrg: Map<string, Array<BudgetSpendAttributionDailyUnit>>
	  }
> {
	const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = env.CLOUDFLARE_API_TOKEN?.trim()
	if (!env.USAGE_EVENTS || !accountId || !apiToken) {
		return { skipped: true, reason: 'missing-analytics-config' }
	}
	const baseUrl =
		env.CLOUDFLARE_API_BASE_URL?.trim() || 'https://api.cloudflare.com'
	const dataset = resolveUsageEventsDataset(env)
	const bounds = utcMonthBounds(now)
	const month = utcMonthKey(now)
	const progress = await runD1WithRetry(() =>
		env.APP_DB.prepare(
			`SELECT user_id, meter FROM credit_debit_progress
			 WHERE month = ? AND accounted_units > 0 LIMIT ?`,
		)
			.bind(month, maxHourlyBudgetPairs + 1)
			.all<BudgetProgress>(),
	)
	const [analyticsRows, visitorAnalyticsRows] = await Promise.all([
		queryAnalyticsEngineSql<AttributionAnalyticsRow>({
			accountId,
			apiToken,
			baseUrl,
			query: buildCreditAttributionDailyQuery(
				dataset,
				bounds,
				progress.results,
			),
		}),
		queryAnalyticsEngineSql<VisitorAttributionAnalyticsRow>({
			accountId,
			apiToken,
			baseUrl,
			query: buildPackageAppVisitorAttributionDailyQuery(dataset, bounds),
		}),
	])
	// Same live-owner guard as usage_rollups: AE retains points after account
	// deletion; never reinsert those into D1 attribution rows. Team org ids
	// stay when the org row is live.
	const [liveRows, liveVisitorRows] = await Promise.all([
		filterLiveUsageRows(env.APP_DB, analyticsRows),
		filterLiveUsageRows(env.APP_DB, visitorAnalyticsRows),
	])
	const updatedAt = now.toISOString()
	// Project the same weighted feed twice. D1 keeps its existing per-package
	// key. The current sweep gets per-subject units, summed across packages,
	// before that key loses the identities. Neither projection is incremental.
	const packages = new Map<
		string,
		{
			orgId: string
			day: string
			packageId: string
			meter: CreditAttributionMeter
			units: number
			actorUserId: string | null
			automationSource: string | null
		}
	>()
	const budgetUnitsByOrg = new Map<
		string,
		Array<BudgetSpendAttributionDailyUnit>
	>()
	for (const row of liveRows) {
		const meter = creditAttributionMeterFromRollup(row.event_type)
		const day = String(row.day).slice(0, 10)
		const units = Number(row.units)
		if (
			!meter ||
			!day.startsWith(month) ||
			!Number.isFinite(units) ||
			units <= 0
		)
			continue
		const packageId = (row.package_id ?? '').trim()
		const key = JSON.stringify([day, row.user_id, packageId, meter])
		const source = normalizeCreditAttributionAutomationSource(
			row.automation_source,
		)
		const actorUserId = source ? '' : row.actor_user_id?.trim() || row.user_id
		const stored = packages.get(key)
		if (stored) {
			stored.units += units
			// A mixed package row does not have a single actor.
			if (
				stored.actorUserId !== actorUserId ||
				stored.automationSource !== source
			) {
				stored.actorUserId = null
				stored.automationSource = null
			}
		} else {
			packages.set(key, {
				orgId: row.user_id,
				day,
				packageId,
				meter,
				units,
				actorUserId,
				automationSource: source,
			})
		}
		// SQL orders the packages of each subject together.
		const budget = budgetUnitsByOrg.get(row.user_id) ?? []
		const last = budget.at(-1)
		const hour = Number(row.budget_hour ?? 0)
		const automationSource = source ?? ''
		if (
			last &&
			last.day === day &&
			last.hour === hour &&
			last.meter === meter &&
			last.actorUserId === actorUserId &&
			last.automationSource === automationSource
		) {
			last.units += units
		} else {
			budget.push({ day, hour, meter, actorUserId, automationSource, units })
		}
		budgetUnitsByOrg.set(row.user_id, budget)
	}
	const upserted = await writeUsageRows(
		env.APP_DB,
		packages.values(),
		(row) => {
			return env.APP_DB.prepare(attributionUpsertStatement).bind(
				row.orgId,
				row.day,
				row.packageId,
				row.meter,
				row.units,
				updatedAt,
				row.actorUserId,
				row.automationSource,
			)
		},
	)
	const presentVisitorKeys = new Set<string>()
	const visitorUpserted = await writeUsageRows(
		env.APP_DB,
		liveVisitorRows,
		(row) => {
			const meter = creditAttributionMeterFromRollup(row.event_type)
			const day = String(row.day).slice(0, 10)
			const units = Number(row.units)
			const packageId = (row.package_id ?? '').trim()
			if (
				!meter ||
				!day.startsWith(month) ||
				!packageId ||
				!Number.isFinite(units) ||
				units <= 0
			)
				return
			const visitorUserId = row.visitor_user_id ?? ''
			const visitorProfileId = (row.visitor_profile_id ?? '').trim()
			const billedOrgId = (row.billed_org_id ?? '').trim()
			presentVisitorKeys.add(
				JSON.stringify([
					day,
					row.user_id,
					packageId,
					visitorUserId,
					visitorProfileId,
					billedOrgId,
					meter,
				]),
			)
			return env.APP_DB.prepare(visitorAttributionUpsertStatement).bind(
				row.user_id,
				day,
				packageId,
				visitorUserId,
				meter,
				units,
				updatedAt,
				billedOrgId,
				visitorProfileId,
			)
		},
	)
	// An empty feed may be ingestion lag. Reconcile each nonempty feed
	// independently, even if every owner in that feed has been deleted.
	const nextMonth = bounds.nextMonthStart.slice(0, 10)
	if (analyticsRows.length)
		await deleteMissingAttribution(
			env.APP_DB,
			'usage_attribution_daily',
			month,
			nextMonth,
			packages,
		)
	if (visitorAnalyticsRows.length)
		await deleteMissingAttribution(
			env.APP_DB,
			'package_app_visitor_attribution_daily',
			month,
			nextMonth,
			presentVisitorKeys,
		)
	return {
		skipped: false,
		upserted: upserted + visitorUpserted,
		budgetUnitsByOrg,
	}
}

async function readCreditAttributionDailyUnits(input: {
	db: D1Database
	stableUserId: string
	month: string
}): Promise<Array<CreditAttributionDailyUnit>> {
	const nextMonth = nextUtcMonthKey(input.month)
	const rows = await input.db
		.prepare(
			`SELECT day, package_id, meter, units
			 FROM usage_attribution_daily
			 WHERE user_id = ?
				AND day >= ?
				AND day < ?
				AND meter IN (${creditAttributionMeters.map(() => '?').join(', ')})`,
		)
		.bind(
			input.stableUserId,
			`${input.month}-01`,
			`${nextMonth}-01`,
			...creditAttributionMeters,
		)
		.all<{
			day: string
			package_id: string
			meter: string
			units: number
		}>()
	const units: Array<CreditAttributionDailyUnit> = []
	for (const row of rows.results ?? []) {
		if (
			!(creditAttributionMeters as ReadonlyArray<string>).includes(row.meter)
		) {
			continue
		}
		units.push({
			day: row.day,
			packageId: row.package_id,
			meter: row.meter as CreditAttributionMeter,
			units: Number(row.units) || 0,
		})
	}
	return units
}

function nextUtcMonthKey(month: string) {
	const [yearText, monthText] = month.split('-')
	const year = Number(yearText)
	const monthIndex = Number(monthText) - 1
	const next = new Date(Date.UTC(year, monthIndex + 1, 1))
	return utcMonthKey(next)
}

/**
 * The month's attributed daily units with package labels: everything the
 * where-it-went spend rows need besides the compute includes.
 */
export async function loadCreditAttributionSources(input: {
	db: D1Database
	stableUserId: string
	username: string
	month: string
}): Promise<CreditAttributionSources> {
	const dailyUnits = await readCreditAttributionDailyUnits(input)
	const packageIds = [
		...new Set(
			dailyUnits
				.map((row) => row.packageId.trim())
				.filter((packageId) => packageId.length > 0),
		),
	]
	const { names, hrefs } = await loadPackageAttributionLabels({
		db: input.db,
		stableUserId: input.stableUserId,
		username: input.username,
		packageIds,
	})
	return { month: input.month, dailyUnits, names, hrefs }
}

export type CreditAttributionSources = {
	month: string
	dailyUnits: Array<CreditAttributionDailyUnit>
	names: Map<string, string>
	hrefs: Map<string, string>
}

function creditAttributionIncludes(
	computeOverage: AccountUsageComputeOverage | null,
) {
	return (
		computeOverage?.meters.map((meter) => ({
			meter: creditAttributionMeterFromComputeResource(meter.resource),
			include: meter.include,
		})) ?? creditAttributionMeters.map((meter) => ({ meter, include: 0 }))
	)
}

/** Where-it-went spend rows per package, without visitor or connection detail. */
export function buildCreditAttributionSpend(input: {
	sources: CreditAttributionSources
	computeOverage: AccountUsageComputeOverage | null
}): CreditAttributionBreakdown {
	return buildCreditAttributionBreakdown({
		month: input.sources.month,
		dailyUnits: input.sources.dailyUnits,
		includes: creditAttributionIncludes(input.computeOverage),
		packageNames: input.sources.names,
		packageHrefs: input.sources.hrefs,
	})
}

/** Full where-it-went for `/usage`: spend rows plus visitors and ad hoc connections. */
export async function loadCreditAttributionBreakdown(input: {
	db: D1Database
	stableUserId: string
	username: string
	computeOverage: AccountUsageComputeOverage | null
	now?: Date
}): Promise<CreditAttributionBreakdown> {
	const now = input.now ?? new Date()
	const month = utcMonthKey(now)
	const [sources, adHocConnections] = await Promise.all([
		loadCreditAttributionSources({
			db: input.db,
			stableUserId: input.stableUserId,
			username: input.username,
			month,
		}),
		loadAdHocConnectionUsage({
			db: input.db,
			stableUserId: input.stableUserId,
			now,
		}).catch((error: unknown) => {
			console.warn('credit-attribution-adhoc-connections-failed', error)
			return null
		}),
	])
	const includes = creditAttributionIncludes(input.computeOverage)
	const dailyUnits = sources.dailyUnits
	const breakdown = buildCreditAttributionSpend({
		sources,
		computeOverage: input.computeOverage,
	})
	const visitors = await loadPackageAppVisitorAttribution({
		db: input.db,
		stableUserId: input.stableUserId,
		month,
		dailyUnits,
		includes,
	})
	for (const row of breakdown.rows) {
		if (row.isAdHoc) continue
		const visitorData = visitors.get(row.packageId)
		if (!visitorData) continue
		row.visitors = visitorData.rows
		row.visitorCount = visitorData.total
		row.visitorsTruncated = visitorData.truncated
	}
	if (adHocConnections) breakdown.adHocConnections = adHocConnections
	return breakdown
}

/**
 * Ad hoc (no package) worker loads per connection this month, from
 * `usage_connection_daily`. That rollup keeps 14 days, so early in the
 * month this covers the whole month and later only the recent window.
 */
export async function loadAdHocConnectionUsage(input: {
	db: D1Database
	stableUserId: string
	now?: Date
}) {
	const now = input.now ?? new Date()
	const monthStart = `${utcMonthKey(now)}-01`
	const retentionStart = utcDayKey(
		new Date(now.getTime() - (connectionUsageRetentionDays - 1) * 86_400_000),
	)
	const sinceDay = retentionStart > monthStart ? retentionStart : monthStart
	const rows =
		(
			await input.db
				.prepare(
					`SELECT credential_kind, credential_id, SUM(units) AS units
					 FROM usage_connection_daily
					 WHERE user_id = ? AND day >= ? AND package_id = ''
						AND event_type = 'dynamic_worker_day'
					 GROUP BY credential_kind, credential_id`,
				)
				.bind(input.stableUserId, sinceDay)
				.all<{
					credential_kind: string
					credential_id: string
					units: number
				}>()
		).results ?? []
	return summarizeAdHocConnectionUsage({
		sinceDay,
		rows: rows.map((row) => ({
			credentialKind: row.credential_kind,
			credentialId: row.credential_id,
			units: Number(row.units) || 0,
		})),
	})
}

const maxPackageAppVisitorRows = 500
const visitorUsernameChunkSize = 80
const visitorUsernameLookupConcurrency = 4

export function selectPackageAppVisitorIds(
	visitors: ReadonlyArray<{ visitorId: string; creditsMicroUsd: number }>,
	limit = maxPackageAppVisitorRows,
) {
	return [...visitors]
		.sort(
			(left, right) =>
				right.creditsMicroUsd - left.creditsMicroUsd ||
				(left.visitorId < right.visitorId
					? -1
					: left.visitorId > right.visitorId
						? 1
						: 0),
		)
		.slice(0, limit)
		.map(({ visitorId }) => visitorId)
}

export async function loadPackageAppVisitorAttribution(input: {
	db: D1Database
	stableUserId: string
	month: string
	dailyUnits: ReadonlyArray<CreditAttributionDailyUnit>
	includes: ReadonlyArray<{ meter: CreditAttributionMeter; include: number }>
}): Promise<
	Map<
		string,
		{
			rows: Array<CreditAttributionVisitorRow>
			total: number
			truncated: boolean
		}
	>
> {
	const nextMonth = nextUtcMonthKey(input.month)
	const result = await input.db
		.prepare(
			`SELECT day, package_id, visitor_user_id, visitor_profile_id,
				billed_org_id, meter, units
			 FROM package_app_visitor_attribution_daily
			 WHERE user_id = ? AND day >= ? AND day < ?
			 ORDER BY day, package_id, meter, visitor_user_id, visitor_profile_id, billed_org_id`,
		)
		.bind(input.stableUserId, `${input.month}-01`, `${nextMonth}-01`)
		.all<{
			day: string
			package_id: string
			visitor_user_id: string
			visitor_profile_id?: string | null
			billed_org_id?: string | null
			meter: string
			units: number
		}>()
	const rows = (result.results ?? []).filter(
		(row) =>
			(creditAttributionMeters as ReadonlyArray<string>).includes(row.meter) &&
			Number.isFinite(Number(row.units)) &&
			Number(row.units) > 0,
	)
	const dailyPackageUnits = new Map<string, number>()
	for (const row of input.dailyUnits) {
		const key = `${row.packageId}\0${row.day}\0${row.meter}`
		dailyPackageUnits.set(
			key,
			(dailyPackageUnits.get(key) ?? 0) + Math.max(0, row.units),
		)
	}
	const packageDayCredits = new Map<string, number>()
	const costForDay = createDailyCreditCost(input.includes)
	const days = [...new Set(input.dailyUnits.map((row) => row.day))].sort()
	for (const day of days) {
		for (const meter of creditAttributionMeters) {
			const dayRows = input.dailyUnits.filter(
				(row) => row.day === day && row.meter === meter && row.units > 0,
			)
			const totalUnits = dayRows.reduce((sum, row) => sum + row.units, 0)
			if (totalUnits <= 0) continue
			const dayCredits = costForDay(meter, totalUnits)
			let attributed = 0
			dayRows.forEach((row, index) => {
				const credits =
					index === dayRows.length - 1
						? dayCredits - attributed
						: Math.floor((dayCredits * row.units) / totalUnits)
				attributed += credits
				packageDayCredits.set(`${row.packageId}\0${day}\0${meter}`, credits)
			})
		}
	}

	const coveredUnits = new Map<string, number>()
	const visitorsByPackage = new Map<
		string,
		Map<
			string,
			{
				lastDay: string
				units: Map<CreditAttributionMeter, number>
				credits: Map<CreditAttributionMeter, number>
				visitorOrgUnits: Map<CreditAttributionMeter, number>
				/** Agent profiles that visited for this person. */
				profileIds: Set<string>
			}
		>
	>()
	for (const row of rows) {
		const meter = row.meter as CreditAttributionMeter
		const visitorId = row.visitor_user_id
		const byVisitor = visitorsByPackage.get(row.package_id) ?? new Map()
		const visitor = byVisitor.get(visitorId) ?? {
			lastDay: row.day,
			units: new Map<CreditAttributionMeter, number>(),
			credits: new Map<CreditAttributionMeter, number>(),
			visitorOrgUnits: new Map<CreditAttributionMeter, number>(),
			profileIds: new Set<string>(),
		}
		if (row.day > visitor.lastDay) visitor.lastDay = row.day
		const profileId = row.visitor_profile_id?.trim()
		if (profileId) visitor.profileIds.add(profileId)
		const units = Number(row.units)
		if (row.billed_org_id?.trim()) {
			// The visitor's own org paid (ADR 0095): show the units, but none of
			// this org's credits are theirs.
			visitor.visitorOrgUnits.set(
				meter,
				(visitor.visitorOrgUnits.get(meter) ?? 0) + units,
			)
			byVisitor.set(visitorId, visitor)
			visitorsByPackage.set(row.package_id, byVisitor)
			continue
		}
		visitor.units.set(meter, (visitor.units.get(meter) ?? 0) + units)
		// Difference the cumulative shares so fractional microdollars carry
		// across visitors. A package can also run outside the app, so leave
		// that fraction unallocated. Independent sampling can overcount visits.
		const key = `${row.package_id}\0${row.day}\0${meter}`
		const packageUnits = dailyPackageUnits.get(key) ?? 0
		const packageCredits = packageDayCredits.get(key) ?? 0
		const from = coveredUnits.get(key) ?? 0
		const next = Math.min(packageUnits, from + units)
		coveredUnits.set(key, next)
		const visitorCredits =
			packageUnits > 0
				? Math.floor((packageCredits * next) / packageUnits) -
					Math.floor((packageCredits * from) / packageUnits)
				: 0
		visitor.credits.set(
			meter,
			(visitor.credits.get(meter) ?? 0) + visitorCredits,
		)
		byVisitor.set(visitorId, visitor)
		visitorsByPackage.set(row.package_id, byVisitor)
	}

	const rankedByPackage = new Map<
		string,
		Array<{
			visitorId: string
			visitor: {
				lastDay: string
				units: Map<CreditAttributionMeter, number>
				credits: Map<CreditAttributionMeter, number>
				visitorOrgUnits: Map<CreditAttributionMeter, number>
				/** Agent profiles that visited for this person. */
				profileIds: Set<string>
			}
			creditsMicroUsd: number
		}>
	>()
	const retainedIds = new Set<string>()
	const retainedProfileIds = new Set<string>()
	for (const [packageId, visitors] of visitorsByPackage) {
		const ranked = [...visitors.entries()].map(([visitorId, visitor]) => ({
			visitorId,
			visitor,
			creditsMicroUsd: [...visitor.credits.values()].reduce(
				(sum, credits) => sum + credits,
				0,
			),
		}))
		const retained = new Set(
			selectPackageAppVisitorIds(ranked, maxPackageAppVisitorRows),
		)
		const selected = ranked.filter(({ visitorId }) => retained.has(visitorId))
		for (const { visitorId, visitor } of selected) {
			if (visitorId) retainedIds.add(visitorId)
			for (const profileId of visitor.profileIds) {
				retainedProfileIds.add(profileId)
			}
		}
		rankedByPackage.set(packageId, selected)
	}

	const ids = [...retainedIds]
	const usernames = new Map<string, string>()
	const chunks: Array<Array<string>> = []
	for (let index = 0; index < ids.length; index += visitorUsernameChunkSize) {
		chunks.push(ids.slice(index, index + visitorUsernameChunkSize))
	}
	let nextChunk = 0
	await Promise.all(
		Array.from(
			{ length: Math.min(visitorUsernameLookupConcurrency, chunks.length) },
			async () => {
				while (nextChunk < chunks.length) {
					const chunk = chunks[nextChunk++]
					if (!chunk) continue
					const placeholders = chunk.map(() => '?').join(', ')
					const users = await input.db
						.prepare(
							`SELECT stable_user_id, username
							 FROM users
							 WHERE stable_user_id IN (${placeholders})
								AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
						)
						.bind(...chunk)
						.all<{ stable_user_id: string; username: string }>()
					for (const user of users.results ?? []) {
						const username = user.username?.trim()
						if (username) usernames.set(user.stable_user_id, username)
					}
				}
			},
		),
	)

	// A profile's name is the label the app already sees on each visit.
	const profileNames = new Map<string, string>()
	const profileIds = [...retainedProfileIds]
	for (
		let index = 0;
		index < profileIds.length;
		index += visitorUsernameChunkSize
	) {
		const chunk = profileIds.slice(index, index + visitorUsernameChunkSize)
		const profiles = await input.db
			.prepare(
				`SELECT id, name FROM profiles
				 WHERE id IN (${chunk.map(() => '?').join(', ')})`,
			)
			.bind(...chunk)
			.all<{ id: string; name: string }>()
		for (const profile of profiles.results ?? []) {
			profileNames.set(profile.id, profile.name)
		}
	}

	const byPackage = new Map<
		string,
		{
			rows: Array<CreditAttributionVisitorRow>
			total: number
			truncated: boolean
		}
	>()
	for (const [packageId, selected] of rankedByPackage) {
		const visitors = visitorsByPackage.get(packageId) ?? new Map()
		const displayRows = selected.map(({ visitorId, visitor }) => {
			const meters = creditAttributionMeters.flatMap((meter) => {
				const label = computeOverageWarningResourceLabels[meter]
				const paid = {
					meter,
					label,
					units: visitor.units.get(meter) ?? 0,
					creditsMicroUsd: visitor.credits.get(meter) ?? 0,
				}
				const visitorOrg = {
					meter,
					label,
					units: visitor.visitorOrgUnits.get(meter) ?? 0,
					creditsMicroUsd: 0,
					billedToVisitorOrg: true,
				}
				return [paid, visitorOrg].filter((entry) => entry.units > 0)
			})
			const billedToVisitorOrg = visitor.visitorOrgUnits.size > 0
			return {
				visitorId,
				row: {
					displayName: visitorId
						? (usernames.get(visitorId) ?? 'Deleted account')
						: 'Anonymous visitor',
					creditsMicroUsd: meters.reduce(
						(sum, meter) => sum + meter.creditsMicroUsd,
						0,
					),
					lastDay: visitor.lastDay,
					...(visitor.profileIds.size > 0
						? {
								agentProfiles: [...visitor.profileIds]
									.map(
										(profileId: string) =>
											profileNames.get(profileId) ?? 'Deleted profile',
									)
									.sort((left, right) => left.localeCompare(right)),
							}
						: {}),
					...(billedToVisitorOrg ? { billedToVisitorOrg } : {}),
					meters,
				},
			}
		})
		displayRows.sort(
			(left, right) =>
				right.row.creditsMicroUsd - left.row.creditsMicroUsd ||
				left.row.displayName.localeCompare(right.row.displayName) ||
				(left.visitorId < right.visitorId
					? -1
					: left.visitorId > right.visitorId
						? 1
						: 0),
		)
		byPackage.set(packageId, {
			total: visitors.size,
			truncated: visitors.size > maxPackageAppVisitorRows,
			rows: displayRows.map(({ row }) => row),
		})
	}
	return byPackage
}

/** Where-it-went label for another org's app this org paid to use. */
function sharedPackageAppLabel(input: { name: string; ownerSlug: string }) {
	return `${input.name} (app shared by @${input.ownerSlug})`
}

/**
 * Names and links for attributed package ids in one round trip: this org's
 * own packages, plus another org's internal apps this org's people visited
 * (this org paid for that metered work, ADR 0095).
 */
export async function loadPackageAttributionLabels(input: {
	db: D1Database
	stableUserId: string
	username: string
	packageIds: Array<string>
}): Promise<{
	names: Map<string, string>
	hrefs: Map<string, string>
}> {
	const names = new Map<string, string>()
	const hrefs = new Map<string, string>()
	if (input.packageIds.length === 0) return { names, hrefs }
	const chunks: Array<Array<string>> = []
	for (
		let index = 0;
		index < input.packageIds.length;
		index += attributionPackageLabelChunkSize
	) {
		chunks.push(
			input.packageIds.slice(index, index + attributionPackageLabelChunkSize),
		)
	}
	const results = await Promise.all(
		chunks.map((chunk) =>
			input.db
				.prepare(
					`SELECT sp.id, sp.kody_id, sp.name, sp.user_id, o.slug AS owner_slug
					 FROM saved_packages sp
					 LEFT JOIN orgs o ON o.id = sp.user_id${andLiveDeletedAtSql('o')}
					 WHERE sp.id IN (${chunk.map(() => '?').join(', ')})${andLiveDeletedAtSql('sp')}`,
				)
				.bind(...chunk)
				.all<{
					id: string
					kody_id: string
					name: string
					user_id: string
					owner_slug: string | null
				}>(),
		),
	)
	for (const row of results.flatMap((result) => result.results ?? [])) {
		const name = row.name?.trim() || row.kody_id
		if (row.user_id === input.stableUserId) {
			names.set(row.id, name)
			hrefs.set(
				row.id,
				routes.communityPackage.href({
					username: input.username,
					kodyId: row.kody_id,
				}),
			)
			continue
		}
		if (!row.owner_slug) continue
		names.set(
			row.id,
			sharedPackageAppLabel({ name, ownerSlug: row.owner_slug }),
		)
		hrefs.set(
			row.id,
			routes.communityPackage.href({
				username: row.owner_slug,
				kodyId: row.kody_id,
			}),
		)
	}
	return { names, hrefs }
}
