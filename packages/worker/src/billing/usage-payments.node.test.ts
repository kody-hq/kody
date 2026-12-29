import { handleStripeWebhookRequest } from './stripe-webhooks.ts'
import { buildStripeWebhookSignatureHeader } from './stripe-webhook-signature.ts'
import {
	consoleWarn,
	consoleError,
} from '#worker/test-support/console-spies.ts'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { setPaidPurchasesClosed } from '#worker/test-support/paid-purchases.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { defaultUsageRefill } from '#universal/usage-refill.ts'
import {
	applyCreditTopUpFromCheckoutSession,
	startUsageCheckout,
} from './credit-top-ups.ts'
import {
	readUsageControls,
	reconcileUsageIntent,
	runUsageAutoRefill,
	saveUsageRefill,
} from './usage-payments.ts'
import { runCreditDebits } from './credit-debits.ts'
import type { StripePaymentIntent } from './stripe-client.ts'

const orgId = 'org-a'
const now = new Date('2026-12-29T16:00:00Z')
const january = new Date('2027-01-01T00:05:00Z')
const checkout = {
	orgId,
	amountCents: 2500,
	checkoutVersion: 0,
	now,
	creditsUrl: 'https://example.test/@a/-/usage#credits',
}
let sqlite: DatabaseSync
let env: Env
const posts: Array<{ key: string | null; form: URLSearchParams }> = []
let intent: StripePaymentIntent | null
let session: Record<string, unknown>
let fail: 'timeout' | 'decline' | 'processing' | null

beforeEach(() => {
	sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	env = {
		...createInMemoryUserMeterEnv().env,
		APP_DB: createD1FromSqlite(sqlite),
		COOKIE_SECRET: 'fixture',
		STRIPE_SECRET_KEY: 'sk_test_fixture',
		STRIPE_API_BASE_URL: 'https://stripe.example.test',
	} as unknown as Env
	sqlite.exec(
		"INSERT INTO orgs(id,slug,created_at,updated_at) VALUES ('org-a','a','now','now')",
	)
	setPaidPurchasesClosed(true)
	posts.length = 0
	intent = null
	session = {}
	fail = null
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		const path = new URL(url).pathname
		if (init.method === 'GET') {
			if (path === '/v1/payment_intents')
				return Response.json({ data: intent ? [intent] : [], has_more: false })
			if (path === '/v1/checkout/sessions/cs_one') return Response.json(session)
		}
		if (init.method !== 'POST') throw new Error('Unexpected request')
		const form = new URLSearchParams(String(init.body))
		const key = new Headers(init.headers).get('idempotency-key')
		posts.push({ key, form })
		const metadata = {
			kody_org_id: form.get('metadata[kody_org_id]')!,
			kody_usage_payment: form.get('metadata[kody_usage_payment]')!,
		}
		if (path === '/v1/checkout/sessions') {
			session = {
				id: 'cs_one',
				url: 'https://checkout.example.test',
				mode: 'payment',
				status: 'open',
				currency: 'usd',
				amount_total: 2500,
				payment_status: 'unpaid',
				customer: 'cus_one',
				client_reference_id: form.get('client_reference_id'),
				metadata: { ...metadata, kody_credit_top_up: '1' },
				payment_intent: { id: 'pi_checkout', payment_method: 'pm_one' },
			}
			if (fail === 'timeout') throw new Error('timeout')
			return Response.json(session)
		}
		if (path === '/v1/checkout/sessions/cs_one/expire')
			return Response.json({ id: 'cs_one', status: 'expired' })
		if (path !== '/v1/payment_intents') throw new Error('Unexpected POST')
		if (fail === 'decline')
			return Response.json(
				{ error: { code: 'card_declined' } },
				{ status: 402 },
			)
		intent = {
			id: 'pi_' + String(posts.length),
			customer: 'cus_one',
			status: fail === 'processing' ? 'processing' : 'succeeded',
			amount: Number(form.get('amount')),
			currency: 'usd',
			metadata,
		}
		if (fail === 'timeout') throw new Error('timeout')
		return Response.json(intent)
	})
})
afterEach(() => {
	vi.unstubAllGlobals()
	sqlite.close()
})

