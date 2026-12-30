import { signupDays, activationWeeks } from './admin-activation-weeks.ts'
import { writeUsdPerMillion } from '#universal/tracked-pricing.ts'
import { cloudflareSnapshot } from './admin-insights-cloudflare-snapshot.ts'
import { cachified } from '@epic-web/cachified'
import {
	utcDayKey,
	utcMonthKey,
	utcWeekStart,
} from '@kody-internal/shared/date-keys.ts'
import { createKvCachifiedCache } from '#worker/kv-cachified.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { loadAdminLaunchSignals } from '#worker/admin/launch-signals.ts'
import {
	readAdminInsightsRunLogSnapshot,
	type AggregatedRunLogInsights,
} from '#worker/admin/insights-runlog-snapshot.ts'
import { adminUsageMetrics } from '#worker/admin/user-usage-data.ts'
import { loadFleetUsageInsights } from '#worker/admin/fleet-usage-insights.ts'
import { queryAnalyticsEngineSql } from '#worker/usage/aggregate-rollups.ts'
import { loadOnboardingFunnelSummary } from '#worker/identity/onboarding-funnel-summary.ts'
import { toAdminInsightsPackageErrorRate } from '#worker/admin/fleet-error-rate-data.ts'
import { loadFleetPackageErrorRateSnapshot } from '#worker/usage/fleet-package-error-rate.ts'
import type {
	AdminInsightsActivation,
	AdminInsightsActivationStep,
	AdminInsightsAuthCategory,
	AdminInsightsAuthDay,
	AdminInsightsEmailDay,
	AdminInsightsEmailDeliveryDay,
	AdminInsightsHeatmapCell,
	AdminInsightsJobHealth,
	AdminInsightsLoaderData,
	AdminInsightsPlanSlice,
	AdminInsightsSignupWeek,
	AdminInsightsTotals,
	AdminInsightsUsageMonth,
} from '#universal/loader-data.ts'

