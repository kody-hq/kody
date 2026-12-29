import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import {
	getMatchingPriceIdsForPlan,
	type BillingEnv,
	type BillingInterval,
} from './billing-config.ts'

/**
 * Plan checkout, changes, transfers, credit top-ups, auto-refill charges and
 * added seats are closed. Existing subscribers keep their plans and can
 * manage them in Billing. Webhooks, cancellation and refunds stay open.
 *
 * Always closed in production. The shared test setup reopens it so the
 * suites for the retained Stripe flows keep running.
 */
export const paidPurchases = isolateState(() => ({ closed: true }))

export function arePaidPurchasesClosed(): boolean {
	return paidPurchases.current.closed
}

export const paidPurchasesClosedMessage =
	'New plan and credit purchases are unavailable. You can manage or cancel an existing subscription in Billing.'

// Prices may be present to service existing storage subscriptions. Only an
// explicit opt-in opens new sales, independently of plans and prepaid usage.
export function fileStorageSalePrice(
	env: BillingEnv,
	interval: BillingInterval,
) {
	if (
		env.FILE_STORAGE_PURCHASES_ENABLED !== 'true' ||
		!env.STRIPE_WEBHOOK_SECRET?.trim() ||
		!env.STRIPE_SECRET_KEY?.trim()
	)
		return null
	const month = env.STRIPE_FILE_STORAGE_PRICE_ID?.trim()
	const year = env.STRIPE_FILE_STORAGE_YEARLY_PRICE_ID?.trim()
	const id = interval === 'month' ? month : year
	if (
		!id ||
		month === year ||
		[
			...getMatchingPriceIdsForPlan(env, 'pro'),
			...getMatchingPriceIdsForPlan(env, 'standard'),
		].includes(id)
	)
		return null
	return id
}
