import { DatabaseSync } from 'node:sqlite'
import { runInNewContext } from 'node:vm'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import type * as StripeClient from '#worker/billing/stripe-client.ts'
import { StripeApiError } from '#worker/billing/stripe-client.ts'
import { loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { consoleError } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import {
	blackFridayCopy,
	blackFridayCountdownAttribute,
	blackFridayDismissStorageKey,
	blackFridayEndsAtMs,
	blackFridayHiddenAttribute,
	blackFridayPrePaintScript,
	formatBlackFridayCountdown,
} from './offer.ts'

const mocks = vi.hoisted(() => ({
	getCheckoutSession: vi.fn<typeof StripeClient.getCheckoutSession>(),
	expireCheckoutSession: vi.fn<typeof StripeClient.expireCheckoutSession>(),
	createCheckoutSession:
		vi.fn<(...args: Array<unknown>) => Promise<{ id: string; url: string }>>(),
	listSubscriptions:
		vi.fn<(...args: Array<unknown>) => Promise<Array<unknown>>>(),
	findActivePromotionCode:
		vi.fn<(env: unknown, code: string) => Promise<unknown>>(),
}))

vi.mock('#worker/billing/stripe-client.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof StripeClient>()
	return {
		...actual,
		getCheckoutSession: mocks.getCheckoutSession,
		expireCheckoutSession: mocks.expireCheckoutSession,
		createCheckoutSession: (...args: Array<unknown>) =>
			mocks.createCheckoutSession(...args),
		listSubscriptions: (...args: Array<unknown>) =>
			mocks.listSubscriptions(...args),
		findActivePromotionCode: (env: unknown, code: string) =>
			mocks.findActivePromotionCode(env, code),
	}
})

const { startWebsiteCheckout } = await import('#app/handlers/org-billing.ts')
const { loadBlackFridayBanner } = await import('./server.ts')

const duringSale = new Date('2026-12-01T09:00:00-08:00')
const saleEnd = new Date(blackFridayEndsAtMs)
const seededAt = '2026-01-01T00:00:00.000Z'
const stripeExpiresAt = 1_796_457_599

/** Ada owns her personal org and `acme`; Bob is a plain member of `acme`. */
const people = {
	ada: { id: 9, personId: 'person-ada' },
	bob: { id: 10, personId: 'person-bob' },
} as const
type Person = keyof typeof people

let sqlite: DatabaseSync
let env: Env

/** The two live Stripe promotion codes, as Stripe returns them. */
function stripeCodes(overrides: Record<string, unknown> = {}) {
	const code = (id: string, interval: 'month' | 'year') => ({
		id,
		active: true,
		expires_at: stripeExpiresAt,
		max_redemptions: null,
		times_redeemed: 0,
		metadata: {
			kody_interval: interval,
			kody_claim_scope: 'campaign',
			kody_campaign: 'blackfriday-2026',
		},
		...overrides,
	})
	mocks.findActivePromotionCode.mockImplementation(async (_env, name) =>
		name === 'BLACKFRIDAY-YEARLY'
			? code('promo_yearly', 'year')
			: name === 'BLACKFRIDAY-MONTHLY'
				? code('promo_monthly', 'month')
				: null,
	)
}

