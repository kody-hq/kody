import { env } from 'cloudflare:test'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { microUsdPerCent as cent } from '#universal/credits.ts'
import { setPaidPurchasesClosed } from '#worker/test-support/paid-purchases.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensureCreditWalletTestSchema } from './test-schema.ts'
import { retiredStandardPriceIds } from './billing-config.ts'
import {
	allocateCredits,
	freePlanMigrationPage,
} from './free-plan-migration.ts'

const db = env.APP_DB
const testEnv = { ...env, APP_DB: db, STRIPE_SECRET_KEY: 'sk_test_migration' }
const now = new Date('2026-12-15T00:00:00Z')
const seconds = now.getTime() / 1000
const approval = { execute: true, confirm: 'migrate-paid-to-free' }
const walletPhase = { phase: 'wallets' } as const
const subscriptionPhase = { phase: 'subscriptions' } as const

beforeEach(async () => {
	setPaidPurchasesClosed(true)
	await ensureCreditWalletTestSchema(db)
	await db.batch([
		db.prepare('DELETE FROM credit_ledger_entries'),
		db.prepare('DELETE FROM credit_wallets'),
	])
})
afterEach(() => {
	vi.unstubAllGlobals()
	setPaidPurchasesClosed(false)
})

async function seed(customer: string | null) {
	const username = `org-${crypto.randomUUID().slice(0, 8)}`
	const email = `${username}@example.com`
	const id = testStableUserIdFromEmail(email)
	await db
		.prepare(
			`INSERT INTO users (username,email,password_hash,stable_user_id) VALUES (?,?,?,?)`,
		)
		.bind(username, email, 'not-a-password', id)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId: id,
		username,
		plan: 'pro',
		stripeCustomerId: customer,
		createdAt: now.toISOString(),
	})
	return id
}

function stripe(
	handler: (
		url: URL,
		method: string,
		form: URLSearchParams,
		headers: Headers,
	) => unknown,
) {
	const writes: Array<string> = []
	vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit) => {
		const url = new URL(input)
		const method = init.method ?? 'GET'
		if (method !== 'GET') writes.push(`${method} ${url.pathname}`)
		return Response.json(
			handler(
				url,
				method,
				new URLSearchParams(String(init.body)),
				new Headers(init.headers),
			),
		)
	})
	return writes
}

test('requires both approval and closed purchases before touching Stripe', async () => {
	await expect(
		freePlanMigrationPage(testEnv, { ...subscriptionPhase, execute: true }),
	).rejects.toThrow('explicitly confirm')
	setPaidPurchasesClosed(false)
	await expect(
		freePlanMigrationPage(testEnv, { ...walletPhase, ...approval }),
	).rejects.toThrow('Close purchases')
})

test('spends grants before paid credits without converting later grants into refunds', () => {
	const entry = (id: string, kind: string, amount: number) => ({
		id,
		kind,
		amount_micro_usd: amount * cent,
		stripe_reference: kind === 'top_up' ? `pi_${id}` : null,
	})
	const rows = [
		entry('a', 'top_up', 100),
		entry('b', 'admin_grant', 40),
		entry('c', 'debit', -110),
		entry('d', 'admin_grant', 80),
	]
	expect(allocateCredits(rows, 110 * cent)).toMatchObject({
		house: 80 * cent,
		paid: [{ remaining: 30 * cent }],
	})
	expect(() => allocateCredits(rows, 0)).toThrow('Ledger and wallet differ')
	expect(() =>
		allocateCredits([{ ...rows[0]!, stripe_reference: null }], 100 * cent),
	).toThrow('Unreconciled')
})

