import { env } from 'cloudflare:test'
import { afterEach, expect, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureCreditWalletTestSchema } from './test-schema.ts'
import { ensurePlanTransferTestSchema } from './plan-transfer-test-schema.ts'
import { readCreditWallet } from './credit-wallet.ts'
import { buildStripeWebhookSignatureHeader } from './stripe-webhook-signature.ts'
import { handleStripeWebhookRequest } from './stripe-webhooks.ts'
import { refreshStripePlanForOrg } from './subscription-sync.ts'
import {
	subscriptionSwitchAvailability,
	switchSubscription,
} from './subscription-switch.ts'

const db = env.APP_DB
const webhookSecret = 'whsec_test_switch'
const simulated = {
	...env,
	APP_DB: db,
	STRIPE_API_BASE_URL: 'https://stripe.mock',
	STRIPE_SECRET_KEY: 'sk_test_switch',
	STRIPE_WEBHOOK_SECRET: webhookSecret,
	STRIPE_PRO_PRICE_ID: 'price_pro',
} as unknown as Env

afterEach(() => vi.unstubAllGlobals())

async function fixture() {
	await ensureCreditWalletTestSchema(db)
	await ensurePlanTransferTestSchema(db)
	const username = 'sw-' + crypto.randomUUID().slice(0, 8)
	const email = username + '@example.com'
	const actorUserId = testStableUserIdFromEmail(email)
	const orgId = 'org-' + username
	const customer = 'cus_' + username
	await db
		.prepare(
			'INSERT INTO users (username,email,password_hash,stable_user_id,personal_org_id) VALUES (?,?,?,?,?)',
		)
		.bind(username, email, 'test', actorUserId, orgId)
		.run()
	await provisionPersonalOrg(db, {
		username,
		stableUserId: actorUserId,
		orgId,
		plan: 'free',
		stripeCustomerId: customer,
		stripePlan: 'pro',
		stripeCreditsEligible: 1,
		stripePriceId: 'price_pro',
	})
	const now = Math.floor(Date.now() / 1000)
	const end = now + 1_300_000
	const item = {
		id: 'si_plan',
		price: { id: 'price_pro' },
		quantity: 2,
		current_period_end: end,
	}
	const subscription = {
		id: 'sub_' + username,
		customer,
		status: 'active',
		cancel_at: null,
		currency: 'usd',
		items: { data: [item] },
		metadata: { kody_org_id: orgId },
		latest_invoice: 'in_paid',
		cancellation_details: { comment: '' },
	}
	const invoice = {
		id: 'in_paid',
		status: 'paid',
		customer,
		subscription: subscription.id,
		amount_paid: 1000,
		currency: 'usd',
		lines: {
			has_more: false,
			data: [
				{
					id: 'il_paid',
					amount: 2000,
					subscription_item: item.id,
					period: { start: now - 1_200_000, end },
				},
			],
		},
	}
	const notes = [
		{
			id: 'cn_old',
			invoice: invoice.id,
			status: 'issued',
			currency: 'usd',
			total: 600,
		},
	]
	const writes: Array<string> = []
	const scope = { env: simulated, orgId, actorUserId }
	const behavior = {
		hasMoreInvoices: false,
		loseResponse: false,
		beforeCancel: async () => {},
		afterCancel: async () => {},
		beforePreview: async () => {},
	}
	const subscriptions = [subscription]
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		const { hostname, pathname, searchParams } = new URL(url)
		expect(hostname).toBe('stripe.mock')
		if (init.method !== 'GET') {
			writes.push(init.method + ' ' + pathname)
			expect(pathname).toBe('/v1/subscriptions/' + subscription.id)
			expect(init.method).toBe('DELETE')
			const form = new URLSearchParams(String(init.body))
			expect(form.get('invoice_now')).toBe('false')
			expect(form.get('prorate')).toBe('false')
			await behavior.beforeCancel()
			subscription.status = 'canceled'
			subscription.cancellation_details.comment =
				form.get('cancellation_details[comment]') ?? ''
			await behavior.afterCancel()
			if (behavior.loseResponse) throw new Error('Lost response')
			return Response.json(subscription)
		}
		switch (pathname) {
			case '/v1/subscriptions':
				expect(searchParams.get('customer')).toBe(customer)
				return Response.json({ data: subscriptions, has_more: false })
			case '/v1/invoices':
				expect(searchParams.get('subscription')).toBe(subscription.id)
				return Response.json({
					data: [invoice],
					has_more: behavior.hasMoreInvoices,
				})
			case '/v1/credit_notes':
				return Response.json({ data: notes, has_more: false })
			case '/v1/credit_notes/preview':
				await behavior.beforePreview()
				return Response.json({
					currency: 'usd',
					total: Math.floor(Number(searchParams.get('lines[0][amount]')) / 2),
				})
			default:
				throw new Error('Unexpected provider request')
		}
	})
	async function preview() {
		const result = await switchSubscription(scope)
		if (result.state !== 'preview') throw new Error('Expected preview')
		return result
	}
	async function deliver() {
		const rawBody = JSON.stringify({
			id: 'evt_' + crypto.randomUUID(),
			type: 'customer.subscription.deleted',
			data: { object: subscription },
		})
		const signature = await buildStripeWebhookSignatureHeader({
			secret: webhookSecret,
			rawBody,
			timestamp: Math.floor(Date.now() / 1000),
		})
		const result = await handleStripeWebhookRequest({
			env: simulated,
			request: new Request('https://kody.test/webhooks/stripe', {
				method: 'POST',
				headers: { 'stripe-signature': signature },
				body: rawBody,
			}),
		})
		expect(result.status).toBe(200)
	}
	async function verifyCredit() {
		expect((await readCreditWallet(db, orgId)).balanceMicroUsd).toBe(4_000_000)
		expect(
			await db
				.prepare(
					'SELECT COUNT(*) AS n FROM credit_ledger_entries WHERE user_id = ?',
				)
				.bind(orgId)
				.first('n'),
		).toBe(1)
		expect(
			await db
				.prepare(
					'SELECT stripe_plan, stripe_credits_eligible FROM orgs WHERE id = ?',
				)
				.bind(orgId)
				.first(),
		).toEqual({ stripe_plan: null, stripe_credits_eligible: 0 })
		expect(writes).toEqual(['DELETE /v1/subscriptions/' + subscription.id])
	}
	return {
		scope,
		invoice,
		subscription,
		subscriptions,
		item,
		notes,
		behavior,
		writes,
		preview,
		verifyCredit,
		deliver,
	}
}

