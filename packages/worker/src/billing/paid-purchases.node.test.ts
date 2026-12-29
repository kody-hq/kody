import { beforeEach, expect, test } from 'vitest'
import { ComputeOverageLimitError } from '#worker/entitlements/errors.ts'
import {
	canBuyCreditsForUser,
	loadAccountUsageCredits,
} from '#worker/app/account-credits-data.ts'
import { evaluateCheckoutLink } from '#worker/billing/checkout-link.ts'
import { runCreditAutoRefill } from '#worker/billing/credit-auto-refill.ts'
import { paidPurchasesClosedMessage } from '#worker/billing/paid-purchases.ts'
import { setPaidPurchasesClosed } from '#worker/test-support/paid-purchases.ts'
import {
	previewPlanTransfer,
	startPlanTransfer,
} from '#worker/billing/plan-transfer.ts'
import {
	createBillingPortalSession,
	createCheckoutSession,
	createCreditTopUpCheckoutSession,
	createOffSessionPaymentIntent,
} from '#worker/billing/stripe-client.ts'
import { usageMonthlySafetyCapLimits } from '#universal/monthly-safety-caps.ts'
import {
	resolvePlanLimits,
	hasHigherPublicPlan,
	planLimits,
	planNames,
	proCreditsPlanLimits,
} from '#universal/plans.ts'
import {
	compedSeatCapFullSql,
	MAX_FREE_ORGS_PER_USER,
} from '#worker/orgs/billing.ts'

beforeEach(() => {
	setPaidPurchasesClosed(true)
})

// None of the closed paths may reach the database or Stripe.
const untouched = new Proxy(
	{},
	{
		get(_target, key) {
			throw new Error(`closed purchase flow read env.${String(key)}`)
		},
	},
) as never

test('checkout links are refused once purchases are closed', async () => {
	const decision = await evaluateCheckoutLink({
		env: untouched,
		userId: 'user-1',
		requestForOrg: () => null,
		org: 'team',
		plan: 'pro',
		interval: 'month',
		baseUrl: 'https://kody.test',
		now: new Date('2027-01-05T00:00:00Z'),
	})
	expect(decision).toEqual({ ok: false, reason: paidPurchasesClosedMessage })
})

test('an unlinked wallet cannot auto-refill after closure', async () => {
	const outcome = await runCreditAutoRefill({
		env: untouched,
		userId: 'org-1',
		email: 'owner@example.com',
		stripeCustomerId: null,
		now: new Date('2027-01-05T00:00:00Z'),
	})
	expect(outcome).toBe('skipped')
})

test('monthly denials give reduction guidance instead of a credit upsell', () => {
	const error = new ComputeOverageLimitError({
		resource: 'unique_worker_days',
		plan: 'pro',
		limit: 2000,
		current: 2050,
		creditsStatus: 'add_credits',
	})
	expect(error.details.upgradeHint).not.toMatch(/add credits/i)
	expect(error.details.upgradeHint.length).toBeGreaterThan(0)
})

test('plan moves are blocked once purchases are closed', async () => {
	const input = {
		env: untouched,
		actorUserId: 'user-1',
		sourceOrgId: 'org-1',
		targetOrgId: 'org-2',
	}
	expect(await previewPlanTransfer(input)).toMatchObject({
		ok: false,
		reason: 'purchases_closed',
	})
	expect(
		await startPlanTransfer({
			...input,
			actorEmail: null,
			transferId: 'transfer-1',
			targetInterval: 'month',
			origin: 'https://kody.test',
		}),
	).toMatchObject({ ok: false, reason: 'purchases_closed' })
})

test('legacy subscription purchases still require switching to usage billing', () => {
	const input = {
		row: {
			plan: 'pro',
			stripe_plan: 'pro',
			stripe_credits_eligible: 1,
		} as never,
		entitlement: {
			plan: 'pro',
			ladder: 'public',
			creditWallet: 'funded',
		} as const,
		stripeCustomerId: 'cus_test',
	}
	expect(canBuyCreditsForUser(input)).toBe(false)
})

