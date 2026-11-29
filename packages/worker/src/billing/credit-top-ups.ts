import * as Effect from 'effect/Effect'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import {
	createBillingLinkReference,
	isBillingConfigured,
} from './billing-config.ts'
import { applyCreditPayment, type CreditTopUpResult } from './credit-wallet.ts'
import {
	createCreditTopUpCheckoutSession,
	getCreditTopUpCheckoutSession,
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

export const startCreditTopUpCheckout = Effect.fn(
	'credit-top-ups.startCreditTopUpCheckout',
)(function* (input: {
	env: Env
	/** `orgs.id` whose wallet the top-up credits. */
	orgId: string
	stripeCustomerId: string
	amountCents: number
	creditsUrl: string
}): Effect.fn.Return<{ url: string }, unknown> {
	const clientReferenceId = yield* createBillingLinkReference(
		input.env,
		input.orgId,
	)
	const session = yield* createCreditTopUpCheckoutSession(input.env, {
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
})

/**
 * Wallet org for a top-up stamped with `stampedId`: the org id itself when
 * that org exists (a converted team keeps its owner's `stable_user_id`), or —
 * for sessions started before checkout stamped `orgs.id` — a person's
 * `users.stable_user_id`, mapped to their `users.personal_org_id`. Orgs
 * mid-delete (`deleting_at`) resolve to null the same way credit debit skips
 * them — a Stripe return during delete must not refill a wallet about to
 * vanish.
 */
const resolveCreditTopUpOrgId = Effect.fn(
	'credit-top-ups.resolveCreditTopUpOrgId',
)(function* (
	db: D1Database,
	stampedId: string,
): Effect.fn.Return<string | null, unknown> {
	const org = yield* d1('credit-top-ups.resolveCreditTopUpOrgId.first', () =>
		db
			.prepare(
				`SELECT id FROM orgs
			 WHERE id = CASE
				WHEN EXISTS (SELECT 1 FROM orgs WHERE id = ?1) THEN ?1
				ELSE (SELECT NULLIF(TRIM(personal_org_id), '') FROM users
				 WHERE stable_user_id = ?1${andLiveDeletedAtSql()})
			 END AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
			)
			.bind(stampedId)
			.first<{ id: string }>(),
	)
	return org?.id ?? null
})

/**
 * Credit a completed top-up Checkout Session. Shared by the success
 * redirect (which passes the signed-in user) and the
 * `checkout.session.completed` webhook. The amount is Stripe's
 * `amount_total`, never client input; `client_reference_id` must match the
 * owning user's signed billing reference.
 */
export const applyCreditTopUpFromCheckoutSession = Effect.fn(
	'credit-top-ups.applyCreditTopUpFromCheckoutSession',
)(function* (input: {
	env: Env
	sessionId: string
	/** Org the signed-in caller is completing for; the session must credit it. */
	expectedOrgId?: string
	now: Date
}): Effect.fn.Return<CreditTopUpResult & { orgId: string }, unknown> {
	if (!isBillingConfigured(input.env)) {
		return yield* Effect.fail(
			new CreditTopUpError(
				'billing_not_configured',
				'Stripe billing is not configured on this deployment.',
			),
		)
	}
	const session = yield* getCreditTopUpCheckoutSession(
		input.env,
		input.sessionId,
	)
	if (
		session.mode !== 'payment' ||
		session.metadata?.[creditTopUpMetadataKey] !== '1'
	) {
		return yield* Effect.fail(
			new CreditTopUpError(
				'not_credit_top_up',
				'That checkout session is not a credit top-up.',
			),
		)
	}
	const amountCents = session.amount_total ?? 0
	if (
		session.payment_status !== 'paid' ||
		session.currency !== 'usd' ||
		amountCents <= 0
	) {
		return yield* Effect.fail(
			new CreditTopUpError('not_paid', 'That top-up has not been paid.'),
		)
	}
	// `client_reference_id` is the signed reference for the id checkout start
	// stamped into metadata (the org id, or a legacy personal stable_user_id).
	// Remove when: no org still has the legacy equal-id shape (`orgs.id` equals the person's stable user id, #3053).
	const stampedId =
		resolveOrgIdFromStripeMetadata(session.metadata ?? undefined) ??
		input.expectedOrgId ??
		''
	if (!stampedId) {
		return yield* Effect.fail(
			new CreditTopUpError(
				'user_not_found',
				'No Kody account matched this top-up.',
			),
		)
	}
	const expectedReference = yield* createBillingLinkReference(
		input.env,
		stampedId,
	)
	if (session.client_reference_id !== expectedReference) {
		return yield* Effect.fail(
			new CreditTopUpError(
				'client_reference_mismatch',
				'This top-up does not belong to your account.',
			),
		)
	}
	const orgId = yield* resolveCreditTopUpOrgId(input.env.APP_DB, stampedId)
	if (!orgId) {
		return yield* Effect.fail(
			new CreditTopUpError(
				'user_not_found',
				'No Kody account matched this top-up.',
			),
		)
	}
	if (input.expectedOrgId !== undefined && orgId !== input.expectedOrgId) {
		return yield* Effect.fail(
			new CreditTopUpError(
				'client_reference_mismatch',
				'This top-up does not belong to your account.',
			),
		)
	}
	const result = yield* applyCreditPayment({
		db: input.env.APP_DB,
		userId: orgId,
		kind: 'top_up',
		amountCents,
		stripeReference: session.id,
		paymentMethodId: session.payment_intent?.payment_method ?? null,
		now: input.now,
	})
	return { ...result, orgId }
})