beforeEach(async () => {
	vi.useFakeTimers({ now: duringSale, toFake: ['Date'] })
	vi.clearAllMocks()
	sqlite = new DatabaseSync(':memory:')
	const db = createD1FromSqlite(sqlite)
	await ensureUsersTestSchema({ db })
	for (const [username, person] of Object.entries(people)) {
		sqlite
			.prepare(
				`INSERT INTO users (id, username, email, password_hash, stable_user_id)
				 VALUES (?, ?, ?, 'x', ?)`,
			)
			.run(person.id, username, `${username}@example.com`, person.personId)
		sqlite
			.prepare(
				`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
				 VALUES (?, ?, NULL, ?, ?)`,
			)
			.run(person.personId, username, seededAt, seededAt)
		sqlite
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, 'owner', ?)`,
			)
			.run(person.personId, person.personId, seededAt)
	}
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
			 VALUES ('org-acme', 'acme', 'Acme', ?, ?)`,
		)
		.run(seededAt, seededAt)
	for (const [person, role] of [
		['ada', 'owner'],
		['bob', 'member'],
	] as const) {
		sqlite
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES ('org-acme', ?, ?, ?)`,
			)
			.run(people[person].personId, role, seededAt)
	}
	env = {
		COOKIE_SECRET: 'test-cookie-secret-0123456789abcdef0123456789',
		STRIPE_SECRET_KEY: 'sk_test_secret',
		STRIPE_PRO_PRICE_ID: 'price_pro',
		STRIPE_PRO_YEARLY_PRICE_ID: 'price_pro_yearly',
		APP_DB: db,
	} as unknown as Env
	let checkoutCount = 0
	mocks.createCheckoutSession.mockImplementation(async () => {
		const id = checkoutCount++ === 0 ? 'cs_test' : `cs_test_${checkoutCount}`
		return { id, url: `https://checkout.stripe.com/c/pay/${id}` }
	})
	mocks.getCheckoutSession.mockImplementation(async (_env, id) => ({
		id,
		status: 'expired',
		payment_status: 'unpaid',
		subscription: null,
		metadata: null,
		customer: null,
		client_reference_id: null,
	}))
	mocks.expireCheckoutSession.mockResolvedValue(undefined)
	mocks.listSubscriptions.mockResolvedValue([])
	stripeCodes()
})

afterEach(() => {
	vi.useRealTimers()
})

async function userFor(person: Person, orgSlug: string) {
	const { id, personId } = people[person]
	const mcpUser = {
		userId: personIdFromStored(personId),
		email: `${person}@example.com`,
		displayName: person,
	}
	const orgBinding = await loadOrgBindingForSlug(env.APP_DB, personId, orgSlug)
	if (!orgBinding) throw new Error(`${person} cannot reach ${orgSlug}`)
	return {
		sessionUserId: String(id),
		userId: id,
		username: person,
		email: mcpUser.email,
		emailVerified: true,
		emailVerificationDelivery: null,
		displayName: person,
		roles: ['user'],
		permissions: [],
		artifactOwnerIds: [String(id)],
		mcpUser,
		request: deriveRequestContext({
			user: mcpUser,
			source: { kind: 'session' },
			orgBinding,
		}),
	} satisfies AuthenticatedAppUser
}

/** The org slugs the signed-in person is offered the sale for. */
async function offeredOrgs(person: Person | null, now: Date = duringSale) {
	const banner = await loadBlackFridayBanner({
		env,
		user: person ? await userFor(person, person) : null,
		organizations: person ? [{ slug: person }, { slug: 'acme' }] : null,
		now,
	})
	return banner?.audience === 'free' ? banner.orgSlugs.toSorted() : banner
}

async function checkout(
	person: Person,
	orgSlug: string,
	body: { interval: 'month' | 'year'; promoCode?: string },
) {
	const response = await startWebsiteCheckout({
		env,
		request: new Request(`https://example.com/@${orgSlug}/-/billing`, {
			method: 'POST',
		}),
		user: await userFor(person, orgSlug),
		orgSlug,
		body: { plan: 'pro', ...body },
	})
	const session = mocks.createCheckoutSession.mock.lastCall?.[1] as
		| { priceId: string; promotionCodeId?: string; trialEndUnix?: number }
		| undefined
	return {
		status: response.status,
		data: response.data,
		priceId: session?.priceId,
		promotionCodeId: session?.promotionCodeId,
		trialEndUnix: session?.trialEndUnix,
	}
}

function claimRows() {
	return sqlite
		.prepare(
			`SELECT user_id, claim_key, promotion_code_id, org_id, status
			 FROM billing_promo_claims ORDER BY reserved_at`,
		)
		.all()
}

test('the banner copy states the prices the two Stripe coupons produce', () => {
	expect(blackFridayCopy['signed-out']).toEqual({
		body: 'Annual Pro is $90 for the first year, normally $120. Or start monthly at $6 for two months, then $12.',
		meta: 'Ends Dec 4, 11:59 PM PT.',
		cta: 'Create an account',
	})
	expect(blackFridayCopy.free).toEqual({
		body: 'Upgrade to annual Pro for $90 the first year, normally $120. Or start monthly at $6 for two months, then $12.',
		meta: "We'll apply the code at checkout. Ends Dec 4, 11:59 PM PT.",
		cta: 'Upgrade to Pro',
	})
	// The sale ends the second the Stripe promotion codes expire.
	expect(blackFridayEndsAtMs).toBe(stripeExpiresAt * 1000)
})

