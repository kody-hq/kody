import { beforeEach } from 'vitest'
import { setPaidPurchasesClosed } from './paid-purchases.ts'

// Production closes every purchase flow (Kody is free). The suites for the
// retained Stripe flows still exercise them, so tests start with purchases
// open; a test of the closed state calls setPaidPurchasesClosed(true).
beforeEach(() => {
	setPaidPurchasesClosed(false)
})