test('reads beyond the first 500 entries and clears house credits without Stripe', async () => {
	const id = await seed(null)
	await db
		.prepare(
			`INSERT INTO credit_wallets(user_id,balance_micro_usd,created_at,updated_at) VALUES (?,501,?,?)`,
		)
		.bind(id, now.toISOString(), now.toISOString())
		.run()
	await db
		.prepare(`WITH RECURSIVE grants(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM grants WHERE n<501)
	INSERT INTO credit_ledger_entries(id,user_id,kind,amount_micro_usd,created_at)
	SELECT 'grant-'||n,?,'admin_grant',1,'2026-12-15T00:00:01.000Z' FROM grants`)
		.bind(id)
		.run()
	const fetch = vi.fn()
	vi.stubGlobal('fetch', fetch)
	const preview = await freePlanMigrationPage(testEnv, walletPhase, now)
	expect(preview.totals).toMatchObject({
		ledgerEntries: 501,
		paidRefundCents: 0,
		houseMicroUsd: 501,
	})
	await freePlanMigrationPage(testEnv, { ...walletPhase, ...approval }, now)
	expect(
		(await freePlanMigrationPage(testEnv, { ...walletPhase, ...approval }, now))
			.totals,
	).toMatchObject({ ledgerEntries: 502, houseMicroUsd: 0 })
	expect(fetch).not.toHaveBeenCalled()
})

test('a non-subscriber gets paid credit back once even after a lost refund response', async () => {
	const id = await seed(null)
	await db
		.prepare(
			`INSERT INTO credit_wallets(user_id,balance_micro_usd,created_at,updated_at) VALUES (?,?,?,?)`,
		)
		.bind(id, 600 * cent, now.toISOString(), now.toISOString())
		.run()
	await db
		.prepare(`INSERT INTO credit_ledger_entries(id,user_id,kind,amount_micro_usd,stripe_reference,created_at)
	VALUES ('payment',?1,'top_up',?2,'cs_paid','2026-12-01'),('grant',?1,'admin_grant',?3,NULL,'2026-12-02')`)
		.bind(id, 500 * cent, 100 * cent)
		.run()
	const refunds: Array<{
		status: string
		id: string
		amount: number
		currency: string
		metadata: Record<string, string | null>
	}> = []
	const refundKeys: Array<string | null> = []
	const writes = stripe((url, method, form, headers) => {
		if (url.pathname === '/v1/checkout/sessions/cs_paid')
			return {
				id: 'cs_paid',
				mode: 'payment',
				status: 'complete',
				payment_status: 'paid',
				amount_total: 500,
				currency: 'usd',
				customer: null,
				client_reference_id: null,
				payment_intent: { id: 'pi_paid', payment_method: null },
			}
		if (url.pathname === '/v1/payment_intents/pi_paid')
			return {
				id: 'pi_paid',
				status: 'succeeded',
				currency: 'usd',
				amount_received: 500,
				metadata: { kody_credit_top_up: '1', kody_org_id: id },
			}
		if (url.pathname === '/v1/refunds') {
			if (method === 'GET') return { has_more: false, data: refunds }
			expect(form.get('amount')).toBe('500')
			refundKeys.push(headers.get('idempotency-key'))
			refunds.push({
				id: `re_${refunds.length}`,
				amount: 500,
				currency: 'usd',
				status: 'succeeded',
				metadata: {
					kody_free_plan_migration: form.get(
						'metadata[kody_free_plan_migration]',
					),
				},
			})
			throw new Error('lost response')
		}
		throw new Error(url.pathname)
	})
	const preview = await freePlanMigrationPage(testEnv, walletPhase, now)
	expect(preview).toMatchObject({
		execute: false,
		next: null,
		totals: {
			ledgerEntries: 2,
			paidRefundCents: 500,
			houseMicroUsd: 100 * cent,
		},
	})
	expect(writes).toEqual([])
	const balance = () =>
		db
			.prepare('SELECT balance_micro_usd FROM credit_wallets WHERE user_id=?')
			.bind(id)
			.first('balance_micro_usd')
	expect(await balance()).toBe(600 * cent)
	const run = () =>
		freePlanMigrationPage(testEnv, { ...walletPhase, ...approval }, now)
	await expect(run()).rejects.toThrow('lost response')
	expect(await balance()).toBe(0)
	expect((await run()).totals).toMatchObject({
		paidRefundCents: 0,
		houseMicroUsd: 0,
		ledgerEntries: 4,
	})
	expect(writes).toEqual(['POST /v1/refunds'])
	const [prior] = refunds
	if (!prior) throw new Error('Expected Stripe refund')
	prior.status = 'pending'
	await expect(run()).rejects.toThrow('Check prior credit refund')
	expect(writes).toHaveLength(1)
	prior.status = 'failed'
	await expect(run()).rejects.toThrow('lost response')
	expect((await run()).totals.paidRefundCents).toBe(0)
	expect(writes).toHaveLength(2)
	expect(refundKeys[0]).toBeTruthy()
	expect(refundKeys[1]).toBe(`${refundKeys[0]}:retry:1`)
	expect(
		await db.prepare('SELECT plan FROM orgs WHERE id=?').bind(id).first('plan'),
	).toBe('free')
})

