// effect-edge: cachified getFreshValue callback must return a Promise
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Clock from 'effect/Clock'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import {
	d1,
	outboundCause,
	outbound,
} from '@kody-internal/shared/effect/outbound.ts'
import { cachified, type Cache } from '@epic-web/cachified'
import { utcDayKey, utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { toAdminDynamicWorkerCost } from '#universal/dynamic-worker-cost.ts'
import {
	toAdminDurableObjectDuration,
	toAdminMeasuredDurableObjectDuration,
} from '#universal/durable-object-duration.ts'
import type {
	AdminUsageMetric,
	AdminUsageMonthRollup,
	AdminUsageRollup,
	AdminUserUsageLoaderData,
} from '#universal/loader-data.ts'
import { resolvePlanLimits } from '#universal/plans.ts'
import { toAdminCostVsPay } from '#worker/admin/cost-vs-pay.ts'
import { readAdminEntitlementConsumption } from '#worker/admin/entitlement-consumption.ts'
import {
	resolveUserEntitlementFromRow,
	userEntitlementColumnsSql,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'
import { resolveStripePriceCatalog } from '#worker/billing/stripe-price-catalog.ts'
import { createKvCachifiedCache } from '#worker/kv-cachified.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { joinOrgsOnPersonalOrgIdSql } from '#worker/orgs/personal-org-sql.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const adminUsageMetrics = [
	'execute',
	'package_export',
	'package_static_call',
	'job_run',
	'workflow_run',
	'outbound_fetch',
	'email_send',
	'email_received',
	'dynamic_worker_day',
	'dynamic_worker_cpu',
	'durable_object_gb_seconds',
	'durable_object_rows_read',
	'durable_object_platform_rows_read',
] as const satisfies ReadonlyArray<AdminUsageMetric>

/**
 * Rollup rows are derived hourly from Analytics Engine in production, so a
 * short KV cache on the per-user read model adds no meaningful staleness
 * while keeping repeated admin drill-down loads off D1.
 */
const rollupCacheTtlMs = 5 * 60 * 1000

type AdminUserUsageUserRow = UserEntitlementRow & {
	id: number
	username: string
	email: string
	stripe_price_id: string | null
	stable_user_id: string
	personal_org_id: string | null
	org_id: string
}

type AdminUsageRollupRow = {
	user_id: string
	metric: string
	month: string
	event_count: number
	error_count: number
	caught_count?: number | null
	total_duration_ms: number
	total_cpu_ms: number
	total_bytes: number
}

/**
 * Usage drill-down for one account: month-over-month usage rollups plus
 * current entitlement consumption against plan limits. Reads a fixed,
 * small number of counters for exactly one user, so cost does not grow
 * with the size of the user base. Returns null when no user matches.
 */
export const loadAdminUserUsageData = Effect.fn(
	'user-usage-data.loadAdminUserUsageData',
)(function* (
	env: Env,
	stableUserId: string,
	nowInput?: Date,
): Effect.fn.Return<AdminUserUsageLoaderData | null, unknown> {
	const now = nowInput ?? new Date(yield* Clock.currentTimeMillis)
	const row = yield* d1('user-usage-data.loadAdminUserUsageData', () =>
		env.APP_DB.prepare(
			`SELECT u.id, u.username, u.email, o.stripe_price_id, u.stable_user_id,
		        u.personal_org_id, o.id AS org_id, ${userEntitlementColumnsSql('o')}
		 FROM users u
		 ${joinOrgsOnPersonalOrgIdSql}${andLiveDeletedAtSql('o')}
		 WHERE u.stable_user_id = ?${andLiveDeletedAtSql('u')}`,
		)
			.bind(stableUserId)
			.first<AdminUserUsageUserRow>(),
	)
	if (!row) return null

	const orgId =
		row.org_id?.trim() ||
		row.personal_org_id?.trim() ||
		row.stable_user_id.trim()
	// Usage / wallets / meters are owner-keyed (personal org id). Admin role
	// and the returned stableUserId stay person-scoped.
	const usageUserId = ownerIdFromStored(orgId)
	const personStableUserId = row.stable_user_id
	const entitlement = yield* resolveUserEntitlementFromRow({
		db: env.APP_DB,
		stableUserId: usageUserId,
		row,
		now,
	})
	const plan = entitlement.plan
	const includedUniqueWorkerDays = resolvePlanLimits(
		plan,
		entitlement.ladder,
		entitlement.creditWallet,
	).maxUniqueWorkerDaysPerMonth
	const currentMonth = utcMonthKey(now)
	const today = utcDayKey(now)
	// Fall through to direct D1 queries when KV is unavailable (some tests
	// construct a partial Env without the binding).
	const rollupCache = env.BUNDLE_ARTIFACTS_KV
		? createKvCachifiedCache(env.BUNDLE_ARTIFACTS_KV)
		: null

	const [monthRows, entitlementConsumption, isOperator, measuredDuration] =
		yield* Effect.all(
			[
				loadUserMonthRollups({
					db: env.APP_DB,
					cache: rollupCache,
					userId: usageUserId,
					currentMonth,
				}),
				readAdminEntitlementConsumption({
					env,
					usageUserId,
					entitlement,
					now,
				}),
				userHasAdminRole(env.APP_DB, personStableUserId),
				loadMeasuredDurableObjectDuration({
					db: env.APP_DB,
					userId: usageUserId,
					currentMonth,
				}),
			],
			{ concurrency: 'unbounded' },
		)

	const monthUsage = toMonthUsage(monthRows, currentMonth)
	const currentMonthUsage =
		monthUsage.find((entry) => entry.month === currentMonth)?.usage ??
		toCompleteUsage([])
	const uniqueWorkerDays =
		currentMonthUsage.find((row) => row.metric === 'dynamic_worker_day')
			?.eventCount ?? 0
	const durableObjectUsage = currentMonthUsage.find(
		(row) => row.metric === 'durable_object_gb_seconds',
	)
	const costVsPay = toAdminCostVsPay({
		uniqueWorkerDays,
		stripePlan: row.stripe_plan,
		stripePriceId: row.stripe_price_id,
		catalog: resolveStripePriceCatalog(env),
		manualPlan: row.plan,
		username: row.username,
		isOperator,
		includedPerAccountMonth: includedUniqueWorkerDays,
	})

	return {
		ok: true,
		stableUserId: personStableUserId,
		username: row.username,
		plan,
		currentMonth,
		today,
		currentMonthUsage,
		monthUsage,
		entitlementConsumption,
		warnings: entitlementConsumption.filter((item) => item.overEightyPercent),
		dynamicWorkerCost: toAdminDynamicWorkerCost(
			uniqueWorkerDays,
			includedUniqueWorkerDays,
		),
		durableObjectDuration: {
			...toAdminDurableObjectDuration({
				durationMs: durableObjectUsage?.totalDurationMs ?? 0,
				rpcCount: durableObjectUsage?.eventCount ?? 0,
			}),
			measured: toAdminMeasuredDurableObjectDuration(measuredDuration),
		},
		costVsPay,
	}
})

/**
 * Month-to-date Cloudflare-measured DO active time per class for one user.
 * A missing table (pre-migration test databases) reads as no data.
 */
const loadMeasuredDurableObjectDuration = Effect.fn(
	'user-usage-data.loadMeasuredDurableObjectDuration',
)(function* (input: { db: D1Database; userId: string; currentMonth: string }) {
	const tried = yield* Effect.gen(function* () {
		const rows = yield* d1(
			'user-usage-data.loadMeasuredDurableObjectDuration',
			() =>
				input.db
					.prepare(
						`SELECT do_class, SUM(active_ms) AS active_ms, MAX(day) AS last_day
				 FROM durable_object_duration_daily
				 WHERE user_id = ? AND day >= ? AND day < ?
				 GROUP BY do_class`,
					)
					.bind(
						input.userId,
						`${input.currentMonth}-01`,
						`${input.currentMonth}-32`,
					)
					.all<{ do_class: string; active_ms: number; last_day: string }>(),
		)
		return {
			done: true as const,
			value: (rows.results ?? []).map((row) => ({
				doClass: row.do_class,
				activeMs: Number(row.active_ms) || 0,
				lastDay: row.last_day,
			})),
		}
	}).pipe(
		recoverThrown((error) =>
			Effect.sync(() => {
				console.debug('measured-durable-object-duration-read-failed', error)
				return { done: true as const, value: [] }
			}),
		),
	)
	return tried.value
})

const userHasAdminRole = Effect.fn('user-usage-data.userHasAdminRole')(
	function* (db: D1Database, stableUserId: string) {
		const row = yield* d1('user-usage-data.userHasAdminRole', () =>
			db
				.prepare(
					`SELECT 1 AS present
			 FROM users u
			 INNER JOIN user_roles ur ON ur.user_id = u.id
			 INNER JOIN roles r ON r.id = ur.role_id
			 WHERE u.stable_user_id = ?
				AND r.name = 'admin'
				AND u.deleting_at IS NULL${andLiveDeletedAtSql()}`,
				)
				.bind(stableUserId)
				.first<{ present: number }>(),
		)
		return row != null
	},
)

const loadUserMonthRollups = Effect.fn('user-usage-data.loadUserMonthRollups')(
	function* (input: {
		db: D1Database
		cache: Cache | null
		userId: string
		currentMonth: string
	}) {
		const cache = input.cache
		if (!cache) return yield* queryUserMonthRollups(input)
		return yield* outbound(
			'user-usage-data.cachified',
			() =>
				cachified<Array<AdminUsageRollupRow>>({
					// Keyed by the current month so cached history rolls over on UTC
					// month boundaries without waiting for the TTL.
					key: `usage-rollups:user:${input.userId}:asof:${input.currentMonth}`,
					cache,
					ttl: rollupCacheTtlMs,
					getFreshValue: () => runEdge(queryUserMonthRollups(input)),
				}),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
	},
)

const queryUserMonthRollups = Effect.fn(
	'user-usage-data.queryUserMonthRollups',
)(function* (input: { db: D1Database; userId: string }) {
	const result = yield* d1('user-usage-data.queryUserMonthRollups', () =>
		input.db
			.prepare(
				`SELECT user_id, metric, month, event_count, error_count, caught_count,
				total_duration_ms, total_cpu_ms, total_bytes
			 FROM usage_rollups
			 WHERE user_id = ?
			 ORDER BY month DESC, metric ASC`,
			)
			.bind(input.userId)
			.all<AdminUsageRollupRow>(),
	)
	return result.results ?? []
})

function toMonthUsage(
	rows: Array<AdminUsageRollupRow>,
	currentMonth: string,
): Array<AdminUsageMonthRollup> {
	const byMonth = new Map<string, Array<AdminUsageRollupRow>>()
	for (const row of rows) {
		const current = byMonth.get(row.month) ?? []
		current.push(row)
		byMonth.set(row.month, current)
	}
	if (!byMonth.has(currentMonth)) {
		byMonth.set(currentMonth, [])
	}
	return Array.from(byMonth.entries())
		.sort(([left], [right]) => right.localeCompare(left))
		.slice(0, 12)
		.map(([month, usage]) => ({ month, usage: toCompleteUsage(usage) }))
}

function toCompleteUsage(rows: Array<AdminUsageRollupRow>) {
	const byMetric = new Map<string, AdminUsageRollupRow>()
	for (const row of rows) {
		if (isAdminUsageMetric(row.metric)) byMetric.set(row.metric, row)
	}
	return adminUsageMetrics.map((metric) =>
		toUsageRollup(metric, byMetric.get(metric)),
	)
}

function toUsageRollup(
	metric: AdminUsageMetric,
	row: AdminUsageRollupRow | undefined,
): AdminUsageRollup {
	return {
		metric,
		eventCount: Number(row?.event_count ?? 0),
		errorCount: Number(row?.error_count ?? 0),
		caughtCount: Number(row?.caught_count ?? 0),
		totalDurationMs: Number(row?.total_duration_ms ?? 0),
		totalCpuMs: Number(row?.total_cpu_ms ?? 0),
		totalBytes: Number(row?.total_bytes ?? 0),
	}
}

function isAdminUsageMetric(metric: string): metric is AdminUsageMetric {
	return (adminUsageMetrics as ReadonlyArray<string>).includes(metric)
}
