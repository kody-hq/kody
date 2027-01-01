import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import {
	failUsagePayment,
	usagePlanSql,
	usagePaymentMetadataKey,
	type UsagePayment,
} from './usage-payments.ts'
import {
	createBillingLinkReference,
	isBillingConfigured,
} from './billing-config.ts'
import { applyCreditPayment, type CreditTopUpResult } from './credit-wallet.ts'
import {
	createCreditTopUpCheckoutSession,
	getCreditTopUpCheckoutSession,
	expireCheckoutSession,
} from './stripe-client.ts'
import {
	buildOrgBillingMetadata,
	resolveOrgIdFromStripeMetadata,
} from './org-stripe-metadata.ts'

/** Checkout Session metadata marking a prepaid credit top-up. */
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export const creditTopUpMetadataKey = 'kody_credit_top_up'

export class CreditTopUpError extends Error {
	readonly code:
		| 'billing_not_configured'
		| 'not_credit_top_up'
		| 'not_paid'
		| 'client_reference_mismatch'
		| 'user_not_found'

	constructor(code: CreditTopUpError['code'], message: string) {
		super(message)
		this.name = 'CreditTopUpError'
		this.code = code
	}
}

/**
 * Stripe success URL for a top-up started from `creditsUrl`. Stripe
 * substitutes the literal `{CHECKOUT_SESSION_ID}` placeholder, so it is
 * appended as raw text after the query; any fragment is dropped (the
 * confirm redirect adds it back).
 */
export function creditTopUpSuccessUrl(creditsUrl: string): string {
	const url = new URL(creditsUrl)
	url.hash = ''
	url.searchParams.set('topup', 'success')
	return `${url.toString()}&session_id={CHECKOUT_SESSION_ID}`
}

export async function startUsageCheckout(input: {
	env: Env
	orgId: string
	amountCents: number
	checkoutVersion: number
	creditsUrl: string
	now: Date
	cancel?: boolean
}) {
	const { env, orgId, amountCents, checkoutVersion, now } = input
	const db = env.APP_DB
	const stamp = now.toISOString()
	const id = crypto.randomUUID()
	if (!input.cancel) {
		await db.batch([
			db
				.prepare(`INSERT OR IGNORE INTO credit_wallets (user_id,created_at,updated_at)
				SELECT o.id,?,? FROM orgs o WHERE o.id=? AND o.deleted_at IS NULL AND o.deleting_at IS NULL AND ${usagePlanSql}`)
				.bind(stamp, stamp, orgId, stamp, stamp),
			db
				.prepare(`INSERT OR IGNORE INTO usage_credit_payments
				(id,org_id,kind,amount_cents,month,customer_id,return_url,checkout_version,created_at)
				SELECT ?,o.id,'top_up',?,?,o.stripe_customer_id,?,w.usage_checkout_version,?
				FROM orgs o JOIN credit_wallets w ON w.user_id=o.id
				WHERE o.id=? AND w.usage_checkout_version=? AND o.deleted_at IS NULL AND o.deleting_at IS NULL AND ${usagePlanSql}`)
				.bind(
					id,
					amountCents,
					utcMonthKey(now),
					input.creditsUrl,
					stamp,
					orgId,
					checkoutVersion,
					stamp,
					stamp,
				),
		])
	}
	// Tabs and retransmissions share the version from the page. The paid or
	// expired attempt consumes it permanently, even if its response was lost.
	const payment = await db
		.prepare(`SELECT p.* FROM usage_credit_payments p JOIN orgs o ON o.id=p.org_id
		WHERE p.org_id=? AND p.checkout_version=? AND p.kind='top_up' AND p.status='pending'
		AND p.customer_id IS o.stripe_customer_id AND o.deleted_at IS NULL AND o.deleting_at IS NULL AND ${usagePlanSql}`)
		.bind(orgId, checkoutVersion, stamp, stamp)
		.first<UsagePayment>()
	if (!payment?.return_url || payment.amount_cents !== amountCents)
		throw new Error('Checkout changed. Refresh credits before continuing.')
	const reference = payment.stripe_reference
	if (reference) {
		const session = await getCreditTopUpCheckoutSession(env, reference)
		if (session.payment_status === 'paid') {
			await applyCreditTopUpFromCheckoutSession({
				env,
				sessionId: reference,
				expectedOrgId: orgId,
				now,
			})
			return { url: null }
		}
		if (
			session.status === 'expired' ||
			(session.status === 'open' && input.cancel)
		) {
			if (session.status === 'open') await expireCheckoutSession(env, reference)
			await failUsagePayment(db, payment, now)
			return { url: null }
		}
		if (session.status === 'open' && session.url) return { url: session.url }
		throw new Error('Checkout is processing. Check your balance shortly.')
	}
	// A second request while the creator is publishing should wait. Once
	// that request could have timed out, recover using the original key.
	if (
		id !== payment.id &&
		now.getTime() - Date.parse(payment.created_at) < 30_000
	) {
		throw new Error('Checkout is starting. Refresh credits in a moment.')
	}
	// Stripe keeps idempotency keys for at least 24 hours. Never repeat an
	// ambiguous create beyond that window. The webhook can still finish it.
	if (
		input.cancel ||
		now.getTime() - Date.parse(payment.created_at) >= 23 * 60 * 60 * 1000
	)
		throw new Error(
			'Unable to confirm this checkout. Check your balance or contact support.',
		)
	const session = await createCreditTopUpCheckoutSession(env, {
		usagePaymentId: payment.id,
		customerId: payment.customer_id,
		amountCents: payment.amount_cents,
		clientReferenceId: await createBillingLinkReference(env, orgId),
		successUrl: creditTopUpSuccessUrl(payment.return_url),
		cancelUrl: payment.return_url.replace('/usage#credits', '/credits'),
		metadata: {
			[creditTopUpMetadataKey]: '1',
			[usagePaymentMetadataKey]: payment.id,
			...buildOrgBillingMetadata(orgId),
		},
	})
	const published = await db
		.prepare(`UPDATE usage_credit_payments SET stripe_reference=?
		WHERE id=? AND status='pending' AND (stripe_reference IS NULL OR stripe_reference=?)`)
		.bind(session.id, payment.id, session.id)
		.run()
	if (published.meta.changes !== 1) return { url: null }
	return { url: session.url }
}