import {
	andLiveDeletedAtSql,
	liveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
const adminInsightsSignupWeeks = 12
const adminInsightsUsageMonths = 12
const adminInsightsActivityDays = 28

export {
	hoursFromVerifiedToActivation,
	medianOf,
} from '#worker/admin/insights-runlog-snapshot.ts'

/**
 * The dashboard is a platform-wide read model over many tables, so a short
 * KV cache keeps repeated admin page loads off D1 (same policy as the admin
 * usage rollup reads).
 */
const insightsCacheTtlMs = 5 * 60 * 1000

const dayMs = 24 * 60 * 60 * 1000

type CountRow = { n: number }
type DayCountRow = { day: string; n: number }
type UsageMonthRow = {
	month: string
	metric: string
	events: number
	errors: number
}
type EmailDayRow = { day: string; resource: string; n: number }
type EmailDeliveryDayRow = { day: string; event_type: string; n: number }
type EmailAnalyticsRow = {
	day: string
	event_type: string
	outcome: string
	n: number | string
}
type PlanRow = { plan: string; n: number }
type AuthDayRow = { day: string; result: string; n: number }
type AuthCategoryRow = { category: string; n: number }
type HeatmapRow = { day: string; hour: string; n: number }
type ForkActorRow = { actor: string | null; n: number }

export async function loadAdminInsightsData(
	env: Env,
	now: Date = new Date(),
): Promise<AdminInsightsLoaderData> {
	// Fall through to direct D1 queries when KV is unavailable (some tests
	// construct a partial Env without the binding).
	const cache = env.BUNDLE_ARTIFACTS_KV
		? createKvCachifiedCache(env.BUNDLE_ARTIFACTS_KV)
		: null
	if (!cache) return await queryAdminInsights(env, now)
	return await cachified({
		key: `admin-insights:v19:${cloudflareSnapshot.generatedAt}`,
		cache,
		ttl: insightsCacheTtlMs,
		getFreshValue: () => queryAdminInsights(env, now),
	})
}

async function queryAdminInsights(
	env: Env,
	now: Date,
): Promise<AdminInsightsLoaderData> {
	const db = env.APP_DB
	const auditDb = env.AUDIT_DB
	const signupCutoff =
		listUtcWeekStarts(now, adminInsightsSignupWeeks)[0] ?? utcDayKey(now)
	const monthCutoff = utcMonthKey(
		new Date(
			Date.UTC(
				now.getUTCFullYear(),
				now.getUTCMonth() - (adminInsightsUsageMonths - 1),
				1,
			),
		),
	)
	const dayCutoff =
		listUtcDayKeys(now, adminInsightsActivityDays)[0] ?? utcDayKey(now)
	const emailInsightsRows = loadEmailInsightsRows({ env, dayCutoff, now })
	const totalsRead = queryTotals(db)

	const [
		totals,
		jobStats,
		signupRows,
		usersBeforeWindow,
		usageRows,
		emailRows,
		emailDeliveryRows,
		planRows,
		authDayRows,
		authCategoryRows,
		heatmapRows,
		activationBase,
		launchSignals,
		runLogInsights,
		onboardingFunnel,
		fleetUsage,
		packageErrorRateSnapshot,
	] = await Promise.all([
		totalsRead,
		jobsData(env).getJobInsights(),
		signupDays(db, signupCutoff),
		db
			.prepare(
				`SELECT COUNT(*) AS n FROM users WHERE created_at < ?${andLiveDeletedAtSql()}`,
			)
			.bind(signupCutoff)
			.first<CountRow>(),
		db
			.prepare(
				`SELECT month, metric,
				 SUM(CASE WHEN metric = 'customer_code_cpu_ms' THEN total_cpu_ms ELSE event_count END) AS events,
				 SUM(error_count) AS errors
				 FROM usage_rollups
				 WHERE month >= ?
				 GROUP BY month, metric
				 ORDER BY month ASC`,
			)
			.bind(monthCutoff)
			.all<UsageMonthRow>(),
		emailInsightsRows.then((rows) => ({ results: rows.emailRows })),
		emailInsightsRows.then((rows) => ({ results: rows.deliveryRows })),
		// Billing lives on orgs after Teams P9 (0100 dropped users.plan).
		db
			.prepare(
				`SELECT plan AS plan, COUNT(*) AS n
				 FROM orgs
				 WHERE ${liveDeletedAtSql()}
				 GROUP BY plan
				 ORDER BY n DESC`,
			)
			.all<PlanRow>(),
		auditDb
			.prepare(
				`SELECT substr(timestamp, 1, 10) AS day, result, COUNT(*) AS n
				 FROM audit_events
				 WHERE timestamp >= ?
				 GROUP BY day, result`,
			)
			.bind(dayCutoff)
			.all<AuthDayRow>(),
		auditDb
			.prepare(
				`SELECT category, COUNT(*) AS n
				 FROM audit_events
				 WHERE timestamp >= ?
				 GROUP BY category
				 ORDER BY n DESC`,
			)
			.bind(dayCutoff)
			.all<AuthCategoryRow>(),
		auditDb
			.prepare(
				`SELECT substr(timestamp, 1, 10) AS day, substr(timestamp, 12, 2) AS hour, COUNT(*) AS n
				 FROM audit_events
				 WHERE timestamp >= ?
				 GROUP BY day, hour`,
			)
			.bind(dayCutoff)
			.all<HeatmapRow>(),
		queryActivationBase(db, totalsRead),
		loadAdminLaunchSignals({ db, env, now }),
		readAdminInsightsRunLogSnapshot(env.BUNDLE_ARTIFACTS_KV),
		loadOnboardingFunnelSummary(env),
		loadFleetUsageInsights({ db, env, now }),
		loadFleetPackageErrorRateSnapshot(env),
	])

	const jobHealth: AdminInsightsJobHealth = {
		totalJobs: jobStats.total,
		enabledJobs: jobStats.enabled,
		successRuns: runLogInsights.jobSuccessRuns,
		errorRuns: runLogInsights.jobErrorRuns,
	}

	return {
		ok: true,
		cloudflareBill: {
			generatedAt: cloudflareSnapshot.generatedAt,
			periods: cloudflareSnapshot.periods,
		},
		generatedAt: now.toISOString(),
		totals: {
			...totals,
			workflowRuns: runLogInsights.workflowRuns,
			scheduledJobs: jobHealth.totalJobs,
			enabledJobs: jobHealth.enabledJobs,
		},
		activationWeeks: activationWeeks(signupRows.results, now),
		signupsByWeek: buildSignupWeeks({
			dayRows: signupRows.results ?? [],
			usersBeforeWindow: Number(usersBeforeWindow?.n ?? 0),
			now,
			weeks: adminInsightsSignupWeeks,
		}),
		usageByMonth: buildUsageMonths(
			usageRows.results ?? [],
			now,
			adminInsightsUsageMonths,
		),
		emailByDay: buildEmailDays(
			emailRows.results ?? [],
			now,
			adminInsightsActivityDays,
		),
		emailDeliveryByDay: buildEmailDeliveryDays(
			emailDeliveryRows.results ?? [],
			now,
			adminInsightsActivityDays,
		),
		plans: (planRows.results ?? []).map((row): AdminInsightsPlanSlice => ({
			plan: row.plan,
			count: Number(row.n),
		})),
		authByDay: buildAuthDays(
			authDayRows.results ?? [],
			now,
			adminInsightsActivityDays,
		),
		authByCategory: (authCategoryRows.results ?? []).map(
			(row): AdminInsightsAuthCategory => ({
				category: row.category,
				count: Number(row.n),
			}),
		),
		authHeatmap: buildHeatmapCells(heatmapRows.results ?? []),
		workflowStatuses: runLogInsights.workflowStatuses,
		jobHealth,
		activation: mergeActivation(activationBase, runLogInsights),
		onboardingFunnel,
		launchSignals,
		runLogCompleteness: {
			usersAttempted: runLogInsights.usersAttempted,
			usersLoaded: runLogInsights.usersLoaded,
			complete: runLogInsights.complete,
			snapshotUpdatedAt: runLogInsights.snapshotUpdatedAt,
		},
		topRuntimeDurationConsumers: fleetUsage.topRuntimeDurationConsumers,
		topEventCountConsumers: fleetUsage.topEventCountConsumers,
		topDurationConsumersByMetric: fleetUsage.topDurationConsumersByMetric,
		entitlementPressure: fleetUsage.entitlementPressure,
		dynamicWorkerCost: fleetUsage.dynamicWorkerCost,
		packageErrorRate: toAdminInsightsPackageErrorRate(packageErrorRateSnapshot),
	}
}

function resolveEmailEventsDataset(env: { SENTRY_ENVIRONMENT?: string }) {
	return env.SENTRY_ENVIRONMENT === 'preview'
		? 'kody_email_events_preview'
		: 'kody_email_events'
}

async function loadEmailInsightsRows(input: {
	env: Env
	dayCutoff: string
	now: Date
}): Promise<{
	emailRows: Array<EmailDayRow>
	deliveryRows: Array<EmailDeliveryDayRow>
}> {
	// Wrangler exposes a local Analytics Engine binding, but its SQL API cannot
	// query the emulated dataset. The D1 entitlement_daily_counters mirror is
	// retired, so local/dev email aggregates degrade explicitly to empty rather
	// than consulting a D1 USER graph.
	if (input.env.WRANGLER_IS_LOCAL_DEV === 'true') {
		console.warn('admin-insights-email-quota-aggregate-unavailable', {
			reason: 'entitlement-daily-counters-retired-local-dev',
		})
	}
	if (!input.env.EMAIL_EVENTS) {
		console.warn('admin-insights-email-quota-aggregate-unavailable', {
			reason: 'missing-email-events-binding',
		})
	}
	if (input.env.WRANGLER_IS_LOCAL_DEV === 'true' || !input.env.EMAIL_EVENTS) {
		return { emailRows: [], deliveryRows: [] }
	}

	const accountId = input.env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = input.env.CLOUDFLARE_API_TOKEN?.trim()
	if (!accountId || !apiToken) {
		console.warn('admin-insights-email-analytics-unavailable', {
			reason: 'missing-analytics-engine-credentials',
		})
		return { emailRows: [], deliveryRows: [] }
	}
	const nextDay = new Date(input.now.getTime() + dayMs)
		.toISOString()
		.slice(0, 'YYYY-MM-DD'.length)
	const query = `
SELECT
	substring(blob3, 1, 10) AS day,
	blob1 AS event_type,
	blob2 AS outcome,
	sum(_sample_interval) AS n
FROM ${resolveEmailEventsDataset(input.env)}
WHERE blob3 >= '${input.dayCutoff}T00:00:00.000Z'
	AND blob3 < '${nextDay}T00:00:00.000Z'
	AND blob1 IN ('email_send', 'email_receive', 'email_delivery')
GROUP BY day, event_type, outcome
FORMAT JSON
`.trim()
	try {
		const rows = await queryAnalyticsEngineSql<EmailAnalyticsRow>({
			accountId,
			apiToken,
			baseUrl:
				input.env.CLOUDFLARE_API_BASE_URL?.trim() ||
				'https://api.cloudflare.com',
			query,
		})
		const emailRows: Array<EmailDayRow> = []
		const deliveryRows: Array<EmailDeliveryDayRow> = []
		for (const row of rows) {
			const n = Number(row.n)
			if (!Number.isFinite(n)) continue
			if (row.event_type === 'email_send') {
				emailRows.push({
					day: row.day,
					resource: 'email_sends_per_day',
					n,
				})
			} else if (row.event_type === 'email_receive') {
				emailRows.push({
					day: row.day,
					resource: 'email_receives_per_day',
					n,
				})
			} else if (row.event_type === 'email_delivery') {
				deliveryRows.push({
					day: row.day,
					event_type: row.outcome,
					n,
				})
			}
		}
		return { emailRows, deliveryRows }
	} catch (error) {
		// Email reporting is operational context, not an availability
		// dependency for the admin page. Render the rest of the dashboard and
		// zero-fill these charts until Analytics Engine recovers.
		console.warn('admin-insights-email-analytics-unavailable', { error })
		return { emailRows: [], deliveryRows: [] }
	}
}

/**
 * D1-backed activation funnel steps that are not run-derived.
 *
 * Signup, verification, agent connection, and forking live in durable tables.
 * Run-derived steps (`package_run_succeeded` / `package_activated`) and
 * activation latency come from per-user RunLog snapshots — see
 * `aggregateRunLogInsights` and
 * `packages/worker/src/run-records/package-activation-state.ts`.
 */
async function queryActivationBase(
	db: D1Database,
	totals: Promise<Pick<AdminInsightsTotals, 'users' | 'verifiedUsers'>>,
): Promise<{
	steps: Array<AdminInsightsActivationStep>
	forksByActor: AdminInsightsActivation['forksByActor']
}> {
	const [
		{ users: signedUp, verifiedUsers: emailVerified },
		agentConnected,
		packageForked,
		forkActorRows,
	] = await Promise.all([
		totals,
		countQuery(
			db,
			`SELECT COUNT(DISTINCT user_id) AS n FROM mcp_agent_sessions`,
		),
		countQuery(
			db,
			`SELECT COUNT(DISTINCT forker_user_id) AS n FROM community_forks`,
		),
		db
			.prepare(
				`SELECT COALESCE(actor, 'unknown') AS actor, COUNT(*) AS n
				 FROM community_forks
				 GROUP BY COALESCE(actor, 'unknown')`,
			)
			.all<ForkActorRow>(),
	])

	const forksByActor = { human: 0, agent: 0, unknown: 0 }
	for (const row of forkActorRows.results ?? []) {
		if (row.actor === 'human') forksByActor.human += Number(row.n)
		else if (row.actor === 'agent') forksByActor.agent += Number(row.n)
		else forksByActor.unknown += Number(row.n)
	}

	return {
		steps: [
			{ step: 'signed_up', users: signedUp },
			{ step: 'email_verified', users: emailVerified },
			{ step: 'agent_connected', users: agentConnected },
			{ step: 'package_forked', users: packageForked },
		],
		forksByActor,
	}
}

function mergeActivation(
	base: Awaited<ReturnType<typeof queryActivationBase>>,
	runLog: Pick<
		AggregatedRunLogInsights,
		| 'packageRunSucceededUsers'
		| 'packageActivatedUsers'
		| 'medianHoursToActivation'
	>,
): AdminInsightsActivation {
	return {
		steps: [
			...base.steps,
			{
				step: 'package_run_succeeded',
				users: runLog.packageRunSucceededUsers,
			},
			{
				step: 'package_activated',
				users: runLog.packageActivatedUsers,
			},
		],
		forksByActor: base.forksByActor,
		medianHoursToActivation: runLog.medianHoursToActivation,
	}
}

type AdminInsightCounts = Omit<
	AdminInsightsTotals,
	'scheduledJobs' | 'enabledJobs' | 'workflowRuns' | 'storedEmailMessages'
>

async function queryTotals(db: D1Database) {
	const totals = await db
		.prepare(
			`WITH user_totals AS (
			SELECT COUNT(*) AS users, COUNT(email_verified_at) AS verifiedUsers FROM users WHERE ${liveDeletedAtSql()}
		)
		SELECT users, verifiedUsers,
			(SELECT COUNT(*) FROM saved_packages WHERE ${liveDeletedAtSql()}) AS savedPackages,
			(SELECT COUNT(*) FROM mcp_memories WHERE status = 'active'${andLiveDeletedAtSql()}) AS activeMemories,
			(SELECT COUNT(*) FROM secret_entries WHERE ${liveDeletedAtSql()}) AS secrets,
			(SELECT COUNT(*) FROM community_listings WHERE status = 'active'${andLiveDeletedAtSql()}) AS activeCommunityListings,
			(SELECT COUNT(*) FROM passkeys) AS passkeys,
			(SELECT COUNT(*) FROM oauth_connections) AS oauthConnections
		FROM user_totals`,
		)
		.first<AdminInsightCounts>()
	// The aggregate always returns one row, including for an empty database.
	if (!totals) throw new Error('Admin insights totals did not return a row.')
	return { ...totals, storedEmailMessages: null }
}

async function countQuery(db: D1Database, query: string) {
	const row = await db.prepare(query).first<CountRow>()
	return Number(row?.n ?? 0)
}

export { utcWeekStart }

/** Oldest-first list of UTC Monday keys ending with the week containing now. */
export function listUtcWeekStarts(now: Date, weeks: number) {
	const currentWeekStart = new Date(`${utcWeekStart(now)}T00:00:00Z`)
	const starts: Array<string> = []
	for (let index = weeks - 1; index >= 0; index -= 1) {
		starts.push(
			utcDayKey(new Date(currentWeekStart.getTime() - index * 7 * dayMs)),
		)
	}
	return starts
}

/** Oldest-first list of UTC day keys ending with today. */
export function listUtcDayKeys(now: Date, days: number) {
	const keys: Array<string> = []
	for (let index = days - 1; index >= 0; index -= 1) {
		keys.push(utcDayKey(new Date(now.getTime() - index * dayMs)))
	}
	return keys
}

/** Oldest-first list of UTC month keys ending with the current month. */
export function listUtcMonthKeys(now: Date, months: number) {
	const keys: Array<string> = []
	for (let index = months - 1; index >= 0; index -= 1) {
		keys.push(
			utcMonthKey(
				new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - index, 1)),
			),
		)
	}
	return keys
}