function card() {
	sqlite.exec(`UPDATE orgs SET stripe_customer_id='cus_one';
	INSERT INTO credit_wallets(user_id,balance_micro_usd,auto_refill_enabled,auto_refill_payment_method_id,created_at,updated_at)
	VALUES('org-a',5000000,1,'pm_one','now','now')`)
}
const customRefill = {
	thresholdCents: 501,
	targetCents: 2500,
	monthlyCapCents: 10000,
}
function optIn(version = '', settings = customRefill) {
	return saveUsageRefill({ env, orgId, now, version, settings })
}
function sweep(date = now) {
	return runUsageAutoRefill({ env, userId: orgId, now: date })
}
function balance() {
	return sqlite.prepare('SELECT balance_micro_usd FROM credit_wallets').get()
		?.balance_micro_usd
}
function ledger() {
	return sqlite
		.prepare('SELECT kind,amount_micro_usd,month FROM credit_ledger_entries')
		.all()
}
function complete() {
	return applyCreditTopUpFromCheckoutSession({
		env,
		sessionId: 'cs_one',
		expectedOrgId: orgId,
		now,
	})
}

test('first purchase creates one checkout, binds the card and credits once under webhook and redirect races', async () => {
	const results = await Promise.allSettled([
		startUsageCheckout({ env, ...checkout }),
		startUsageCheckout({ env, ...checkout }),
	])
	expect(results.some((result) => result.status === 'fulfilled')).toBe(true)
	expect(posts).toHaveLength(1)
	const { key, form } = posts[0]!
	expect(key).toBe(
		'kody-usage-checkout:' + form.get('metadata[kody_usage_payment]'),
	)
	expect(form.get('mode')).toBe('payment')
	expect(form.get('customer_creation')).toBe('always')
	expect(form.get('payment_intent_data[setup_future_usage]')).toBe(
		'off_session',
	)
	await expect(
		startUsageCheckout({ env, ...checkout, amountCents: 1000 }),
	).rejects.toThrow('Checkout changed')
	await expect(complete()).rejects.toThrow('not been paid')
	session.payment_status = 'paid'
	session.status = 'complete'
	session.amount_total = 2700
	await expect(complete()).rejects.toThrow('does not match')
	session.amount_total = 2500
	const payments = await Promise.all([complete(), complete()])
	expect(payments.filter((payment) => payment.applied)).toHaveLength(1)
	expect(balance()).toBe(25000000)
	expect(ledger()).toHaveLength(1)
	expect(await readUsageControls(env, orgId, now)).toMatchObject({
		hasCard: true,
		enabled: false,
		checkoutVersion: 1,
	})
	await expect(startUsageCheckout({ env, ...checkout })).rejects.toThrow(
		'Checkout changed',
	)
	expect(posts).toHaveLength(1)
})

test('ambiguous checkout reuses the same customer, request and key until confirmed expired', async () => {
	card()
	fail = 'timeout'
	await expect(startUsageCheckout({ env, ...checkout })).rejects.toThrow(
		'timeout',
	)
	await expect(
		startUsageCheckout({ env, ...checkout, now: january }),
	).rejects.toThrow('Unable to confirm')
	fail = null
	await startUsageCheckout({
		env,
		...checkout,
		now: new Date(now.getTime() + 60000),
		creditsUrl: 'https://other.test',
	})
	expect(posts[1]?.form.get('customer')).toBe('cus_one')
	expect(posts[1]?.form.toString()).toBe(posts[0]?.form.toString())
	expect(posts[1]?.key).toBe(posts[0]?.key)
	await startUsageCheckout({ env, ...checkout, cancel: true })
	await expect(startUsageCheckout({ env, ...checkout })).rejects.toThrow(
		'Checkout changed',
	)
	expect(ledger()).toHaveLength(0)
})

test('suggested settings are disabled until authorized and keep deposits at face value', async () => {
	card()
	expect(await readUsageControls(env, orgId, now)).toMatchObject({
		thresholdCents: 2_500,
		targetCents: 50_000,
		monthlyCapCents: 250_000,
		enabled: false,
	})
	await optIn('', defaultUsageRefill)
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=25000000')
	expect(await sweep()).toBe('skipped')
	expect(posts).toHaveLength(0)
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=24990000')
	expect(await sweep()).toBe('charged')
	expect(posts[0]?.form.get('amount')).toBe('47501')
	expect(balance()).toBe(500_000_000)
	for (let i = 0; i < 5; i++) {
		sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=0')
		expect(await sweep()).toBe('charged')
	}
	expect(posts.at(-1)?.form.get('amount')).toBe('2499')
	expect((await readUsageControls(env, orgId, now)).refilledCents).toBe(250_000)
	expect(await sweep()).toBe('skipped')
})

