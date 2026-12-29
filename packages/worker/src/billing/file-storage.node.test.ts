import { afterEach, expect, test, vi } from 'vitest'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { setPaidPurchasesClosed } from '#worker/test-support/paid-purchases.ts'
import { arePaidPurchasesClosed } from './paid-purchases.ts'
import {
	createCheckoutSession,
	createStorageCheckoutSession,
	listSubscriptions,
	updateStripeStorage,
} from './stripe-client.ts'
import {
	createMigratedDb,
	insertTestUser,
} from '#worker/test-support/account-export.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	consoleError,
	consoleWarn,
} from '#worker/test-support/console-spies.ts'
import { monthlySafetyCapPlanLimits } from '#universal/monthly-safety-caps.ts'
import { getUserEntitlement } from '#worker/entitlements/service.ts'
import { assertWithinMonthlySafetyCaps } from '#worker/entitlements/monthly-safety-caps.ts'
import { readCreditWallet } from './credit-wallet.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { readFileStorageQuota } from '#worker/files/quota.ts'
import { cancelKodySubscriptionsForSoftDelete } from './soft-delete-billing.ts'
import {
	isKodySubscription,
	storageOrgKey,
	selectKodyPlanRetainingSubscriptions,
} from './billing-config.ts'
import { handleStorageEvent, readStorageBilling } from './file-storage-plan.ts'
import {
	readStoragePlan,
	confirmStorage,
	storagePaymentMethod,
	quoteStorage,
} from './file-storage.ts'

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

