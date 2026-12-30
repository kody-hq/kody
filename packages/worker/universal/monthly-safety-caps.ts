/**
 * Per-org UTC monthly rollup thresholds for reporting. All plans stop
 * on exact aggregate credit usage in UserMeter.
 *
 * The hourly `usage_rollups` recompute can trail real usage by about an hour.
 */
import {
	cloudflareDurableObjectDurationUsdPerMillionGbSeconds,
	durationMsToDurableObjectGbSeconds,
} from './durable-object-duration.ts'
import {
	customerCodeCpuUsdPerMs,
	dynamicWorkerUsdPerUniqueDay,
} from './dynamic-worker-cost.ts'
import { monthlyCreditCapCents } from './usage-credit-policy.ts'
import {
	cloudflareRowsReadUsdPerMillion,
	usageCreditMultiplier,
} from './tracked-pricing.ts'

export const monthlySafetyCapMeters = [
	'tracked_cost_cents',
	'worker_compute_days',
	'dynamic_worker_cpu_ms',
	'customer_code_cpu_ms',
	'durable_object_gb_seconds',
	'durable_object_rows_read',
	'durable_object_platform_rows_read',
	'executes',
	'job_runs',
	'package_exports',
	'outbound_fetches',
] as const

export type MonthlySafetyCapMeter = (typeof monthlySafetyCapMeters)[number]

function isMonthlySafetyCapMeter(
	value: unknown,
): value is MonthlySafetyCapMeter {
	return (
		typeof value === 'string' &&
		(monthlySafetyCapMeters as ReadonlyArray<string>).includes(value)
	)
}

/** Subscription defaults and lower bounds for rollup candidate scans. */
export const monthlySafetyCapPlanLimits = {
	maxTrackedCostCentsPerMonth: 15_000,
	maxWorkerComputeDaysPerMonth: 60_000,
	maxDynamicWorkerCpuMsSafetyCapPerMonth: 100_000_000,
	maxCustomerCodeCpuMsSafetyCapPerMonth: 75_000_000,
	maxDurableObjectGbSecondsPerMonth: 2_800_000,
	maxDurableObjectRowsReadSafetyCapPerMonth: 20_000_000_000,
	maxDurableObjectPlatformRowsReadPerMonth: 11_000_000_000,
	maxExecutesPerMonth: 1_000_000,
	maxJobRunsPerMonth: 500_000,
	maxPackageExportsPerMonth: 600_000,
	maxOutboundFetchesPerMonth: 20_000_000,
}

// Operator reports use list-price cents. Each priced input on its own
// reaches the same credit ceiling. Unpriced counters remain diagnostics.
// Writes enter the exact combined gate directly, without a sampled stop.
const listCostUsd = monthlyCreditCapCents / 100 / usageCreditMultiplier
const cpuMs = Math.ceil(listCostUsd / customerCodeCpuUsdPerMs)
const rowsRead = Math.ceil(
	(listCostUsd * 1_000_000) / cloudflareRowsReadUsdPerMillion,
)
export const usageMonthlySafetyCapLimits = {
	...monthlySafetyCapPlanLimits,
	maxTrackedCostCentsPerMonth: Math.ceil(listCostUsd * 100),
	maxWorkerComputeDaysPerMonth: Math.ceil(
		listCostUsd / dynamicWorkerUsdPerUniqueDay,
	),
	maxDynamicWorkerCpuMsSafetyCapPerMonth: cpuMs,
	maxCustomerCodeCpuMsSafetyCapPerMonth: cpuMs,
	maxDurableObjectRowsReadSafetyCapPerMonth: rowsRead,
	maxDurableObjectPlatformRowsReadPerMonth: rowsRead,
}

export type MonthlySafetyCapPlanLimits = {
	[Field in keyof typeof monthlySafetyCapPlanLimits]: number
}

export type MonthlySafetyCapLimitField = keyof MonthlySafetyCapPlanLimits

export const monthlySafetyCapLimitKeys = [
	'tracked_cost_cents_safety_cap_per_month',
	'worker_compute_days_safety_cap_per_month',
	'dynamic_worker_cpu_ms_safety_cap_per_month',
	'customer_code_cpu_ms_safety_cap_per_month',
	'durable_object_gb_seconds_safety_cap_per_month',
	'durable_object_rows_read_safety_cap_per_month',
	'durable_object_platform_rows_read_safety_cap_per_month',
	'executes_safety_cap_per_month',
	'job_runs_safety_cap_per_month',
	'package_exports_safety_cap_per_month',
	'outbound_fetches_safety_cap_per_month',
] as const

