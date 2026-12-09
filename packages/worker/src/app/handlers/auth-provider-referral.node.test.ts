import {
	createAuthCookie,
	readParsedAuthSession,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import {
	readBackgroundAccounts,
	writeAddAccountIntent,
	writeBackgroundAccounts,
} from '#app/account-switch-cookies.ts'
import { startBrowserAccountAdd } from '#app/browser-account-switch.ts'
import { startWebsiteOAuth } from '#worker/identity/oauth-start-operation.ts'
import { setOauthPendingSignupSecret } from '#app/oauth-pending-signup.ts'
import { rewardReferralForPaidInvoice } from '#worker/entitlements/referral-program.ts'
import {
	createAppEnv,
	createMigratedDb,
	runHandler,
	seedUser,
	startProviderFlow,
	testCookieSecret,
} from '#worker/test-support/auth-provider-harness.ts'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { HttpResponse, http } from 'msw'
import type { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'

vi.mock('#app/founder-welcome-email.ts', () => ({
	scheduleFounderWelcomeEmail: vi.fn(),
}))

const { createAuthProviderCallbackHandler } =
	await import('#app/handlers/auth-provider.ts')

const msw = createMswNodeServer()

beforeAll(() => {
	setAuthSessionSecret(testCookieSecret)
	setOauthPendingSignupSecret(testCookieSecret)
})

afterEach(() => {
	msw.resetHandlers()
})

afterAll(() => {
	msw.close()
})

test.each([false, true, 'abandoned intent', 'reauth 2fa'] as const)(
	'OAuth links without add intent and switches with add intent (%s)',
	async (scenario) => {
		const adding = scenario === true || scenario === 'reauth 2fa'
		const { sqlite, db } = createMigratedDb()
		const env = createEnv(db)
		const active = await seedPerson(sqlite, 1, 'existing-account', true)
		const target = adding
			? await seedPerson(sqlite, 2, 'second-account', true)
			: active
		if (scenario === 'reauth 2fa') {
			sqlite.exec(`INSERT INTO verifications (type, target, secret, algorithm, digits, period, char_set)
				VALUES ('2fa', '2', 'test-secret', 'SHA1', 6, 30, '0123456789')`)
		}
		sqlite.exec(
			"INSERT INTO feature_flags (key, enabled) VALUES ('browser-account-switching', 1)",
		)
		const url = new URL('http://example.com/auth/google')
		const activeCookie = (
			await createAuthCookie({ ...active, rememberMe: false }, false)
		).split(';')[0]!
		const activeRequest = new Request(url, {
			headers: { Cookie: activeCookie },
		})
		const requestCookies = [activeCookie]
		if (scenario !== false) {
			requestCookies.push(
				(
					await writeAddAccountIntent(
						activeRequest,
						testCookieSecret,
						active.stableUserId,
					)
				).split(';')[0]!,
			)
		}
		msw.use(
			http.post('https://oauth2.googleapis.com/token', () =>
				HttpResponse.json({ access_token: 'test-token' }),
			),
			http.get('https://openidconnect.googleapis.com/v1/userinfo', () =>
				HttpResponse.json({
					email_verified: true,
					sub: 'test-provider-id',
					email: target.email,
				}),
			),
		)
		const start = await startWebsiteOAuth({
			env,
			provider: 'google',
			url,
			request: new Request(url, {
				headers: { Cookie: requestCookies.join('; ') },
			}),
			body: adding
				? {
						addAccount: true,
						...(scenario === 'reauth 2fa' ? { reauthIndex: 0 } : {}),
					}
				: {},
		})
		expect(start.status).toBe(200)
		const startCookies = start.headers.getSetCookie()
		if (scenario === 'abandoned intent') {
			expect(startCookies).toEqual(
				expect.arrayContaining([
					expect.stringMatching(/^kody_add_account=.*Max-Age=0/),
				]),
			)
			requestCookies.pop()
		}
		if (!('authorizeUrl' in start.data))
			throw new Error('Expected OAuth authorization URL')
		const state = new URL(String(start.data.authorizeUrl)).searchParams.get(
			'state',
		)
		const callback = await runHandler(
			createAuthProviderCallbackHandler(env),
			new Request(
				`http://example.com/auth/google/callback?code=test-code&state=${state}`,
				{
					headers: {
						Cookie: [
							...requestCookies,
							...startCookies
								.filter((cookie) => !cookie.includes('Max-Age=0'))
								.map((cookie) => cookie.split(';')[0]),
						].join('; '),
					},
				},
			),
			{ provider: 'google' },
		)
		const cookies = callback.headers.getSetCookie()
		if (scenario === 'reauth 2fa') {
			const verify = new URL(callback.headers.get('Location')!, url)
			expect(verify.pathname).toBe('/verify')
			expect(verify.searchParams.get('index')).toBe('0')
			return
		}
		const sessionCookie = cookies.find((cookie) =>
			cookie.startsWith('kody_session='),
		)
		if (!adding) {
			expect(sessionCookie).toBeUndefined()
			expect(callback.headers.get('Location')).toContain('oauthLinked=google')
			return
		}
		const switched = new Request(url, {
			headers: {
				Cookie: cookies.map((cookie) => cookie.split(';')[0]).join('; '),
			},
		})
		expect((await readParsedAuthSession(switched))?.session.stableUserId).toBe(
			target.stableUserId,
		)
		expect(
			await readBackgroundAccounts(switched, testCookieSecret),
		).toMatchObject([active])
		expect(
			cookies.some(
				(cookie) =>
					cookie.startsWith('kody_add_account=') &&
					cookie.includes('Max-Age=0'),
			),
		).toBe(true)
	},
)

test('a provider denial preserves the reauth row index so Start again works at the cap', async () => {
	const { sqlite, db } = createMigratedDb()
	const env = createEnv(db)
	sqlite.exec(
		"INSERT INTO feature_flags (key, enabled) VALUES ('browser-account-switching', 1)",
	)
	const active = await seedPerson(sqlite, 1, 'active-account', true)
	const now = Date.now()
	const url = new URL('http://example.com/auth/google')
	const request = (...cookies: Array<string>) =>
		new Request(url, {
			headers: {
				Cookie: cookies.map((cookie) => cookie.split(';')[0]).join('; '),
			},
		})
	const saved = []
	for (let index = 0; index < 4; index++) {
		const user = await seedPerson(
			sqlite,
			index + 2,
			`saved-account-${index}`,
			true,
		)
		saved.push({
			...user,
			rememberMe: false,
			issuedAt: now - (index === 0 ? 8 * 86_400_000 : 500),
			sessionId: String(index + 1).repeat(32),
			lastActiveAt: now - 500,
		})
	}
	const activeCookie = await createAuthCookie(
		{ ...active, rememberMe: false },
		false,
	)
	const background = await writeBackgroundAccounts(
		request(),
		testCookieSecret,
		saved,
		now - 2 * 86_400_000,
	)
	const roster = request(activeCookie, background)
	const intent = await startBrowserAccountAdd(
		roster,
		env,
		active.stableUserId,
		0,
	)
	const start = await startWebsiteOAuth({
		env,
		provider: 'google',
		url,
		request: request(activeCookie, background, intent),
		body: { addAccount: true, reauthIndex: 0 },
	})
	if (!('authorizeUrl' in start.data))
		throw new Error('Expected authorization URL')
	const state = new URL(String(start.data.authorizeUrl)).searchParams.get(
		'state',
	)
	const callback = await runHandler(
		createAuthProviderCallbackHandler(env),
		new Request(
			`http://example.com/auth/google/callback?error=access_denied&state=${state}&index=3`,
			{
				headers: request(
					activeCookie,
					background,
					intent,
					...start.headers.getSetCookie(),
				).headers,
			},
		),
		{ provider: 'google' },
	)
	expect(callback.headers.getSetCookie()).toContainEqual(
		expect.stringMatching(/^kody_add_account=.*Max-Age=0/),
	)
	const redirect = new URL(callback.headers.get('Location')!, url)
	expect(redirect.searchParams.get('oauthError')).toBe('denied')
	expect(redirect.searchParams.get('intent')).toBe('add-account')
	expect(redirect.searchParams.get('index')).toBe('0')
	await expect(
		startBrowserAccountAdd(roster, env, active.stableUserId, undefined),
	).rejects.toThrow('Sign out of an account')
	await expect(
		startBrowserAccountAdd(
			roster,
			env,
			active.stableUserId,
			Number(redirect.searchParams.get('index')),
		),
	).resolves.toMatch(/^kody_add_account=/)
})

// Linking a provider to an unverified account revokes its OAuth grants first.
function createEnv(db: D1Database) {
	return createAppEnv(db, {
		OAUTH_PROVIDER: {
			listUserGrants: async () => ({ items: [] }),
			revokeGrant: async () => {},
		},
	})
}

async function signInWithGoogle(env: Env, email: string) {
	msw.use(
		http.post('https://oauth2.googleapis.com/token', () =>
			HttpResponse.json({ access_token: 'google-access-token' }),
		),
		http.get('https://openidconnect.googleapis.com/v1/userinfo', () =>
			HttpResponse.json({
				email_verified: true,
				sub: `google-${email}`,
				email,
				name: email,
			}),
		),
	)
	const start = await startProviderFlow(
		env,
		'google',
		'http://example.com/auth/google',
	)
	const response = await runHandler(
		createAuthProviderCallbackHandler(env),
		new Request(
			`http://example.com/auth/google/callback?code=google-auth-code&state=${start.state}`,
			{ headers: { Cookie: start.stateCookie } },
		),
		{ provider: 'google' },
	)
	expect(response.status).toBe(302)
	expect(response.headers.get('Location')).toBe('/account')
}

async function seedPerson(
	sqlite: DatabaseSync,
	id: number,
	username: string,
	emailVerified: boolean,
) {
	const email = `${username}@example.com`
	await seedUser(sqlite, { id, email, username, emailVerified })
	return { email, stableUserId: testStableUserIdFromEmail(email) }
}

function seedTeamOrg(sqlite: DatabaseSync, slug: string, ownerId: string) {
	const orgId = `org-${slug}`
	sqlite
		.prepare(
			`INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
			 VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
		)
		.run(orgId, slug, slug)
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'owner', CURRENT_TIMESTAMP)`,
		)
		.run(orgId, ownerId)
	return orgId
}

async function holdReferral(
	db: D1Database,
	sqlite: DatabaseSync,
	input: { referrerOrgId: string; refereeStableUserId: string },
) {
	sqlite
		.prepare(
			`INSERT INTO referrals (referrer_org_id, referee_stable_user_id, created_at)
			 VALUES (?, ?, CURRENT_TIMESTAMP)`,
		)
		.run(input.referrerOrgId, input.refereeStableUserId)
	await expect(
		rewardReferralForPaidInvoice({
			db,
			refereeStableUserId: input.refereeStableUserId,
			invoiceId: 'in_held',
			invoiceQualifies: true,
		}),
	).resolves.toEqual({ outcome: 'held_unverified' })
}

function referral(sqlite: DatabaseSync, refereeStableUserId: string) {
	return sqlite
		.prepare(
			`SELECT status, reward_invoice_id, held_invoice_id, credits_granted_at
			 FROM referrals WHERE referee_stable_user_id = ?`,
		)
		.get(refereeStableUserId)
}

function creditExpiry(sqlite: DatabaseSync, orgId: string) {
	const row = sqlite
		.prepare(
			`SELECT referral_standard_credit_expires_at AS expires FROM orgs WHERE id = ?`,
		)
		.get(orgId) as { expires: string | null }
	return row.expires
}

const rewarded = {
	status: 'rewarded',
	reward_invoice_id: 'in_held',
	held_invoice_id: null,
	credits_granted_at: expect.any(String),
}

test('a referee verifying with social sign-in releases a held personal referral', async () => {
	const { sqlite, db } = createMigratedDb()
	const env = createEnv(db)
	const referrer = await seedPerson(sqlite, 1, 'referrer', true)
	const referee = await seedPerson(sqlite, 2, 'referee', false)
	await holdReferral(db, sqlite, {
		referrerOrgId: referrer.stableUserId,
		refereeStableUserId: referee.stableUserId,
	})

	await signInWithGoogle(env, referee.email)

	expect(referral(sqlite, referee.stableUserId)).toEqual(rewarded)
	expect(creditExpiry(sqlite, referrer.stableUserId)).toBeTruthy()
	expect(creditExpiry(sqlite, referee.stableUserId)).toBeTruthy()

	// A repeat sign-in has nothing left to grant and stacks no extra month.
	const before = creditExpiry(sqlite, referee.stableUserId)
	await signInWithGoogle(env, referee.email)
	expect(creditExpiry(sqlite, referee.stableUserId)).toBe(before)
})

test('a referee verifying with social sign-in releases a held org referral', async () => {
	const { sqlite, db } = createMigratedDb()
	const env = createEnv(db)
	const owner = await seedPerson(sqlite, 1, 'owner', true)
	const orgId = seedTeamOrg(sqlite, 'acme', owner.stableUserId)
	const referee = await seedPerson(sqlite, 2, 'referee', false)
	await holdReferral(db, sqlite, {
		referrerOrgId: orgId,
		refereeStableUserId: referee.stableUserId,
	})

	await signInWithGoogle(env, referee.email)

	expect(referral(sqlite, referee.stableUserId)).toEqual(rewarded)
	expect(creditExpiry(sqlite, orgId)).toBeTruthy()
	expect(creditExpiry(sqlite, owner.stableUserId)).toBeNull()
	expect(creditExpiry(sqlite, referee.stableUserId)).toBeTruthy()
})

test('an org owner verifying with social sign-in releases a referral held on the verified-owner gate', async () => {
	const { sqlite, db } = createMigratedDb()
	const env = createEnv(db)
	const owner = await seedPerson(sqlite, 1, 'owner', false)
	const orgId = seedTeamOrg(sqlite, 'acme', owner.stableUserId)
	const referee = await seedPerson(sqlite, 2, 'referee', true)
	await holdReferral(db, sqlite, {
		referrerOrgId: orgId,
		refereeStableUserId: referee.stableUserId,
	})

	await signInWithGoogle(env, owner.email)

	expect(referral(sqlite, referee.stableUserId)).toEqual(rewarded)
	expect(creditExpiry(sqlite, orgId)).toBeTruthy()
	expect(creditExpiry(sqlite, referee.stableUserId)).toBeTruthy()
})
