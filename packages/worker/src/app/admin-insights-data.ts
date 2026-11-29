// effect-edge: cachified requires a Promise loader
import * as DateTime from 'effect/DateTime'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	outbound,
	outboundCause,
	d1,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Cause from 'effect/Cause'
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
	AdminUsageMetric,
} from '#universal/loader-data.ts'

import {
	andLiveDeletedAtSql,
	liveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
export const adminInsightsSignupWeeks = 12
export const adminInsightsUsageMonths = 12
export const adminInsightsActivityDays = 28

export {
	adminInsightsRunLogConcurrency,
	foldRunLogSnapshots,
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

export const loadAdminInsightsData = Effect.fn(
	'admin-insights-data.loadAdminInsightsData',
)(function* (
	env: Env,
	now: Date = DateTime.toDate(DateTime.nowUnsafe()),
): Effect.fn.Return<AdminInsightsLoaderData, unknown> {
	// Fall through to direct D1 queries when KV is unavailable (some tests
	// construct a partial Env without the binding).
	const cache = env.BUNDLE_ARTIFACTS_KV
		? createKvCachifiedCache(env.BUNDLE_ARTIFACTS_KV)
		: null
	if (!cache) return yield* queryAdminInsights(env, now)
	return yield* outbound(
		'admin-insights-data.cachified',
		() =>
			cachified({
				key: 'admin-insights:v13',
				cache,
				ttl: insightsCacheTtlMs,
				getFreshValue: () => runEdge(queryAdminInsights(env, now)),
			}),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
})

const queryAdminInsights = Effect.fn('admin-insights-data.queryAdminInsights')(
	function* (
		env: Env,
		now: Date,
	): Effect.fn.Return<AdminInsightsLoaderData, unknown> {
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
		const emailInsightsRows = yield* Effect.cached(
			loadEmailInsightsRows({ env, dayCutoff, now }),
		)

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
		] = yield* Effect.all(
			[
				queryTotals(db),
				legacy('admin-insights-data.getJobInsights', () =>
					jobsData(env).getJobInsights(),
				),
				d1('admin-insights-data.all', () =>
					db
						.prepare(
							`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n
				 FROM users
				 WHERE created_at >= ?${andLiveDeletedAtSql()}
				 GROUP BY day
				 ORDER BY day ASC`,
						)
						.bind(signupCutoff)
						.all<DayCountRow>(),
				).pipe(Effect.mapError(outboundCause)),
				d1('admin-insights-data.first', () =>
					db
						.prepare(
							`SELECT COUNT(*) AS n FROM users WHERE created_at < ?${andLiveDeletedAtSql()}`,
						)
						.bind(signupCutoff)
						.first<CountRow>(),
				).pipe(Effect.mapError(outboundCause)),
				d1('admin-insights-data.all', () =>
					db
						.prepare(
							`SELECT month, metric, SUM(event_count) AS events, SUM(error_count) AS errors
				 FROM usage_rollups
				 WHERE month >= ?
				 GROUP BY month, metric
				 ORDER BY month ASC`,
						)
						.bind(monthCutoff)
						.all<UsageMonthRow>(),
				).pipe(Effect.mapError(outboundCause)),
				emailInsightsRows.pipe(
					Effect.map((rows) => ({ results: rows.emailRows })),
				),
				emailInsightsRows.pipe(
					Effect.map((rows) => ({ results: rows.deliveryRows })),
				),
				d1('admin-insights-data.all', () =>
					db
						.prepare(
							`SELECT plan AS plan, COUNT(*) AS n
				 FROM orgs
				 WHERE ${liveDeletedAtSql()}
				 GROUP BY plan
				 ORDER BY n DESC`,
						)
						.all<PlanRow>(),
				).pipe(Effect.mapError(outboundCause)),
				d1('admin-insights-data.all', () =>
					auditDb
						.prepare(
							`SELECT substr(timestamp, 1, 10) AS day, result, COUNT(*) AS n
				 FROM audit_events
				 WHERE timestamp >= ?
				 GROUP BY day, result`,
						)
						.bind(dayCutoff)
						.all<AuthDayRow>(),
				).pipe(Effect.mapError(outboundCause)),
				d1('admin-insights-data.all', () =>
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
				).pipe(Effect.mapError(outboundCause)),
				d1('admin-insights-data.all', () =>
					auditDb
						.prepare(
							`SELECT substr(timestamp, 1, 10) AS day, substr(timestamp, 12, 2) AS hour, COUNT(*) AS n
				 FROM audit_events
				 WHERE timestamp >= ?
				 GROUP BY day, hour`,
						)
						.bind(dayCutoff)
						.all<HeatmapRow>(),
				).pipe(Effect.mapError(outboundCause)),
				queryActivationBase(db),
				legacy('admin-insights-data.loadAdminLaunchSignals', () =>
					loadAdminLaunchSignals({ db, env, now }),
				),
				legacy('admin-insights-data.readAdminInsightsRunLogSnapshot', () =>
					readAdminInsightsRunLogSnapshot(env.BUNDLE_ARTIFACTS_KV),
				),
				legacy('admin-insights-data.loadOnboardingFunnelSummary', () =>
					loadOnboardingFunnelSummary(env),
				),
			],
			{ concurrency: 'unbounded' },
		)

		const [fleetUsage, packageErrorRateSnapshot] = yield* Effect.all(
			[
				legacy('admin-insights-data.loadFleetUsageInsights', () =>
					loadFleetUsageInsights({ db, env, now }),
				),
				legacy('admin-insights-data.loadFleetPackageErrorRateSnapshot', () =>
					loadFleetPackageErrorRateSnapshot(env),
				),
			],
			{ concurrency: 'unbounded' },
		)

		const jobHealth: AdminInsightsJobHealth = {
			totalJobs: jobStats.total,
			enabledJobs: jobStats.enabled,
			successRuns: runLogInsights.jobSuccessRuns,
			errorRuns: runLogInsights.jobErrorRuns,
		}

		return {
			ok: true,
			generatedAt: now.toISOString(),
			totals: {
				...totals,
				workflowRuns: runLogInsights.workflowRuns,
				scheduledJobs: jobHealth.totalJobs,
				enabledJobs: jobHealth.enabledJobs,
			},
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
			packageErrorRate: toAdminInsightsPackageErrorRate(
				packageErrorRateSnapshot,
			),
		}
	},
)

export function resolveEmailEventsDataset(env: {
	SENTRY_ENVIRONMENT?: string
}) {
	return env.SENTRY_ENVIRONMENT === 'preview'
		? 'kody_email_events_preview'
		: 'kody_email_events'
}

const loadEmailInsightsRows = Effect.fn(
	'admin-insights-data.loadEmailInsightsRows',
)(function* (input: {
	env: Env
	dayCutoff: string
	now: Date
}): Effect.fn.Return<
	{
		emailRows: Array<EmailDayRow>
		deliveryRows: Array<EmailDeliveryDayRow>
	},
	unknown
> {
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
	return yield* Effect.gen(function* () {
		const rows = yield* legacy(
			'admin-insights-data.queryAnalyticsEngineSql',
			() =>
				queryAnalyticsEngineSql<EmailAnalyticsRow>({
					accountId,
					apiToken,
					baseUrl:
						input.env.CLOUDFLARE_API_BASE_URL?.trim() ||
						'https://api.cloudflare.com',
					query,
				}),
		)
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
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				// Email reporting is operational context, not an availability
				// dependency for the admin page. Render the rest of the dashboard and
				// zero-fill these charts until Analytics Engine recovers.
				console.warn('admin-insights-email-analytics-unavailable', { error })
				return { emailRows: [], deliveryRows: [] }
			}),
		),
	)
})

