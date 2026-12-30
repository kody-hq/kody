import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { microUsdPerCent } from '#universal/credits.ts'
import {
	defaultUsageRefill,
	minimumCardChargeCents,
	usageRefillError,
	type UsagePaymentControls,
	type UsageRefill,
} from '#universal/usage-refill.ts'
import {
	resolveUserPlanFromRow,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'
import { isBillingConfigured } from './billing-config.ts'
import { applyCreditPayment } from './credit-wallet.ts'
import { buildOrgBillingMetadata } from './org-stripe-metadata.ts'
import {
	createOffSessionPaymentIntent,
	listPaymentIntentsForCustomer,
	StripeApiError,
	type StripePaymentIntent,
} from './stripe-client.ts'

export function isUsageOrg(row: UserEntitlementRow, now: Date) {
	return (
		row.stripe_plan === null && resolveUserPlanFromRow(row, now).plan === 'free'
	)
}

// Repeat the eligibility check in the write, so a concurrent plan or overlay
// change cannot authorize a new charge. The two bindings are the same instant.
export const usagePlanSql = `o.plan = 'free' AND o.stripe_plan IS NULL
	AND (o.second_agent_standard_gift_expires_at IS NULL OR julianday(o.second_agent_standard_gift_expires_at) <= julianday(?))
	AND (o.referral_standard_credit_expires_at IS NULL OR julianday(o.referral_standard_credit_expires_at) <= julianday(?))`

const spentCentsSql = `COALESCE((SELECT SUM(amount_micro_usd) FROM credit_ledger_entries
	WHERE user_id = o.id AND kind = 'auto_refill' AND month = ?),0) / ${microUsdPerCent}`

export async function readUsageControls(
	env: Env,
	orgId: string,
	now: Date,
): Promise<UsagePaymentControls> {
	const row = await env.APP_DB.prepare(
		`SELECT w.usage_refill_version AS version, w.usage_checkout_version AS checkoutVersion,
		w.usage_refill_threshold_cents AS thresholdCents, w.usage_refill_target_cents AS targetCents,
		w.usage_refill_cap_cents AS monthlyCapCents, w.usage_refill_failed_at IS NOT NULL AS failed,
		o.stripe_customer_id IS NOT NULL AND w.auto_refill_payment_method_id IS NOT NULL AS hasCard,
		w.usage_refill_customer_id = o.stripe_customer_id AS enabled,
		${spentCentsSql} AS refilledCents,
		(SELECT amount_cents FROM usage_credit_payments WHERE org_id = o.id AND kind = 'top_up' AND status = 'pending') AS checkoutCents,
		EXISTS(SELECT 1 FROM usage_credit_payments WHERE org_id = o.id AND kind = 'auto_refill' AND status = 'pending') AS pending
		FROM orgs o LEFT JOIN credit_wallets w ON w.user_id = o.id
		WHERE o.id = ? AND o.deleted_at IS NULL AND o.deleting_at IS NULL`,
	)
		.bind(utcMonthKey(now), orgId)
		.first<{
			version: string | null
			checkoutVersion: number | null
			thresholdCents: number | null
			targetCents: number | null
			monthlyCapCents: number | null
			hasCard: number
			enabled: number | null
			failed: number
			pending: number
			checkoutCents: number | null
			refilledCents: number
		}>()
	return {
		version: row?.version ?? '',
		checkoutVersion: row?.checkoutVersion ?? 0,
		thresholdCents: row?.thresholdCents ?? defaultUsageRefill.thresholdCents,
		targetCents: row?.targetCents ?? defaultUsageRefill.targetCents,
		monthlyCapCents: row?.monthlyCapCents ?? defaultUsageRefill.monthlyCapCents,
		hasCard: !!row?.hasCard,
		enabled: !!row?.enabled,
		failed: !!row?.failed,
		pending: !!row?.pending,
		checkoutCents: row?.checkoutCents ?? null,
		refilledCents: row?.refilledCents ?? 0,
		configured: isBillingConfigured(env),
	}
}

export async function saveUsageRefill(input: {
	env: Env
	orgId: string
	version: string
	settings: UsageRefill | null
	now: Date
}) {
	const { env, orgId, version, settings } = input
	const now = input.now.toISOString()
	const next = crypto.randomUUID()
	if (settings) {
		const error = usageRefillError(settings)
		if (error) throw new Error(error.message)
		if (!isBillingConfigured(env)) throw new Error('Billing is unavailable.')
	}
	const result = await env.APP_DB.prepare(
		`UPDATE credit_wallets AS w SET usage_refill_version = ?,
		usage_refill_customer_id = CASE WHEN ? THEN o.stripe_customer_id END,
		usage_refill_threshold_cents = COALESCE(?,usage_refill_threshold_cents),
		usage_refill_target_cents = COALESCE(?,usage_refill_target_cents),
		usage_refill_cap_cents = COALESCE(?,usage_refill_cap_cents),
		usage_refill_failed_at = NULL, updated_at = ?
		FROM orgs o WHERE o.id = ? AND w.user_id = o.id AND w.usage_refill_version = ?
		AND o.deleted_at IS NULL AND o.deleting_at IS NULL AND ${usagePlanSql}
		AND (? = 0 OR (w.auto_refill_payment_method_id IS NOT NULL AND o.stripe_customer_id IS NOT NULL
		AND NOT EXISTS(SELECT 1 FROM usage_credit_payments WHERE org_id=o.id AND kind='auto_refill' AND status='pending')))`,
	)
		.bind(
			next,
			Number(!!settings),
			settings?.thresholdCents ?? null,
			settings?.targetCents ?? null,
			settings?.monthlyCapCents ?? null,
			now,
			orgId,
			version,
			now,
			now,
			Number(!!settings),
		)
		.run()
	if (result.meta.changes !== 1)
		throw new Error(
			'Refresh credits and check the saved card before trying again.',
		)
	return next
}

export type UsagePayment = {
	id: string
	org_id: string
	kind: 'top_up' | 'auto_refill'
	amount_cents: number
	customer_id: string | null
	payment_method_id: string | null
	month: string
	created_at: string
	return_url: string | null
	stripe_reference: string | null
	status: 'pending' | 'paid' | 'failed'
}

export const usagePaymentMetadataKey = 'kody_usage_payment'

// Only a definitive provider failure can free a slot. Propagate changes()
// to avoid disabling a later opt-in on a repeated failure delivery.
export async function failUsagePayment(
	db: D1Database,
	payment: UsagePayment,
	now: Date,
) {
	const stamp = now.toISOString()
	await db.batch([
		db
			.prepare(
				"UPDATE usage_credit_payments SET status='failed' WHERE id=? AND status='pending'",
			)
			.bind(payment.id),
		db
			.prepare(
				payment.kind === 'auto_refill'
					? `UPDATE credit_wallets SET usage_refill_customer_id=NULL, usage_refill_failed_at=?,
			usage_refill_version=lower(hex(randomblob(16))), updated_at=? WHERE user_id=? AND changes()=1`
					: `UPDATE credit_wallets SET usage_checkout_version=usage_checkout_version+1, updated_at=? WHERE user_id=? AND changes()=1`,
			)
			.bind(
				...(payment.kind === 'auto_refill' ? [stamp] : []),
				stamp,
				payment.org_id,
			),
	])
}

async function settleRefill(
	db: D1Database,
	payment: UsagePayment,
	intent: StripePaymentIntent,
	now: Date,
) {
	if (
		!intent.customer ||
		intent.customer !== payment.customer_id ||
		intent.amount !== payment.amount_cents ||
		intent.currency !== 'usd' ||
		intent.metadata?.[usagePaymentMetadataKey] !== payment.id ||
		intent.metadata.kody_org_id !== payment.org_id
	)
		return 'pending'
	if (intent.status === 'succeeded') {
		await applyCreditPayment({
			db,
			userId: payment.org_id,
			kind: 'auto_refill',
			stripeReference: intent.id,
			amountCents: intent.amount,
			now,
			usagePayment: {
				id: payment.id,
				customerId: intent.customer,
				month: payment.month,
			},
		})
		return 'charged'
	}
	if (
		['canceled', 'requires_payment_method', 'requires_action'].includes(
			intent.status,
		)
	) {
		await failUsagePayment(db, payment, now)
		return 'failed'
	}
	return 'pending'
}

export async function reconcileUsageIntent(
	db: D1Database,
	intent: StripePaymentIntent,
	now: Date,
) {
	const id = intent.metadata?.[usagePaymentMetadataKey]
	if (!id) return
	const payment = await db
		.prepare(
			"SELECT * FROM usage_credit_payments WHERE id=? AND kind='auto_refill' AND status='pending'",
		)
		.bind(id)
		.first<UsagePayment>()
	if (payment) await settleRefill(db, payment, intent, now)
}

/**
 * Compute and claim in a single write. The unique pending slot covers the
 * interval until the same transaction records both ledger and wallet credit.
 * An open manual checkout also occupies this slot to avoid a second charge.
 * Permanent: a negative legacy balance is never collected by an automatic payment.
 * Round the gap up to a cent, then clip to this UTC month's remaining cap.
 * Only the INSERT winner may POST. Ambiguous responses stay reserved even if
 * consent is revoked or Stripe's idempotency key expires.
 */
export async function runUsageAutoRefill(input: {
	env: Env
	userId: string
	now: Date
}) {
	const { env, userId, now } = input
	if (!isBillingConfigured(env)) return 'skipped'
	const db = env.APP_DB
	const stamp = now.toISOString()
	const month = utcMonthKey(now)
	const payment = await db
		.prepare(
			`INSERT OR IGNORE INTO usage_credit_payments
		(id,org_id,kind,amount_cents,month,customer_id,payment_method_id,created_at)
		SELECT ?,user_id,'auto_refill',amount,?,customer_id,method,? FROM (
			SELECT w.user_id, o.stripe_customer_id AS customer_id,w.auto_refill_payment_method_id AS method,
			MIN((w.usage_refill_target_cents * ${microUsdPerCent} - w.balance_micro_usd + ${microUsdPerCent - 1}) / ${microUsdPerCent},
				w.usage_refill_cap_cents - ${spentCentsSql}) AS amount
			FROM credit_wallets w JOIN orgs o ON o.id=w.user_id
			WHERE w.user_id=? AND o.deleted_at IS NULL AND o.deleting_at IS NULL AND ${usagePlanSql}
			AND w.usage_refill_customer_id=o.stripe_customer_id AND w.auto_refill_payment_method_id IS NOT NULL
			AND w.balance_micro_usd >= 0
			AND w.balance_micro_usd < w.usage_refill_threshold_cents * ${microUsdPerCent}
		) WHERE amount >= ? RETURNING *`,
		)
		.bind(
			crypto.randomUUID(),
			month,
			stamp,
			month,
			userId,
			stamp,
			stamp,
			minimumCardChargeCents,
		)
		.first<UsagePayment>()
	if (!payment) {
		const pending = await db
			.prepare(
				"SELECT * FROM usage_credit_payments WHERE org_id=? AND kind='auto_refill' AND status='pending'",
			)
			.bind(userId)
			.first<UsagePayment>()
		if (!pending?.customer_id) return 'skipped'
		const intents = await listPaymentIntentsForCustomer(
			env,
			pending.customer_id,
		)
		const match = intents.find(
			(intent) => intent.metadata?.[usagePaymentMetadataKey] === pending.id,
		)
		return match ? settleRefill(db, pending, match, now) : 'pending'
	}
	if (!payment.customer_id || !payment.payment_method_id) return 'pending'
	let intent: StripePaymentIntent
	try {
		intent = await createOffSessionPaymentIntent(env, {
			usagePaymentId: payment.id,
			customerId: payment.customer_id,
			paymentMethodId: payment.payment_method_id,
			amountCents: payment.amount_cents,
			description: 'Kody credits auto-refill',
			idempotencyKey: 'kody-usage-refill:' + payment.id,
			metadata: {
				...buildOrgBillingMetadata(userId),
				[usagePaymentMetadataKey]: payment.id,
			},
		})
	} catch (error) {
		console.warn('usage_refill_unconfirmed', {
			status: error instanceof StripeApiError ? error.status : 'transport',
		})
		if (error instanceof StripeApiError && error.status === 402) {
			await failUsagePayment(db, payment, now)
			return 'failed'
		}
		return 'pending'
	}
	return settleRefill(db, payment, intent, now)
}
