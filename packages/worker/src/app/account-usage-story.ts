import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import type {
	AccountUsageComputeOverage,
	AccountUsageStoryData,
} from '#universal/loader-data.ts'
import type { CreditWalletState, PlanName } from '#universal/plans.ts'
import {
	accountActivityMetrics,
	includedComputeSummary,
	presentIncludedCompute,
	resolveCreditsAlarm,
	toAccountActivity,
	type AccountActivity,
	type AccountActivityMetric,
	type CreditsAlarmAutoRefill,
} from '#universal/usage-presentation.ts'
import {
	readCreditWallet,
	sumCreditAutoRefillCents,
} from '#worker/billing/credit-wallet.ts'

/** This UTC month's activity counts from the hourly `usage_rollups`. */
export const readAccountActivity = Effect.fn(
	'account-usage-story.readAccountActivity',
)(function* (input: {
	db: D1Database
	stableUserId: string
	month: string
}): Effect.fn.Return<AccountActivity, unknown> {
	const placeholders = accountActivityMetrics.map(() => '?').join(', ')
	const rows = yield* d1('account-usage-story.all', () =>
		input.db
			.prepare(
				`SELECT metric, event_count
			 FROM usage_rollups
			 WHERE user_id = ?
				AND month = ?
				AND metric IN (${placeholders})`,
			)
			.bind(input.stableUserId, input.month, ...accountActivityMetrics)
			.all<{ metric: string; event_count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	const counts: Partial<Record<AccountActivityMetric, number>> = {}
	for (const row of rows.results ?? []) {
		if (
			(accountActivityMetrics as ReadonlyArray<string>).includes(row.metric)
		) {
			counts[row.metric as AccountActivityMetric] = Number(row.event_count)
		}
	}
	return toAccountActivity({ month: input.month, counts })
})

/**
 * Activity, included compute, and the credits alarm on `/account/usage`,
 * told once above plan limits and the Credits section.
 */
export const loadAccountUsageStory = Effect.fn(
	'account-usage-story.loadAccountUsageStory',
)(function* (input: {
	db: D1Database
	stableUserId: string
	plan: PlanName
	creditWallet: CreditWalletState
	canBuyCredits: boolean
	/** Stripe purchasable Pro; see {@link resolveCreditsAlarm}. */
	hasPaidProSubscription?: boolean
	computeOverage: AccountUsageComputeOverage | null
	now: Date
	/** Already-read wallet state; read here when omitted and a wallet exists. */
	wallet?: {
		balanceMicroUsd: number
		autoRefill: CreditsAlarmAutoRefill
	}
}): Effect.fn.Return<AccountUsageStoryData, unknown> {
	const month = utcMonthKey(input.now)
	const [activity, wallet] = yield* Effect.all(
		[
			readAccountActivity({
				db: input.db,
				stableUserId: input.stableUserId,
				month,
			}),
			input.wallet || input.creditWallet === 'none'
				? Effect.succeed(input.wallet ?? null)
				: readWalletForAlarm({
						db: input.db,
						stableUserId: input.stableUserId,
						month,
					}),
		],
		{ concurrency: 'unbounded' },
	)
	const includedCompute = input.computeOverage
		? presentIncludedCompute({
				meters: input.computeOverage.meters,
				plan: input.plan,
				creditWallet: input.creditWallet,
			})
		: []
	return {
		activity,
		includedCompute,
		includedComputeSummary: includedComputeSummary({
			plan: input.plan,
			creditWallet: input.creditWallet,
			meters: includedCompute,
		}),
		creditsAlarm: resolveCreditsAlarm({
			creditWallet: input.creditWallet,
			meters: includedCompute,
			balanceMicroUsd: wallet?.balanceMicroUsd ?? 0,
			canBuyCredits: input.canBuyCredits,
			hasPaidProSubscription: input.hasPaidProSubscription === true,
			autoRefill: wallet?.autoRefill ?? null,
		}),
	}
})

const readWalletForAlarm = Effect.fn('account-usage-story.readWalletForAlarm')(
	function* (input: { db: D1Database; stableUserId: string; month: string }) {
		const [wallet, refilledThisMonthCents] = yield* Effect.all(
			[
				legacy('account-usage-story.readCreditWallet', () =>
					readCreditWallet(input.db, input.stableUserId),
				),
				legacy('account-usage-story.sumCreditAutoRefillCents', () =>
					sumCreditAutoRefillCents({
						db: input.db,
						userId: input.stableUserId,
						month: input.month,
					}),
				),
			],
			{ concurrency: 'unbounded' },
		)
		return {
			balanceMicroUsd: wallet.balanceMicroUsd,
			autoRefill: { ...wallet.autoRefill, refilledThisMonthCents },
		}
	},
)
