/**
 * Server side of the monthly per-org safety caps: read month-to-date usage
 * from `usage_rollups`, resolve it against the org's caps, and hard-stop new
 * compute at 100%. The `monthly-safety-cap-enforce` flag is the off switch. See `#universal/monthly-safety-caps.ts` for the table.
 */
import { monthlyCreditCapNanos } from '#worker/billing/tracked-counter.ts'
import { nanosPerDollar } from '#universal/tracked-pricing.ts'
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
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
import { ComputeOverageLimitError, MonthlySafetyCapError } from './errors.ts'
import { userMeterRpc, type UserMeterEnv } from './user-meter-client.ts'
import { parseOwnerId } from '@kody-internal/shared/owner-person-ids.ts'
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

export async function assertWithinUsageAllowance(
	env: UserMeterEnv,
	orgId: string,
	now: Date,
) {
	const userId = parseOwnerId(orgId)
	if (!userId || !env.USER_METER) return
	const stop = await withDeadline(
		{
			label: 'user_meter.exhausted_usage_org',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => userMeterRpc({ env, userId }).exhaustedUsageOrg(now.toISOString()),
	)
	if (stop?.kind === 'cap') {
		throw new MonthlySafetyCapError({
			meter: 'tracked_cost_cents',
			current: stop.cost / (nanosPerDollar / 100),
			cap: monthlyCreditCapNanos / (nanosPerDollar / 100),
			month: utcMonthKey(now),
			resetAt: monthlySafetyCapResetAt(now),
		})
	}
	if (stop)
		throw ComputeOverageLimitError.trackedCost(stop.slug, stop.allowanceCents)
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
	env?: UserMeterEnv
	db: D1Database
	orgId: string
	entitlement: UserEntitlement
	overridesLive: boolean
	surface: MonthlySafetyCapGateSurface
	now: Date
}): Promise<void> {
	if (!orgIdPattern.test(input.orgId)) return
	// Sampled counts (including unpriced operations) cannot reject a funded
	// usage org early. Guest ceilings are explicit restrictions until claim.
	const exact = input.entitlement.plan === 'free' && input.env?.USER_METER
	if (
		!exact ||
		input.entitlement.limitOverrides?.some((override) => override.ceiling)
	) {
		await assertAbsoluteCaps(input)
	}
	if (input.env)
		await assertWithinUsageAllowance(input.env, input.orgId, input.now)
}

async function assertAbsoluteCaps(
	input: Parameters<typeof assertWithinMonthlySafetyCaps>[0],
) {
	const month = utcMonthKey(input.now)
	const usage = await usageCaches.for(input.db).getOrCreate({
		cacheKey: `${input.orgId}\n${month}`,
		create: () =>
			readMonthlySafetyCapUsage({ db: input.db, orgId: input.orgId, month }),
	})
	const { entitlement } = input
	let stop = resolveMonthlySafetyCapStop({
		limits: resolveEntitlementLimits(entitlement, input.now),
		usage,
	})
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
		stop = resolveMonthlySafetyCapStop({
			limits: resolveEntitlementLimits(
				{ ...entitlement, limitOverrides },
				input.now,
			),
			usage,
		})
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
