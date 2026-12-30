import { utcMonthKey } from '@kody-internal/shared/date-keys.ts'
import { microUsdPerCent } from '#universal/credits.ts'
import { prepareOrgBillingUpdate } from '#worker/orgs/org-billing-columns.ts'
import { cancelSubscription, listSubscriptions } from './stripe-client.ts'
import { subscriptionSwitchQuote } from './subscription-switch-quote.ts'

type Scope = {
	env: Env
	orgId: string
	actorUserId: string
}

type Receipt = {
	org_id: string
	requested_by_user_id: string
	customer_id: string
	subscription_id: string
	invoice_id: string
	quote_id: string
	quoted_at: string
	expires_at: string
	credit_cents: number
	source_digest: string
	cancellation_id: string | null
	confirmed_at: string | null
	completed_at: string | null
}

const ownerSql = `SELECT o.stripe_customer_id FROM orgs o
	JOIN org_memberships m ON m.org_id = o.id AND m.deleted_at IS NULL
	JOIN users u ON u.stable_user_id = m.user_id AND u.deleted_at IS NULL
	WHERE o.id = ? AND m.user_id = ? AND m.role = 'owner'
	AND o.deleted_at IS NULL AND o.deleting_at IS NULL AND o.suspended_at IS NULL
	AND o.stripe_customer_id IS NOT NULL`

// Also used in the claim, after all provider reads, to close the membership,
// transfer and entitlement races while the preview is open.
const eligibleSql = `${ownerSql}
	AND o.plan = 'free' AND o.stripe_plan IN ('standard', 'pro')
	AND COALESCE(o.second_agent_standard_gift_expires_at, '') <= ?
	AND COALESCE(o.referral_standard_credit_expires_at, '') <= ?
	AND NOT EXISTS (
		SELECT 1 FROM org_plan_transfers t WHERE
		(t.source_org_id = o.id OR t.target_org_id = o.id)
		AND t.status IN ('pending_checkout', 'applying', 'needs_retry')
	)`

function readReceipt(db: D1Database, orgId: string, quoteId?: string) {
	return db
		.prepare(`SELECT * FROM org_subscription_switches
			WHERE org_id = ? AND (? IS NULL OR quote_id = ?)
			ORDER BY completed_at DESC, confirmed_at DESC LIMIT 1`)
		.bind(orgId, quoteId ?? null, quoteId ?? null)
		.first<Receipt>()
}

const noCompletedSwitch = `NOT EXISTS (
	SELECT 1 FROM org_subscription_switches WHERE org_id = ? AND completed_at IS NOT NULL
)`

export async function subscriptionSwitchAvailability(scope: Scope) {
	const { env, orgId, actorUserId } = scope
	const now = new Date().toISOString()
	const row = await env.APP_DB.prepare(`SELECT
		EXISTS (${eligibleSql}) AS eligible,
		EXISTS (SELECT 1 FROM org_subscription_switches
			WHERE org_id = ? AND customer_id = (${ownerSql})
			AND confirmed_at IS NOT NULL AND ${noCompletedSwitch}) AS pending`)
		.bind(orgId, actorUserId, now, now, orgId, orgId, actorUserId, orgId)
		.first<{ eligible: number; pending: number }>()
	if (row?.pending) return 'pending'
	return row?.eligible ? 'eligible' : null
}

const unavailable = { state: 'unavailable' } as const
const pending = { state: 'pending' } as const
const marker = 'kody-wallet:'

function completed(row: Receipt) {
	return { state: 'completed', creditCents: row.credit_cents } as const
}