async function fixture(
	interval: 'month' | 'year' = 'month',
	packs = 0,
	plan: 'free' | 'standard' = 'free',
) {
	// Exercise storage while plan and credit purchases are closed.
	setPaidPurchasesClosed(true)
	const { sqlite } = createMigratedDb()
	const db = createD1FromSqlite(sqlite)
	const orgId = ownerIdFromStored('a'.repeat(64))
	const owner = personIdFromStored('a'.repeat(64))
	const slug = 'file-billing'
	const monthly = interval === 'month'
	const price = monthly ? 'price_space' : 'price_space_annual'
	const customer = 'cus_1'
	insertTestUser(sqlite, { id: 1, username: slug, stableUserId: owner })
	await provisionPersonalOrg(db, {
		stableUserId: owner,
		username: slug,
		plan,
	})
	const periodEnd = Math.floor(Date.now() / 1000) + 2_592_000
	if (packs)
		sqlite
			.prepare(`INSERT INTO file_storage_billing(org_id,checkout_id,customer_id,subscription_id,price_id,interval,packs,status,period_end,version)
	VALUES (?,'cs_1',?,'sub_1',?,?,?,'active',?,'version-1')`)
			.run(orgId, customer, price, interval, packs, periodEnd)
	const state = {
		canceling: false,
		paid: false,
		complete: false,
		expired: false,
		foreignOrg: false,
		periodEnd,
		packs,
		decline: false,
		external: false,
		total: 500,
		amount: monthly ? 1000 : 12000,
		extra: false,
		status: 'active',
		invoiceStatus: 'paid',
		invoiceReason: 'subscription_create',
		attempts: 0,
		foreign: false,
		transform: false,
	}
	const store = {
		storageStatus: async () => ({ active: state.external ? {} : null }),
	}
	const env = {
		APP_DB: db,
		AUDIT_DB: createTestOrgAuditWriter({ appDb: db }).db,
		SENTRY_ENVIRONMENT: 'test',
		WRANGLER_IS_LOCAL_DEV: 'true',
		FILES_COLLABORATION_ENABLED: 'true',
		FILES_INCLUDED_BYTES: '10000000000',
		STRIPE_WEBHOOK_SECRET: 'whsec_test',
		COOKIE_SECRET: 'test-cookie',
		SECRET_STORE_KEY: 'test-storage',
		STRIPE_SECRET_KEY: 'sk_test',
		STRIPE_PRO_PRICE_ID: 'price_pro',
		FILE_STORAGE_PURCHASES_ENABLED: 'true',
		STRIPE_API_BASE_URL: 'https://stripe.mock',
		STRIPE_FILE_STORAGE_PRICE_ID: 'price_space',
		STRIPE_FILE_STORAGE_YEARLY_PRICE_ID: 'price_space_annual',

		...createInMemoryUserMeterEnv().env,
		FILE_STORE: { idFromName: (name: string) => name, get: () => store },
	} as unknown as Env
	const ctx = {
		env,
		callerContext: createMcpCallerContext({
			baseUrl: 'http://localhost',
			source: { kind: 'session' },
			user: {
				userId: owner,
				username: slug,
				email: 'test@example.com',
				displayName: 'Owner',
			},
			orgBinding: { org: { id: orgId, slug }, role: 'owner' },
		}),
	}
	const updates: Array<{ key: string | null; form: URLSearchParams }> = []
	const previews: Array<URLSearchParams> = []
	const packPrice = () => ({
		id: price,
		active: true,
		currency: 'usd',
		billing_scheme: 'per_unit',
		transform_quantity: state.transform ? { divide_by: 10, round: 'up' } : null,
		unit_amount: state.amount,
		recurring: { interval, interval_count: 1, usage_type: 'licensed' },
	})
	const subscription = () => ({
		id: 'sub_1',
		customer: state.foreign ? 'cus_2' : customer,
		status: state.status,
		latest_invoice: {
			status: state.invoiceStatus,
			billing_reason: state.invoiceReason,
			auto_advance: true,
			attempt_count: state.attempts,
		},
		currency: 'usd',
		cancel_at: null,
		cancel_at_period_end: state.canceling,
		current_period_end: state.periodEnd,
		metadata: { [storageOrgKey]: state.foreignOrg ? 'org-b' : orgId },
		collection_method: 'charge_automatically',
		items: {
			has_more: false,
			data: [{ id: 'si_storage', quantity: state.packs, price: packPrice() }],
		},
	})
	const checkouts: Array<URLSearchParams> = []
	const portals: Array<URLSearchParams> = []
	const fetchStub = vi.fn(async (url: string, init: RequestInit) => {
		const form = new URLSearchParams(String(init.body))
		switch (new URL(url).pathname) {
			case '/v1/checkout/sessions': {
				checkouts.push(form)
				const id = 'cs_' + checkouts.length
				state.packs = Number(form.get('line_items[0][quantity]'))
				state.expired = false
				return Response.json({ id, url: 'https://checkout.stripe.com/' + id })
			}
			case '/v1/checkout/sessions/cs_1/expire':
				if (state.complete)
					return Response.json(
						{ error: { message: 'Already paid' } },
						{ status: 400 },
					)
				state.expired = true
				return Response.json({ id: 'cs_1', status: 'expired' })
			case '/v1/checkout/sessions/cs_1':
			case '/v1/checkout/sessions/cs_2':
				return Response.json({
					id: new URL(url).pathname.split('/').at(-1),
					customer: state.complete ? customer : null,
					subscription: state.complete ? 'sub_1' : null,
					metadata: { [storageOrgKey]: orgId },
					client_reference_id: checkouts.at(-1)?.get('client_reference_id'),
					status: state.expired
						? 'expired'
						: state.complete
							? 'complete'
							: 'open',
					payment_status: state.paid ? 'paid' : 'unpaid',
				})
			case '/v1/billing_portal/sessions':
				portals.push(form)
				return Response.json({ url: 'https://billing.stripe.com/update' })
			case '/v1/prices/' + price:
				return Response.json(packPrice())
			case '/v1/invoices/create_preview':
				previews.push(form)
				return Response.json({
					currency: 'usd',
					amount_due: Math.max(0, state.total),
					total: state.total,
					lines: {
						has_more: false,
						data: [
							{
								pricing: { price_details: { price } },
								parent: { subscription_item_details: { proration: true } },
							},
							...(state.extra
								? [{ price: { id: 'price_other' }, proration: true }]
								: []),
						],
					},
				})
			case '/v1/subscriptions/sub_1':
				if (init.method === 'GET') return Response.json(subscription())
				if (init.method === 'DELETE') {
					state.status = 'canceled'
					return Response.json(subscription())
				}
				updates.push({
					key: new Headers(init.headers).get('idempotency-key'),
					form,
				})
				if (state.decline)
					return Response.json(
						{ error: { code: 'card_declined' } },
						{ status: 402 },
					)
				if (form.has('cancel_at_period_end'))
					state.canceling = form.get('cancel_at_period_end') === 'true'
				else state.packs = Number(form.get('items[0][quantity]'))
				return Response.json(subscription())
			default:
				throw new Error('Unexpected request')
		}
	})
	vi.stubGlobal('fetch', fetchStub)
	return {
		sqlite,
		ctx,
		orgId,
		subscription,
		previews,
		checkouts,
		portals,
		periodEnd,
		event: (type = 'customer.subscription.updated', id = 'sub_1') =>
			handleStorageEvent(env, type, {
				id,
				customer,
				metadata: { [storageOrgKey]: orgId },
			}),
		updates,
		state,
		fetchStub,
		quota: () => readFileStorageQuota(db, 10_000_000_000, orgId),
	}
}

