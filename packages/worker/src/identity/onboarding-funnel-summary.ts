import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
/**
 * Admin readout for the onboarding funnel. Kept off the stamp module so
 * usage recording does not import Analytics Engine SQL (and the mailbox
 * graph that query client pulls in).
 */

import {
	emptyOnboardingFunnel,
	foldOnboardingFunnelRows,
	onboardingFunnelCountQuery,
	resolveOnboardingFunnelDataset,
	type OnboardingFunnelEnv,
} from './onboarding-funnel.ts'
import { queryAnalyticsEngineSql } from '#worker/usage/aggregate-rollups.ts'
import type { AdminInsightsOnboardingFunnel } from '#universal/loader-data.ts'

type FunnelCountRow = {
	stage?: string
	users?: number | string
}

export const loadOnboardingFunnelSummary = Effect.fn(
	'onboarding-funnel-summary.loadOnboardingFunnelSummary',
)(function* (
	env: OnboardingFunnelEnv,
): Effect.fn.Return<AdminInsightsOnboardingFunnel, unknown> {
	if (env.WRANGLER_IS_LOCAL_DEV === 'true' || !env.ONBOARDING_FUNNEL_EVENTS) {
		return emptyOnboardingFunnel()
	}
	const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim()
	const apiToken = env.CLOUDFLARE_API_TOKEN?.trim()
	if (!accountId || !apiToken) {
		console.warn('admin-insights-onboarding-funnel-unavailable', {
			reason: 'missing-analytics-engine-credentials',
		})
		return emptyOnboardingFunnel()
	}
	const dataset = resolveOnboardingFunnelDataset(env)
	const baseUrl =
		env.CLOUDFLARE_API_BASE_URL?.trim() || 'https://api.cloudflare.com'
	const result1 = yield* Effect.gen(function* () {
		const [days7Rows, days28Rows] = yield* Effect.all(
			[
				legacy(
					'onboarding-funnel-summary.loadOnboardingFunnelSummary.queryAnalyticsEngineSql',
					() =>
						queryAnalyticsEngineSql<FunnelCountRow>({
							accountId,
							apiToken,
							baseUrl,
							query: onboardingFunnelCountQuery({ dataset, days: 7 }),
						}),
				),
				legacy(
					'onboarding-funnel-summary.loadOnboardingFunnelSummary.queryAnalyticsEngineSql',
					() =>
						queryAnalyticsEngineSql<FunnelCountRow>({
							accountId,
							apiToken,
							baseUrl,
							query: onboardingFunnelCountQuery({ dataset, days: 28 }),
						}),
				),
			],
			{ concurrency: 'unbounded' },
		)
		return {
			value: {
				available: true,
				windows: {
					days7: foldOnboardingFunnelRows(7, days7Rows),
					days28: foldOnboardingFunnelRows(28, days28Rows),
				},
			},
		} as const
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.sync(() => {
						const error = Cause.squash(cause2)
						console.warn('admin-insights-onboarding-funnel-unavailable', {
							error,
						})
						return { value: emptyOnboardingFunnel() } as const
					}),
		),
	)
	return result1.value
})