test.each([
	{ term: 'monthly', days: 31, paid: 2400 },
	{ term: 'annual', days: 365, paid: 24000 },
])(
	'$term conversion credits half of the actual payment halfway through the term',
	async ({ days, paid }) => {
		const { scope, preview, invoice, item, notes } = await fixture()
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			const now = Math.floor(Date.now() / 1000)
			const halfTerm = (days * 86400) / 2
			item.current_period_end = now + halfTerm
			item.quantity = 1000
			notes.length = 0
			invoice.amount_paid = paid
			// The fixture provider applies a 50% discount to the invoice line.
			const line = invoice.lines.data[0]!
			line.amount = 2 * paid
			line.period = { start: now - halfTerm, end: now + halfTerm }
			const quote = await preview()
			expect(quote.creditCents).toBe(paid / 2)
			vi.setSystemTime(Date.now() + 240_000)
			expect(await switchSubscription(scope, quote.quoteId)).toEqual({
				state: 'completed',
				creditCents: paid / 2,
			})
			expect((await readCreditWallet(db, scope.orgId)).balanceMicroUsd).toBe(
				(paid / 2) * 10_000,
			)
		} finally {
			vi.useRealTimers()
		}
	},
)

test('zero-dollar invoice with incomplete payment history cannot authorize cancellation', async () => {
	const { scope, behavior, invoice, preview, writes } = await fixture()
	invoice.amount_paid = 0
	const quote = await preview()
	behavior.hasMoreInvoices = true
	expect(await switchSubscription(scope, quote.quoteId)).toEqual({
		state: 'unavailable',
	})
	expect(await switchSubscription(scope)).toEqual({ state: 'unavailable' })
	expect(writes).toEqual([])
})

