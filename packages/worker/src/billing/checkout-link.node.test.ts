import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import type * as StripeClient from '#worker/billing/stripe-client.ts'
import { loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'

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
const { billingCheckoutLinkCapability } =
	await import('#mcp/capabilities/account/billing-checkout-link.ts')
const { billingManageLinkCapability } =
	await import('#mcp/capabilities/account/billing-manage-link.ts')
const { evaluateCheckoutLinkForSession } = await import('./checkout-link.ts')

const now = new Date('2026-01-01T00:00:00.000Z')
const seededAt = '2026-01-01T00:00:00.000Z'

/** Ada owns her personal org and `acme`; Bob is a plain member of `acme`. */
const people = {
	ada: { id: 9, personId: 'person-ada' },
	bob: { id: 10, personId: 'person-bob' },
} as const
type Person = keyof typeof people

let sqlite: DatabaseSync
let env: Env

beforeEach(async () => {
	vi.useFakeTimers({ now, toFake: ['Date'] })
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
	mocks.findActivePromotionCode.mockResolvedValue(null)
})

afterEach(() => {
	vi.useRealTimers()
})

function mcpUserFor(person: Person) {
	return {
		userId: personIdFromStored(people[person].personId),
		email: `${person}@example.com`,
		displayName: person,
	}
}

type Caller = {
	executionOrigin?: 'interactive' | 'background'
	scopes?: Array<'billing:read'>
}
type BoundOrg = { id: string; slug: string; role: 'owner' | 'member' }

function callerContextFor(person: Person, boundTo: BoundOrg, caller: Caller) {
	return createMcpCallerContext({
		source: caller.scopes
			? { kind: 'api-token', tokenId: 'token-1' }
			: { kind: 'mcp-oauth' },
		baseUrl: 'https://kody.codes',
		executionOrigin: caller.executionOrigin ?? 'interactive',
		user: mcpUserFor(person),
		orgBinding: {
			org: { id: ownerIdFromStored(boundTo.id), slug: boundTo.slug },
			role: boundTo.role,
		},
		...(caller.scopes ? { scopes: caller.scopes } : {}),
	})
}

/** What an agent connected to `boundTo` gets from `billingManageLink`. */
async function manageLink(
	person: Person,
	boundTo: BoundOrg,
	args: { org?: string } = {},
	caller: Caller = {},
) {
	const result = await billingManageLinkCapability.handler(args, {
		env,
		callerContext: callerContextFor(person, boundTo, caller),
	})
	expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
	expect(mocks.listSubscriptions).not.toHaveBeenCalled()
	expect(mocks.findActivePromotionCode).not.toHaveBeenCalled()
	return result
}

/** What an agent connected to `boundTo` gets from `billingCheckoutLink`. */
async function link(
	person: Person,
	boundTo: BoundOrg,
	args: {
		org?: string
		plan?: string
		interval?: string
		promoCode?: string
	} = {},
	caller: Caller = {},
) {
	const result = await billingCheckoutLinkCapability.handler(args, {
		env,
		callerContext: callerContextFor(person, boundTo, caller),
	})
	// No call to the capability ever reaches Stripe Checkout.
	expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
	return result
}

const acmeAsOwner = { id: 'org-acme', slug: 'acme', role: 'owner' } as const
const acmeAsMember = { id: 'org-acme', slug: 'acme', role: 'member' } as const

/** The person opens the link page (the same check the confirm button runs). */
function openLink(
	person: Person,
	orgSlug: string,
	query: { plan?: string; interval?: string; code?: string } = {},
	now = new Date(),
) {
	return evaluateCheckoutLinkForSession({
		env,
		person: mcpUserFor(person),
		org: orgSlug,
		plan: query.plan ?? 'pro',
		interval: query.interval ?? 'month',
		promoCode: query.code,
		baseUrl: 'https://kody.codes',
		now,
	})
}

/** The person presses "Continue to Stripe" on the link page. */
async function confirm(
	person: Person,
	orgSlug: string,
	interval: 'month' | 'year',
) {
	const { id, personId } = people[person]
	const mcpUser = mcpUserFor(person)
	const orgBinding = await loadOrgBindingForSlug(env.APP_DB, personId, orgSlug)
	if (!orgBinding) throw new Error(`${person} cannot reach ${orgSlug}`)
	const user = {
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
	const response = await startWebsiteCheckout({
		env,
		request: new Request(
			`https://kody.codes/@${orgSlug}/-/billing/checkout?plan=pro&interval=${interval}`,
			{ method: 'POST' },
		),
		user,
		orgSlug,
		body: { plan: 'pro', interval },
		newSubscriptionOnly: true,
	})
	const session = mocks.createCheckoutSession.mock.lastCall?.[1] as
		| { priceId: string; promotionCodeId?: string }
		| undefined
	return {
		status: response.status,
		data: response.data,
		sessions: mocks.createCheckoutSession.mock.calls.length,
		priceId: session?.priceId,
		promotionCodeId: session?.promotionCodeId,
	}
}

test('an eligible org gets a kody.codes link that names no Stripe session and no code', async () => {
	const yearly = await link('ada', acmeAsOwner, {
		org: '@Acme',
		interval: 'year',
	})
	expect(yearly).toEqual({
		ok: true,
		url: 'https://kody.codes/@acme/-/billing/checkout?plan=pro&interval=year',
		org: 'acme',
		plan: 'pro',
		interval: 'year',
		offer: null,
		message:
			'Open this link to check out Pro for @acme. You sign in, confirm, and pay on Stripe.',
	})
	// The org defaults to the connection's, the interval to monthly.
	const monthly = await link('ada', acmeAsOwner)
	expect(monthly).toMatchObject({
		ok: true,
		url: 'https://kody.codes/@acme/-/billing/checkout?plan=pro&interval=month',
		offer: null,
	})
	for (const result of [yearly, monthly]) {
		const text = JSON.stringify(result)
		expect(text).not.toMatch(/stripe\.com|cs_|promo_/i)
		expect(new URL((result as { url: string }).url).host).toBe('kody.codes')
	}
	// Issuing a link looks nothing up in Stripe either.
	expect(mocks.findActivePromotionCode).not.toHaveBeenCalled()
	expect(mocks.listSubscriptions).not.toHaveBeenCalled()
})

test('each refusal is a plain reason, not a link', async () => {
	expect(await link('ada', acmeAsOwner, { plan: 'max' })).toEqual({
		ok: false,
		reason: 'Pro is the only plan sold at checkout. Ask for plan "pro".',
	})
	expect(await link('ada', acmeAsOwner, { interval: 'weekly' })).toEqual({
		ok: false,
		reason: 'Choose monthly or annual billing: interval "month" or "year".',
	})
	expect(await link('ada', acmeAsOwner, { org: 'nope' })).toEqual({
		ok: false,
		reason:
			'There is no organization @nope that you belong to. Check the handle.',
	})
	// Bob's own org exists, but Ada is not in it: the same answer.
	expect(await link('ada', acmeAsOwner, { org: 'bob' })).toEqual({
		ok: false,
		reason:
			'There is no organization @bob that you belong to. Check the handle.',
	})
	// A connection acts for one organization.
	expect(await link('ada', acmeAsOwner, { org: 'ada' })).toEqual({
		ok: false,
		reason:
			'This connection works for a different organization than @ada. Connect to @ada to start its checkout, or open its billing page.',
	})
	expect(await link('bob', acmeAsMember)).toEqual({
		ok: false,
		reason:
			'Only owners and billing admins can manage billing for @acme. Ask one of them to open this link.',
	})
	// An owner's token that was not given billing:write.
	expect(
		await link('ada', acmeAsOwner, {}, { scopes: ['billing:read'] }),
	).toEqual({
		ok: false,
		reason:
			'This connection is not allowed to manage billing for @acme. An owner or billing admin can start checkout on the billing page instead.',
	})
	sqlite
		.prepare(`UPDATE orgs SET stripe_plan = 'pro' WHERE id = 'org-acme'`)
		.run()
	expect(await link('ada', acmeAsOwner)).toEqual({
		ok: false,
		reason:
			'@acme already has a paid plan, so there is nothing to check out. Change or cancel it at https://kody.codes/@acme/-/billing Use billingManageLink when the person needs that page.',
	})
	// A code does not get a paid org past the refusal, and is never looked up.
	expect(
		await link('ada', acmeAsOwner, { promoCode: 'SAVE20-YEARLY' }),
	).toMatchObject({
		ok: false,
		reason: expect.stringContaining('https://kody.codes/@acme/-/billing'),
	})
	expect(mocks.findActivePromotionCode).not.toHaveBeenCalled()
	// A manual Max grant has no subscription but is not Free.
	sqlite
		.prepare(
			`UPDATE orgs SET stripe_plan = NULL, plan = 'max' WHERE id = 'org-acme'`,
		)
		.run()
	expect(await link('ada', acmeAsOwner)).toMatchObject({ ok: false })
})

test('package and job code cannot ask for a checkout link', async () => {
	await expect(
		link('ada', acmeAsOwner, {}, { executionOrigin: 'background' }),
	).rejects.toThrow(
		'billingCheckoutLink runs for a person or their agent. Call it from an interactive MCP session, execute, the Open API, or the kody CLI. Package app and job code cannot call it.',
	)
})

test('a Pro trial with no subscription checks out without a promo', async () => {
	sqlite
		.prepare(
			`UPDATE orgs SET second_agent_standard_gift_expires_at = ? WHERE id = 'org-acme'`,
		)
		.run('2026-01-10T00:00:00.000Z')
	expect(await link('ada', acmeAsOwner, { interval: 'year' })).toMatchObject({
		ok: true,
		offer: null,
	})
	expect(await confirm('ada', 'acme', 'year')).toMatchObject({
		status: 200,
		priceId: 'price_pro_yearly',
		promotionCodeId: undefined,
	})
	// Paying for Pro during the trial is still a paid plan.
	mocks.createCheckoutSession.mockClear()
	sqlite
		.prepare(`UPDATE orgs SET stripe_plan = 'pro' WHERE id = 'org-acme'`)
		.run()
	expect(await link('ada', acmeAsOwner)).toMatchObject({
		ok: false,
		reason: expect.stringContaining('@acme already has a paid plan'),
	})
})

test('a link issued while eligible is refused once the org has a subscription', async () => {
	expect(await link('ada', acmeAsOwner)).toMatchObject({ ok: true })
	const reason =
		'@acme already has a paid plan, so there is nothing to check out. Change or cancel it at https://kody.codes/@acme/-/billing'

	// Stripe has a subscription the stored plan does not show yet: the page
	// still loads, and the confirm is refused without a Checkout Session.
	sqlite
		.prepare(
			`UPDATE orgs SET stripe_customer_id = 'cus_acme' WHERE id = 'org-acme'`,
		)
		.run()
	mocks.listSubscriptions.mockResolvedValue([
		{
			id: 'sub_1',
			status: 'active',
			items: { data: [{ id: 'si_1', price: { id: 'price_pro' } }] },
		},
	])
	expect(await openLink('ada', 'acme')).toMatchObject({ ok: true })
	expect(await confirm('ada', 'acme', 'month')).toEqual({
		status: 409,
		data: { ok: false, error: reason },
		sessions: 0,
		priceId: undefined,
		promotionCodeId: undefined,
	})

	// Once the webhook has stored the plan, the page says so up front.
	sqlite
		.prepare(`UPDATE orgs SET stripe_plan = 'pro' WHERE id = 'org-acme'`)
		.run()
	expect(await openLink('ada', 'acme')).toEqual({
		ok: false,
		reason,
		paidPlan: true,
	})
})

test('a forwarded link is checked against whoever opens it', async () => {
	expect(await link('ada', acmeAsOwner, { interval: 'year' })).toMatchObject({
		ok: true,
	})
	expect(await openLink('bob', 'acme', { interval: 'year' })).toEqual({
		ok: false,
		reason:
			'Only owners and billing admins can manage billing for @acme. Ask one of them to open this link.',
	})
	expect(await openLink('bob', 'ada')).toEqual({
		ok: false,
		reason:
			'There is no organization @ada that you belong to. Check the handle.',
	})
	// A hand-edited link is refused the same way.
	expect(await openLink('ada', 'acme', { plan: 'max' })).toMatchObject({
		ok: false,
	})
	expect(await openLink('ada', 'acme', { interval: 'decade' })).toMatchObject({
		ok: false,
	})
	expect((await confirm('bob', 'acme', 'year')).status).toBe(403)
	expect(mocks.createCheckoutSession).not.toHaveBeenCalled()
})

test('confirming a link starts full-price checkout without a promo lookup', async () => {
	expect(await link('ada', acmeAsOwner, { interval: 'year' })).toEqual({
		ok: true,
		url: 'https://kody.codes/@acme/-/billing/checkout?plan=pro&interval=year',
		org: 'acme',
		plan: 'pro',
		interval: 'year',
		offer: null,
		message:
			'Open this link to check out Pro for @acme. You sign in, confirm, and pay on Stripe.',
	})
	expect(await openLink('ada', 'acme', { interval: 'year' })).toMatchObject({
		ok: true,
		codeNote: null,
	})
	expect(await confirm('ada', 'acme', 'year')).toMatchObject({
		status: 200,
		priceId: 'price_pro_yearly',
		promotionCodeId: undefined,
	})
	expect(mocks.findActivePromotionCode).not.toHaveBeenCalled()
})

const yearLink =
	'https://kody.codes/@acme/-/billing/checkout?plan=pro&interval=year'
const monthLink =
	'https://kody.codes/@acme/-/billing/checkout?plan=pro&interval=month'

test('a code that cannot be used still gets a regular checkout link and a note', async () => {
	const note =
		'That promo code could not be applied, so it is left out of this checkout.'
	// Unknown code where the interval goes: monthly.
	expect(await link('ada', acmeAsOwner, { interval: 'SPRING-SALE' })).toEqual({
		ok: true,
		url: monthLink,
		org: 'acme',
		plan: 'pro',
		interval: 'month',
		offer: null,
		note,
		message: expect.stringContaining(note),
	})
	// Unknown code beside a valid interval: that interval is kept.
	expect(
		await link('ada', acmeAsOwner, { interval: 'year', promoCode: 'NOPE2026' }),
	).toMatchObject({ ok: true, url: yearLink, note })
	expect(mocks.findActivePromotionCode).not.toHaveBeenCalled()
})

test('billingManageLink returns the billing page, or the same plain reasons', async () => {
	sqlite
		.prepare(`UPDATE orgs SET stripe_plan = 'standard' WHERE id = 'org-acme'`)
		.run()
	expect(await manageLink('ada', acmeAsOwner)).toEqual({
		ok: true,
		url: 'https://kody.codes/@acme/-/billing',
		org: 'acme',
		message:
			'Open this link to manage billing for @acme. To move from an older plan, switch to current Pro there.',
	})
	expect(await manageLink('ada', acmeAsOwner, { org: '@nope' })).toEqual({
		ok: false,
		reason:
			'There is no organization @nope that you belong to. Check the handle.',
	})
	expect(await manageLink('ada', acmeAsOwner, { org: 'ada' })).toEqual({
		ok: false,
		reason:
			'This connection works for a different organization than @ada. Connect to @ada to start its checkout, or open its billing page.',
	})
	expect(await manageLink('bob', acmeAsMember)).toEqual({
		ok: false,
		reason:
			'Only owners and billing admins can manage billing for @acme. Ask one of them to open this link.',
	})
	expect(
		await manageLink('ada', acmeAsOwner, {}, { scopes: ['billing:read'] }),
	).toEqual({
		ok: false,
		reason:
			'This connection is not allowed to manage billing for @acme. An owner or billing admin can start checkout on the billing page instead.',
	})
	await expect(
		manageLink('ada', acmeAsOwner, {}, { executionOrigin: 'background' }),
	).rejects.toThrow(
		'billingManageLink runs for a person or their agent. Call it from an interactive MCP session, execute, the Open API, or the kody CLI. Package app and job code cannot call it.',
	)
})

test('a legacy ?code= on the checkout page is left out with a note', async () => {
	expect(await openLink('ada', 'acme', { code: 'SPRING' })).toMatchObject({
		ok: true,
		interval: 'month',
		codeNote: expect.stringContaining('could not be applied'),
	})
})