/**
 * D1-backed activation funnel steps that are not run-derived.
 *
 * Signup, verification, agent connection, and forking live in durable tables.
 * Run-derived steps (`package_run_succeeded` / `package_activated`) and
 * activation latency come from per-user RunLog snapshots — see
 * `aggregateRunLogInsights` and
 * `packages/worker/src/run-records/package-activation-state.ts`.
 */
const queryActivationBase = Effect.fn(
	'admin-insights-data.queryActivationBase',
)(function* (db: D1Database): Effect.fn.Return<
	{
		steps: Array<AdminInsightsActivationStep>
		forksByActor: AdminInsightsActivation['forksByActor']
	},
	unknown
> {
	const [
		signedUp,
		emailVerified,
		agentConnected,
		packageForked,
		forkActorRows,
	] = yield* Effect.all(
		[
			countQuery(db, `SELECT COUNT(*) AS n FROM users`),
			countQuery(
				db,
				`SELECT COUNT(*) AS n FROM users WHERE email_verified_at IS NOT NULL`,
			),
			countQuery(
				db,
				`SELECT COUNT(DISTINCT user_id) AS n FROM mcp_agent_sessions`,
			),
			countQuery(
				db,
				`SELECT COUNT(DISTINCT forker_user_id) AS n FROM community_forks`,
			),
			d1('admin-insights-data.all', () =>
				db
					.prepare(
						`SELECT COALESCE(actor, 'unknown') AS actor, COUNT(*) AS n
				 FROM community_forks
				 GROUP BY COALESCE(actor, 'unknown')`,
					)
					.all<ForkActorRow>(),
			).pipe(Effect.mapError(outboundCause)),
		],
		{ concurrency: 'unbounded' },
	)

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
})

