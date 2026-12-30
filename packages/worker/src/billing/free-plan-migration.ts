import { microUsdPerCent } from '#universal/credits.ts'
import {
	isKodySubscription,
	selectKodyPlanRetainingSubscriptions,
} from './billing-config.ts'
import { resolveOrgIdFromStripeMetadata } from './org-stripe-metadata.ts'
import {
	getCreditTopUpCheckoutSession,
	listCreditNotesForInvoice,
	listRefundsForPaymentIntent,
	migrationInvoice,
	migrationPayment,
	subscriptionMigrationPage,
	type StripeSubscription,
} from './stripe-client.ts'
import { previewSubscriptionValue } from './subscription-value-preview.ts'

const marker = 'kody_free_plan_migration'
const refundPrefix = 'free-plan:refund:'
const zeroPrefix = 'free-plan:zero:'

type LedgerRow = {
	id: string
	kind: string
	amount_micro_usd: number
	stripe_reference: string | null
}

type Credit = {
	id: string
	reference: string
	remaining: number
	original: number
	pending: boolean
}

/** Spend grants before paid funds, FIFO within payments. A later grant
 * cannot resurrect a top-up that was already fully spent. */
export function allocateCredits(rows: Array<LedgerRow>, balance: number) {
	const paid = new Map<string, Credit>()
	let house = 0
	let total = 0
	for (const row of rows) {
		const amount = row.amount_micro_usd
		total += amount
		if (!Number.isSafeInteger(total)) throw new Error('Invalid ledger amount.')
		if (row.id.startsWith(refundPrefix)) {
			const credit = paid.get(row.id.slice(refundPrefix.length))
			if (!credit || amount >= 0 || -amount > credit.remaining)
				throw new Error('Invalid refund reservation.')
			credit.pending = true
			credit.remaining = -amount
		} else if (row.id.startsWith(zeroPrefix)) {
			house = 0
			for (const credit of paid.values())
				if (!credit.pending) credit.remaining = 0
		} else if (row.id.startsWith('subscription-switch:')) {
			// Converted subscription value has no separate wallet payment.
			house += amount
		} else if (row.kind === 'top_up' || row.kind === 'auto_refill') {
			if (!row.stripe_reference || amount <= 0 || amount % microUsdPerCent)
				throw new Error('Unreconciled credit payment.')
			const remaining = Math.max(0, amount + Math.min(house, 0))
			house += amount - remaining
			paid.set(row.id, {
				id: row.id,
				reference: row.stripe_reference,
				remaining,
				original: amount,
				pending: false,
			})
		} else if (row.kind === 'admin_grant' || row.kind === 'debit') {
			house += amount
			if (house >= 0) continue
			for (const credit of paid.values()) {
				if (credit.pending) continue
				const spent = Math.min(credit.remaining, -house)
				credit.remaining -= spent
				house += spent
				if (!house) break
			}
		} else {
			throw new Error('Unknown credit ledger entry.')
		}
	}
	if (total !== balance)
		throw new Error('Ledger and wallet differ. Reconcile before migration.')
	return {
		house: Math.max(0, house),
		paid: [...paid.values()].filter((c) => c.remaining > 0),
	}
}

async function planCredit(env: Env, credit: Credit, orgId: string) {
	let intent = credit.reference
	if (intent.startsWith('cs_')) {
		const session = await getCreditTopUpCheckoutSession(env, intent)
		if (
			session.id !== intent ||
			session.mode !== 'payment' ||
			session.payment_status !== 'paid' ||
			!session.payment_intent
		)
			throw new Error('Unpaid checkout.')
		intent = session.payment_intent.id
	}
	if (!intent.startsWith('pi_'))
		throw new Error('Unknown credit payment reference.')
	const payment = await migrationPayment(env, intent)
	if (
		payment.status !== 'succeeded' ||
		payment.currency !== 'usd' ||
		resolveOrgIdFromStripeMetadata(payment.metadata) !== orgId ||
		(payment.metadata.kody_credit_top_up !== '1' &&
			payment.metadata.kody_credit_auto_refill !== '1') ||
		payment.amount_received * microUsdPerCent !== credit.original
	)
		throw new Error('Credit payment mismatch.')
	const key = refundPrefix + credit.id
	const amount = Math.floor(credit.remaining / microUsdPerCent)
	const refunds = await listRefundsForPaymentIntent(env, intent)
	const attempts = refunds.filter((r) => r.metadata?.[marker] === key)
	let settled = 0
	for (const prior of attempts) {
		if (!credit.pending || prior.amount !== amount)
			throw new Error('Check prior credit refund in Stripe.')
		if (prior.status === 'failed' || prior.status === 'canceled') continue
		if (prior.status !== 'succeeded' || ++settled > 1)
			throw new Error('Check prior credit refund in Stripe.')
	}
	if (settled) return null
	const refunded = refunds.reduce(
		(sum, r) =>
			sum + (['failed', 'canceled'].includes(r.status ?? '') ? 0 : r.amount),
		0,
	)
	if (amount > payment.amount_received - refunded)
		throw new Error('Credit payment already partially refunded.')
	return { amount, intent }
}