type Fixture = Awaited<ReturnType<typeof fixture>>
async function change(f: Fixture, quantity: number) {
	const quote = await quoteStorage(f.ctx, quantity)
	if (quote.action === 'checkout')
		throw new Error('Expected a change to existing storage')
	return quote
}

test('opening credit purchases never opens storage checkout', async () => {
	const f = await fixture()
	delete f.ctx.env.FILE_STORAGE_PURCHASES_ENABLED
	setPaidPurchasesClosed(false)
	expect((await readStoragePlan(f.ctx)).intervals).toEqual([])
	await expect(quoteStorage(f.ctx, 1)).rejects.toThrow('unavailable')
	expect(f.fetchStub).not.toHaveBeenCalled()
})

test('storage sales default to off even with prices and a webhook configured', async () => {
	const f = await fixture()
	delete f.ctx.env.FILE_STORAGE_PURCHASES_ENABLED
	expect(await readStoragePlan(f.ctx)).toMatchObject({
		baseBytes: 10_000_000_000,
		intervals: [],
		canAdd: false,
		canChange: false,
	})
	await expect(quoteStorage(f.ctx, 1, 'month')).rejects.toThrow('unavailable')
	await expect(quoteStorage(f.ctx, 1, 'year')).rejects.toThrow('unavailable')
	await expect(
		createStorageCheckoutSession(f.ctx.env, {
			orgId: f.orgId,
			priceId: 'price_space',
			interval: 'month',
			quantity: 1,
			returnUrl: 'https://kody.test/files',
			expiresAtUnix: f.periodEnd,
			idempotencyKey: 'storage',
		}),
	).rejects.toMatchObject({ status: 409 })
	expect(f.fetchStub).not.toHaveBeenCalled()
	expect((await f.quota()).packs).toBe(0)
})

test('the Stripe client refuses storage increases and restarts when the offer is closed', async () => {
	const f = await fixture('month', 1)
	f.ctx.env.FILE_STORAGE_PURCHASES_ENABLED = 'false'
	const request = {
		subscriptionId: 'sub_1',
		customerId: 'cus_1',
		storageItemId: 'si_storage',
		priceId: 'price_space',
		previous: 1,
		interval: 'month' as const,
		dueCents: 0,
		totalCents: 0,
		prorationDate: Math.floor(Date.now() / 1000),
	}
	await expect(
		updateStripeStorage(
			f.ctx.env,
			{
				...request,
				action: 'change',
				quantity: 2,
			},
			'increase',
		),
	).rejects.toMatchObject({ status: 409 })
	await expect(
		updateStripeStorage(
			f.ctx.env,
			{
				...request,
				action: 'resume',
				quantity: 1,
			},
			'resume',
		),
	).rejects.toMatchObject({ status: 409 })
	await expect(
		updateStripeStorage(
			f.ctx.env,
			{
				...request,
				action: 'change',
				previous: 2,
				quantity: 1,
				dueCents: 1,
			},
			'reduce-with-charge',
		),
	).rejects.toMatchObject({ status: 409 })
	expect(f.fetchStub).not.toHaveBeenCalled()
})

test('enabling storage cannot reopen seat checkout or sell a plan price as storage', async () => {
	const f = await fixture()
	const env = f.ctx.env
	expect(arePaidPurchasesClosed()).toBe(true)
	expect((await readStoragePlan(f.ctx)).canAdd).toBe(true)
	await expect(
		createCheckoutSession(env, {
			priceId: 'price_pro',
			clientReferenceId: f.orgId,
			metadata: { [storageOrgKey]: f.orgId },
			successUrl: 'https://kody.test/done',
			cancelUrl: 'https://kody.test/cancel',
		}),
	).rejects.toMatchObject({ status: 409 })
	const input = {
		orgId: f.orgId,
		priceId: 'price_pro',
		interval: 'month' as const,
		quantity: 1,
		returnUrl: 'https://kody.test/files',
		expiresAtUnix: f.periodEnd,
		idempotencyKey: 'storage',
	}
	await expect(createStorageCheckoutSession(env, input)).rejects.toMatchObject({
		status: 409,
	})
	env.STRIPE_FILE_STORAGE_PRICE_ID = 'price_pro'
	await expect(createStorageCheckoutSession(env, input)).rejects.toMatchObject({
		status: 409,
	})
	await expect(quoteStorage(f.ctx, 1, 'month')).rejects.toThrow('unavailable')
	expect(f.fetchStub).not.toHaveBeenCalled()
})

