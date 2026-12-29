import { paidPurchases } from '#worker/billing/paid-purchases.ts'

export function setPaidPurchasesClosed(closed: boolean): void {
	paidPurchases.current.closed = closed
}