test('existing choices survive reads and partial refills stop at the USD card minimum', async () => {
	card()
	await expect(
		optIn('', { ...defaultUsageRefill, monthlyCapCents: 250_001 }),
	).rejects.toThrow('monthly maximum')
	await expect(
		optIn('', { ...defaultUsageRefill, monthlyCapCents: 49 }),
	).rejects.toThrow('monthly maximum')
	await expect(
		optIn('', { ...defaultUsageRefill, targetCents: 2549 }),
	).rejects.toThrow('target')
	await expect(
		optIn('', { ...defaultUsageRefill, thresholdCents: 0 }),
	).rejects.toThrow('positive')
	const settings = { ...customRefill, monthlyCapCents: 2050 }
	await optIn('', settings)
	expect(await readUsageControls(env, orgId, now)).toMatchObject({
		...settings,
		enabled: true,
	})
	expect(await sweep()).toBe('charged')
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=0')
	expect(await sweep()).toBe('charged')
	expect(posts[1]?.form.get('amount')).toBe('50')
})

test('concurrent refills require fresh consent, round up to target and cap partial charges by UTC month', async () => {
	card()
	expect(await sweep()).toBe('skipped')
	expect(await readUsageControls(env, orgId, now)).toMatchObject({
		...defaultUsageRefill,
		enabled: false,
	})
	const version = await optIn()
	await expect(optIn()).rejects.toThrow('Refresh')
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=5010001')
	expect(await sweep()).toBe('skipped')
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=4999999')
	await Promise.all([sweep(), sweep(), sweep()])
	expect(posts).toHaveLength(1)
	expect(posts[0]?.key).toBe(
		'kody-usage-refill:' + intent?.metadata?.kody_usage_payment,
	)
	expect(posts[0]?.form.get('amount')).toBe('2001')
	expect(balance()).toBe(25009999)
	await optIn(version, { ...customRefill, monthlyCapCents: 2101 })
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=5000000')
	expect(await sweep()).toBe('charged')
	expect(posts[1]?.form.get('amount')).toBe('100')
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=0')
	expect(await sweep()).toBe('skipped')
	expect(await sweep(january)).toBe('charged')
	expect(posts[2]?.form.get('amount')).toBe('2101')
	expect(ledger()).toHaveLength(3)
})

test('an ambiguous payment occupies the slot past disable and month rollover and heals exactly once', async () => {
	consoleWarn.mockImplementation(() => {})
	card()
	const version = await optIn()
	fail = 'timeout'
	expect(await sweep()).toBe('pending')
	await expect(optIn(version)).rejects.toThrow('Refresh')
	await saveUsageRefill({ env, orgId, now, version, settings: null })
	expect(consoleWarn).toHaveBeenCalledTimes(1)
	const paid = intent!
	intent = null
	expect(await sweep(january)).toBe('pending')
	await reconcileUsageIntent(
		env.APP_DB,
		{ ...paid, customer: 'cus_other' },
		january,
	)
	expect(ledger()).toHaveLength(0)
	intent = paid
	await Promise.all([
		sweep(january),
		reconcileUsageIntent(env.APP_DB, paid, january),
	])
	expect(await sweep(january)).toBe('skipped')
	expect(posts).toHaveLength(1)
	expect(ledger()).toEqual([
		{ kind: 'auto_refill', amount_micro_usd: 20000000, month: '2026-12' },
	])
	expect(balance()).toBe(25000000)
})

test('ledger failure rolls back the paid claim, allowing read-only recovery', async () => {
	card()
	await optIn()
	sqlite.exec(
		"CREATE TRIGGER reject_credit BEFORE INSERT ON credit_ledger_entries BEGIN SELECT RAISE(ABORT,'write failed'); END",
	)
	await expect(sweep()).rejects.toThrow('write failed')
	expect(balance()).toBe(5000000)
	sqlite.exec('DROP TRIGGER reject_credit')
	expect(await sweep()).toBe('charged')
	expect(posts).toHaveLength(1)
	expect(balance()).toBe(25000000)
})

test('declines require new authorization and an in-flight payment never starts a second charge', async () => {
	consoleWarn.mockImplementation(() => {})
	consoleError.mockImplementation(() => {})
	card()
	await optIn()
	fail = 'decline'
	expect(await sweep()).toBe('failed')
	expect(consoleWarn).toHaveBeenCalledTimes(1)
	expect(consoleError).toHaveBeenCalledTimes(1)
	expect(await sweep(january)).toBe('skipped')
	const settings = await readUsageControls(env, orgId, now)
	expect(settings).toMatchObject({ enabled: false, failed: true })
	await optIn(settings.version)
	fail = 'processing'
	expect(await sweep()).toBe('pending')
	expect(await sweep()).toBe('pending')
	expect(posts).toHaveLength(2)
	expect(ledger()).toHaveLength(0)
})