test('closing storage sales after review blocks increases and renewal without trapping subscribers', async () => {
	const f = await fixture('month', 2)
	const increase = await change(f, 3)
	f.ctx.env.FILE_STORAGE_PURCHASES_ENABLED = 'false'
	await expect(confirmStorage(f.ctx, increase.token)).rejects.toThrow(
		'unavailable',
	)
	expect(f.updates).toHaveLength(0)
	expect(await readStoragePlan(f.ctx)).toMatchObject({
		canAdd: false,
		canChange: true,
		packs: 2,
	})
	expect((await f.quota()).packs).toBe(2)
	await storagePaymentMethod(f.ctx)
	expect(f.portals[0]?.get('flow_data[type]')).toBe('payment_method_update')
	f.state.total = -500
	await confirmStorage(f.ctx, (await change(f, 1)).token)
	expect((await f.quota()).packs).toBe(1)
	await confirmStorage(f.ctx, (await change(f, 0)).token)
	expect(f.state.canceling).toBe(true)
	await expect(quoteStorage(f.ctx, 1)).rejects.toThrow('unavailable')
	expect(f.updates).toHaveLength(2)
	expect((await f.quota()).packs).toBe(1)
})

test.each(['month', 'year'] as const)(
	'a free workspace can buy %s storage without a seat plan, and only paid storage counts',
	async (interval) => {
		const f = await fixture(interval)
		expect(await readStoragePlan(f.ctx)).toMatchObject({
			baseBytes: 10_000_000_000,
			canAdd: true,
			canChange: false,
			packs: 0,
		})
		expect(f.fetchStub).not.toHaveBeenCalled()
		const checkout = await quoteStorage(f.ctx, 2, interval)
		expect(checkout).toMatchObject({
			action: 'checkout',
			url: 'https://checkout.stripe.com/cs_1',
			quantity: 2,
			includedBytes: 210_000_000_000,
			interval,
		})
		const form = f.checkouts[0]!
		expect(form.get('line_items[0][price]')).toBe(
			interval === 'month' ? 'price_space' : 'price_space_annual',
		)
		expect(form.get('line_items[0][quantity]')).toBe('2')
		expect(form.has('customer')).toBe(false)
		expect(form.has('metadata[kody_plan]')).toBe(false)
		expect(form.has('metadata[kody_org_id]')).toBe(false)
		expect(
			[...form.keys()].some((key) => key.includes('metadata][kody_')),
		).toBe(false)
		expect(form.get('metadata[kody.files.org_id]')).toBe(f.orgId)
		expect(form.get('subscription_data[metadata][kody.files.org_id]')).toBe(
			f.orgId,
		)
		expect(form.get('success_url')).toMatch(
			/\/@file-billing\/-\/files\?storage=complete$/,
		)
		expect((await f.quota()).packs).toBe(0)
		await f.event('checkout.session.completed', 'cs_1')
		expect((await f.quota()).packs).toBe(0)
		f.state.complete = true
		await f.event('checkout.session.completed', 'cs_1')
		expect((await f.quota()).packs).toBe(0)
		f.state.paid = true
		await f.event('checkout.session.async_payment_succeeded', 'cs_1')
		expect((await f.quota()).includedBytes).toBe(210_000_000_000)
		await f.event('checkout.session.completed', 'cs_1')
		expect((await f.quota()).packs).toBe(2)
		expect(
			f.sqlite
				.prepare(
					'SELECT stripe_customer_id,stripe_price_id,stripe_plan,stripe_credits_eligible FROM orgs WHERE id=?',
				)
				.get(f.orgId),
		).toMatchObject({
			stripe_customer_id: null,
			stripe_price_id: null,
			stripe_plan: null,
			stripe_credits_eligible: 0,
		})
	},
)

test('Checkout return can settle before the webhook, without crediting superseded sessions', async () => {
	const f = await fixture()
	await quoteStorage(f.ctx, 1)
	await quoteStorage(f.ctx, 3)
	expect(f.checkouts).toHaveLength(2)
	f.state.paid = f.state.complete = true
	await f.event('checkout.session.completed', 'cs_1')
	expect((await f.quota()).packs).toBe(0)
	expect(await readStoragePlan(f.ctx)).toMatchObject({
		packs: 3,
		canChange: true,
	})
	expect((await f.quota()).packs).toBe(3)
})

test('only one simultaneous checkout can publish a link', async () => {
	const f = await fixture()
	const results = await Promise.allSettled([
		quoteStorage(f.ctx, 1),
		quoteStorage(f.ctx, 2),
	])
	expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
	expect((await f.quota()).packs).toBe(0)
})