test('configured Pro prices do not reopen checkout from the usage page', async () => {
	const { credits } = await loadAccountUsageCredits({
		env: {
			APP_DB: {
				prepare: () => ({ bind: () => ({ first: async () => null }) }),
			},
			STRIPE_SECRET_KEY: 'sk_test_usage',
			STRIPE_PRO_PRICE_ID: 'price_test',
		} as unknown as Env,
		stableUserId: 'user-1',
		entitlement: { plan: 'free', ladder: 'public', creditWallet: 'none' },
		canBuyCredits: false,
		hasPaidProSubscription: false,
		computeOverage: null,
		now: new Date(),
		billingHref: '/billing',
	})
	expect(credits?.canSwitchToPro).toBe(false)
	expect(credits?.balanceMicroUsd).toBe(0)
})

test('Free carries the purchasable Pro limits and nothing upgrades', () => {
	expect(planLimits.free).toEqual({
		...proCreditsPlanLimits,
		...usageMonthlySafetyCapLimits,
	})
	for (const plan of planNames) expect(hasHigherPublicPlan(plan)).toBe(false)
	expect(MAX_FREE_ORGS_PER_USER).toBe(Number.MAX_SAFE_INTEGER)
})

test('production blocks subscriptions and unreserved credit payments', async () => {
	const closed = { message: paidPurchasesClosedMessage, status: 409 }
	await expect(
		createCheckoutSession(untouched, {
			priceId: 'price_test',
			clientReferenceId: 'org-1',
			successUrl: 'https://kody.test/ok',
			cancelUrl: 'https://kody.test/cancel',
		}),
	).rejects.toMatchObject(closed)
	await expect(
		createCreditTopUpCheckoutSession(untouched, {
			customerId: 'cus_test',
			amountCents: 1_000,
			clientReferenceId: 'org-1',
			successUrl: 'https://kody.test/ok',
			cancelUrl: 'https://kody.test/cancel',
			metadata: {},
		}),
	).rejects.toMatchObject(closed)
	await expect(
		createOffSessionPaymentIntent(untouched, {
			customerId: 'cus_test',
			paymentMethodId: 'pm_test',
			amountCents: 1_000,
			description: 'refill',
			idempotencyKey: 'key',
			metadata: {},
		}),
	).rejects.toMatchObject(closed)
	await expect(
		createBillingPortalSession(untouched, {
			customerId: 'cus_test',
			returnUrl: 'https://kody.test/billing',
			flowData: {
				type: 'subscription_update_confirm',
				subscriptionId: 'sub_test',
				subscriptionItemId: 'si_test',
				priceId: 'price_test',
				afterCompletionRedirectUrl: 'https://kody.test/billing',
			},
		}),
	).rejects.toMatchObject(closed)
})

test('every plan, ladder and overlay retains at least the included Free limits', () => {
	const free = proCreditsPlanLimits
	const below: Array<string> = []
	for (const plan of planNames) {
		for (const ladder of ['public', 'legacy'] as const) {
			const limits = resolvePlanLimits(plan, ladder, 'none')
			for (const key of Object.keys(free) as Array<keyof typeof free>) {
				if (key === 'maxExecuteCallsPerMinute') continue
				const own = limits[key]
				const floor = free[key]
				if (own === null || floor === null) continue
				const less = key === 'minJobIntervalMs' ? own > floor : own < floor
				if (less) below.push(`${plan}/${ladder}/${key}`)
			}
		}
	}
	expect(below).toEqual([])
})

test('no seat cap binds once Kody is free, so every org has unlimited members', () => {
	expect(compedSeatCapFullSql('o')).toBe('(0)')
	setPaidPurchasesClosed(false)
	expect(compedSeatCapFullSql('o')).toContain('o.comped_seats')
})
