import { microUsdPerCent } from '#universal/credits.ts'
import { prepareOrgBillingUpdate } from '#worker/orgs/org-billing-columns.ts'
import {
	isKodySubscription,
	selectKodyPlanRetainingSubscriptions,
} from './billing-config.ts'
import { arePaidPurchasesClosed } from './paid-purchases.ts'
import { resolveOrgIdFromStripeMetadata } from './org-stripe-metadata.ts'
import {
	cancelSubscription,
	createPaymentIntentRefund,
	createProratedRefundCreditNote,
	getCreditTopUpCheckoutSession,
	listCreditNotesForInvoice,
	listRefundsForPaymentIntent,
	listSubscriptions,
	migrationInvoice,
	migrationPayment,
	previewPlanTransferCreditNote,
	subscriptionMigrationPage,
	type StripeSubscription,
} from './stripe-client.ts'
import {
	computeMaxRefundMinor,
	computeProratedRefundMinor,
} from './unused-subscription-value.ts'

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
	// Only a confirmed terminal failure can advance the Stripe attempt key.
	const idempotencyKey = attempts.length
		? `${key}:retry:${attempts.length}`
		: key
	return { key, idempotencyKey, amount, intent, pending: credit.pending }
}

async function migrateWallet(
	env: Env,
	id: string,
	execute: boolean,
	now: Date,
) {
	const db = env.APP_DB
	const wallet = await db
		.prepare(
			'SELECT balance_micro_usd, auto_refill_enabled FROM credit_wallets WHERE user_id = ?',
		)
		.bind(id)
		.first<{ balance_micro_usd: number; auto_refill_enabled: number }>()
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
	if (execute && wallet && (balance !== 0 || wallet.auto_refill_enabled)) {
		const stamp = new Date(
			Math.max(now.getTime(), created ? Date.parse(created) + 1 : 0),
		).toISOString()
		if (stamp <= created) throw new Error('Unexpected ledger timestamp.')
		// Reserve refunds and close the wallet atomically before calling Stripe.
		// Every insert depends on the preceding statement winning the CAS.
		const batch = [
			db
				.prepare(`UPDATE credit_wallets SET balance_micro_usd = 0, auto_refill_enabled = 0, updated_at = ?
			WHERE user_id = ? AND balance_micro_usd = ? AND
			(SELECT COUNT(*) FROM credit_ledger_entries WHERE user_id = ?) = ?`)
				.bind(stamp, id, balance, id, rows.length),
		]
		function debit(key: string, amount: number) {
			batch.push(
				db
					.prepare(`INSERT INTO credit_ledger_entries
				(id,user_id,kind,amount_micro_usd,meter,month,created_at)
				SELECT ?, ?, 'debit', ?, 'free_plan_migration', ?, ? WHERE changes() = 1`)
					.bind(key, id, -amount, stamp.slice(0, 7), stamp),
			)
		}
		let remainder = balance
		for (const refund of refunds) {
			if (refund.pending) continue
			debit(refund.key, refund.amount * microUsdPerCent)
			remainder -= refund.amount * microUsdPerCent
		}
		if (remainder) debit(`${zeroPrefix}${id}:${rows.length}`, remainder)
		const result = await db.batch(batch)
		if (result.some((r) => r.meta.changes !== 1))
			throw new Error('Wallet changed. Restart the migration.')
	}
	if (execute) {
		for (const refund of refunds) {
			const result = await createPaymentIntentRefund(env, {
				paymentIntentId: refund.intent,
				amountMinor: refund.amount,
				idempotencyKey: refund.idempotencyKey,
				metadata: { [marker]: refund.key },
			})
			if (result.status !== 'succeeded' || result.amount !== refund.amount)
				throw new Error(
					'Credit refund not settled. Check Stripe before retrying.',
				)
		}
	}
	return {
		ledgerEntries: rows.length,
		paidRefundCents: refunds.reduce((sum, r) => sum + r.amount, 0),
		houseMicroUsd: house,
		balanceMicroUsd: balance,
	}
}