test('the countdown shows days, hours and minutes without leading zero units', () => {
	const minute = 60_000
	const hour = 60 * minute
	const day = 24 * hour
	expect(
		[
			4 * day + 4 * hour + 37 * minute + 59_999,
			4 * day + 37 * minute,
			day,
			23 * hour + 5 * minute,
			hour,
			42 * minute,
			minute,
			minute - 1,
			0,
		].map(formatBlackFridayCountdown),
	).toEqual([
		'4d 4h 37m',
		'4d 0h 37m',
		'1d 0h 0m',
		'23h 5m',
		'1h 0m',
		'42m',
		'1m',
		'less than a minute',
		'less than a minute',
	])
})

test('the pre-paint script fills the countdown, and hides the banner once dismissed or over', () => {
	function run(input: { now: number; dismissed?: boolean }) {
		const slot = { textContent: '' }
		const hidden = new Set<string>()
		runInNewContext(blackFridayPrePaintScript(), {
			Date: { now: () => input.now },
			localStorage: {
				getItem: (key: string) =>
					input.dismissed && key === blackFridayDismissStorageKey ? '1' : null,
			},
			document: {
				documentElement: {
					setAttribute: (name: string) => hidden.add(name),
				},
				querySelectorAll: (selector: string) =>
					selector === `[${blackFridayCountdownAttribute}]` ? [slot] : [],
			},
		})
		return { text: slot.textContent, hidden: [...hidden] }
	}
	const fourDaysOut = blackFridayEndsAtMs - (4 * 24 * 60 + 4 * 60 + 37) * 60_000
	expect(run({ now: fourDaysOut })).toEqual({
		text: '4d 4h 37m left.',
		hidden: [],
	})
	expect(run({ now: Date.parse('2026-11-27T05:00:00Z') }).text).toBe(
		'8d 2h 59m left.',
	)
	expect(run({ now: fourDaysOut, dismissed: true })).toEqual({
		text: '',
		hidden: [blackFridayHiddenAttribute],
	})
	expect(run({ now: blackFridayEndsAtMs })).toEqual({
		text: '',
		hidden: [blackFridayHiddenAttribute],
	})
})

test('signed-out visitors get the bar until the sale ends', async () => {
	expect(await offeredOrgs(null)).toEqual({ audience: 'signed-out' })
	expect(await offeredOrgs(null, new Date(saleEnd.getTime() - 1))).toEqual({
		audience: 'signed-out',
	})
	expect(await offeredOrgs(null, saleEnd)).toBeNull()
})

test('the card is offered only for unpaid orgs the viewer can bill, Free or on a Pro trial', async () => {
	expect(await offeredOrgs('ada')).toEqual(['acme', 'ada'])
	// Bob is a member of acme without billing:write.
	expect(await offeredOrgs('bob')).toEqual(['bob'])
	expect(await offeredOrgs('ada', saleEnd)).toBeNull()

	// Any plan-retaining Stripe subscription, whatever its plan or interval.
	for (const stripePlan of ['pro', 'standard']) {
		sqlite
			.prepare(`UPDATE orgs SET stripe_plan = ? WHERE id = 'org-acme'`)
			.run(stripePlan)
		expect(await offeredOrgs('ada')).toEqual(['ada'])
	}
	// A Pro trial has not paid yet, so it still gets the sale price.
	sqlite
		.prepare(
			`UPDATE orgs SET stripe_plan = NULL, second_agent_standard_gift_expires_at = ? WHERE id = 'org-acme'`,
		)
		.run('2026-12-10T00:00:00.000Z')
	expect(await offeredOrgs('ada')).toEqual(['acme', 'ada'])
	// A manual Max grant has no subscription but is not Free.
	sqlite.prepare(`UPDATE orgs SET plan = 'max' WHERE id = 'org-acme'`).run()
	expect(await offeredOrgs('ada')).toEqual(['ada'])
	sqlite
		.prepare(`UPDATE orgs SET stripe_plan = 'pro' WHERE id = 'person-ada'`)
		.run()
	expect(await offeredOrgs('ada')).toBeNull()
})

