import { isolateState } from '@kody-internal/shared/isolate-state.ts'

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
