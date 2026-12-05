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

/** Read the org's checkout pointer, candidate promo sessions, and gift expiry. */
export async function readOrgCheckoutState(db: D1Database, orgId: string) {
	const { results } = await db
		.prepare(
			`SELECT o.stripe_customer_id, o.stripe_checkout_session_id AS current_id,
			       o.plan, o.second_agent_standard_gift_expires_at,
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
			plan: string
			second_agent_standard_gift_expires_at: string | null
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
	const giftTrialExpiresAt =
		results[0]?.plan === 'free'
			? results[0].second_agent_standard_gift_expires_at
			: null
	return { customerId, currentId, sessionIds, giftTrialExpiresAt }
}

/** Confirm or expire a Stripe session; release its reservation on expiration. */
export async function expireOrgCheckoutSession(input: {
	env: StripeEnv & { APP_DB: D1Database }
	sessionId: string
	terminalSubscriptionIds?: ReadonlySet<string>
}): Promise<'expired' | 'complete' | 'retired'> {
	const { env, sessionId } = input
	async function readStatus() {
		const session = await getCheckoutSession(env, sessionId)
		if (session.id !== sessionId) {
			throw new Error('Stripe returned the wrong checkout session.')
		}
		if (session.payment_status === 'paid' || session.status === 'complete') {
			return session.subscription &&
				input.terminalSubscriptionIds?.has(session.subscription)
				? 'retired'
				: 'complete'
		}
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
			if (status !== 'complete' && status !== 'expired' && status !== 'retired')
				throw error
		}
	}
	if (status === 'complete' || status === 'retired') return status
	if (status !== 'expired') {
		throw new Error('Stripe did not confirm checkout expiration.')
	}
	await releasePromoReservationForCheckoutSession({
		db: env.APP_DB,
		checkoutSessionId: sessionId,
	})
	return status
}

/** Publish a new checkout pointer if the org's previous pointer still matches. */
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
	// Batch the pointer update with the conditional promo claim attachment.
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