export async function expireUsageCheckout(
	env: Env,
	id: string,
	sessionId: string,
	now: Date,
) {
	const payment =
		await env.APP_DB.prepare(`SELECT * FROM usage_credit_payments WHERE id=? AND kind='top_up'
		AND status='pending' AND (stripe_reference IS NULL OR stripe_reference=?)`)
			.bind(id, sessionId)
			.first<UsagePayment>()
	if (payment) await failUsagePayment(env.APP_DB, payment, now)
}

export async function startCreditTopUpCheckout(input: {
	env: Env
	/** `orgs.id` whose wallet the top-up credits. */
	orgId: string
	stripeCustomerId: string
	amountCents: number
	creditsUrl: string
}): Promise<{ url: string }> {
	const clientReferenceId = await createBillingLinkReference(
		input.env,
		input.orgId,
	)
	const session = await createCreditTopUpCheckoutSession(input.env, {
		customerId: input.stripeCustomerId,
		amountCents: input.amountCents,
		clientReferenceId,
		successUrl: creditTopUpSuccessUrl(input.creditsUrl),
		cancelUrl: input.creditsUrl,
		metadata: {
			[creditTopUpMetadataKey]: '1',
			...buildOrgBillingMetadata(input.orgId),
		},
	})
	return { url: session.url }
}

/**
 * Wallet org for a top-up stamped with `stampedId`: the org id itself when
 * that org exists (a converted team keeps its owner's `stable_user_id`), or —
 * for sessions started before checkout stamped `orgs.id` — a person's
 * `users.stable_user_id`, mapped to their `users.personal_org_id`. Orgs
 * mid-delete (`deleting_at`) resolve to null the same way credit debit skips
 * them — a Stripe return during delete must not refill a wallet about to
 * vanish.
 */
