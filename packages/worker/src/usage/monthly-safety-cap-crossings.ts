/**
 * Threshold crossings for the monthly per-org safety caps. After each
 * rollup refresh the lane records the first time an org passes 25, 50, 75,
 * or 100 percent of a meter, once per (org, meter, threshold, month).
 * Delivery is not done here: consumers read crossings through the admin
 * capabilities and acknowledge the ones they handled.
 */
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { durationMsToDurableObjectGbSeconds } from '#universal/durable-object-duration.ts'
import {
	monthlySafetyCapPlanLimits,
	monthlySafetyCapRollupMetrics,
	monthlySafetyCapCandidateFloorFraction,
	monthlySafetyCapThresholds,
	monthlySafetyCapUsageFromRollups,
	monthlySafetyCaps,
	resolveMonthlySafetyCapUtilization,
	type MonthlySafetyCapMeter,
	type MonthlySafetyCapPlanLimits,
	type MonthlySafetyCapRollupRow,
	type MonthlySafetyCapThreshold,
	type MonthlySafetyCapUsage,
	type MonthlySafetyCapUtilization,
} from '#universal/monthly-safety-caps.ts'
import {
	resolveUserPlanFromRow,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'
import { applyLimitOverrides, resolvePlanLimits } from '#universal/plans.ts'
import {
	readActiveOrgLimitOverrides,
	monthlyCapKeysSql,
} from '#worker/entitlements/limit-overrides.ts'

const lowestThreshold = monthlySafetyCapThresholds[0]
/** Heavy-org ranking floor, well under the first alert threshold. */
const heavyOrgMinPercent = 1
const d1BatchSize = 50

const rollupMetricsSql = monthlySafetyCapRollupMetrics
	.map((metric) => `'${metric}'`)
	.join(', ')

/**
 * Rollup rows big enough to put a meter at the lowest threshold of its
 * default cap. Dynamic Worker CPU adds two rows, so either at half the
 * smaller CPU floor counts. Tracked cost needs no clause: the floors sit at
 * `monthlySafetyCapCandidateFloorFraction` of the lowest threshold, and at
 * that fraction of every default cap tracked cost sums below its own cap, so
 * it reaches a threshold only after a component meter passed its floor.
 */
function candidateRowSql(percent: number): string {
	const floor = (field: keyof MonthlySafetyCapPlanLimits) =>
		Math.floor(
			(monthlySafetyCapPlanLimits[field] *
				percent *
				monthlySafetyCapCandidateFloorFraction) /
				100,
		)
	const gbSecondsToMs = 1 / durationMsToDurableObjectGbSeconds(1)
	return [
		`(metric = 'dynamic_worker_day' AND event_count >= ${floor('maxWorkerComputeDaysPerMonth')})`,
		`(metric IN ('dynamic_worker_cpu', 'customer_code_cpu_ms') AND total_cpu_ms >= ${Math.floor(floor('maxCustomerCodeCpuMsSafetyCapPerMonth') / 2)})`,
		`(metric = 'durable_object_gb_seconds' AND total_duration_ms >= ${Math.floor(floor('maxDurableObjectGbSecondsPerMonth') * gbSecondsToMs)})`,
		`(metric = 'durable_object_rows_read' AND event_count >= ${floor('maxDurableObjectRowsReadSafetyCapPerMonth')})`,
		`(metric = 'durable_object_platform_rows_read' AND event_count >= ${floor('maxDurableObjectPlatformRowsReadPerMonth')})`,
		`(metric = 'execute' AND event_count >= ${floor('maxExecutesPerMonth')})`,
		`(metric = 'job_run' AND event_count >= ${floor('maxJobRunsPerMonth')})`,
		`(metric = 'package_export' AND event_count >= ${floor('maxPackageExportsPerMonth')})`,
		`(metric = 'outbound_fetch' AND event_count >= ${floor('maxOutboundFetchesPerMonth')})`,
	].join('\n\t\t\t\tOR ')
}

export type OrgMonthlySafetyCapUtilization = {
	orgId: string
	month: string
	meters: Array<MonthlySafetyCapUtilization>
	/** Highest percent of cap across the meters. */
	highestPercentOfCap: number
	highestMeter: MonthlySafetyCapMeter
	trackedCostCents: number
}

async function resolveOrgCaps(
	db: D1Database,
	orgId: string,
	now: Date,
): Promise<MonthlySafetyCapPlanLimits> {
	const [row, overrides] = await Promise.all([
		db
			.prepare(`SELECT plan, stripe_plan, entitlement_ladder,
			second_agent_standard_gift_expires_at, referral_standard_credit_expires_at
			FROM orgs WHERE id = ? AND deleted_at IS NULL AND deleting_at IS NULL`)
			.bind(orgId)
			.first<UserEntitlementRow>(),
		readActiveOrgLimitOverrides(db, orgId, now, utcMonthKey(now)),
	])
	return applyLimitOverrides(
		resolvePlanLimits(row ? resolveUserPlanFromRow(row, now).plan : 'free'),
		overrides,
		now,
	)
}

function toOrgUtilization(input: {
	orgId: string
	month: string
	limits: MonthlySafetyCapPlanLimits
	usage: MonthlySafetyCapUsage
}): OrgMonthlySafetyCapUtilization {
	const meters = resolveMonthlySafetyCapUtilization(input)
	const highest = meters.reduce((best, entry) =>
		entry.percentOfCap > best.percentOfCap ? entry : best,
	)
	return {
		orgId: input.orgId,
		month: input.month,
		meters,
		highestPercentOfCap: highest.percentOfCap,
		highestMeter: highest.meter,
		trackedCostCents: input.usage.tracked_cost_cents,
	}
}

async function readUsageByOrg(input: {
	db: D1Database
	month: string
	orgIds: ReadonlyArray<string>
}): Promise<Map<string, MonthlySafetyCapUsage>> {
	const rowsByOrg = new Map<string, Array<MonthlySafetyCapRollupRow>>()
	for (let index = 0; index < input.orgIds.length; index += d1BatchSize) {
		const chunk = input.orgIds.slice(index, index + d1BatchSize)
		const rows = await input.db
			.prepare(
				`SELECT user_id, metric, event_count, total_duration_ms, total_cpu_ms
				 FROM usage_rollups
				 WHERE month = ?
					AND metric IN (${rollupMetricsSql})
					AND user_id IN (${chunk.map(() => '?').join(', ')})`,
			)
			.bind(input.month, ...chunk)
			.all<MonthlySafetyCapRollupRow & { user_id: string }>()
		for (const row of rows.results ?? []) {
			const list = rowsByOrg.get(row.user_id) ?? []
			list.push(row)
			rowsByOrg.set(row.user_id, list)
		}
	}
	return new Map(
		input.orgIds.map((orgId) => [
			orgId,
			monthlySafetyCapUsageFromRollups(rowsByOrg.get(orgId) ?? []),
		]),
	)
}

/** Current-month utilization across every meter for the given orgs. */
export async function readOrgMonthlySafetyCapUtilization(input: {
	db: D1Database
	orgIds: ReadonlyArray<string>
	now: Date
}): Promise<Array<OrgMonthlySafetyCapUtilization>> {
	const month = utcMonthKey(input.now)
	const usageByOrg = await readUsageByOrg({
		db: input.db,
		month,
		orgIds: input.orgIds,
	})
	const result: Array<OrgMonthlySafetyCapUtilization> = []
	for (const orgId of input.orgIds) {
		result.push(
			toOrgUtilization({
				orgId,
				month,
				limits: await resolveOrgCaps(input.db, orgId, input.now),
				usage: usageByOrg.get(orgId) ?? monthlySafetyCapUsageFromRollups([]),
			}),
		)
	}
	return result
}

/**
 * Orgs that may be at a threshold this month: a rollup row at the lowest
 * threshold of a default cap, or a cap override (an override can lower a
 * cap for guest accounts). Include removed ceilings from the swept month.
 */
async function listCandidateOrgIds(
	db: D1Database,
	month: string,
	percent: number = lowestThreshold,
): Promise<Array<string>> {
	const rows = await db
		.prepare(
			`SELECT DISTINCT user_id AS org_id FROM usage_rollups
			 WHERE month = ?1 AND (
				${candidateRowSql(percent)}
			 )
			 UNION
			 SELECT DISTINCT org_limit_overrides.org_id FROM org_limit_overrides
			 JOIN usage_rollups ON usage_rollups.user_id = org_limit_overrides.org_id
				AND usage_rollups.month = ?1
			 WHERE org_limit_overrides.limit_key IN (${monthlyCapKeysSql})
			 UNION
			 SELECT snapshots.org_id FROM monthly_safety_cap_snapshots snapshots
			 JOIN usage_rollups ON usage_rollups.user_id = snapshots.org_id
				AND usage_rollups.month = snapshots.month
			 WHERE snapshots.month = ?1`,
		)
		.bind(month)
		.all<{ org_id: string }>()
	return (rows.results ?? []).map((row) => row.org_id)
}

/**
 * Top orgs this month by highest percent of any cap, or by tracked cost.
 * Only orgs at or past `heavyOrgMinPercent` of some cap are ranked.
 */
export async function listMonthlySafetyCapHeavyOrgs(input: {
	db: D1Database
	now: Date
	rankBy: 'cap_percent' | 'tracked_cost'
	limit: number
}): Promise<Array<OrgMonthlySafetyCapUtilization>> {
	const orgIds = await listCandidateOrgIds(
		input.db,
		utcMonthKey(input.now),
		heavyOrgMinPercent,
	)
	const orgs = await readOrgMonthlySafetyCapUtilization({
		db: input.db,
		orgIds,
		now: input.now,
	})
	return orgs
		.filter((org) => org.highestPercentOfCap >= heavyOrgMinPercent)
		.toSorted((left, right) =>
			input.rankBy === 'tracked_cost'
				? right.trackedCostCents - left.trackedCostCents ||
					right.highestPercentOfCap - left.highestPercentOfCap
				: right.highestPercentOfCap - left.highestPercentOfCap ||
					right.trackedCostCents - left.trackedCostCents,
		)
		.slice(0, input.limit)
}

type RecordedCrossing = {
	orgId: string
	meter: MonthlySafetyCapMeter
	threshold: MonthlySafetyCapThreshold
	month: string
	usage: number
	cap: number
}

/**
 * Records every threshold crossed so far this month that has no row yet.
 * Safe to rerun: the unique key drops repeats, and only new rows are logged.
 * On the first UTC day of a month it also sweeps the month that just ended,
 * whose last hour of usage only lands in the rollups after midnight.
 */
export async function recordMonthlySafetyCapCrossings(input: {
	db: D1Database
	now: Date
}): Promise<{ candidateOrgs: number; recorded: number }> {
	const current = await recordCrossingsForMonth({
		db: input.db,
		asOf: input.now,
		crossedAt: input.now,
	})
	if (input.now.getUTCDate() !== 1) return current
	const monthStart = Date.UTC(
		input.now.getUTCFullYear(),
		input.now.getUTCMonth(),
		1,
	)
	const previous = await recordCrossingsForMonth({
		db: input.db,
		asOf: new Date(monthStart - 1),
		crossedAt: input.now,
	})
	return {
		candidateOrgs: current.candidateOrgs + previous.candidateOrgs,
		recorded: current.recorded + previous.recorded,
	}
}

async function recordCrossingsForMonth(input: {
	db: D1Database
	/** Any instant in the month to sweep. */
	asOf: Date
	crossedAt: Date
}): Promise<{ candidateOrgs: number; recorded: number }> {
	const month = utcMonthKey(input.asOf)
	const crossedAt = input.crossedAt.toISOString()
	const orgIds = await listCandidateOrgIds(input.db, month)
	const orgs = await readOrgMonthlySafetyCapUtilization({
		db: input.db,
		orgIds,
		now: input.asOf,
	})
	const crossings: Array<RecordedCrossing> = orgs.flatMap((org) =>
		org.meters.flatMap((entry) =>
			entry.crossedThresholds.map((threshold) => ({
				orgId: org.orgId,
				meter: entry.meter,
				threshold,
				month,
				usage: entry.current,
				cap: entry.cap,
			})),
		),
	)
	let recorded = 0
	for (let index = 0; index < crossings.length; index += d1BatchSize) {
		const chunk = crossings.slice(index, index + d1BatchSize)
		const results = await input.db.batch(
			chunk.map((crossing) =>
				input.db
					.prepare(
						`INSERT INTO monthly_safety_cap_crossings (
							org_id, meter, threshold, month, usage_value, cap_value, crossed_at
						 ) VALUES (?, ?, ?, ?, ?, ?, ?)
						 ON CONFLICT (org_id, meter, threshold, month) DO NOTHING`,
					)
					.bind(
						crossing.orgId,
						crossing.meter,
						crossing.threshold,
						crossing.month,
						crossing.usage,
						crossing.cap,
						crossedAt,
					),
			),
		)
		results.forEach((result, offset) => {
			const crossing = chunk[offset]
			if (!crossing || (result.meta.changes ?? 0) === 0) return
			recorded += 1
			console.info(
				'monthly-safety-cap-threshold-crossed',
				JSON.stringify({ ...crossing, crossedAt }),
			)
		})
	}
	console.info(
		'monthly-safety-cap-check',
		JSON.stringify({ month, candidateOrgs: orgIds.length, recorded }),
	)
	return { candidateOrgs: orgIds.length, recorded }
}

export type MonthlySafetyCapCrossing = {
	/** Stable, increasing id. Pass the last one back as `afterId`. */
	id: number
	orgId: string
	meter: MonthlySafetyCapMeter
	label: string
	threshold: MonthlySafetyCapThreshold
	month: string
	usage: number
	cap: number
	crossedAt: string
	acknowledgedAt: string | null
}

type CrossingRow = {
	id: number
	org_id: string
	meter: MonthlySafetyCapMeter
	threshold: MonthlySafetyCapThreshold
	month: string
	usage_value: number
	cap_value: number
	crossed_at: string
	acknowledged_at: string | null
}

export async function listMonthlySafetyCapCrossings(input: {
	db: D1Database
	month?: string
	minThreshold?: MonthlySafetyCapThreshold
	afterId?: number
	includeAcknowledged?: boolean
	limit: number
}): Promise<Array<MonthlySafetyCapCrossing>> {
	const rows = await input.db
		.prepare(
			`SELECT id, org_id, meter, threshold, month, usage_value, cap_value,
				crossed_at, acknowledged_at
			 FROM monthly_safety_cap_crossings
			 WHERE id > ?1
				AND threshold >= ?2
				AND (?3 IS NULL OR month = ?3)
				AND (?4 = 1 OR acknowledged_at IS NULL)
			 ORDER BY id
			 LIMIT ?5`,
		)
		.bind(
			input.afterId ?? 0,
			input.minThreshold ?? lowestThreshold,
			input.month ?? null,
			input.includeAcknowledged ? 1 : 0,
			input.limit,
		)
		.all<CrossingRow>()
	return (rows.results ?? []).map((row) => ({
		id: row.id,
		orgId: row.org_id,
		meter: row.meter,
		label: monthlySafetyCaps[row.meter]?.label ?? row.meter,
		threshold: row.threshold,
		month: row.month,
		usage: row.usage_value,
		cap: row.cap_value,
		crossedAt: row.crossed_at,
		acknowledgedAt: row.acknowledged_at,
	}))
}

/** Marks crossings handled. Already acknowledged rows keep their time. */
export async function acknowledgeMonthlySafetyCapCrossings(input: {
	db: D1Database
	ids: ReadonlyArray<number>
	now: Date
}): Promise<{ acknowledged: number }> {
	let acknowledged = 0
	for (let index = 0; index < input.ids.length; index += d1BatchSize) {
		const chunk = input.ids.slice(index, index + d1BatchSize)
		const result = await input.db
			.prepare(
				`UPDATE monthly_safety_cap_crossings SET acknowledged_at = ?
				 WHERE acknowledged_at IS NULL
					AND id IN (${chunk.map(() => '?').join(', ')})`,
			)
			.bind(input.now.toISOString(), ...chunk)
			.run()
		acknowledged += result.meta.changes ?? 0
	}
	return { acknowledged }
}
