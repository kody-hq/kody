/**
 * Server side of the monthly per-org safety caps: read month-to-date usage
 * from `usage_rollups`, resolve it against the org's caps, and hard-stop new
 * compute at 100%. The `monthly-safety-cap-enforce` flag is the off switch. See `#universal/monthly-safety-caps.ts` for the table.
 */
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { monthlySafetyCapEnforceFlagKey } from '#universal/feature-flags/registry.ts'
import {
	monthlySafetyCapPlanLimits,
	monthlySafetyCapResetAt,
	monthlySafetyCapRollupMetrics,
	monthlySafetyCapUsageFromRollups,
	resolveMonthlySafetyCapStop,
	type MonthlySafetyCapRollupRow,
	type MonthlySafetyCapUsage,
} from '#universal/monthly-safety-caps.ts'
import {
	resolveEntitlementLimits,
	type UserEntitlement,
} from '#universal/plans.ts'
import { isOrgRoutingFeatureEnabled } from '#worker/feature-flags/service.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'
import { MonthlySafetyCapError } from './errors.ts'
import { readActiveOrgLimitOverrides } from './limit-overrides.ts'

const rollupMetricsSql = monthlySafetyCapRollupMetrics
	.map((metric) => `'${metric}'`)
	.join(', ')

async function readMonthlySafetyCapUsage(input: {
	db: D1Database
	orgId: string
	month: string
}): Promise<MonthlySafetyCapUsage> {
	const rows = await input.db
		.prepare(
			`SELECT metric, event_count, total_duration_ms, total_cpu_ms
			 FROM usage_rollups
			 WHERE user_id = ? AND month = ? AND metric IN (${rollupMetricsSql})`,
		)
		.bind(input.orgId, input.month)
		.all<MonthlySafetyCapRollupRow>()
	return monthlySafetyCapUsageFromRollups(rows.results ?? [])
}

// Rollups refresh hourly, so a one minute cache adds no real staleness.
const usageCaches = createPromiseLruCacheByBinding<MonthlySafetyCapUsage>({
	ttlMs: 60_000,
	limit: 1_000,
})

const enforcementCaches = createPromiseLruCacheByBinding<boolean>({
	ttlMs: 60_000,
	limit: 1_000,
})

/**
 * Whether the hard stop is on for this org (the default). Read only once an
 * org is over a cap. A failed read leaves the stop off, so a flag outage
 * cannot stop work.
 */
function isMonthlySafetyCapEnforced(db: D1Database, orgId: string) {
	return enforcementCaches.for(db).getOrCreate({
		cacheKey: orgId,
		create: async () => {
			try {
				return await isOrgRoutingFeatureEnabled(
					db,
					monthlySafetyCapEnforceFlagKey,
					orgId,
				)
			} catch (error) {
				console.warn(
					'monthly-safety-cap-flag-read-failed',
					JSON.stringify({
						orgId,
						error: error instanceof Error ? error.message : String(error),
					}),
				)
				return false
			}
		},
	})
}

const orgIdPattern = /^[a-f0-9]{64}$/i

// Remove with the temporary flag when UserMeter credit enforcement lands.
// Keep the original deploy instant in the flag note across deploys and edits.
// Only consult live billing and org exemptions at or above the lowest stop.
async function temporaryCostCap(db: D1Database, orgId: string, cents: number) {
	if (cents < 200) return null
	const key = 'temporary-tracked-cost-cap'
	if (!(await isOrgRoutingFeatureEnabled(db, key, orgId))) return null
	const row = await db
		.prepare(
			`SELECT o.created_at, f.note AS cutoff FROM orgs o
			 JOIN feature_flags f ON f.key = ? AND f.enabled = 1
			 WHERE o.id = ? AND o.deleted_at IS NULL AND o.deleting_at IS NULL
			   AND o.stripe_plan IS NULL`,
		)
		.bind(key, orgId)
		.first<{ created_at: string; cutoff: string }>()
	if (!row) return null
	// Round-trip the deployment timestamp so normalized dates like Feb 30 fail.
	const cutoff = new Date(row.cutoff)
	if (cutoff.toJSON() !== row.cutoff) return null
	return Date.parse(row.created_at) > cutoff.getTime() ? 200 : 300
}

export type MonthlySafetyCapGateSurface =
	| 'daily_entitlement'
	| 'compute_include'
	| 'execute_admission'

/**
 * Hard stop at 100% of any monthly safety cap. When the entitlement includes
 * override data, verify cached stops and any admission that depends on a raise.
 */
export async function assertWithinMonthlySafetyCaps(input: {
	db: D1Database
	orgId: string
	entitlement: UserEntitlement
	overridesLive: boolean
	surface: MonthlySafetyCapGateSurface
	now: Date
}): Promise<void> {
	if (!orgIdPattern.test(input.orgId)) return
	const month = utcMonthKey(input.now)
	const usage = await usageCaches.for(input.db).getOrCreate({
		cacheKey: `${input.orgId}\n${month}`,
		create: () =>
			readMonthlySafetyCapUsage({ db: input.db, orgId: input.orgId, month }),
	})
	const { entitlement } = input
	const costCap = await temporaryCostCap(
		input.db,
		input.orgId,
		usage.tracked_cost_cents,
	).catch((error: unknown) => {
		console.warn('temporary-cost-cap-read-failed', {
			orgId: input.orgId,
			error: error instanceof Error ? error.message : String(error),
		})
		return null
	})
	function resolveStop(current: UserEntitlement) {
		const limits = resolveEntitlementLimits(current, input.now)
		return resolveMonthlySafetyCapStop({
			limits:
				costCap === null
					? limits
					: {
							...limits,
							maxTrackedCostCentsPerMonth: Math.min(
								costCap,
								limits.maxTrackedCostCentsPerMonth,
							),
						},
			usage,
		})
	}
	let stop = resolveStop(entitlement)
	// Another isolate may have removed a raise. Below the default caps,
	// a cached allow needs no D1 read.
	if (!input.overridesLive && entitlement.limitOverrides !== undefined) {
		const reliesOnRaise =
			!stop &&
			entitlement.limitOverrides.length > 0 &&
			resolveMonthlySafetyCapStop({
				limits: monthlySafetyCapPlanLimits,
				usage,
			})
		if (!stop && !reliesOnRaise) return
		const limitOverrides = await readActiveOrgLimitOverrides(
			input.db,
			input.orgId,
			input.now,
		)
		stop = resolveStop({ ...entitlement, limitOverrides })
	}
	if (!stop) return
	const resetAt = monthlySafetyCapResetAt(input.now)
	const enforced = await isMonthlySafetyCapEnforced(input.db, input.orgId)
	const telemetry = JSON.stringify({
		orgId: input.orgId,
		surface: input.surface,
		meter: stop.meter,
		current: stop.current,
		cap: stop.cap,
		percentOfCap: stop.percentOfCap,
		month,
		resetAt,
	})
	if (!enforced) {
		console.info('monthly-safety-cap-would-reject', telemetry)
		return
	}
	console.warn('monthly-safety-cap-rejected', telemetry)
	throw new MonthlySafetyCapError({
		meter: stop.meter,
		current: stop.current,
		cap: stop.cap,
		month,
		resetAt,
	})
}
