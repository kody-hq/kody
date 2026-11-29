import * as Effect from 'effect/Effect'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import { unixSecondsToIso } from '#universal/referral-program.ts'
import { selectKodyPlanRetainingSubscriptions } from './billing-config.ts'
import {
	listSubscriptions,
	readStripeSubscriptionPeriodEndUnix,
} from './stripe-client.ts'

export const latestReferrerPaidPeriodEnd = Effect.fn(
	'referrer-paid-period.latestReferrerPaidPeriodEnd',
)(function* (input: {
	env: Env
	referrerOrgId: string
}): Effect.fn.Return<string | null, unknown> {
	const row = yield* d1(
		'referrer-paid-period.latestReferrerPaidPeriodEnd.first',
		() =>
			input.env.APP_DB.prepare(
				`SELECT stripe_customer_id FROM orgs WHERE id = ? AND deleted_at IS NULL`,
			)
				.bind(input.referrerOrgId)
				.first<{ stripe_customer_id: string | null }>(),
	)
	const customerId = row?.stripe_customer_id?.trim()
	if (!customerId) return null
	const subscriptions = selectKodyPlanRetainingSubscriptions(
		input.env,
		yield* listSubscriptions(input.env, customerId),
	)
	let latest: string | null = null
	for (const subscription of subscriptions) {
		const iso = unixSecondsToIso(
			readStripeSubscriptionPeriodEndUnix(subscription),
		)
		if (!iso) continue
		if (!latest || Date.parse(iso) > Date.parse(latest)) latest = iso
	}
	return latest
})