test.each([
	{
		meter: 'executes',
		metric: 'execute',
		cap: monthlySafetyCapPlanLimits.maxExecutesPerMonth,
	},
	{
		meter: 'durable_object_rows_read',
		metric: 'durable_object_rows_read',
		cap: monthlySafetyCapPlanLimits.maxDurableObjectRowsReadSafetyCapPerMonth,
	},
])(
	'Standard keeps its $meter cap after checkout and its extra storage across a monthly reset',
	async ({ meter, metric, cap }) => {
		const f = await fixture('month', 0, 'standard')
		f.sqlite
			.prepare(
				`INSERT INTO usage_rollups
				(user_id,metric,month,event_count,total_duration_ms,total_cpu_ms)
				VALUES (?, ?, '2026-12', ?, 0, 0)`,
			)
			.run(f.orgId, metric, cap)
		consoleWarn.mockImplementation(() => {})
		// D1 enforces these caps when no live usage counter is available.
		// A sampled rollup alone cannot establish an exact credit balance.
		const checkCap = async (now: Date) => {
			const db = createD1FromSqlite(f.sqlite)
			await assertWithinMonthlySafetyCaps({
				db,
				orgId: f.orgId,
				entitlement: await getUserEntitlement(db, {
					userId: f.orgId,
					email: null,
				}),
				overridesLive: true,
				surface: 'compute_include',
				now,
			})
		}
		const checkStop = () =>
			expect(checkCap(new Date('2026-12-31T23:59:59Z'))).rejects.toMatchObject({
				details: {
					code: 'monthly_safety_cap_reached',
					meter,
					current: cap,
					cap,
				},
			})
		await checkStop()
		expect((await f.quota()).includedBytes).toBe(10_000_000_000)
		await quoteStorage(f.ctx, 1)
		f.state.complete = f.state.paid = true
		await f.event('checkout.session.completed', 'cs_1')
		expect((await f.quota()).includedBytes).toBe(110_000_000_000)
		await checkStop()
		await checkCap(new Date('2027-01-01T00:00:00Z'))
		expect((await f.quota()).includedBytes).toBe(110_000_000_000)
	},
)

test('buying storage and receiving the same payment twice leave prepaid credits and auto-refill unchanged', async () => {
	const f = await fixture()
	const now = new Date().toISOString()
	f.sqlite
		.prepare(
			`INSERT INTO credit_wallets
		 (user_id, balance_micro_usd, auto_refill_enabled, auto_refill_threshold_cents, auto_refill_amount_cents, created_at, updated_at)
		 VALUES (?, 12500000, 1, 500, 2500, ?, ?)`,
		)
		.run(f.orgId, now, now)
	const wallet = () => readCreditWallet(f.ctx.env.APP_DB, f.orgId)
	const before = await wallet()
	await quoteStorage(f.ctx, 1)
	f.state.paid = f.state.complete = true
	await f.event('checkout.session.completed', 'cs_1')
	await f.event('checkout.session.completed', 'cs_1')
	expect((await f.quota()).includedBytes).toBe(110_000_000_000)
	expect(await wallet()).toEqual(before)
	expect(
		f.sqlite
			.prepare('SELECT id FROM credit_ledger_entries WHERE user_id=?')
			.all(f.orgId),
	).toEqual([])
})

test('the plan listing ignores storage when Stripe returns an invoice ID', async () => {
	const f = await fixture('month', 2)
	f.fetchStub.mockResolvedValueOnce(
		Response.json({
			data: [{ ...f.subscription(), latest_invoice: 'in_1' }],
			has_more: false,
		}),
	)
	const listed = await listSubscriptions(f.ctx.env, 'cus_1')
	expect(listed).toHaveLength(1)
	expect(isKodySubscription(f.ctx.env, listed[0]!)).toBe(false)
	expect(selectKodyPlanRetainingSubscriptions(f.ctx.env, listed)).toEqual([])
})

test('changing seats, credit eligibility or plans leaves storage alone', async () => {
	const f = await fixture('month', 2)
	const before = await f.quota()
	f.sqlite
		.prepare(
			"UPDATE orgs SET stripe_plan='pro',stripe_customer_id='cus_pro',stripe_price_id='price_pro',stripe_credits_eligible=1,comped_seats=17 WHERE id=?",
		)
		.run(f.orgId)
	expect(await f.quota()).toEqual(before)
	expect(
		await handleStorageEvent(f.ctx.env, 'customer.subscription.deleted', {
			id: 'sub_pro',
			customer: 'cus_pro',
			metadata: { kody_org_id: f.orgId },
		}),
	).toBe(false)
	expect(
		await handleStorageEvent(f.ctx.env, 'invoice.paid', {
			customer: 'cus_pro',
		}),
	).toBe(false)
	f.sqlite
		.prepare(
			'UPDATE orgs SET stripe_plan=NULL,stripe_customer_id=NULL,stripe_price_id=NULL,stripe_credits_eligible=0 WHERE id=?',
		)
		.run(f.orgId)
	expect(await f.quota()).toEqual(before)
	expect(f.fetchStub).not.toHaveBeenCalled()
})