function mergeActivation(
	base: Effect.Success<ReturnType<typeof queryActivationBase>>,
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

const queryTotals = Effect.fn('admin-insights-data.queryTotals')(function* (
	db: D1Database,
): Effect.fn.Return<
	Omit<AdminInsightsTotals, 'scheduledJobs' | 'enabledJobs' | 'workflowRuns'>,
	unknown
> {
	const [
		users,
		verifiedUsers,
		savedPackages,
		activeMemories,
		secrets,
		activeCommunityListings,
		passkeys,
		oauthConnections,
	] = yield* Effect.all(
		[
			countQuery(db, `SELECT COUNT(*) AS n FROM users`),
			countQuery(
				db,
				`SELECT COUNT(*) AS n FROM users WHERE email_verified_at IS NOT NULL`,
			),
			countQuery(db, `SELECT COUNT(*) AS n FROM saved_packages`),
			countQuery(
				db,
				`SELECT COUNT(*) AS n FROM mcp_memories WHERE status = 'active'`,
			),
			countQuery(db, `SELECT COUNT(*) AS n FROM secret_entries`),
			countQuery(
				db,
				`SELECT COUNT(*) AS n FROM community_listings WHERE status = 'active'`,
			),
			countQuery(db, `SELECT COUNT(*) AS n FROM passkeys`),
			countQuery(db, `SELECT COUNT(*) AS n FROM oauth_connections`),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		users,
		verifiedUsers,
		savedPackages,
		activeMemories,
		storedEmailMessages: null,
		secrets,
		activeCommunityListings,
		passkeys,
		oauthConnections,
	}
})

const countQuery = Effect.fn('admin-insights-data.countQuery')(function* (
	db: D1Database,
	query: string,
) {
	const row = yield* d1('admin-insights-data.first', () =>
		db.prepare(query).first<CountRow>(),
	).pipe(Effect.mapError(outboundCause))
	return Number(row?.n ?? 0)
})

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
		byMonth.set(month, { month, events: emptyMetricEvents(), errorCount: 0 })
	}
	for (const row of rows) {
		const entry = byMonth.get(row.month)
		if (!entry || !isAdminUsageMetric(row.metric)) continue
		entry.events[row.metric] += Number(row.events)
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

function emptyMetricEvents(): Record<AdminUsageMetric, number> {
	const events = {} as Record<AdminUsageMetric, number>
	for (const metric of adminUsageMetrics) {
		events[metric] = 0
	}
	return events
}

function isAdminUsageMetric(metric: string): metric is AdminUsageMetric {
	return (adminUsageMetrics as ReadonlyArray<string>).includes(metric)
}
