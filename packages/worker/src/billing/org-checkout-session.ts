import {
	prepareAttachPromoReservationSession,
	promoReservationMaxAgeMs,
	releasePromoReservationForCheckoutSession,
} from './checkout-promo.ts'
import {
	expireCheckoutSession,
	getCheckoutSession,
	StripeApiError,
	type StripeEnv,
} from './stripe-client.ts'

export async function readOrgCheckoutState(db: D1Database, orgId: string) {
	const { results } = await db
		.prepare(
			`SELECT o.stripe_customer_id, o.stripe_checkout_session_id AS current_id,
			       p.checkout_session_id AS promo_id
			 FROM orgs o
			 LEFT JOIN billing_promo_claims p ON p.org_id = o.id
			   AND (p.status = 'reserved' OR o.stripe_customer_id IS NULL)
			   AND p.checkout_session_id IS NOT NULL
			 WHERE o.id = ? AND o.deleted_at IS NULL`,
		)
		.bind(orgId)
		.all<{
			stripe_customer_id: string | null
			current_id: string | null
			promo_id: string | null
		}>()
	const customerId = results[0]?.stripe_customer_id?.trim() || undefined
	const currentId = results[0]?.current_id ?? null
	const sessionIds = new Set<string>()
	if (currentId) sessionIds.add(currentId)
	for (const { promo_id } of results) {
		if (promo_id) sessionIds.add(promo_id)
	}
	return { customerId, currentId, sessionIds }
}

export async function expireOrgCheckoutSession(input: {
	env: StripeEnv & { APP_DB: D1Database }
	sessionId: string
}): Promise<'expired' | 'complete'> {
	const { env, sessionId } = input
	async function readStatus() {
		const session = await getCheckoutSession(env, sessionId)
		if (session.id !== sessionId) {
			throw new Error('Stripe returned the wrong checkout session.')
		}
		if (session.payment_status === 'paid') return 'complete'
		return session.status
	}
	let status = await readStatus()
	if (status === 'open') {
		try {
			await expireCheckoutSession(env, sessionId)
			status = 'expired'
		} catch (error) {
			if (!(error instanceof StripeApiError) || error.status !== 400) {
				throw error
			}
			// Stripe can reject the expire if Checkout changed since our read.
			status = await readStatus()
			if (status !== 'complete' && status !== 'expired') throw error
		}
	}
	if (status === 'complete') return status
	if (status !== 'expired') {
		throw new Error('Stripe did not confirm checkout expiration.')
	}
	await releasePromoReservationForCheckoutSession({
		db: env.APP_DB,
		checkoutSessionId: sessionId,
	})
	return status
}

export async function compareAndSetOrgCheckoutSession(input: {
	db: D1Database
	orgId: string
	previousId: string | null
	sessionId: string
	promoClaim?: { userId: string; claimKey: string } | undefined
}): Promise<boolean> {
	const { db, orgId, previousId, sessionId, promoClaim } = input
	const update = db
		.prepare(
			`UPDATE orgs SET stripe_checkout_session_id = ?
			 WHERE id = ? AND stripe_checkout_session_id IS ? AND deleted_at IS NULL
			   AND (? OR NOT EXISTS (
			     SELECT 1 FROM billing_promo_claims WHERE org_id = ?
			       AND status = 'reserved' AND checkout_session_id IS NULL AND reserved_at >= ?
			   ))`,
		)
		.bind(
			sessionId,
			orgId,
			previousId,
			promoClaim ? 1 : 0,
			orgId,
			new Date(Date.now() - promoReservationMaxAgeMs).toISOString(),
		)
	if (!promoClaim) return (await update.run()).meta.changes === 1
	// Publish the session pointer and its claim together so another start
	// cannot see one without the other.
	const [result] = await db.batch([
		update,
		prepareAttachPromoReservationSession({
			db,
			...promoClaim,
			checkoutSessionId: sessionId,
			currentOrgId: orgId,
		}),
	])
	return result?.meta.changes === 1
}
