import {
	adminFleetEntitlementSweepUserLimit,
	observeOnlyUsageEventTypes,
} from '#universal/usage-event-types.ts'
import { usageMetricSeries } from '#client/charts/usage-metric-series.ts'
import type { AdminInsightsLoaderData } from '#universal/loader-data.ts'
import { chartColor, formatIntegerNumber } from '#client/charts/chart-theme.ts'
import { formatRunLogCompletenessWarning } from './admin-insights-shared.ts'

// Match the fleet ranking exclusions. In particular, row reads store units
// in event_count, so stacking them with events would distort both the chart
// and its anomaly baseline.
const observeOnly = new Set<string>(observeOnlyUsageEventTypes)
export const activitySeries = [
	...usageMetricSeries.filter(({ metric }) => !observeOnly.has(metric)),
	{
		metric: 'realtime_session',
		label: 'Realtime sessions',
		color: chartColor.orange,
	},
] as const
export const diagnosticSeries = usageMetricSeries.filter(({ metric }) =>
	observeOnly.has(metric),
)

export const insightTabs = {
	growth: 'Growth & activation',
	usage: 'Usage & runtime',
	reliability: 'Reliability',
	email: 'Email & auth',
	cost: 'Cost',
}
export type InsightTab = keyof typeof insightTabs

export function insightTab(value: unknown): InsightTab {
	return (
		Object.keys(insightTabs).find((key): key is InsightTab => key === value) ??
		'growth'
	)
}

function median(values: Array<number>) {
	const sorted = values.slice().sort((a, b) => a - b)
	const mid = Math.floor(sorted.length / 2)
	return (
		((sorted[mid] ?? 0) + (sorted[Math.floor((sorted.length - 1) / 2)] ?? 0)) /
		2
	)
}

// Counts arrive oldest first, zero-filled through the current (partial) UTC
// bucket. Compare the last closed bucket to up to 14 preceding peers. Eight
// observations give weekly signups enough history without trusting new series.
// Scale MAD to approximate standard deviation. The absolute and relative
// floors also handle a flat or zero baseline without dividing by zero.
export function countTrend(values: Array<number>) {
	const current = values.at(-2)
	const previous = values.at(-3)
	if (current == null || previous == null) return null
	const baseline = values.slice(-16, -2)
	if (![...baseline, current].every((n) => Number.isFinite(n) && n >= 0))
		return null
	const typical = median(baseline)
	const mad = median(baseline.map((n) => Math.abs(n - typical)))
	const unusual =
		baseline.length >= 8 &&
		Math.abs(current - typical) >=
			Math.max(10, typical * 0.5, 3.5 * 1.4826 * mad)
	return { current, previous, typical, unusual }
}

// Compare only within the displayed leaderboard. These are already the
// heaviest consumers, so this is deliberately not a fleet percentile.
export function consumerMedian(values: Array<number>) {
	return values.length >= 5 ? median(values) : 0
}

export function insightSignals(
	data: Pick<
		AdminInsightsLoaderData,
		| 'signupsByWeek'
		| 'usageByMonth'
		| 'emailByDay'
		| 'authByDay'
		| 'emailDeliveryByDay'
		| 'runLogCompleteness'
		| 'entitlementPressure'
		| 'packageErrorRate'
		| 'dynamicWorkerCost'
	>,
) {
	const trends = {
		signups: countTrend(data.signupsByWeek.map((w) => w.signups)),
		activity: countTrend(
			data.usageByMonth.map((m) =>
				activitySeries.reduce(
					(sum, { metric }) => sum + (m.events[metric] ?? 0),
					0,
				),
			),
		),
		email: countTrend(data.emailByDay.map((d) => d.sends + d.receives)),
		delivery: countTrend(
			data.emailDeliveryByDay.map(
				(d) => d.bounced + d.failed + d.rejected + d.complained,
			),
		),
		auth: countTrend(data.authByDay.map((d) => d.failure + d.rateLimited)),
	}
	const items: Array<{
		reason: string
		action: string
		tab: InsightTab
		target: string
	}> = []
	const fleet = data.packageErrorRate.day?.recent.combined
	if (fleet && fleet.errors >= 10 && (fleet.rate ?? 0) >= 0.05)
		items.push({
			reason: `${formatIntegerNumber(fleet.errors)} package errors in 24h (at least 5% of events).`,
			action: 'Check failing metrics',
			tab: 'reliability',
			target: 'fleet',
		})
	const warning = formatRunLogCompletenessWarning(data.runLogCompleteness)
	if (warning)
		items.push({
			reason: warning,
			action: 'Review workflow totals',
			tab: 'reliability',
			target: 'outcomes',
		})
	const risks = data.dynamicWorkerCost.riskConsumers
	const risk = risks[0]
	if (risk) {
		const reason =
			risk.risk === 'paid_underwater'
				? 'Estimated worker costs exceed monthly list revenue for'
				: risk.risk === 'missing_price_id'
					? 'No catalog price is available for'
					: 'Worker usage is near or above the included allowance for'
		items.push({
			reason: `${reason} @${risk.username}.${risks.length > 1 ? ` Plus ${risks.length - 1} other flagged ${risks.length === 2 ? 'account' : 'accounts'}.` : ''}`,
			action: 'Compare cost vs pay',
			tab: 'cost',
			target: 'margin',
		})
	}
	const limited = data.entitlementPressure.filter((user) =>
		user.pressuredResources.some((r) => r.current >= r.limit),
	)
	if (limited.length)
		items.push({
			reason: `${limited.length} ${limited.length === 1 ? 'account has' : 'accounts have'} reached a plan limit among the top ${adminFleetEntitlementSweepUserLimit} accounts by event count this month.`,
			action: 'Inspect limits',
			tab: 'usage',
			target: 'limits',
		})
	function movement(
		key: keyof typeof trends,
		label: string,
		period: string,
		tab: InsightTab,
		action: string,
	) {
		const trend = trends[key]
		if (!trend?.unusual) return
		const { current, typical } = trend
		items.push({
			reason: `${label} ${current > typical ? 'rose' : 'fell'} to ${formatIntegerNumber(current)} ${period} (median ${typical.toLocaleString('en-US')}).`,
			tab,
			action,
			target: key,
		})
	}
	movement(
		'auth',
		'Failed or rate-limited auth events',
		'yesterday',
		'email',
		'Inspect auth pulse',
	)
	movement(
		'delivery',
		'Bounces, complaints, failures and rejections',
		'yesterday',
		'email',
		'Review delivery',
	)
	movement('email', 'Email volume', 'yesterday', 'email', 'Check traffic')
	movement('signups', 'Signups', 'last week', 'growth', 'Review signups')
	movement(
		'activity',
		'Metered events',
		'last month',
		'usage',
		'Inspect activity',
	)
	return { items, trends }
}