export type MonthlySafetyCapLimitKey =
	(typeof monthlySafetyCapLimitKeys)[number]

export function isMonthlySafetyCapLimitKey(
	value: string,
): value is MonthlySafetyCapLimitKey {
	return (monthlySafetyCapLimitKeys as ReadonlyArray<string>).includes(value)
}

type MonthlySafetyCapDefinition = {
	label: string
	/** Unit noun for counts, for example "1,200 executes". */
	unit: string
	limitKey: MonthlySafetyCapLimitKey
	field: MonthlySafetyCapLimitField
}

export const monthlySafetyCaps: Record<
	MonthlySafetyCapMeter,
	MonthlySafetyCapDefinition
> = {
	tracked_cost_cents: {
		label: 'Tracked cost',
		unit: 'cents',
		limitKey: 'tracked_cost_cents_safety_cap_per_month',
		field: 'maxTrackedCostCentsPerMonth',
	},
	worker_compute_days: {
		label: 'Worker-compute days',
		unit: 'worker-compute days',
		limitKey: 'worker_compute_days_safety_cap_per_month',
		field: 'maxWorkerComputeDaysPerMonth',
	},
	dynamic_worker_cpu_ms: {
		label: 'Dynamic Worker CPU',
		unit: 'CPU-ms',
		limitKey: 'dynamic_worker_cpu_ms_safety_cap_per_month',
		field: 'maxDynamicWorkerCpuMsSafetyCapPerMonth',
	},
	customer_code_cpu_ms: {
		label: 'Customer code CPU',
		unit: 'CPU-ms',
		limitKey: 'customer_code_cpu_ms_safety_cap_per_month',
		field: 'maxCustomerCodeCpuMsSafetyCapPerMonth',
	},
	durable_object_gb_seconds: {
		label: 'Durable Object duration',
		unit: 'GB-s',
		limitKey: 'durable_object_gb_seconds_safety_cap_per_month',
		field: 'maxDurableObjectGbSecondsPerMonth',
	},
	durable_object_rows_read: {
		label: 'Rows read',
		unit: 'rows read',
		limitKey: 'durable_object_rows_read_safety_cap_per_month',
		field: 'maxDurableObjectRowsReadSafetyCapPerMonth',
	},
	durable_object_platform_rows_read: {
		label: 'Platform rows read',
		unit: 'platform rows read',
		limitKey: 'durable_object_platform_rows_read_safety_cap_per_month',
		field: 'maxDurableObjectPlatformRowsReadPerMonth',
	},
	executes: {
		label: 'Executes',
		unit: 'executes',
		limitKey: 'executes_safety_cap_per_month',
		field: 'maxExecutesPerMonth',
	},
	job_runs: {
		label: 'Job runs',
		unit: 'job runs',
		limitKey: 'job_runs_safety_cap_per_month',
		field: 'maxJobRunsPerMonth',
	},
	package_exports: {
		label: 'Package exports',
		unit: 'package exports',
		limitKey: 'package_exports_safety_cap_per_month',
		field: 'maxPackageExportsPerMonth',
	},
	outbound_fetches: {
		label: 'Outbound fetches',
		unit: 'outbound fetches',
		limitKey: 'outbound_fetches_safety_cap_per_month',
		field: 'maxOutboundFetchesPerMonth',
	},
}

function mapMeters<Value>(
	value: (meter: MonthlySafetyCapMeter) => Value,
): Record<MonthlySafetyCapMeter, Value> {
	return Object.fromEntries(
		monthlySafetyCapMeters.map((meter) => [meter, value(meter)]),
	) as Record<MonthlySafetyCapMeter, Value>
}

export const monthlySafetyCapLimitFields = Object.fromEntries(
	monthlySafetyCapMeters.map((meter) => [
		monthlySafetyCaps[meter].limitKey,
		monthlySafetyCaps[meter].field,
	]),
) as Record<MonthlySafetyCapLimitKey, MonthlySafetyCapLimitField>