test('pre-payment credits do not reduce paid value twice and a free one-off line cannot dilute it', async () => {
	const { invoice, notes, preview } = await fixture()
	const line = invoice.lines.data[0]!
	invoice.lines.data.push(
		Object.assign(
			{ ...line, id: 'il_other', subscription_item: 'si_other' },
			{
				discount_amounts: [{ amount: line.amount }],
			},
		),
	)
	const note = notes[0]!
	Object.assign(note, { pre_payment_amount: 600, post_payment_amount: 0 })
	// 52% of the $10 payment, less at most one cent for clock movement.
	expect((await preview()).creditCents).toBeGreaterThanOrEqual(519)
	Object.assign(note, { pre_payment_amount: 0, post_payment_amount: 600 })
	expect((await preview()).creditCents).toBe(400)
})

test('a deleted org acknowledges cancellation and recovers the receipt on restoration', async () => {
	const { scope, behavior, preview, deliver, verifyCredit } = await fixture()
	const quote = await preview()
	behavior.loseResponse = true
	await expect(switchSubscription(scope, quote.quoteId)).rejects.toThrow(
		'Lost response',
	)
	await db
		.prepare('UPDATE orgs SET deleted_at = ? WHERE id = ?')
		.bind(new Date().toISOString(), scope.orgId)
		.run()
	await deliver()
	expect(
		await db
			.prepare(
				'SELECT completed_at FROM org_subscription_switches WHERE quote_id = ?',
			)
			.bind(quote.quoteId)
			.first(),
	).toEqual({ completed_at: null })
	await db
		.prepare('UPDATE orgs SET deleted_at = NULL WHERE id = ?')
		.bind(scope.orgId)
		.run()
	expect((await switchSubscription(scope)).state).toBe('completed')
	await verifyCredit()
})

test('owner gets a capped expiring quote, concurrent confirms and webhook credit once', async () => {
	const { scope, preview, writes, behavior, deliver, verifyCredit } =
		await fixture()
	expect(await subscriptionSwitchAvailability(scope)).toBe('eligible')
	const quote = await preview()
	expect(quote.creditCents).toBe(400)
	expect(Date.parse(quote.expiresAt) - Date.now()).toBeLessThanOrEqual(300_000)
	expect(writes).toEqual([])
	behavior.afterCancel = deliver
	await Promise.all([
		switchSubscription(scope, quote.quoteId),
		switchSubscription(scope, quote.quoteId),
	])
	await deliver()
	expect(await switchSubscription(scope, quote.quoteId)).toEqual({
		state: 'completed',
		creditCents: 400,
	})
	await verifyCredit()
	expect(await subscriptionSwitchAvailability(scope)).toBeNull()
})

test('lost cancellation response recovers after expiry without repeating DELETE', async () => {
	const { scope, preview, behavior, verifyCredit } = await fixture()
	const quote = await preview()
	behavior.loseResponse = true
	await expect(switchSubscription(scope, quote.quoteId)).rejects.toThrow(
		'Lost response',
	)
	await db
		.prepare(
			"UPDATE org_subscription_switches SET expires_at = '2000' WHERE org_id = ?",
		)
		.bind(scope.orgId)
		.run()
	expect(await subscriptionSwitchAvailability(scope)).toBe('pending')
	expect(await switchSubscription(scope)).toEqual({
		state: 'completed',
		creditCents: 400,
	})
	await verifyCredit()
})