export function buildSignupWeeks(input: {
	dayRows: Array<DayCountRow>
	usersBeforeWindow: number
	now: Date
	weeks: number
}): Array<AdminInsightsSignupWeek> {
	const signupsByWeek = new Map<string, number>()
	for (const row of input.dayRows) {
		const week = utcWeekStart(new Date(`${row.day}T00:00:00Z`))
		signupsByWeek.set(week, (signupsByWeek.get(week) ?? 0) + Number(row.n))
	}
	let cumulativeUsers = input.usersBeforeWindow
	return listUtcWeekStarts(input.now, input.weeks).map((weekStart) => {
		const signups = signupsByWeek.get(weekStart) ?? 0
		cumulativeUsers += signups
		return { weekStart, signups, cumulativeUsers }
	})
}

export function buildUsageMonths(
	rows: Array<UsageMonthRow>,
	now: Date,
	months: number,
): Array<AdminInsightsUsageMonth> {
	const byMonth = new Map<string, AdminInsightsUsageMonth>()
	for (const month of listUtcMonthKeys(now, months)) {
		byMonth.set(month, {
			month,
			events: emptyMetricEvents(),
			errorCount: 0,
			estimatedWriteCostUsd: 0,
			estimatedPlatformWriteCostUsd: 0,
		})
	}
	for (const row of rows) {
		const entry = byMonth.get(row.month)
		if (!entry || !isInsightsMetric(row.metric)) continue
		entry.events[row.metric] += Number(row.events)
		if (row.metric === 'durable_object_rows_written') {
			entry.estimatedWriteCostUsd =
				(entry.events.durable_object_rows_written * writeUsdPerMillion) /
				1_000_000
		}
		if (row.metric === 'durable_object_platform_rows_written') {
			entry.estimatedPlatformWriteCostUsd =
				(entry.events.durable_object_platform_rows_written *
					writeUsdPerMillion) /
				1_000_000
			continue
		}
		entry.errorCount += Number(row.errors)
	}
	return Array.from(byMonth.values())
}