export const monthlySafetyCapLimitKeyLabels = Object.fromEntries(
	monthlySafetyCapMeters.map((meter) => [
		monthlySafetyCaps[meter].limitKey,
		`${monthlySafetyCaps[meter].label} per month (safety cap)`,
	]),
) as Record<MonthlySafetyCapLimitKey, string>

/** The `usage_rollups.metric` values the caps read. */
export const monthlySafetyCapRollupMetrics = [
	'dynamic_worker_day',
	'dynamic_worker_cpu',
	'customer_code_cpu_ms',
	'durable_object_gb_seconds',
	'durable_object_rows_read',
	'durable_object_platform_rows_read',
	'execute',
	'job_run',
	'package_export',
	'outbound_fetch',
] as const

export type MonthlySafetyCapRollupRow = {
	metric: string
	event_count: number | null
	total_duration_ms: number | null
	total_cpu_ms: number | null
}

export type MonthlySafetyCapUsage = Record<MonthlySafetyCapMeter, number>

function nonNegative(value: number | null | undefined): number {
	return typeof value === 'number' && Number.isFinite(value) && value > 0
		? value
		: 0
}

/**
 * Tracked cost at Cloudflare list rates: worker-compute days, Dynamic Worker
 * CPU, Durable Object duration and rows read. Admin Insights reports
 * Durable Object writes separately.
 */
function trackedCostCents(
	usage: Omit<MonthlySafetyCapUsage, 'tracked_cost_cents'>,
): number {
	const usd =
		usage.worker_compute_days * dynamicWorkerUsdPerUniqueDay +
		usage.dynamic_worker_cpu_ms * customerCodeCpuUsdPerMs +
		(usage.durable_object_gb_seconds / 1_000_000) *
			cloudflareDurableObjectDurationUsdPerMillionGbSeconds +
		((usage.durable_object_rows_read +
			usage.durable_object_platform_rows_read) /
			1_000_000) *
			cloudflareRowsReadUsdPerMillion
	return Math.round(usd * 100 * 100) / 100
}

/**
 * Month-to-date usage per meter from one org's rollup rows. Rollups file
 * customer isolate CPU under `customer_code_cpu_ms`, so Dynamic Worker CPU
 * adds both rows.
 */
export function monthlySafetyCapUsageFromRollups(
	rows: ReadonlyArray<MonthlySafetyCapRollupRow>,
): MonthlySafetyCapUsage {
	const byMetric = new Map(rows.map((row) => [row.metric, row]))
	const events = (metric: string) =>
		Math.trunc(nonNegative(byMetric.get(metric)?.event_count))
	const cpuMs = (metric: string) =>
		Math.trunc(nonNegative(byMetric.get(metric)?.total_cpu_ms))
	const customerCpuMs = cpuMs('customer_code_cpu_ms')
	const usage = {
		worker_compute_days: events('dynamic_worker_day'),
		dynamic_worker_cpu_ms: cpuMs('dynamic_worker_cpu') + customerCpuMs,
		customer_code_cpu_ms: customerCpuMs,
		durable_object_gb_seconds: durationMsToDurableObjectGbSeconds(
			nonNegative(byMetric.get('durable_object_gb_seconds')?.total_duration_ms),
		),
		durable_object_rows_read: events('durable_object_rows_read'),
		durable_object_platform_rows_read: events(
			'durable_object_platform_rows_read',
		),
		executes: events('execute'),
		job_runs: events('job_run'),
		package_exports: events('package_export'),
		outbound_fetches: events('outbound_fetch'),
	}
	return { tracked_cost_cents: trackedCostCents(usage), ...usage }
}

export const monthlySafetyCapThresholds = [25, 50, 75, 100] as const

/**
 * Tracked cost at every other default cap sums above its own cap, so the
 * crossing sweep looks at orgs from this fraction of a threshold. At this
 * fraction of every cap, tracked cost is still under its own cap.
 */
export const monthlySafetyCapCandidateFloorFraction = 0.7

export type MonthlySafetyCapThreshold =
	(typeof monthlySafetyCapThresholds)[number]

export type MonthlySafetyCapUtilization = {
	meter: MonthlySafetyCapMeter
	label: string
	unit: string
	current: number
	cap: number
	/** Percent of the cap used, to one decimal. Can pass 100. */
	percentOfCap: number
	reached: boolean
	crossedThresholds: Array<MonthlySafetyCapThreshold>
}