test('the webhook can settle after interruption and stale provider data cannot restore paid access', async () => {
	const { scope, preview, behavior, subscription, deliver, verifyCredit } =
		await fixture()
	const quote = await preview()
	behavior.loseResponse = true
	await expect(switchSubscription(scope, quote.quoteId)).rejects.toThrow(
		'Lost response',
	)
	await deliver()
	subscription.status = 'active'
	const plan = await refreshStripePlanForOrg({
		env: simulated,
		orgId: ownerIdFromStored(scope.orgId),
		customerId: subscription.customer,
	})
	expect(plan.stripePlan).toBeNull()
	await verifyCredit()
})

test('a fresh preview after an interruption retains the receipt for a late webhook', async () => {
	const {
		scope,
		preview,
		behavior,
		subscription,
		verifyCredit,
		deliver,
		writes,
	} = await fixture()
	const first = await preview()
	behavior.loseResponse = true
	await expect(switchSubscription(scope, first.quoteId)).rejects.toThrow(
		'Lost response',
	)
	subscription.status = 'active'
	expect((await switchSubscription(scope)).state).toBe('pending')
	await db
		.prepare(
			"UPDATE org_subscription_switches SET confirmed_at = '2000' WHERE org_id = ?",
		)
		.bind(scope.orgId)
		.run()
	const replacement = await preview()
	expect(writes).toHaveLength(1)
	subscription.status = 'canceled'
	await Promise.all([deliver(), deliver()])
	expect((await switchSubscription(scope, replacement.quoteId)).state).toBe(
		'unavailable',
	)
	expect(await subscriptionSwitchAvailability(scope)).toBeNull()
	await verifyCredit()
})

test('an expired interrupted attempt needs fresh consent before another cancellation', async () => {
	const { scope, preview, behavior, writes } = await fixture()
	const first = await preview()
	behavior.beforeCancel = async () => {
		throw new Error('Interrupted')
	}
	await expect(switchSubscription(scope, first.quoteId)).rejects.toThrow(
		'Interrupted',
	)
	await db
		.prepare(
			"UPDATE org_subscription_switches SET confirmed_at = '2000' WHERE org_id = ?",
		)
		.bind(scope.orgId)
		.run()
	const second = await preview()
	expect(second.quoteId).not.toBe(first.quoteId)
	expect(writes).toHaveLength(1)
	behavior.beforeCancel = async () => {}
	expect((await switchSubscription(scope, second.quoteId)).state).toBe(
		'completed',
	)
	expect((await readCreditWallet(db, scope.orgId)).balanceMicroUsd).toBe(
		4_000_000,
	)
})

test('a refresh seeing cancellation before the webhook settles the credit before clearing paid access', async () => {
	const {
		scope,
		preview,
		behavior,
		subscription,
		subscriptions,
		verifyCredit,
	} = await fixture()
	const quote = await preview()
	const refresh = () =>
		refreshStripePlanForOrg({
			env: simulated,
			orgId: ownerIdFromStored(scope.orgId),
			customerId: subscription.customer,
		})
	behavior.afterCancel = async () => {
		subscriptions.pop()
		await refresh()
		expect(
			await db
				.prepare(
					'SELECT stripe_plan FROM orgs WHERE id = ? AND deleted_at IS NULL',
				)
				.bind(scope.orgId)
				.first('stripe_plan'),
		).toBe('pro')
		subscriptions.push(subscription)
		await refresh()
		expect(
			await db
				.prepare(
					'SELECT completed_at FROM org_subscription_switches WHERE quote_id = ?',
				)
				.bind(quote.quoteId)
				.first('completed_at'),
		).toBeTruthy()
		await verifyCredit()
	}
	expect((await switchSubscription(scope, quote.quoteId)).state).toBe(
		'completed',
	)
	await verifyCredit()
})

test('conversion adds to the existing wallet once, preserving refill preferences', async () => {
	const { scope, preview, deliver } = await fixture()
	const stamp = new Date().toISOString()
	await db
		.prepare(`INSERT INTO credit_wallets(user_id,balance_micro_usd,auto_refill_enabled,created_at,updated_at)
		VALUES(?,3456000,1,?,?)`)
		.bind(scope.orgId, stamp, stamp)
		.run()
	const quote = await preview()
	await switchSubscription(scope, quote.quoteId)
	await deliver()
	expect(
		await db
			.prepare(
				'SELECT balance_micro_usd,auto_refill_enabled FROM credit_wallets WHERE user_id = ?',
			)
			.bind(scope.orgId)
			.first(),
	).toEqual({ balance_micro_usd: 7456000, auto_refill_enabled: 1 })
})