test.each(['month', 'year'] as const)(
	'a signed %s quantity change is repriced and applied once',
	async (interval) => {
		const f = await fixture(interval, 1)
		const quote = await change(f, 2)
		expect(quote).toMatchObject({
			action: 'change',
			dueCents: 500,
			quantity: 2,
			interval,
			includedBytes: 210_000_000_000,
		})
		expect(f.updates).toHaveLength(0)
		const result = await Promise.allSettled([
			confirmStorage(f.ctx, quote.token),
			confirmStorage(f.ctx, quote.token),
		])
		expect(result.some((r) => r.status === 'fulfilled')).toBe(true)
		await confirmStorage(f.ctx, quote.token)
		expect(f.updates).toHaveLength(1)
		const { key, form } = f.updates[0]!
		expect(key).toMatch(/^file-storage:/)
		expect(Object.fromEntries(form)).toEqual({
			'expand[]': 'latest_invoice',
			'items[0][id]': 'si_storage',
			'items[0][quantity]': '2',
			proration_behavior: 'always_invoice',
			proration_date: f.previews[0]!.get(
				'subscription_details[proration_date]',
			),
			payment_behavior: 'error_if_incomplete',
		})
		expect((await f.quota()).includedBytes).toBe(210_000_000_000)
	},
)

test('an external bucket prevents purchases but permits a reduction and a stop at renewal', async () => {
	const f = await fixture('month', 2)
	f.state.total = -500
	f.state.external = true
	await expect(quoteStorage(f.ctx, 3)).rejects.toThrow('Switch to Kody')
	const less = await change(f, 1)
	expect(less).toMatchObject({ dueCents: 0, totalCents: -500 })
	await confirmStorage(f.ctx, less.token)
	expect((await f.quota()).packs).toBe(1)
	const stop = await change(f, 0)
	expect(stop).toMatchObject({
		action: 'stop',
		periodEnd: f.periodEnd,
		totalCents: 0,
		dueCents: 0,
	})
	await confirmStorage(f.ctx, stop.token)
	expect(Object.fromEntries(f.updates.at(-1)!.form)).toEqual({
		'expand[]': 'latest_invoice',
		cancel_at_period_end: 'true',
	})
	expect((await f.quota()).packs).toBe(1)
	f.state.status = 'canceled'
	await f.event('customer.subscription.deleted')
	expect((await f.quota()).packs).toBe(0)
})

test('owners can resume before expiry and cannot grant capacity from an old paid period', async () => {
	const f = await fixture('month', 1)
	await confirmStorage(f.ctx, (await change(f, 0)).token)
	const resume = await change(f, 1)
	expect(resume.action).toBe('resume')
	await confirmStorage(f.ctx, resume.token)
	expect(f.state.canceling).toBe(false)
	f.sqlite.prepare('UPDATE file_storage_billing SET period_end=1').run()
	expect((await f.quota()).packs).toBe(0)
	await handleStorageEvent(f.ctx.env, 'invoice.paid', { customer: 'cus_1' })
	expect((await f.quota()).packs).toBe(1)
})

test('renewal failures suspend only extra space and payment updates target the dedicated customer', async () => {
	const f = await fixture('month', 1)
	f.state.status = 'past_due'
	await handleStorageEvent(f.ctx.env, 'invoice.payment_failed', {
		customer: 'cus_1',
	})
	expect((await f.quota()).includedBytes).toBe(10_000_000_000)
	expect((await readStoragePlan(f.ctx)).paymentRequired).toBe(true)
	await storagePaymentMethod(f.ctx)
	expect(f.portals[0]?.get('customer')).toBe('cus_1')
	expect(f.portals[0]?.get('flow_data[type]')).toBe('payment_method_update')
	f.state.status = 'active'
	await f.event()
	expect((await f.quota()).packs).toBe(1)
})

test('declines leave the allowance and release the lock', async () => {
	const f = await fixture('month', 1)
	f.state.decline = true
	consoleError.mockImplementation(() => {})
	await expect(
		confirmStorage(f.ctx, (await change(f, 2)).token),
	).rejects.toThrow('Payment failed')
	expect((await f.quota()).packs).toBe(1)
	expect(
		(await readStorageBilling(f.ctx.env.APP_DB, f.orgId))?.locked_until,
	).toBe(0)
	f.state.decline = false
	await confirmStorage(f.ctx, (await change(f, 2)).token)
	expect((await f.quota()).packs).toBe(2)
})