/** Start of the next UTC month: when every monthly meter resets. */
export function monthlySafetyCapResetAt(now: Date): string {
	return new Date(
		Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
	).toISOString()
}

export function resolveMonthlySafetyCapUtilization(input: {
	limits: MonthlySafetyCapPlanLimits
	usage: MonthlySafetyCapUsage
}): Array<MonthlySafetyCapUtilization> {
	return monthlySafetyCapMeters.map((meter) => {
		const definition = monthlySafetyCaps[meter]
		const cap = input.limits[definition.field]
		const current = input.usage[meter]
		const ratio = cap > 0 ? current / cap : current > 0 ? Infinity : 0
		const reached = ratio >= 1
		return {
			meter,
			label: definition.label,
			unit: definition.unit,
			current,
			cap,
			percentOfCap: Number.isFinite(ratio)
				? Math.floor(ratio * 1000) / 10
				: 100,
			reached,
			crossedThresholds: monthlySafetyCapThresholds.filter(
				(threshold) => ratio * 100 >= threshold,
			),
		}
	})
}

/** The first meter at or past its cap, in table order. */
export function resolveMonthlySafetyCapStop(input: {
	limits: MonthlySafetyCapPlanLimits
	usage: MonthlySafetyCapUsage
}): MonthlySafetyCapUtilization | null {
	return (
		resolveMonthlySafetyCapUtilization(input).find((entry) => entry.reached) ??
		null
	)
}

export const emptyMonthlySafetyCapUsage: MonthlySafetyCapUsage = mapMeters(
	() => 0,
)

export const monthlySafetyCapErrorCode = 'monthly_safety_cap_reached' as const

export type MonthlySafetyCapErrorDetails = {
	code: typeof monthlySafetyCapErrorCode
	meter: MonthlySafetyCapMeter
	label: string
	unit: string
	current: number
	cap: number
	/** UTC month the usage belongs to, for example `2026-12`. */
	month: string
	/** ISO timestamp of the monthly reset. */
	resetAt: string
	nextStep: string
}

const monthlySafetyCapSupportEmail = 'support@kody.codes'

const monthlySafetyCapMessagePattern =
	/^Monthly safety cap reached \(([a-z_]+)\): ([\d.]+) of ([\d.]+) .+ used in (\d{4}-\d{2})\. Resets at (\S+)\. /

export function buildMonthlySafetyCapNextStep(resetAt: string): string {
	return `This organization is paused on new compute until ${resetAt}. Email ${monthlySafetyCapSupportEmail} about Enterprise for a higher cap.`
}

/**
 * Parseable on purpose: denials cross Durable Object and Worker RPC as plain
 * messages, and {@link parseMonthlySafetyCapMessage} rebuilds the details.
 */
export function buildMonthlySafetyCapMessage(
	details: Omit<MonthlySafetyCapErrorDetails, 'code' | 'label' | 'nextStep'>,
): string {
	const explanation =
		details.meter === 'tracked_cost_cents'
			? `This organization reached its $${details.cap / 100} monthly usage limit. `
			: ''
	return `Monthly safety cap reached (${details.meter}): ${details.current} of ${details.cap} ${details.unit} used in ${details.month}. Resets at ${details.resetAt}. ${explanation}${buildMonthlySafetyCapNextStep(details.resetAt)}`
}

export function parseMonthlySafetyCapMessage(
	message: string,
): MonthlySafetyCapErrorDetails | null {
	const match = monthlySafetyCapMessagePattern.exec(message)
	if (!match) return null
	const [, meter, current, cap, month, resetAt] = match
	if (!isMonthlySafetyCapMeter(meter) || !month || !resetAt) return null
	const currentValue = Number(current)
	const capValue = Number(cap)
	if (!Number.isFinite(currentValue) || !Number.isFinite(capValue)) return null
	return {
		code: monthlySafetyCapErrorCode,
		meter,
		label: monthlySafetyCaps[meter].label,
		unit: monthlySafetyCaps[meter].unit,
		current: currentValue,
		cap: capValue,
		month,
		resetAt,
		nextStep: buildMonthlySafetyCapNextStep(resetAt),
	}
}
