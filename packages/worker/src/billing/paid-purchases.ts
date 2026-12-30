import { isolateState } from '@kody-internal/shared/isolate-state.ts'

/**
 * Permanent: production permits prepaid usage payments with a durable reservation.
 * New subscriptions, seats, plan changes and legacy unreserved charges stay
 * closed. Tests can open those paths to exercise existing integrations.
 */
export const paidPurchases = isolateState(() => ({ closed: true }))

export function arePaidPurchasesClosed(): boolean {
	return paidPurchases.current.closed
}

export function canStartCreditPayment(usagePaymentId: string | undefined) {
	return Boolean(usagePaymentId) || !arePaidPurchasesClosed()
}

export const paidPurchasesClosedMessage =
	'New subscriptions are closed. Manage existing subscriptions on the billing page or buy prepaid credits for usage on the Credits page.'