export function buildEmailDays(
	rows: Array<EmailDayRow>,
	now: Date,
	days: number,
): Array<AdminInsightsEmailDay> {
	const byDay = new Map<string, AdminInsightsEmailDay>()
	for (const day of listUtcDayKeys(now, days)) {
		byDay.set(day, { day, sends: 0, receives: 0 })
	}
	for (const row of rows) {
		const entry = byDay.get(row.day)
		if (!entry) continue
		if (row.resource === 'email_sends_per_day') entry.sends += Number(row.n)
		if (row.resource === 'email_receives_per_day') {
			entry.receives += Number(row.n)
		}
	}
	return Array.from(byDay.values())
}

export function buildEmailDeliveryDays(
	rows: Array<EmailDeliveryDayRow>,
	now: Date,
	days: number,
): Array<AdminInsightsEmailDeliveryDay> {
	const byDay = new Map<string, AdminInsightsEmailDeliveryDay>()
	for (const day of listUtcDayKeys(now, days)) {
		byDay.set(day, {
			day,
			delivered: 0,
			deferred: 0,
			bounced: 0,
			failed: 0,
			rejected: 0,
			complained: 0,
		})
	}
	for (const row of rows) {
		const entry = byDay.get(row.day)
		if (!entry) continue
		if (!isEmailDeliveryOutcome(row.event_type)) continue
		entry[row.event_type] += Number(row.n)
	}
	return Array.from(byDay.values())
}