test('a foreign cancellation cannot redeem a confirmed receipt', async () => {
	const { scope, preview, behavior, subscription, deliver } = await fixture()
	const quote = await preview()
	behavior.beforeCancel = async () => {
		throw new Error('Interrupted')
	}
	await expect(switchSubscription(scope, quote.quoteId)).rejects.toThrow(
		'Interrupted',
	)
	subscription.status = 'canceled'
	await deliver()
	expect((await switchSubscription(scope)).state).toBe('unavailable')
	expect((await readCreditWallet(db, scope.orgId)).balanceMicroUsd).toBe(0)
})

test.each([
	'customer',
	'seat',
	'invoice',
	'note',
	'subscription',
	'owner',
	'expiry',
	'overlay',
	'manual',
	'other owner',
])('blocks a changed %s before cancellation', async (change) => {
	const {
		scope,
		preview,
		subscription,
		item,
		invoice,
		notes,
		behavior,
		writes,
	} = await fixture()
	const quote = await preview()
	switch (change) {
		case 'customer':
			subscription.customer = 'cus_other'
			break
		case 'seat':
			item.quantity++
			break
		case 'invoice':
			invoice.amount_paid++
			break
		case 'note':
			notes[0]!.id = 'cn_different'
			break
		case 'subscription':
			subscription.metadata.kody_org_id = 'other'
			break
		case 'expiry':
			await db
				.prepare(
					"UPDATE org_subscription_switches SET expires_at = '2000' WHERE org_id = ?",
				)
				.bind(scope.orgId)
				.run()
			break
		case 'owner':
			behavior.beforePreview = async () => {
				await db
					.prepare(
						"UPDATE org_memberships SET role = 'member' WHERE org_id = ? AND deleted_at IS NULL",
					)
					.bind(scope.orgId)
					.run()
			}
			break
		case 'overlay':
			await db
				.prepare(
					"UPDATE orgs SET referral_standard_credit_expires_at = '2099' WHERE id = ?",
				)
				.bind(scope.orgId)
				.run()
			break
		case 'manual':
			await db
				.prepare("UPDATE orgs SET plan = 'pro' WHERE id = ?")
				.bind(scope.orgId)
				.run()
			break
		case 'other owner':
			scope.actorUserId = testStableUserIdFromEmail('other@example.com')
			break
	}
	expect((await switchSubscription(scope, quote.quoteId)).state).toBe(
		'unavailable',
	)
	expect(writes).toEqual([])
	expect((await readCreditWallet(db, scope.orgId)).balanceMicroUsd).toBe(0)
})

test('declines ambiguous subscriptions, imminent renewals, non-USD and non-owners', async () => {
	const { scope, item, invoice, subscriptions, subscription, writes } =
		await fixture()
	subscriptions.push({ ...subscription, id: 'sub_other' })
	expect((await switchSubscription(scope)).state).toBe('unavailable')
	subscriptions.pop()
	invoice.currency = 'eur'
	expect((await switchSubscription(scope)).state).toBe('unavailable')
	invoice.currency = 'usd'
	item.current_period_end = Math.floor(Date.now() / 1000) + 10
	expect((await switchSubscription(scope)).state).toBe('unavailable')
	await db
		.prepare(
			"UPDATE org_memberships SET role = 'member' WHERE org_id = ? AND deleted_at IS NULL",
		)
		.bind(scope.orgId)
		.run()
	expect(await subscriptionSwitchAvailability(scope)).toBeNull()
	expect((await switchSubscription(scope)).state).toBe('unavailable')
	expect(writes).toEqual([])
})