// The provider persists the private cancellation id on the DELETE itself.
// An unrelated portal cancellation or a missing resource is never proof.
export async function settleSubscriptionSwitch(
	env: Env,
	subscription: Record<string, unknown>,
) {
	const details = subscription.cancellation_details
	const comment =
		details && typeof details === 'object' && 'comment' in details
			? details.comment
			: null
	if (
		subscription.status !== 'canceled' ||
		typeof comment !== 'string' ||
		!comment.startsWith(marker) ||
		typeof subscription.id !== 'string' ||
		typeof subscription.customer !== 'string'
	)
		return null
	const db = env.APP_DB
	const row = await db
		.prepare(`SELECT * FROM org_subscription_switches
		WHERE cancellation_id = ? AND subscription_id = ? AND customer_id = ? AND confirmed_at IS NOT NULL`)
		.bind(comment.slice(marker.length), subscription.id, subscription.customer)
		.first<Receipt>()
	if (!row) return null
	if (row.completed_at) return completed(row)

	const now = new Date()
	const stamp = now.toISOString()
	// D1 executes the batch as one transaction. Every write checks the
	// same receipt, and only the last write closes it.
	const unsettled = `EXISTS (
		SELECT 1 FROM org_subscription_switches s JOIN orgs o ON o.id = s.org_id
		WHERE s.cancellation_id = ? AND o.stripe_customer_id = s.customer_id
		AND o.deleted_at IS NULL
	) AND ${noCompletedSwitch}`
	const guard = [row.cancellation_id, row.org_id]
	const batch = [
		prepareOrgBillingUpdate(
			db,
			row.org_id,
			`stripe_plan = NULL, stripe_price_id = NULL, stripe_credits_eligible = 0,
			stripe_plan_refreshed_at = ?, entitlement_ladder = 'public', updated_at = ?`,
			[stamp, stamp],
			` AND ${unsettled}`,
			guard,
		),
	]
	if (row.credit_cents > 0) {
		const amount = row.credit_cents * microUsdPerCent
		batch.push(
			db
				.prepare(`INSERT INTO credit_ledger_entries
				(id,user_id,kind,amount_micro_usd,month,stripe_reference,created_at)
				SELECT ?,?,'top_up',?,?,?,? WHERE ${unsettled}`)
				.bind(
					'subscription-switch:' + row.subscription_id,
					row.org_id,
					amount,
					utcMonthKey(now),
					row.subscription_id,
					stamp,
					...guard,
				),
			db
				.prepare(`INSERT INTO credit_wallets (user_id,balance_micro_usd,created_at,updated_at)
				SELECT ?,?,?,? WHERE ${unsettled}
				ON CONFLICT(user_id) DO UPDATE SET
				balance_micro_usd = balance_micro_usd + excluded.balance_micro_usd,
				updated_at = excluded.updated_at`)
				.bind(row.org_id, amount, stamp, stamp, ...guard),
		)
	}
	batch.push(
		db
			.prepare(`UPDATE org_subscription_switches SET completed_at = ?
			WHERE cancellation_id = ? AND ${unsettled}`)
			.bind(stamp, row.cancellation_id, ...guard),
	)
	const [result] = await db.batch(batch)
	if (result?.meta.changes) return completed(row)
	const winner = await readReceipt(db, row.org_id)
	if (winner?.completed_at) return completed(winner)
	// A deleted org cannot receive a credit. Acknowledge the webhook and
	// retain the receipt for its first refresh after restoration.
	const live = await db
		.prepare('SELECT 1 FROM orgs WHERE id = ? AND deleted_at IS NULL')
		.bind(row.org_id)
		.first()
	if (!live) return unavailable
	throw new Error('Subscription credit could not be reconciled.')
}