const emailDeliveryOutcomes = [
	'delivered',
	'deferred',
	'bounced',
	'failed',
	'rejected',
	'complained',
] as const

function isEmailDeliveryOutcome(
	value: string,
): value is (typeof emailDeliveryOutcomes)[number] {
	return (emailDeliveryOutcomes as ReadonlyArray<string>).includes(value)
}

export function buildAuthDays(
	rows: Array<AuthDayRow>,
	now: Date,
	days: number,
): Array<AdminInsightsAuthDay> {
	const byDay = new Map<string, AdminInsightsAuthDay>()
	for (const day of listUtcDayKeys(now, days)) {
		byDay.set(day, { day, success: 0, failure: 0, rateLimited: 0 })
	}
	for (const row of rows) {
		const entry = byDay.get(row.day)
		if (!entry) continue
		if (row.result === 'success') entry.success += Number(row.n)
		if (row.result === 'failure') entry.failure += Number(row.n)
		if (row.result === 'rate_limited') entry.rateLimited += Number(row.n)
	}
	return Array.from(byDay.values())
}

export function buildHeatmapCells(
	rows: Array<HeatmapRow>,
): Array<AdminInsightsHeatmapCell> {
	const byCell = new Map<string, AdminInsightsHeatmapCell>()
	for (const row of rows) {
		const hour = Number(row.hour)
		if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue
		const weekday = new Date(`${row.day}T00:00:00Z`).getUTCDay()
		if (!Number.isInteger(weekday)) continue
		const key = `${weekday}:${hour}`
		const cell = byCell.get(key) ?? { weekday, hour, count: 0 }
		cell.count += Number(row.n)
		byCell.set(key, cell)
	}
	return Array.from(byCell.values()).sort(
		(left, right) => left.weekday - right.weekday || left.hour - right.hour,
	)
}

// Realtime sessions contribute to fleet activity but are outside the
// per-user and per-org usage API contracts.
const insightsMetrics = [...adminUsageMetrics, 'realtime_session'] as const
function emptyMetricEvents(): AdminInsightsUsageMonth['events'] {
	const events = {} as AdminInsightsUsageMonth['events']
	for (const metric of insightsMetrics) {
		events[metric] = 0
	}
	return events
}

function isInsightsMetric(
	metric: string,
): metric is keyof AdminInsightsUsageMonth['events'] {
	return (insightsMetrics as ReadonlyArray<string>).includes(metric)
}