async function subscriptionRefund(
	env: Env,
	sub: StripeSubscription & { latest_invoice?: string | null },
	now: Date,
	execute: boolean,
) {
	if (sub.status === 'trialing') return 0
	if (!sub.latest_invoice)
		throw new Error('Active subscription has no latest invoice.')
	const invoice = await migrationInvoice(env, sub.latest_invoice)
	if (!invoice.amount_paid) return 0
	if (invoice.currency !== 'usd')
		throw new Error('Review non-USD invoice before migration.')
	const notes = await listCreditNotesForInvoice(env, invoice.id)
	if (notes.some((n) => n.status === 'issued' && n.metadata?.[marker] === '1'))
		return 0
	const nowSeconds = Math.floor(now.getTime() / 1000)
	const gross = invoice.lines.data.reduce(
		(sum, l) => sum + Math.max(0, l.amount),
		0,
	)
	const lines = invoice.lines.data
		.filter((l) => l.amount > 0 && l.period.start <= nowSeconds)
		.map((l) => ({
			invoiceLineItemId: l.id,
			amount: computeProratedRefundMinor({
				lineAmount: l.amount,
				periodStart: l.period.start,
				periodEnd: l.period.end,
				nowSeconds,
			}),
		}))
		.filter((l) => l.amount > 0)
	if (!lines.length) return 0
	const unused = lines.reduce((sum, l) => sum + l.amount, 0)
	const maxRefundMinor = Math.min(
		computeMaxRefundMinor(invoice, notes),
		Math.floor((invoice.amount_paid * unused) / gross),
	)
	if (maxRefundMinor <= 0) return 0
	const input = { invoiceId: invoice.id, lines, maxRefundMinor }
	const result = execute
		? await createProratedRefundCreditNote(env, {
				...input,
				subscriptionId: sub.id,
				reason: 'order_change',
				marker: {
					memo: 'Unused subscription time on the move to Free',
					metadataKey: marker,
					subscriptionMetadataKey: 'kody_subscription_id',
					idempotencyKey: `free-plan:${invoice.id}`,
				},
			})
		: await previewPlanTransferCreditNote(env, {
				...input,
				maxCreditMinor: maxRefundMinor,
			})
	if (result.outcome === 'nothing_to_refund') return 0
	if (result.outcome !== 'issued' && result.outcome !== 'previewed')
		throw new Error('Cannot fit subscription refund. Review invoice.')
	return result.total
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
	const execute = input.execute === true
	if (
		execute &&
		(input.confirm !== 'migrate-paid-to-free' || !arePaidPurchasesClosed())
	)
		throw new Error(
			'Close purchases and explicitly confirm the migration first.',
		)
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
			if (execute && blocker)
				throw new Error(`${blocker} Reconcile before cancellation.`)
			const subscriptionRefundCents = blocker
				? 0
				: await subscriptionRefund(env, sub, now, execute)
			if (execute) await cancelSubscription(env, sub.id)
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
		SELECT c.id, o.stripe_customer_id, o.plan, o.stripe_plan, o.stripe_credits_eligible, o.admin_credits_eligible
		FROM candidates c LEFT JOIN orgs o ON o.id = c.id AND o.deleted_at IS NULL
		WHERE c.id > ? ORDER BY c.id LIMIT 10`)
			.bind(input.after ?? '')
			.all<{
				id: string
				stripe_customer_id: string | null
				plan: string | null
				stripe_plan: string | null
				stripe_credits_eligible: number
				admin_credits_eligible: number
			}>()
		for (const org of page.results) {
			const customer = org.stripe_customer_id
			if (
				execute &&
				customer &&
				selectKodyPlanRetainingSubscriptions(
					env,
					await listSubscriptions(env, customer),
				).length
			)
				throw new Error(
					'Subscription still active. Reconcile before moving to Free.',
				)
			const wallet = await migrateWallet(env, org.id, execute, now)
			if (
				execute &&
				org.plan &&
				(org.plan !== 'free' ||
					org.stripe_plan ||
					org.stripe_credits_eligible ||
					org.admin_credits_eligible)
			) {
				const result = await prepareOrgBillingUpdate(
					db,
					org.id,
					`plan = 'free', stripe_plan = NULL, stripe_price_id = NULL, stripe_credits_eligible = 0,
					admin_credits_eligible = 0, entitlement_ladder = 'public', updated_at = CURRENT_TIMESTAMP`,
					[],
					' AND stripe_customer_id IS ?',
					[customer],
				).run()
				if (!result.meta.changes)
					throw new Error('Billing link changed. Restart the migration.')
			}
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
	return { execute, rows, totals, next }
}