export async function switchSubscription(
	scope: Scope,
	confirmQuoteId?: string,
) {
	const { env, orgId, actorUserId } = scope
	const db = env.APP_DB
	const quotedAt = new Date()
	const stamp = quotedAt.toISOString()
	const [customerId, row] = await Promise.all([
		db
			.prepare(ownerSql)
			.bind(orgId, actorUserId)
			.first<string>('stripe_customer_id'),
		readReceipt(db, orgId, confirmQuoteId),
	])
	if (!customerId) return unavailable
	if (
		confirmQuoteId &&
		(!row ||
			row.quote_id !== confirmQuoteId ||
			row.requested_by_user_id !== actorUserId ||
			row.customer_id !== customerId)
	)
		return unavailable
	if (row?.completed_at) return confirmQuoteId ? completed(row) : unavailable
	if (row?.cancellation_id) {
		if (customerId !== row.customer_id) return unavailable
		const subscriptions = await listSubscriptions(env, customerId)
		const original = subscriptions.find((sub) => sub.id === row.subscription_id)
		if (original?.status === 'canceled')
			return (await settleSubscriptionSwitch(env, original)) ?? unavailable
		// An interrupted call may never have reached the provider. Only a new
		// explicit confirmation can retry after the in-flight request window.
		if (
			confirmQuoteId ||
			original?.status !== 'active' ||
			!row.confirmed_at ||
			Date.parse(row.confirmed_at) + 60_000 > quotedAt.getTime()
		)
			return pending
	}
	if (confirmQuoteId && row && row.expires_at <= stamp) return unavailable
	const eligible = await db
		.prepare(eligibleSql)
		.bind(orgId, actorUserId, stamp, stamp)
		.first<string>('stripe_customer_id')
	if (eligible !== customerId) return unavailable
	const subscriptions = await listSubscriptions(env, customerId)
	const quote = await subscriptionSwitchQuote({
		env,
		orgId,
		customerId,
		subscriptions,
		quotedAt: confirmQuoteId && row ? new Date(row.quoted_at) : quotedAt,
	})
	const now = new Date().toISOString()
	if (!quote || quote.expiresAt <= now) return unavailable
	// The provider request times out in ten seconds. After a minute a
	// fresh preview and consent may retry an interrupted active subscription.
	const cutoff = new Date(quotedAt.getTime() - 60_000).toISOString()
	const canAttempt = `NOT EXISTS (
		SELECT 1 FROM org_subscription_switches WHERE org_id = ?
		AND (completed_at IS NOT NULL OR confirmed_at > ?)
	)`
	if (!confirmQuoteId) {
		const quoteId = crypto.randomUUID()
		const saved = await db
			.prepare(`INSERT INTO org_subscription_switches
			(org_id, quote_id, requested_by_user_id, customer_id, subscription_id,
			invoice_id, source_digest, credit_cents, quoted_at, expires_at)
			SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${canAttempt}
			ON CONFLICT(org_id) WHERE confirmed_at IS NULL DO UPDATE SET quote_id = excluded.quote_id,
			requested_by_user_id = excluded.requested_by_user_id, customer_id = excluded.customer_id,
			subscription_id = excluded.subscription_id, invoice_id = excluded.invoice_id,
			source_digest = excluded.source_digest, credit_cents = excluded.credit_cents,
			quoted_at = excluded.quoted_at, expires_at = excluded.expires_at`)
			.bind(
				orgId,
				quoteId,
				actorUserId,
				customerId,
				quote.subscriptionId,
				quote.invoiceId,
				quote.digest,
				quote.creditCents,
				stamp,
				quote.expiresAt,
				orgId,
				cutoff,
			)
			.run()
		if (!saved.meta.changes) return unavailable
		return {
			state: 'preview',
			quoteId,
			creditCents: quote.creditCents,
			expiresAt: quote.expiresAt,
		} as const
	}

	if (
		!row ||
		row.source_digest !== quote.digest ||
		row.credit_cents !== quote.creditCents ||
		row.invoice_id !== quote.invoiceId ||
		row.subscription_id !== quote.subscriptionId
	)
		return unavailable
	const cancellationId = crypto.randomUUID()
	const claim = await db
		.prepare(`UPDATE org_subscription_switches SET cancellation_id = ?, confirmed_at = ?
		WHERE org_id = ? AND quote_id = ? AND requested_by_user_id = ? AND expires_at > ?
		AND cancellation_id IS NULL AND ${canAttempt}
		AND customer_id = (${eligibleSql} AND o.stripe_price_id = ?)`)
		.bind(
			cancellationId,
			now,
			orgId,
			confirmQuoteId,
			actorUserId,
			now,
			orgId,
			cutoff,
			orgId,
			actorUserId,
			now,
			now,
			quote.priceId,
		)
		.run()
	if (!claim.meta.changes) {
		const winner = await readReceipt(db, orgId, confirmQuoteId)
		if (winner?.quote_id !== confirmQuoteId || !winner.cancellation_id)
			return unavailable
		return winner.completed_at ? completed(winner) : pending
	}
	await cancelSubscription(env, quote.subscriptionId, marker + cancellationId)
	const canceled = (await listSubscriptions(env, customerId)).find(
		(sub) => sub.id === quote.subscriptionId,
	)
	return canceled
		? ((await settleSubscriptionSwitch(env, canceled)) ?? pending)
		: pending
}