async function previewWallet(env: Env, id: string) {
	const db = env.APP_DB
	const wallet = await db
		.prepare('SELECT balance_micro_usd FROM credit_wallets WHERE user_id = ?')
		.bind(id)
		.first<{ balance_micro_usd: number }>()
	const rows: Array<LedgerRow> = []
	let after = ''
	let created = ''
	for (;;) {
		const page = await db
			.prepare(`SELECT id, kind, amount_micro_usd, stripe_reference, created_at
			FROM credit_ledger_entries WHERE user_id = ? AND (created_at, id) > (?, ?)
			ORDER BY created_at, id LIMIT 500`)
			.bind(id, created, after)
			.all<LedgerRow & { created_at: string }>()
		rows.push(...page.results)
		const last = page.results.at(-1)
		if (!last) break
		created = last.created_at
		after = last.id
		if (page.results.length < 500) break
	}
	const balance = wallet?.balance_micro_usd ?? 0
	const { house, paid } = allocateCredits(rows, balance)
	const refunds = []
	for (const credit of paid) {
		if (credit.remaining < microUsdPerCent) continue
		const refund = await planCredit(env, credit, id)
		if (refund) refunds.push(refund)
	}
	if (new Set(refunds.map((r) => r.intent)).size !== refunds.length)
		throw new Error('Duplicate payment intent.')
	return {
		ledgerEntries: rows.length,
		paidRefundCents: refunds.reduce((sum, r) => sum + r.amount, 0),
		houseMicroUsd: house,
		balanceMicroUsd: balance,
	}
}

async function subscriptionRefund(
	env: Env,
	sub: StripeSubscription,
	now: Date,
) {
	if (sub.status === 'trialing') return 0
	if (!sub.latest_invoice)
		throw new Error('Active subscription has no latest invoice.')
	const invoice = await migrationInvoice(env, sub.latest_invoice)
	if (!invoice.amount_paid) return 0
	if (invoice.currency !== 'usd')
		throw new Error('Review non-USD invoice before migration.')
	const notes = await listCreditNotesForInvoice(env, invoice.id)
	const amount = await previewSubscriptionValue({
		env,
		invoice,
		notes,
		nowSeconds: Math.floor(now.getTime() / 1000),
	})
	if (amount === null)
		throw new Error('Cannot fit subscription refund. Review invoice.')
	return amount
}

type MigrationRow = {
	blocker?: string
	orgId: string | null
	customer: string | null
	subscription: string | null
	subscriptionRefundCents: number
	paidRefundCents: number
	houseMicroUsd: number
	balanceMicroUsd: number
	ledgerEntries: number
}

export async function freePlanMigrationPage(
	env: Env,
	input: {
		phase: 'subscriptions' | 'wallets'
		after?: string
		execute?: boolean
		confirm?: string
	},
	now = new Date(),
) {
	if (input.execute || input.confirm !== undefined)
		throw new Error('The free plan migration is dry-run only.')
	const rows: Array<MigrationRow> = []
	const db = env.APP_DB
	let next: string | null = null
	if (input.phase === 'subscriptions') {
		const page = await subscriptionMigrationPage(env, input.after)
		for (const sub of page.data) {
			const inScope =
				['active', 'trialing'].includes(sub.status) &&
				Object.keys(sub.metadata ?? {}).some((k) => k.startsWith('kody_'))
			if (!inScope && !selectKodyPlanRetainingSubscriptions(env, [sub]).length)
				continue
			const org = await db
				.prepare(
					'SELECT id FROM orgs WHERE stripe_customer_id = ? AND deleted_at IS NULL',
				)
				.bind(sub.customer)
				.first<{ id: string }>()
			const owner = resolveOrgIdFromStripeMetadata(sub.metadata)
			const blocker = !inScope
				? 'Plan-retaining subscription outside migration scope.'
				: !sub.customer ||
					  !isKodySubscription(env, sub) ||
					  !org ||
					  (owner && owner !== org.id)
					? 'Unlinked or ambiguous subscription.'
					: undefined
			const subscriptionRefundCents = blocker
				? 0
				: await subscriptionRefund(env, sub, now)
			rows.push({
				blocker,
				orgId: org?.id ?? null,
				customer: sub.customer,
				subscription: sub.id,
				subscriptionRefundCents,
				paidRefundCents: 0,
				houseMicroUsd: 0,
				balanceMicroUsd: 0,
				ledgerEntries: 0,
			})
		}
		if (page.has_more) next = page.data.at(-1)?.id ?? null
	} else {
		const page = await db
			.prepare(`WITH candidates AS (
			SELECT user_id AS id FROM credit_ledger_entries
			UNION SELECT user_id FROM credit_wallets
			UNION SELECT id FROM orgs WHERE deleted_at IS NULL AND
				(plan <> 'free' OR stripe_plan IS NOT NULL OR stripe_credits_eligible OR admin_credits_eligible)
		)
		SELECT c.id, o.stripe_customer_id
		FROM candidates c LEFT JOIN orgs o ON o.id = c.id AND o.deleted_at IS NULL
		WHERE c.id > ? ORDER BY c.id LIMIT 10`)
			.bind(input.after ?? '')
			.all<{
				id: string
				stripe_customer_id: string | null
			}>()
		for (const org of page.results) {
			const customer = org.stripe_customer_id
			const wallet = await previewWallet(env, org.id)
			rows.push({
				orgId: org.id,
				customer,
				subscription: null,
				subscriptionRefundCents: 0,
				...wallet,
			})
		}
		if (page.results.length === 10) next = page.results.at(-1)?.id ?? null
	}
	const totals = {
		subscriptionRefundCents: 0,
		paidRefundCents: 0,
		houseMicroUsd: 0,
		ledgerEntries: 0,
	}
	for (const row of rows) {
		totals.subscriptionRefundCents += row.subscriptionRefundCents
		totals.paidRefundCents += row.paidRefundCents
		totals.houseMicroUsd += row.houseMicroUsd
		totals.ledgerEntries += row.ledgerEntries
	}
	return { execute: false as const, rows, totals, next }
}