test('quotes expire, cannot be edited and must still match the invoice', async () => {
	const f = await fixture('month', 1)
	const { token } = await change(f, 2)
	await expect(confirmStorage(f.ctx, 'x' + token)).rejects.toThrow('expired')
	f.state.total++
	await expect(confirmStorage(f.ctx, token)).rejects.toThrow('changed')
	vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000)
	await expect(confirmStorage(f.ctx, token)).rejects.toThrow('expired')
	expect(f.updates).toEqual([])
})

test('rechecks workspace ownership before charging or opening the payment portal', async () => {
	const f = await fixture('month', 1)
	const { token } = await change(f, 2)
	f.sqlite
		.prepare("UPDATE org_memberships SET role='member' WHERE org_id=?")
		.run(f.orgId)
	await expect(confirmStorage(f.ctx, token)).rejects.toThrow('owner')
	await expect(storagePaymentMethod(f.ctx)).rejects.toThrow('owner')
	expect(f.updates).toEqual([])
})

test('turning off Files or setting an override never prevents stopping a subscription', async () => {
	const f = await fixture('month', 1)
	f.ctx.env.FILES_COLLABORATION_ENABLED = 'false'
	f.sqlite
		.prepare(
			'INSERT INTO file_storage_quota_overrides (org_id,included_bytes) VALUES (?,55)',
		)
		.run(f.orgId)
	expect((await f.quota()).includedBytes).toBe(55)
	expect(await readStoragePlan(f.ctx)).toMatchObject({
		canChange: true,
		canAdd: false,
	})
	await expect(quoteStorage(f.ctx, 2)).rejects.toThrow('unavailable')
	await confirmStorage(f.ctx, (await change(f, 0)).token)
	expect(f.state.canceling).toBe(true)
})

test('a custom allowance or missing webhook configuration prevents checkout', async () => {
	const f = await fixture()
	f.sqlite
		.prepare(
			'INSERT INTO file_storage_quota_overrides (org_id,included_bytes) VALUES (?,55)',
		)
		.run(f.orgId)
	await expect(quoteStorage(f.ctx, 1)).rejects.toThrow('unavailable')
	f.sqlite.prepare('DELETE FROM file_storage_quota_overrides').run()
	f.ctx.env.STRIPE_WEBHOOK_SECRET = ''
	await expect(quoteStorage(f.ctx, 1)).rejects.toThrow('unavailable')
	expect(f.fetchStub).not.toHaveBeenCalled()
})

test('rejects unexpected prices, other customers and workspaces, and unrelated invoice items', async () => {
	const f = await fixture()
	f.state.amount = 9999
	await expect(quoteStorage(f.ctx, 1)).rejects.toThrow('price')
	f.state.amount = 1000
	f.state.transform = true
	await expect(quoteStorage(f.ctx, 1)).rejects.toThrow('price')
	expect(f.checkouts).toHaveLength(0)
	f.state.transform = false
	await quoteStorage(f.ctx, 1)
	f.state.paid = f.state.complete = true
	f.state.foreignOrg = true
	await expect(f.event('checkout.session.completed', 'cs_1')).rejects.toThrow(
		'Unexpected Stripe',
	)
	f.state.foreignOrg = false
	f.state.foreign = true
	await expect(f.event('checkout.session.completed', 'cs_1')).rejects.toThrow(
		'customer changed',
	)
	f.state.foreign = false
	await f.event('checkout.session.completed', 'cs_1')
	f.state.extra = true
	await expect(quoteStorage(f.ctx, 2)).rejects.toThrow('invoice')
	expect(f.updates).toHaveLength(0)
})

test('deleting a free workspace closes an open checkout', async () => {
	const f = await fixture()
	await quoteStorage(f.ctx, 1)
	expect(f.checkouts[0]?.get('payment_method_types[0]')).toBe('card')
	const result = await cancelKodySubscriptionsForSoftDelete({
		env: f.ctx.env,
		ownerId: f.orgId,
	})
	expect(result).toMatchObject({ canceled: 0, failed: 0 })
	expect(f.state.expired).toBe(true)
	expect((await readStorageBilling(f.ctx.env.APP_DB, f.orgId))?.status).toBe(
		'expired',
	)
})

test('a completed checkout is canceled on deletion even before the webhook arrives', async () => {
	const f = await fixture()
	await quoteStorage(f.ctx, 1)
	f.state.complete = f.state.paid = true
	const input = { env: f.ctx.env, ownerId: f.orgId }
	expect(await cancelKodySubscriptionsForSoftDelete(input)).toMatchObject({
		canceled: 1,
		failed: 0,
	})
	expect(f.state.status).toBe('canceled')
	expect((await f.quota()).packs).toBe(0)
	expect(await cancelKodySubscriptionsForSoftDelete(input)).toMatchObject({
		canceled: 0,
		failed: 0,
	})
})