test('checkout applies the campaign code for the chosen interval and the claim hides the banner everywhere', async () => {
	const yearly = await checkout('ada', 'acme', { interval: 'year' })
	expect(yearly).toMatchObject({
		status: 200,
		priceId: 'price_pro_yearly',
		promotionCodeId: 'promo_yearly',
	})
	expect(claimRows()).toEqual([
		{
			user_id: 'person-ada',
			claim_key: 'campaign:blackfriday-2026',
			promotion_code_id: 'promo_yearly',
			org_id: 'org-acme',
			status: 'reserved',
		},
	])
	// One claim per person: no banner for any of Ada's orgs, and a second
	// checkout goes through at full price instead of failing.
	expect(await offeredOrgs('ada')).toBeNull()
	expect(await checkout('ada', 'ada', { interval: 'month' })).toMatchObject({
		status: 200,
		priceId: 'price_pro',
		promotionCodeId: undefined,
	})
	expect(claimRows()).toHaveLength(1)

	// Bob has his own claim, and monthly maps to the monthly code.
	expect(await checkout('bob', 'bob', { interval: 'month' })).toMatchObject({
		status: 200,
		priceId: 'price_pro',
		promotionCodeId: 'promo_monthly',
	})
})

test('a typed code wins over the campaign code and keeps its own validation', async () => {
	const typed = await checkout('ada', 'ada', {
		interval: 'month',
		promoCode: 'NOPE',
	})
	expect(typed).toMatchObject({
		status: 400,
		data: { ok: false, error: "That promo code isn't valid." },
	})
	expect(
		mocks.findActivePromotionCode.mock.calls.map((call) => call[1]),
	).toEqual(['NOPE'])
	expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
})

function orgCheckoutSessionId() {
	return sqlite
		.prepare(
			`SELECT stripe_checkout_session_id FROM orgs WHERE id = 'org-acme'`,
		)
		.get()?.stripe_checkout_session_id
}

function stripeSession(id: string, status: string, payment_status = 'unpaid') {
	return {
		id,
		status,
		payment_status,
		subscription: null,
		metadata: null,
		customer: null,
		client_reference_id: null,
	}
}

test.each([
	{
		code: 'NOPE',
		interval: 'year',
		now: duringSale,
		error: "That promo code isn't valid.",
	},
	{
		code: 'BLACKFRIDAY-YEARLY',
		interval: 'year',
		now: saleEnd,
		error: 'That promo code has expired.',
	},
] as const)(
	'an invalid typed promo leaves the open checkout and its claim alone ($code)',
	async ({ code, interval, now, error }) => {
		await checkout('ada', 'acme', { interval: 'month' })
		const sessionId = String(orgCheckoutSessionId())
		const before = claimRows()
		mocks.getCheckoutSession.mockResolvedValueOnce(
			stripeSession(sessionId, 'open'),
		)
		vi.setSystemTime(now)

		expect(
			await checkout('ada', 'acme', { interval, promoCode: code }),
		).toMatchObject({
			status: 400,
			data: { ok: false, error },
		})
		expect(mocks.getCheckoutSession).not.toHaveBeenCalled()
		expect(mocks.expireCheckoutSession).not.toHaveBeenCalled()
		expect(mocks.createCheckoutSession).toHaveBeenCalledTimes(1)
		expect(orgCheckoutSessionId()).toBe(sessionId)
		expect(claimRows()).toEqual(before)
	},
)