test('the debit sweep refills a free wallet only below the threshold', async () => {
	card()
	await optIn()
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=5010000')
	expect(await runCreditDebits({ env, now })).toMatchObject({
		failed: 0,
		autoRefilled: 0,
	})
	expect(posts).toHaveLength(0)
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=5000000')
	const result = await runCreditDebits({ env, now })
	expect(result).toMatchObject({ failed: 0, autoRefilled: 1 })
	expect(balance()).toBe(25000000)
})

test.each([
	"stripe_plan='pro'",
	"plan='max'",
	"plan='pro'",
	"second_agent_standard_gift_expires_at='2027-01-29'",
	"referral_standard_credit_expires_at='2027-01-29'",
	"deleting_at='2026-01-01'",
])('blocks purchases and auto-refills after %s', async (change) => {
	card()
	await optIn()
	sqlite.exec('UPDATE orgs SET ' + change)
	await expect(startUsageCheckout({ env, ...checkout })).rejects.toThrow(
		'Checkout changed',
	)
	expect(await sweep()).toBe('skipped')
	expect(posts).toHaveLength(0)
})

async function deliver(type: string, object: unknown) {
	const secret = 'test-only-webhook'
	const rawBody = JSON.stringify({ id: 'evt_' + type, type, data: { object } })
	const signature = await buildStripeWebhookSignatureHeader({
		secret,
		rawBody,
		timestamp: Math.floor(now.valueOf() / 1000),
	})
	return handleStripeWebhookRequest({
		env: { ...env, STRIPE_WEBHOOK_SECRET: secret },
		request: new Request('https://example.test/webhooks/stripe', {
			method: 'POST',
			headers: { 'stripe-signature': signature },
			body: rawBody,
		}),
		now,
	})
}

test('one pending checkout blocks automatic payment and a signed event recovers a lost response', async () => {
	card()
	await optIn()
	fail = 'timeout'
	await expect(startUsageCheckout({ env, ...checkout })).rejects.toThrow(
		'timeout',
	)
	expect(await sweep()).toBe('skipped')
	session.payment_status = 'paid'
	session.status = 'complete'
	session.payment_intent = { id: 'pi_checkout', payment_method: 'pm_changed' }
	expect((await deliver('checkout.session.completed', session)).status).toBe(
		200,
	)
	expect(
		(await deliver('checkout.session.completed', session)).body.duplicate,
	).toBe(true)
	expect((await complete()).applied).toBe(false)
	expect(balance()).toBe(30000000)
	expect((await readUsageControls(env, orgId, now)).enabled).toBe(false)
	expect(posts).toHaveLength(1)
})

test('payment intent events resolve an ambiguous request and ignore a late failure', async () => {
	consoleWarn.mockImplementation(() => {})
	card()
	await optIn()
	fail = 'timeout'
	expect(await sweep()).toBe('pending')
	expect(consoleWarn).toHaveBeenCalledTimes(1)
	await expect(startUsageCheckout({ env, ...checkout })).rejects.toThrow(
		'Checkout changed',
	)
	expect((await deliver('payment_intent.succeeded', intent)).status).toBe(200)
	expect(
		(
			await deliver('payment_intent.payment_failed', {
				...intent,
				status: 'requires_payment_method',
			})
		).status,
	).toBe(200)
	expect((await readUsageControls(env, orgId, now)).enabled).toBe(true)
	expect(balance()).toBe(25000000)
	expect(posts).toHaveLength(1)
})

test('automatic payment never collects legacy debt, charges another customer or exceeds the last chargeable cent', async () => {
	card()
	await optIn('', { ...customRefill, monthlyCapCents: 2049 })
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=-1')
	expect(await sweep()).toBe('skipped')
	sqlite.exec(
		"UPDATE credit_wallets SET balance_micro_usd=5000000; UPDATE orgs SET stripe_customer_id='cus_other'",
	)
	expect(await sweep()).toBe('skipped')
	sqlite.exec("UPDATE orgs SET stripe_customer_id='cus_one'")
	expect(await sweep()).toBe('charged')
	sqlite.exec('UPDATE credit_wallets SET balance_micro_usd=5000000')
	expect(await sweep()).toBe('skipped')
	expect(posts).toHaveLength(1)
	expect(posts[0]?.form.get('amount')).toBe('2000')
})
