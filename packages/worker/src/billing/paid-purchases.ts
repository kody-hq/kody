import { isolateState } from '@kody-internal/shared/isolate-state.ts'

/**
 * Kody is free: nothing new is sold. Checkout, plan changes and transfers, credit
 * top-ups, auto-refill charges and added seats are closed. Stripe webhooks,
 * the billing portal, cancellation and refunds stay open so existing
 * subscriptions can be migrated.
 *
 * Always closed in production. The shared test setup reopens it so the
 * suites for the retained Stripe flows keep running.
 */
export const paidPurchases = isolateState(() => ({ closed: true }))

export function arePaidPurchasesClosed(): boolean {
	return paidPurchases.current.closed
}

export const paidPurchasesClosedMessage =
	'Kody is free now, so there is nothing to buy. An existing subscription can still be managed or canceled on the billing page.'