test.each(['Free', 'Pro trial'])(
	'%s org gets the yearly sale price after backing out of monthly Checkout',
	async (plan) => {
		const trialEnd = '2026-12-10T00:00:00.000Z'
		const trialEndUnix =
			plan === 'Pro trial' ? Date.parse(trialEnd) / 1000 : undefined
		if (plan === 'Pro trial') {
			sqlite
				.prepare(
					`UPDATE orgs SET second_agent_standard_gift_expires_at = ? WHERE id = 'org-acme'`,
				)
				.run(trialEnd)
		} else {
			// Exercise the pre-deploy claim lookup for an org without a stored session.
			mocks.createCheckoutSession.mockResolvedValueOnce({
				id: 'cs_monthly',
				url: 'https://checkout.stripe.com/c/pay/cs_monthly',
			})
		}
		const monthly = await checkout('ada', 'acme', { interval: 'month' })
		expect(monthly).toMatchObject({
			status: 200,
			promotionCodeId: 'promo_monthly',
			trialEndUnix,
		})
		const monthlyId = String(orgCheckoutSessionId())
		if (plan === 'Free') {
			sqlite
				.prepare(
					`UPDATE orgs SET stripe_checkout_session_id = NULL WHERE id = 'org-acme'`,
				)
				.run()
		}
		mocks.getCheckoutSession.mockResolvedValueOnce(
			stripeSession(monthlyId, 'open'),
		)
		mocks.expireCheckoutSession.mockImplementationOnce(async () => {
			expect(claimRows()).toEqual([
				expect.objectContaining({ promotion_code_id: 'promo_monthly' }),
			])
		})
		const yearly = await checkout('ada', 'acme', { interval: 'year' })
		expect(yearly).toMatchObject({
			status: 200,
			promotionCodeId: 'promo_yearly',
			trialEndUnix: undefined,
		})
		const yearlyInput = mocks.createCheckoutSession.mock.lastCall?.[1] as
			| { metadata: Record<string, string> }
			| undefined
		expect(yearlyInput?.metadata.kody_gift_trial_single_invoice_promo).toBe(
			plan === 'Pro trial' ? 'true' : undefined,
		)
		expect(mocks.expireCheckoutSession).toHaveBeenCalledExactlyOnceWith(
			env,
			monthlyId,
		)
		expect(orgCheckoutSessionId()).not.toBe(monthlyId)
		expect(claimRows()).toEqual([
			expect.objectContaining({
				promotion_code_id: 'promo_yearly',
				status: 'reserved',
			}),
		])
	},
)

test('a gift trial below the Checkout minimum still gets the sale without deferring billing', async () => {
	sqlite
		.prepare(
			`UPDATE orgs SET second_agent_standard_gift_expires_at = ? WHERE id = 'org-acme'`,
		)
		.run(new Date(duringSale.getTime() + 47 * 60 * 60 * 1000).toISOString())
	expect(await checkout('ada', 'acme', { interval: 'month' })).toMatchObject({
		status: 200,
		promotionCodeId: 'promo_monthly',
		trialEndUnix: undefined,
	})
})

test.each([
	'campaign code',
	'other once coupon',
	'no promo',
	'Stripe rejects auto promo',
])(
	'gift trial checkout with %s uses the billing terms of the applied discount',
	async (scenario) => {
		const trialEnd = '2026-12-10T00:00:00.000Z'
		sqlite
			.prepare(
				`UPDATE orgs SET second_agent_standard_gift_expires_at = ? WHERE id = 'org-acme'`,
			)
			.run(trialEnd)
		let promotionCodeId: string | undefined
		let promoCode: string | undefined
		let interval: 'month' | 'year' = 'year'
		if (scenario === 'campaign code') {
			promoCode = 'BLACKFRIDAY-YEARLY'
			promotionCodeId = 'promo_yearly'
		} else if (scenario === 'other once coupon') {
			interval = 'month'
			promoCode = 'OTHER'
			promotionCodeId = 'promo_other_once'
			mocks.findActivePromotionCode.mockResolvedValueOnce({
				active: true,
				id: promotionCodeId,
				coupon: { duration: 'once' },
			})
		} else if (scenario === 'no promo') {
			mocks.findActivePromotionCode.mockResolvedValueOnce(null)
		} else {
			consoleError.mockImplementation(() => {})
			mocks.createCheckoutSession.mockRejectedValueOnce(
				new StripeApiError('Coupon cannot be applied', { status: 400 }),
			)
		}
		expect(
			await checkout('ada', 'acme', { interval, promoCode }),
		).toMatchObject({
			status: 200,
			promotionCodeId,
			trialEndUnix: promotionCodeId ? undefined : Date.parse(trialEnd) / 1000,
		})
		if (scenario === 'Stripe rejects auto promo') {
			expect(consoleError).toHaveBeenCalledWith(
				'billing_checkout_promo_rejected',
				expect.objectContaining({ orgId: 'org-acme' }),
			)
		}
	},
)