async function resolveCreditTopUpOrgId(
	db: D1Database,
	stampedId: string,
): Promise<string | null> {
	const org = await db
		.prepare(
			`SELECT id FROM orgs
			 WHERE id = CASE
				WHEN EXISTS (SELECT 1 FROM orgs WHERE id = ?1) THEN ?1
				ELSE (SELECT NULLIF(TRIM(personal_org_id), '') FROM users
				 WHERE stable_user_id = ?1${andLiveDeletedAtSql()})
			 END AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
		)
		.bind(stampedId)
		.first<{ id: string }>()
	return org?.id ?? null
}

/**
 * Credit a completed top-up Checkout Session. Shared by the success
 * redirect (which passes the expected org ID) and the
 * `checkout.session.completed` webhook. Verify the signed billing reference
 * for the stamped ID and match Stripe's paid USD total to the reservation
 * when the session carries a usage payment ID.
 */
export async function applyCreditTopUpFromCheckoutSession(input: {
	env: Env
	sessionId: string
	/** Org the signed-in caller is completing for; the session must credit it. */
	expectedOrgId?: string
	now: Date
}): Promise<CreditTopUpResult & { orgId: string; usage?: boolean }> {
	if (!isBillingConfigured(input.env)) {
		throw new CreditTopUpError(
			'billing_not_configured',
			'Stripe billing is not configured on this deployment.',
		)
	}
	const session = await getCreditTopUpCheckoutSession(
		input.env,
		input.sessionId,
	)
	if (
		session.mode !== 'payment' ||
		session.metadata?.[creditTopUpMetadataKey] !== '1'
	) {
		throw new CreditTopUpError(
			'not_credit_top_up',
			'That checkout session is not a credit top-up.',
		)
	}
	const amountCents = session.amount_total ?? 0
	if (
		session.payment_status !== 'paid' ||
		session.currency !== 'usd' ||
		amountCents <= 0
	) {
		throw new CreditTopUpError('not_paid', 'That top-up has not been paid.')
	}
	// `client_reference_id` is the signed reference for the id checkout start
	// stamped into metadata (the org id, or a legacy personal stable_user_id).
	// Permanent: legacy equal-id orgs stay keyed at their stable user id indefinitely (ADR 0063).
	const stampedId =
		resolveOrgIdFromStripeMetadata(session.metadata ?? undefined) ??
		input.expectedOrgId ??
		''
	if (!stampedId) {
		throw new CreditTopUpError(
			'user_not_found',
			'No Kody account matched this top-up.',
		)
	}
	const expectedReference = await createBillingLinkReference(
		input.env,
		stampedId,
	)
	if (session.client_reference_id !== expectedReference) {
		throw new CreditTopUpError(
			'client_reference_mismatch',
			'This top-up does not belong to your account.',
		)
	}
	const orgId = await resolveCreditTopUpOrgId(input.env.APP_DB, stampedId)
	if (!orgId) {
		throw new CreditTopUpError(
			'user_not_found',
			'No Kody account matched this top-up.',
		)
	}
	if (input.expectedOrgId !== undefined && orgId !== input.expectedOrgId) {
		throw new CreditTopUpError(
			'client_reference_mismatch',
			'This top-up does not belong to your account.',
		)
	}
	const id = session.metadata?.[usagePaymentMetadataKey]
	let usagePayment
	if (id) {
		const reservation = await input.env.APP_DB.prepare(
			`SELECT * FROM usage_credit_payments WHERE id=? AND org_id=? AND kind='top_up'`,
		)
			.bind(id, orgId)
			.first<UsagePayment>()
		if (
			!reservation ||
			!session.customer ||
			reservation.status === 'failed' ||
			reservation.amount_cents !== amountCents ||
			(reservation.customer_id &&
				reservation.customer_id !== session.customer) ||
			(reservation.stripe_reference &&
				reservation.stripe_reference !== session.id)
		) {
			throw new CreditTopUpError(
				'client_reference_mismatch',
				'Checkout does not match this purchase.',
			)
		}
		usagePayment = {
			id,
			customerId: session.customer,
			month: reservation.month,
		}
	}
	const result = await applyCreditPayment({
		usagePayment,
		db: input.env.APP_DB,
		env: input.env,
		userId: orgId,
		kind: 'top_up',
		amountCents,
		stripeReference: session.id,
		paymentMethodId: session.payment_intent?.payment_method ?? null,
		now: input.now,
	})
	return { ...result, orgId, ...(id ? { usage: true } : {}) }
}