test('simultaneous returns and a webhook accept the same verified checkout', async () => {
	const f = await fixture()
	await quoteStorage(f.ctx, 1)
	f.state.complete = f.state.paid = true
	const [first, second] = await Promise.all([
		readStoragePlan(f.ctx),
		readStoragePlan(f.ctx),
		f.event('checkout.session.completed', 'cs_1'),
	])
	expect(first).toMatchObject({ packs: 1, paid: true })
	expect(second).toEqual(first)
	expect((await f.quota()).includedBytes).toBe(110_000_000_000)
})

test('an invoice ID alone cannot authorize more storage', async () => {
	const f = await fixture('month', 1)
	f.state.packs = 2
	f.fetchStub.mockResolvedValueOnce(
		Response.json({ ...f.subscription(), latest_invoice: 'in_1' }),
	)
	await expect(f.event()).rejects.toThrow('Unexpected storage subscription')
	expect((await f.quota()).packs).toBe(1)
	await f.event()
	expect((await f.quota()).packs).toBe(2)
})

test('an active subscription and a future date cannot grant an unpaid renewal', async () => {
	const f = await fixture('month', 1)
	f.state.invoiceStatus = 'draft'
	f.state.periodEnd += 30 * 86_400
	await f.event()
	expect((await f.quota()).packs).toBe(0)
	expect(await readStoragePlan(f.ctx)).toMatchObject({
		paid: false,
		awaitingPayment: true,
		canAdd: false,
	})
	await expect(quoteStorage(f.ctx, 2)).rejects.toThrow('unavailable')
	f.state.invoiceStatus = 'paid'
	await handleStorageEvent(f.ctx.env, 'invoice.paid', { customer: 'cus_1' })
	expect((await f.quota()).packs).toBe(1)
})

test('opening storage repairs a missed update without charging again', async () => {
	const f = await fixture('month', 1)
	f.state.packs = 2
	const plan = await readStoragePlan(f.ctx)
	expect(plan).toMatchObject({ packs: 2, paid: true })
	expect(f.updates).toHaveLength(0)
	expect((await f.quota()).includedBytes).toBe(210_000_000_000)
})

test('a draft automatic renewal keeps the previous space only until the first attempt or cutoff', async () => {
	const f = await fixture('month', 2)
	const paidThrough = Math.floor(Date.now() / 1000) - 60
	f.sqlite
		.prepare('UPDATE file_storage_billing SET period_end=?')
		.run(paidThrough)
	f.state.invoiceStatus = 'draft'
	f.state.invoiceReason = 'subscription_cycle'
	await f.event()
	const db = f.ctx.env.APP_DB
	const cutoff = async () =>
		(await readStorageBilling(db, f.orgId))!.renewal_grace_until
	expect(await cutoff()).toBe(paidThrough + 7200)
	expect(await f.quota()).toMatchObject({
		packs: 2,
		includedBytes: 210_000_000_000,
	})
	expect(await readStoragePlan(f.ctx)).toMatchObject({
		renewing: true,
		paid: false,
		canAdd: false,
	})
	f.state.invoiceStatus = 'open'
	await f.event()
	expect(await cutoff()).toBe(paidThrough + 7200)
	f.state.attempts = 1
	await f.event('invoice.payment_failed')
	expect(await cutoff()).toBeNull()
	expect((await f.quota()).packs).toBe(0)
	f.state.invoiceStatus = 'paid'
	await f.event('invoice.paid')
	expect((await f.quota()).packs).toBe(2)
})

test.each(['expired', 'more space', 'canceling', 'first order'] as const)(
	'renewal processing can never cover %s',
	async (reason) => {
		const f = await fixture('month', reason === 'first order' ? 0 : 1)
		if (reason === 'first order') {
			await quoteStorage(f.ctx, 1)
			f.state.complete = f.state.paid = true
		}
		f.sqlite
			.prepare(
				'UPDATE file_storage_billing SET period_end=?,cancel_at_period_end=?',
			)
			.run(
				Math.floor(Date.now() / 1000) - (reason === 'expired' ? 7201 : 60),
				reason === 'canceling' ? 1 : 0,
			)
		f.state.invoiceStatus = 'draft'
		f.state.invoiceReason = 'subscription_cycle'
		if (reason === 'more space') f.state.packs++
		await f.event()
		await f.event()
		expect((await f.quota()).packs).toBe(0)
		expect((await readStoragePlan(f.ctx)).renewing).toBe(false)
	},
)