test.each(['already paid', 'paid during expiration'])(
	'%s checkout keeps its claim and blocks a replacement',
	async (scenario) => {
		await checkout('ada', 'acme', { interval: 'month' })
		const before = claimRows()
		if (scenario === 'paid during expiration') {
			mocks.getCheckoutSession.mockResolvedValueOnce(
				stripeSession('cs_test', 'open'),
			)
			mocks.expireCheckoutSession.mockRejectedValueOnce(
				new StripeApiError('Session not open.', { status: 400 }),
			)
		}
		mocks.getCheckoutSession.mockResolvedValueOnce(
			stripeSession('cs_test', 'complete', 'paid'),
		)
		const result = await checkout('ada', 'acme', { interval: 'year' })
		expect(result.status).toBe(409)
		expect(result.data).toMatchObject({
			ok: false,
			error: expect.stringContaining('already has a paid plan'),
		})
		expect(mocks.expireCheckoutSession).toHaveBeenCalledTimes(
			scenario === 'already paid' ? 0 : 1,
		)
		expect(mocks.createCheckoutSession).toHaveBeenCalledTimes(1)
		expect(claimRows()).toEqual(before)
		expect(orgCheckoutSessionId()).toBe('cs_test')
	},
)

test.each(['canceled', 'active', 'unrelated canceled'])(
	'a stored completed checkout for subscription case %s is never expired',
	async (status) => {
		await checkout('ada', 'acme', { interval: 'month' })
		sqlite
			.prepare(
				`UPDATE orgs SET stripe_customer_id = 'cus_acme' WHERE id = 'org-acme'`,
			)
			.run()
		sqlite.prepare(`UPDATE billing_promo_claims SET status = 'claimed'`).run()
		const before = claimRows()
		mocks.getCheckoutSession.mockResolvedValueOnce({
			...stripeSession('cs_test', 'complete', 'paid'),
			subscription: 'sub_completed',
		})
		mocks.listSubscriptions.mockResolvedValueOnce([
			{
				id: status === 'unrelated canceled' ? 'sub_other' : 'sub_completed',
				status: status === 'active' ? 'active' : 'canceled',
				items: {
					data: [
						{
							price: {
								id: 'price_pro_yearly',
								recurring: { interval: 'year' },
							},
						},
					],
				},
			},
		])
		const result = await checkout('ada', 'acme', { interval: 'year' })
		if (status === 'canceled') {
			expect(result.status).toBe(200)
			expect(result.promotionCodeId).toBeUndefined()
			expect(orgCheckoutSessionId()).not.toBe('cs_test')
		} else {
			expect(result.status).toBe(409)
			expect(orgCheckoutSessionId()).toBe('cs_test')
		}
		expect(result.trialEndUnix).toBeUndefined()
		expect(mocks.expireCheckoutSession).not.toHaveBeenCalled()
		expect(claimRows()).toEqual(before)
	},
)

test('already-expired checkouts can be replaced repeatedly without leaving extra holds', async () => {
	await checkout('ada', 'acme', { interval: 'month' })
	mocks.getCheckoutSession.mockResolvedValueOnce(
		stripeSession('cs_test', 'open'),
	)
	mocks.expireCheckoutSession.mockRejectedValueOnce(
		new StripeApiError('Session not open.', { status: 400 }),
	)
	expect(await checkout('ada', 'acme', { interval: 'year' })).toMatchObject({
		status: 200,
		promotionCodeId: 'promo_yearly',
	})
	expect(await checkout('ada', 'acme', { interval: 'year' })).toMatchObject({
		status: 200,
		promotionCodeId: 'promo_yearly',
	})
	expect(mocks.expireCheckoutSession).toHaveBeenCalledExactlyOnceWith(
		env,
		'cs_test',
	)
	expect(claimRows()).toEqual([
		expect.objectContaining({ promotion_code_id: 'promo_yearly' }),
	])
})

test.each([
	new StripeApiError('Stripe unavailable.', { status: 503 }),
	new TypeError('Connection lost.'),
])(
	'expiration error %s keeps the claim and returns a retryable error',
	async (error) => {
		consoleError.mockImplementation(() => {})
		await checkout('ada', 'acme', { interval: 'month' })
		const before = claimRows()
		mocks.getCheckoutSession.mockResolvedValueOnce(
			stripeSession('cs_test', 'open'),
		)
		mocks.expireCheckoutSession.mockRejectedValueOnce(error)
		expect(await checkout('ada', 'acme', { interval: 'year' })).toMatchObject({
			status: 502,
			data: {
				ok: false,
				error: 'Unable to start checkout. Try again shortly.',
			},
		})
		expect(consoleError).toHaveBeenCalledWith(
			'billing_checkout_expiration_failed',
			expect.objectContaining({ error: error.message }),
		)
		expect(claimRows()).toEqual(before)
		expect(mocks.createCheckoutSession).toHaveBeenCalledTimes(1)
		expect(orgCheckoutSessionId()).toBe('cs_test')
	},
)