test('preview flags past due and price-only subscriptions without canceling them', async () => {
	const id = await seed('cus_blocked')
	const base = { customer: 'cus_blocked', cancel_at: null, items: { data: [] } }
	const writes = stripe(() => ({
		has_more: false,
		data: [
			{
				...base,
				id: 'sub_past',
				status: 'past_due',
				metadata: { kody_org_id: id },
			},
			{
				...base,
				id: 'sub_price',
				status: 'active',
				items: { data: [{ price: { id: retiredStandardPriceIds[0] } }] },
			},
		],
	}))
	const preview = await freePlanMigrationPage(testEnv, subscriptionPhase, now)
	expect(preview.rows.map((row) => row.subscription)).toEqual([
		'sub_past',
		'sub_price',
	])
	expect(preview.rows.every((row) => row.blocker)).toBe(true)
	await expect(
		freePlanMigrationPage(testEnv, { ...subscriptionPhase, ...approval }, now),
	).rejects.toThrow('outside migration scope')
	expect(writes).toEqual([])
})

test('prorates the latest amount paid, skips other products, cancels trials and fully discounted invoices without refunds', async () => {
	const id = await seed('cus_test')
	const base = {
		status: 'active',
		customer: 'cus_test',
		metadata: { kody_org_id: id },
		items: { data: [] },
		cancel_at: null,
	}
	const notes: Array<unknown> = []
	const writes = stripe((url, method, form) => {
		switch (url.pathname) {
			case '/v1/subscriptions':
				return {
					has_more: true,
					data: [
						{ ...base, id: 'sub_paid', latest_invoice: 'in_paid' },
						{ ...base, id: 'sub_trial', status: 'trialing' },
						{ ...base, id: 'sub_promo', latest_invoice: 'in_zero' },
						{ ...base, id: 'sub_other', metadata: {} },
					],
				}
			case '/v1/invoices/in_zero':
			case '/v1/invoices/in_paid':
				return {
					id: url.pathname.split('/').at(-1),
					currency: 'usd',
					amount_paid: url.pathname.endsWith('zero') ? 0 : 800,
					lines: {
						has_more: false,
						data: [
							{
								id: 'il_test',
								amount: 2000,
								period: { start: seconds - 100, end: seconds + 100 },
							},
						],
					},
				}
			case '/v1/credit_notes/preview':
				return {
					currency: 'usd',
					total: Number(url.searchParams.get('lines[0][amount]')),
				}
			case '/v1/credit_notes': {
				if (method === 'GET') return { has_more: false, data: notes }
				expect(form.get('refund_amount')).toBe('400')
				const note = {
					id: 'cn_test',
					invoice: 'in_paid',
					currency: 'usd',
					status: 'issued',
					total: 400,
					metadata: { kody_free_plan_migration: '1' },
				}
				notes.push(note)
				return note
			}
			default:
				if (method === 'DELETE')
					return { id: url.pathname.split('/').at(-1), status: 'canceled' }
				throw new Error(url.pathname)
		}
	})
	const preview = await freePlanMigrationPage(testEnv, subscriptionPhase, now)
	expect(preview.next).toBe('sub_other')
	expect(preview.rows.map((r) => r.subscriptionRefundCents)).toEqual([
		400, 0, 0,
	])
	expect(preview.totals.subscriptionRefundCents).toBe(400)
	expect(writes).toEqual([])
	await freePlanMigrationPage(
		testEnv,
		{ ...subscriptionPhase, ...approval },
		now,
	)
	expect(writes).toEqual([
		'POST /v1/credit_notes',
		'DELETE /v1/subscriptions/sub_paid',
		'DELETE /v1/subscriptions/sub_trial',
		'DELETE /v1/subscriptions/sub_promo',
	])
	expect(
		(await freePlanMigrationPage(testEnv, subscriptionPhase, now)).totals
			.subscriptionRefundCents,
	).toBe(0)
})