test('without a prior checkout, the usual discount applies and Stripe expiration is skipped', async () => {
	expect(await checkout('ada', 'acme', { interval: 'year' })).toMatchObject({
		status: 200,
		promotionCodeId: 'promo_yearly',
	})
	expect(mocks.getCheckoutSession).not.toHaveBeenCalled()
	expect(mocks.expireCheckoutSession).not.toHaveBeenCalled()
	expect(orgCheckoutSessionId()).toBe('cs_test')
})

test('a checkout that loses compare-and-swap expires its own session and releases its claim', async () => {
	mocks.createCheckoutSession.mockImplementationOnce(async () => {
		sqlite
			.prepare(
				`UPDATE orgs SET stripe_checkout_session_id = 'cs_winner' WHERE id = 'org-acme'`,
			)
			.run()
		return { id: 'cs_loser', url: 'https://checkout.stripe.com/c/pay/cs_loser' }
	})
	mocks.getCheckoutSession.mockResolvedValueOnce(
		stripeSession('cs_loser', 'open'),
	)
	expect(await checkout('ada', 'acme', { interval: 'year' })).toMatchObject({
		status: 409,
		data: { ok: false, error: 'Unable to start checkout. Try again shortly.' },
	})
	expect(mocks.expireCheckoutSession).toHaveBeenCalledExactlyOnceWith(
		env,
		'cs_loser',
	)
	expect(orgCheckoutSessionId()).toBe('cs_winner')
	expect(claimRows()).toEqual([])
})

test('checkout goes ahead at full price whenever the campaign code cannot be applied', async () => {
	const fullPrice = { status: 200, priceId: 'price_pro_yearly' }

	stripeCodes({ active: false })
	const inactive = await checkout('ada', 'ada', { interval: 'year' })
	expect(inactive).toMatchObject(fullPrice)
	expect(inactive.promotionCodeId).toBeUndefined()

	// A code tagged for another campaign is a setup mistake, not a discount.
	stripeCodes({ metadata: { kody_interval: 'year' } })
	const mistagged = await checkout('ada', 'ada', { interval: 'year' })
	expect(mistagged).toMatchObject(fullPrice)
	expect(mistagged.promotionCodeId).toBeUndefined()

	mocks.findActivePromotionCode.mockRejectedValue(
		new StripeApiError('Stripe is down', { status: 503 }),
	)
	const stripeDown = await checkout('ada', 'ada', { interval: 'year' })
	expect(stripeDown).toMatchObject(fullPrice)
	expect(stripeDown.promotionCodeId).toBeUndefined()

	// A lookup that times out throws a plain error, not a StripeApiError.
	consoleError.mockImplementation(() => {})
	mocks.findActivePromotionCode.mockRejectedValue(
		new DOMException('The operation timed out.', 'TimeoutError'),
	)
	const timedOut = await checkout('ada', 'ada', { interval: 'year' })
	expect(timedOut).toMatchObject(fullPrice)
	expect(timedOut.promotionCodeId).toBeUndefined()

	// Stripe's own coupon rule refuses the session: retry without the code
	// and release the reservation so the person keeps their one claim.
	stripeCodes()
	mocks.createCheckoutSession.mockRejectedValueOnce(
		new StripeApiError('This coupon cannot be applied', { status: 400 }),
	)
	const refused = await checkout('ada', 'ada', { interval: 'year' })
	expect(refused).toMatchObject(fullPrice)
	expect(refused.promotionCodeId).toBeUndefined()
	expect(mocks.createCheckoutSession.mock.calls.at(-2)?.[1]).toMatchObject({
		promotionCodeId: 'promo_yearly',
	})
	expect(claimRows()).toEqual([])
	for (const result of [inactive, mistagged, stripeDown, timedOut, refused]) {
		expect(JSON.stringify(result.data)).not.toMatch(/BLACKFRIDAY|promo/i)
	}

	// After the sale the code is not even looked up.
	vi.setSystemTime(saleEnd)
	mocks.findActivePromotionCode.mockClear()
	const after = await checkout('ada', 'ada', { interval: 'year' })
	expect(after).toMatchObject(fullPrice)
	expect(after.promotionCodeId).toBeUndefined()
	expect(mocks.findActivePromotionCode).not.toHaveBeenCalled()
})
