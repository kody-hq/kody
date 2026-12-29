import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import {
	createAuthCookie,
	readParsedAuthSession,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import {
	endBrowserAccountActivation,
	isAuthSessionRevoked,
} from '#app/auth-session-revocation.ts'
import {
	readAccountSwitchMarker,
	writeAddAccountIntent,
} from '#app/account-switch-cookies.ts'
import {
	createAppEnv,
	createMigratedDb,
	getCookiePair,
	seedUser,
} from '#worker/test-support/auth-provider-harness.ts'
import type * as signupWelcomeCredits from '#worker/billing/signup-welcome-credits.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

const lifecycleMocks = vi.hoisted(() => ({
	scheduleUserCreatedEvent: vi.fn(),
}))

const welcomeCreditMocks = vi.hoisted(() => ({
	maybeGrantSignupWelcomeCredits: vi.fn<
		typeof signupWelcomeCredits.maybeGrantSignupWelcomeCredits
	>(async () => ({
		applied: true,
		entryId: 'signup_welcome:test',
		balanceMicroUsd: 5_000_000,
		createdAt: '2026-09-29T00:00:00.000Z',
	})),
	reconcileSignupWelcomeCreditsIfPending: vi.fn<
		typeof signupWelcomeCredits.reconcileSignupWelcomeCreditsIfPending
	>(async () => null),
}))

vi.mock('#worker/identity/schedule-user-lifecycle-event.ts', () => ({
	scheduleUserCreatedEvent: (...args: Array<unknown>) =>
		lifecycleMocks.scheduleUserCreatedEvent(...args),
	scheduleUserDeletedEvent: vi.fn(),
}))

vi.mock('#worker/billing/signup-welcome-credits.ts', () => ({
	maybeGrantSignupWelcomeCredits: (
		...args: Parameters<
			typeof signupWelcomeCredits.maybeGrantSignupWelcomeCredits
		>
	) => welcomeCreditMocks.maybeGrantSignupWelcomeCredits(...args),
	reconcileSignupWelcomeCreditsIfPending: (
		...args: Parameters<
			typeof signupWelcomeCredits.reconcileSignupWelcomeCreditsIfPending
		>
	) => welcomeCreditMocks.reconcileSignupWelcomeCreditsIfPending(...args),
}))

const { createAuthHandler } = await import('#app/handlers/auth.ts')
import { createPasswordHash } from '@kody-internal/shared/password-hash.ts'
import {
	consoleError,
	consoleInfo,
	consoleWarn,
} from '#worker/test-support/console-spies.ts'
import {
	auditEventSummaries,
	logAuditEventSpy,
} from '#worker/test-support/audit-log-spy.ts'
import { reservedUsernamesKvKey } from '#worker/identity/reserved-username-settings.ts'

const testCookieSecret = 'test-cookie-secret-0123456789abcdef0123456789'

const signupAccepted = {
	ok: true,
	mode: 'signup',
	emailVerificationRequired: true,
	message: 'Check your email to verify your account.',
}
const verificationSendFailed = {
	error: 'Unable to send the verification email. Please try signing up again.',
}

function createMemoryKv(initial?: Record<string, string>) {
	const store = new Map<string, string>(Object.entries(initial ?? {}))
	return {
		async get(key: string, type?: string) {
			const raw = store.get(key)
			if (raw === undefined) return null
			return type === 'json' ? JSON.parse(raw) : raw
		},
		async put(key: string, value: string) {
			store.set(key, value)
		},
	} as unknown as KVNamespace
}

function createAuthTestContext(
	options: {
		failRoleAssignment?: boolean
		emailConfigured?: boolean
		kv?: KVNamespace
		sentryEnvironment?: 'test' | 'preview' | 'production'
		hardBouncedEmail?: string
		verificationCapExhausted?: boolean
	} = {},
) {
	const testDb = createTestDb({
		failRoleAssignment: options.failRoleAssignment ?? false,
		hardBouncedEmail: options.hardBouncedEmail,
		verificationCapExhausted: options.verificationCapExhausted,
	})
	const sentryEnvironment = options.sentryEnvironment ?? 'test'
	const handler = createAuthHandler({
		COOKIE_SECRET: testCookieSecret,
		APP_DB: testDb.db,
		SENTRY_ENVIRONMENT: sentryEnvironment,
		// Production refuses public forms without Turnstile; tests that set
		// production still exercise auth past the protection gate.
		...(sentryEnvironment === 'production'
			? {
					TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
					TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
				}
			: {}),
		...(options.kv ? { BUNDLE_ARTIFACTS_KV: options.kv } : {}),
		...(options.emailConfigured
			? {
					CLOUDFLARE_ACCOUNT_ID: 'cf-account-test',
					CLOUDFLARE_API_TOKEN: 'cf-token-test',
					CLOUDFLARE_API_BASE_URL: 'https://cloudflare-api.example.com',
				}
			: {}),
	} as unknown as Parameters<typeof createAuthHandler>[0])

	function request(
		body: unknown,
		url = 'http://example.com/auth',
		cookie?: string,
	) {
		return handler({
			request: new Request(url, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					...(cookie ? { Cookie: cookie } : {}),
				},
				body: typeof body === 'string' ? body : JSON.stringify(body),
			}),
		})
	}

	return {
		testDb,
		request,
		signup(
			email: string,
			username: string | undefined,
			extra: Record<string, unknown> = {},
			cookie?: string,
		) {
			return request(
				{
					email,
					username,
					password: 'password123',
					mode: 'signup',
					...extra,
				},
				'http://example.com/auth',
				cookie,
			)
		},
	}
}

const utmColumns = [
	'utm_source',
	'utm_medium',
	'utm_campaign',
	'utm_content',
	'utm_term',
	'first_touch_landing_path',
	'first_touch_referrer',
	'last_active_at',
] as const

type TestUser = {
	id: number
	email: string
	username: string
	password_hash: string
	plan: string | null
	stable_user_id: string
	personal_org_id: string
} & Record<(typeof utmColumns)[number], string | null>

function createTestDb(
	options: {
		failRoleAssignment?: boolean
		hardBouncedEmail?: string
		verificationCapExhausted?: boolean
	} = {},
) {
	let nextId = 1
	const users = new Map<string, TestUser>()
	const notificationPreferences: Array<{
		userId: string
		kind: string
		channel: string
		enabled: number
		source: string
		updatedAt: string
	}> = []
	const db = {
		async batch(statements: Array<{ run: () => Promise<unknown> }>) {
			const results = []
			for (const statement of statements) results.push(await statement.run())
			return results
		},
		prepare(query: string) {
			const normalizedQuery = query.replace(/\s+/g, ' ').trim().toLowerCase()
			return {
				async run() {
					return { meta: { changes: 0, last_row_id: 0 } }
				},
				bind(...params: Array<unknown>) {
					const findUser = (column: 'email' | 'username') => {
						const needle = String(params[0] ?? '').toLowerCase()
						return (
							Array.from(users.values()).find(
								(user) => user[column].toLowerCase() === needle,
							) ?? null
						)
					}

					const insertUser = () => {
						const columnMatch = normalizedQuery.match(
							/insert into "users" \(([^)]+)\)/,
						)
						const columnList = columnMatch?.[1]
						const columns = columnList
							? columnList
									.split(',')
									.map((column) => column.trim().replaceAll('"', ''))
							: []
						const values = Object.fromEntries(
							columns.map((column, index) => [column, params[index]]),
						)
						const username = String(values.username ?? '')
						const email = String(values.email ?? '')
						const normalizedEmail = email.toLowerCase()
						if (users.has(normalizedEmail)) {
							throw new Error('UNIQUE constraint failed: users.email')
						}
						if (findUserByUsername(username)) {
							throw new Error('UNIQUE constraint failed: users.username')
						}
						const nullable = (value: unknown) =>
							value == null ? null : String(value)
						const user = {
							id: nextId,
							email,
							username,
							password_hash: String(values.password_hash ?? ''),
							plan: nullable(values.plan),
							stable_user_id: String(values.stable_user_id ?? ''),
							personal_org_id: String(values.personal_org_id ?? ''),
							...Object.fromEntries(
								utmColumns.map((column) => [column, nullable(values[column])]),
							),
						} as TestUser
						nextId += 1
						users.set(normalizedEmail, user)
						return user
					}

					const executeAll = async () => {
						const empty = { results: [], meta: { changes: 0, last_row_id: 0 } }
						if (
							normalizedQuery.startsWith('select') &&
							normalizedQuery.includes('from "users"')
						) {
							const column = /"email"\s*=/.test(normalizedQuery)
								? 'email'
								: /"username"\s*=/.test(normalizedQuery)
									? 'username'
									: null
							if (column) {
								const user = findUser(column)
								return { ...empty, results: user ? [{ ...user }] : [] }
							}
						}
						if (normalizedQuery.includes('insert into "users"')) {
							const user = insertUser()
							return {
								results: [{ ...user }],
								meta: { changes: 1, last_row_id: user.id },
							}
						}
						if (/insert into "?email_verifications/.test(normalizedQuery)) {
							return { results: [], meta: { changes: 1, last_row_id: 1 } }
						}
						return empty
					}

					return {
						all: executeAll,
						async first() {
							if (
								normalizedQuery.includes('from email_recipient_suppressions')
							) {
								const recipient = String(params[0] ?? '').toLowerCase()
								return options.hardBouncedEmail?.toLowerCase() === recipient
									? {
											recipient,
											verification_suppressed_at: '2026-01-01T00:00:00.000Z',
											last_status: 'bounced',
										}
									: null
							}
							if (
								normalizedQuery.includes('from _rate_limits') &&
								normalizedQuery.includes('count')
							) {
								if (!options.verificationCapExhausted) {
									return { count: 0, oldest: null }
								}
								return {
									count: 5,
									oldest: Math.floor(Date.now() / 1000) - 60,
								}
							}
							const result = await executeAll()
							return result.results[0] ?? null
						},
						async run() {
							if (
								normalizedQuery.includes('insert into notification_preferences')
							) {
								const [userId, kind, channel, enabled, source, updatedAt] =
									params.map(String)
								notificationPreferences.push({
									userId: userId!,
									kind: kind!,
									channel: channel!,
									enabled: Number(enabled),
									source: source!,
									updatedAt: updatedAt!,
								})
								return { meta: { changes: 1, last_row_id: 0 } }
							}
							if (normalizedQuery.includes('insert into _rate_limits')) {
								return { meta: { changes: 1, last_row_id: 1 } }
							}
							if (normalizedQuery.includes('insert into "users"')) {
								const user = insertUser()
								return { meta: { changes: 1, last_row_id: user.id } }
							}
							if (
								/(delete from|insert into) "?email_verifications/.test(
									normalizedQuery,
								)
							) {
								return { meta: { changes: 1, last_row_id: 1 } }
							}
							if (
								normalizedQuery.includes('insert or ignore into user_roles')
							) {
								// changes: 0 simulates a missing seeded role (partial
								// migration), which must fail the signup.
								return {
									meta: {
										changes: options.failRoleAssignment ? 0 : 1,
										last_row_id: 0,
									},
								}
							}
							if (normalizedQuery.includes('delete from users')) {
								const userId = Number(params[0])
								for (const [email, user] of users) {
									if (user.id === userId) {
										users.delete(email)
										return { meta: { changes: 1, last_row_id: 0 } }
									}
								}
							}
							return { meta: { changes: 0, last_row_id: 0 } }
						},
					}
				},
			}
		},
		async exec() {
			return
		},
	} as unknown as D1Database

	function findUserByUsername(username: string) {
		return Array.from(users.values()).some(
			(user) => user.username.toLowerCase() === username.toLowerCase(),
		)
	}

	async function addUser(email: string, password: string, username = email) {
		const user = {
			id: nextId,
			email,
			username,
			password_hash: await createPasswordHash(password),
			plan: 'free',
			stable_user_id: testStableUserIdFromEmail(email),
			personal_org_id: testStableUserIdFromEmail(email),
			...Object.fromEntries(utmColumns.map((column) => [column, null])),
		} as TestUser
		nextId += 1
		users.set(email.toLowerCase(), user)
		return user
	}

	return { db, users, addUser, notificationPreferences }
}

beforeAll(() => {
	setAuthSessionSecret(testCookieSecret)
})

afterEach(() => {
	vi.unstubAllGlobals()
})

function stubCloudflareEmailFetch(
	result: { ok: true } | { ok: false; message: string },
) {
	const fetchStub = vi.fn(async () =>
		result.ok
			? Response.json({ success: true, result: { message_id: 'msg-1' } })
			: Response.json(
					{ success: false, errors: [{ message: result.message }] },
					{ status: 500 },
				),
	)
	vi.stubGlobal('fetch', fetchStub)
	return fetchStub
}

function expectAuthAudit(action: string, result: string, extra = {}) {
	expect(logAuditEventSpy).toHaveBeenCalledWith(
		expect.objectContaining({ category: 'auth', action, result, ...extra }),
	)
}

test('auth handler login and signup workflow', async () => {
	// Production signups must actually deliver the verification email, so
	// the production context gets a (stubbed) configured Cloudflare sender.
	const productionContext = createAuthTestContext({ emailConfigured: true })
	const signupContext = createAuthTestContext()
	stubCloudflareEmailFetch({ ok: true })

	const invalidRequests: Array<[unknown, number, string]> = [
		['{', 400, 'Invalid JSON payload.'],
		[null, 400, 'Invalid request body.'],
		[{ email: 'a@b.com' }, 400, 'Invalid request body.'],
		[
			{ email: 'someone@example.com', password: 'secret', mode: 'login' },
			401,
			'Invalid email or password.',
		],
	]
	for (const [body, status, error] of invalidRequests) {
		const response = await productionContext.request(body)
		expect([response.status, await response.json()]).toEqual([
			status,
			{ error },
		])
	}
	expectAuthAudit('login', 'failure', { reason: 'invalid_credentials' })

	const openSignupResponse = await productionContext.signup(
		'new@example.com',
		'newcomer',
	)
	expect(openSignupResponse.status).toBe(200)
	expect(await openSignupResponse.json()).toEqual(signupAccepted)
	expect(productionContext.testDb.users.has('new@example.com')).toBe(true)

	// A registered address gets the accepted body and no session, so the
	// endpoint does not confirm which addresses hold accounts.
	await productionContext.testDb.addUser('taken@example.com', 'secret', 'taken')
	const blockedExistingResponse = await productionContext.signup(
		'taken@example.com',
		'another-name',
	)
	expect(blockedExistingResponse.status).toBe(200)
	expect(await blockedExistingResponse.json()).toEqual(signupAccepted)

	const weakPasswordSignupResponse = await signupContext.signup(
		'weak@example.com',
		'weak-jane',
		{ password: 'short' },
	)
	expect(weakPasswordSignupResponse.status).toBe(400)
	expect(await weakPasswordSignupResponse.json()).toEqual({
		error: 'Password must be at least 8 characters.',
	})
	expect(signupContext.testDb.users.has('weak@example.com')).toBe(false)

	const allowedSignupResponse = await signupContext.signup(
		'allowed@example.com',
		'allowed-jane',
	)
	expect(allowedSignupResponse.status).toBe(200)
	expect(await allowedSignupResponse.json()).toEqual(signupAccepted)
	const allowedUser = signupContext.testDb.users.get('allowed@example.com')
	expect(allowedUser).toMatchObject({
		username: 'allowed-jane',
	})
	expect(allowedUser?.personal_org_id).not.toBe('')
	expect(allowedUser?.personal_org_id).not.toBe(allowedUser?.stable_user_id)
	expect(allowedUser?.personal_org_id).toMatch(/^[a-f0-9]{64}$/)
	expect(
		allowedSignupResponse.headers
			.getSetCookie()
			.some(
				(cookie) =>
					cookie.startsWith('kody_ref=') && cookie.includes('Max-Age=0'),
			),
	).toBe(true)
	// The signup context has no email sender configured, so the skipped
	// verification send logs at info level in the non-production runtime.
	expect(consoleInfo).toHaveBeenCalledWith(
		'email-verification-send-skipped',
		expect.any(Number),
	)

	await signupContext.testDb.addUser(
		'existing@example.com',
		'secret',
		'existing-jane',
	)

	// Reserved usernames double as reserved email local parts
	// ({username}@<platform domain>), so signup must deny them.
	const usernameRejections: Array<[string | undefined, number, string]> = [
		[undefined, 400, 'Username is required.'],
		[
			'no spaces',
			400,
			'Username must be 3 to 32 characters, use only letters, numbers, and single hyphens (no two in a row), and start and end with a letter or number.',
		],
		['kody', 400, 'This username is reserved.'],
		['postmaster', 400, 'This username is reserved.'],
		['kody-r-0123456789abcdef', 400, 'This username is reserved.'],
		['me', 400, 'This username is reserved.'],
		['ME', 400, 'This username is reserved.'],
		['Existing-Jane', 409, 'Username already registered.'],
	]
	for (const [username, status, error] of usernameRejections) {
		const response = await signupContext.signup(
			`${crypto.randomUUID().slice(0, 8)}@example.com`,
			username,
		)
		expect([username, response.status, await response.json()]).toEqual([
			username,
			status,
			{ error },
		])
	}

	// An already-registered email must be indistinguishable from a fresh
	// signup in status and body (no account enumeration); only the session
	// cookie is withheld and nothing is created.
	const duplicateEmailResponse = await signupContext.signup(
		'existing@example.com',
		'brand-new-name',
	)
	expect(duplicateEmailResponse.status).toBe(200)
	expect(await duplicateEmailResponse.json()).toEqual(signupAccepted)
	expect(duplicateEmailResponse.headers.get('Set-Cookie')).toBeNull()
	expectAuthAudit('signup', 'failure', { reason: 'email_exists' })

	const email = 'session-user@example.com'
	const sessionUser = await productionContext.testDb.addUser(email, 'secret')
	sessionUser.personal_org_id = testStableUserIdFromEmail(
		'distinct-personal-org@example.com',
	)
	const login = (extra = {}, url?: string) =>
		productionContext.request(
			{ email, password: 'secret', mode: 'login', ...extra },
			url,
		)

	for (const [extra, maxAge] of [
		[{}, 'Max-Age=604800'],
		[{ rememberMe: true }, 'Max-Age=2592000'],
	] as const) {
		const response = await login(extra)
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ ok: true, mode: 'login' })
		const cookie = response.headers.get('Set-Cookie') ?? ''
		expect(cookie).toContain('kody_session=')
		expect(cookie).toContain(maxAge)
	}
	expect(
		welcomeCreditMocks.reconcileSignupWelcomeCreditsIfPending,
	).toHaveBeenLastCalledWith({
		env: expect.objectContaining({ APP_DB: productionContext.testDb.db }),
		db: productionContext.testDb.db,
		userId: sessionUser.personal_org_id,
	})
	expect(sessionUser.personal_org_id).not.toBe(sessionUser.stable_user_id)
	expectAuthAudit('login', 'success', { email })

	const secureCookieResponse = await login({}, 'https://example.com/auth')
	expect(secureCookieResponse.headers.get('Set-Cookie') ?? '').toContain(
		'Secure',
	)
	// The full workflow audits exactly these events, in order: the unknown
	// login, the first open signup, the registered-email attempt, the
	// weak-password rejection, the second open signup, the eight username
	// rejections, the duplicate-email rejection, and the three successful
	// logins.
	expect(auditEventSummaries()).toEqual([
		'login:failure',
		'signup:success',
		'signup:failure',
		'signup:failure',
		'signup:success',
		...Array.from({ length: 9 }, () => 'signup:failure'),
		'login:success',
		'login:success',
		'login:success',
	])
})

test.each([true, false, undefined, 'true'])(
	'password signup records only explicit newsletter consent: %s',
	async (choice) => {
		const context = createAuthTestContext()
		const response = await context.signup(
			'reader@example.com',
			'reader-choice',
			{ marketingEmailOptIn: choice },
		)
		expect(response.status).toBe(200)
		const user = context.testDb.users.get('reader@example.com')
		expect(context.testDb.notificationPreferences).toEqual(
			choice === true
				? [
						{
							userId: user?.stable_user_id,
							kind: 'newsletter',
							channel: 'email',
							enabled: 1,
							source: 'signup',
							updatedAt: expect.any(String),
						},
					]
				: [],
		)
	},
)

test.each(['add intent expires', 'ordinary account changes'])(
	'completed signup offers sign-in if the %s',
	async (scenario) => {
		const { sqlite, db } = createMigratedDb()
		const env = createAppEnv(db, { COOKIE_SECRET: testCookieSecret })
		const activeEmail = 'active-signup@example.test'
		const stableUserId = testStableUserIdFromEmail(activeEmail)
		await seedUser(sqlite, {
			id: 1,
			email: activeEmail,
			username: 'active-signup',
			emailVerified: true,
		})
		const url = 'http://example.com/auth'
		const active = getCookiePair(
			await createAuthCookie(
				{ email: activeEmail, stableUserId, rememberMe: false },
				false,
			),
		)
		const intent = getCookiePair(
			await writeAddAccountIntent(
				new Request(url, { headers: { Cookie: active } }),
				testCookieSecret,
				stableUserId,
			),
		)
		const now = Date.now()
		const clock = vi.spyOn(Date, 'now')
		const adding = scenario === 'add intent expires'
		if (adding) {
			lifecycleMocks.scheduleUserCreatedEvent.mockImplementationOnce(() => {
				clock.mockReturnValue(now + 11 * 60_000)
			})
		} else {
			await endBrowserAccountActivation(
				new Request(url, { headers: { Cookie: active } }),
				env,
			)
		}
		try {
			const email = 'new-signup@example.com'
			const response = await createAuthHandler(env)({
				request: new Request(url, {
					method: 'POST',
					headers: { Cookie: adding ? `${active}; ${intent}` : active },
					body: JSON.stringify({
						email,
						password: 'password123',
						username: 'violet-garden',
						mode: 'signup',
						addAccount: adding,
					}),
				}),
			})
			expect([response.status, await response.json()]).toEqual([
				409,
				expect.objectContaining({ code: 'account_created_sign_in' }),
			])
			const cookies = response.headers.getSetCookie()
			if (adding)
				expect(cookies).toContainEqual(
					expect.stringMatching(/^kody_add_account=.*Max-Age=0/),
				)
			expect(cookies.some((cookie) => cookie.startsWith('kody_session='))).toBe(
				false,
			)
			expect(
				sqlite.prepare('SELECT email FROM users WHERE email = ?').get(email),
			).toMatchObject({ email })
		} finally {
			clock.mockRestore()
		}
	},
)

test('password signup reads first-touch attribution from the kody_first_touch cookie and persists UTMs once', async () => {
	const context = createAuthTestContext()

	// Attribution relayed in the body is ignored; the cookie is the only path.
	const plainEmail = 'newbie@example.com'
	expect(
		(
			await context.signup(plainEmail, 'newbie', {
				utmSource: 'body-relay',
				landingPath: '/body-relay',
			})
		).status,
	).toBe(200)
	const plainStableUserId = context.testDb.users.get(plainEmail)?.stable_user_id
	expect(plainStableUserId).toMatch(/^[a-f0-9]{64}$/)
	expect(plainStableUserId).not.toBe(testStableUserIdFromEmail(plainEmail))
	expect(lifecycleMocks.scheduleUserCreatedEvent).toHaveBeenCalledWith({
		env: expect.anything(),
		source: 'signup',
		user: {
			id: plainStableUserId,
			username: 'newbie',
			email: plainEmail,
		},
		attribution: null,
	})
	expect(
		welcomeCreditMocks.maybeGrantSignupWelcomeCredits,
	).toHaveBeenCalledWith({
		env: expect.objectContaining({ APP_DB: expect.anything() }),
		db: expect.anything(),
		userId: expect.stringMatching(/^[a-f0-9]{64}$/),
	})
	expect(
		welcomeCreditMocks.maybeGrantSignupWelcomeCredits.mock.calls[0]?.[0]
			?.userId,
	).not.toBe(plainStableUserId)

	const email = 'attributed@example.com'
	const response = await context.signup(
		email,
		'attributed',
		{},
		`kody_ref=; kody_first_touch=${new URLSearchParams({
			utm_source: 'youtube',
			utm_medium: 'video',
			utm_campaign: 'bwk-2026-08-27',
			landing_path: '/signup',
			referrer: 'https://youtube.com/watch?v=abc',
		})}`,
	)
	expect(response.status).toBe(200)
	expect(response.headers.getSetCookie()).toContain(
		'kody_first_touch=; Path=/; Max-Age=0; SameSite=Lax',
	)
	const user = context.testDb.users.get(email)
	expect(user).toMatchObject({
		utm_source: 'youtube',
		utm_medium: 'video',
		utm_campaign: 'bwk-2026-08-27',
		first_touch_landing_path: '/signup',
		first_touch_referrer: 'https://youtube.com/watch?v=abc',
	})
	expect(user?.last_active_at).toBeTruthy()
	expect(lifecycleMocks.scheduleUserCreatedEvent).toHaveBeenCalledWith(
		expect.objectContaining({
			attribution: expect.objectContaining({
				utmSource: 'youtube',
				utmMedium: 'video',
				utmCampaign: 'bwk-2026-08-27',
				landingPath: '/signup',
			}),
		}),
	)
})

test('signup fails when the default user role cannot be assigned', async () => {
	const context = createAuthTestContext({ failRoleAssignment: true })

	const response = await context.signup('roleless@example.com', 'roleless-jane')
	expect(response.status).toBe(500)
	expect(await response.json()).toEqual({ error: 'Unable to create account.' })
	expect(response.headers.get('Set-Cookie')).toBeNull()
	// The created user row is rolled back so signup can be retried.
	expect(context.testDb.users.has('roleless@example.com')).toBe(false)
	expect(auditEventSummaries()).toEqual(['signup:failure'])
	expectAuthAudit('signup', 'failure')
})

test('signup rolls back when the verification email cannot be sent', async () => {
	consoleError.mockImplementation(() => {})
	consoleWarn.mockImplementation(() => {})
	const context = createAuthTestContext({ emailConfigured: true })
	stubCloudflareEmailFetch({ ok: false, message: 'delivery refused' })

	const response = await context.signup(
		'undeliverable@example.com',
		'undeliverable-jane',
	)
	expect(response.status).toBe(500)
	expect(await response.json()).toEqual(verificationSendFailed)
	expect(response.headers.get('Set-Cookie')).toBeNull()
	// The created user row is rolled back so signup can be retried.
	expect(context.testDb.users.has('undeliverable@example.com')).toBe(false)
	// Only the verification failure is logged; the rollback delete succeeds.
	expect(consoleError).toHaveBeenCalledTimes(1)
	expect(consoleError).toHaveBeenCalledWith(
		expect.any(String),
		expect.any(Error),
	)
	// The failed Cloudflare API send is warned for operators.
	expect(consoleWarn).toHaveBeenCalledWith(
		'cloudflare-email-api-failed',
		expect.any(String),
	)
})

test('password sign-in requires a Turnstile token when configured', async () => {
	const context = createAuthTestContext({ sentryEnvironment: 'production' })
	const response = await context.request({
		email: 'user@example.com',
		password: 'password123',
		mode: 'login',
	})

	expect(response.status).toBe(400)
	expect(await response.json()).toEqual({
		error: 'Please complete the human verification challenge.',
	})
	expect(response.headers.get('Set-Cookie')).toBeNull()
})

test('production signup fails closed when no verification email sender is configured', async () => {
	consoleError.mockImplementation(() => {})
	const context = createAuthTestContext({ sentryEnvironment: 'production' })
	const fetchSpy = vi.fn(async (url: string) => {
		if (String(url).includes('turnstile')) {
			return Response.json({ success: true, hostname: 'example.com' })
		}
		throw new Error(`Unexpected fetch: ${url}`)
	})
	vi.stubGlobal('fetch', fetchSpy)
	try {
		const response = await context.signup(
			'no-sender@example.com',
			'no-sender-jane',
			{ turnstileToken: 'test-token' },
		)
		expect(response.status).toBe(500)
		expect(await response.json()).toEqual(verificationSendFailed)
		expect(context.testDb.users.has('no-sender@example.com')).toBe(false)
		expect(consoleError).toHaveBeenCalledWith(
			expect.any(String),
			expect.any(Error),
		)
		// The skipped send is logged with the unconfigured-sender tag.
		expect(consoleInfo).toHaveBeenCalledWith(
			'cloudflare-email-unconfigured',
			expect.any(String),
		)
	} finally {
		vi.unstubAllGlobals()
	}
})

test('signup rejects KV-added reserved usernames and accepts unreserved built-ins', async () => {
	const kv = createMemoryKv({
		[reservedUsernamesKvKey]: JSON.stringify({
			added: ['brandnew'],
			removed: ['faq'],
			updatedAt: '2026-09-02T00:00:00.000Z',
			updatedBy: 'admin-stable-id',
		}),
	})
	const context = createAuthTestContext({ kv })

	const addedResponse = await context.signup(
		'brandnew-holder@example.com',
		'brandnew',
	)
	expect(addedResponse.status).toBe(400)
	expect(await addedResponse.json()).toEqual({
		error: 'This username is reserved.',
	})

	const unreservedResponse = await context.signup(
		'faq-holder@example.com',
		'faq',
	)
	expect(unreservedResponse.status).toBe(200)
	expect(await unreservedResponse.json()).toEqual(signupAccepted)
})

test('signup rejects invalid, mistyped, and disposable emails before creating a user', async () => {
	const context = createAuthTestContext()

	const invalid = await context.signup('jjenzz', 'jjenzz')
	expect(invalid.status).toBe(400)
	expect(await invalid.json()).toEqual({
		error: 'Enter a valid email address, like name@gmail.com.',
		code: 'invalid_email',
	})
	expect(context.testDb.users.has('jjenzz')).toBe(false)
	expectAuthAudit('signup', 'failure', { reason: 'invalid_email' })

	const typo = await context.signup('ada@gmial.com', 'ada-typo')
	expect(typo.status).toBe(400)
	expect(await typo.json()).toEqual({
		error: 'That email domain looks mistyped. Did you mean ada@gmail.com?',
		code: 'email_typo',
		suggestion: 'ada@gmail.com',
	})
	expect(context.testDb.users.has('ada@gmial.com')).toBe(false)

	await context.testDb.addUser('taken@mailinator.com', 'secret', 'taken-mail')
	const disposable = await context.signup(
		'new@mailinator.com',
		'mailinator-new',
	)
	expect(disposable.status).toBe(400)
	const disposableBody = await disposable.json()
	expect(disposableBody).toMatchObject({ code: 'disposable_email' })
	// An address that already has an account gets the same rejection, so the
	// error does not reveal whether the account exists.
	const disposableExisting = await context.signup(
		'taken@mailinator.com',
		'mailinator-taken',
	)
	expect(disposableExisting.status).toBe(disposable.status)
	expect(await disposableExisting.json()).toEqual(disposableBody)
})

test('login still accepts an existing account whose email has no @', async () => {
	const context = createAuthTestContext()
	await context.testDb.addUser('jjenzz', 'secret', 'jjenzz')
	const response = await context.request({
		email: 'jjenzz',
		password: 'secret',
		mode: 'login',
	})
	expect(response.status).toBe(200)
	expect(await response.json()).toEqual({ ok: true, mode: 'login' })
})

test.each(['password', 'challenge', 'add challenge', 'failed'])(
	'password login retires embedded apps only when it replaces or clears a sign-in (%s)',
	async (mode) => {
		const { sqlite, db } = createMigratedDb()
		const env = createAppEnv(db, { COOKIE_SECRET: testCookieSecret })
		const activeEmail = 'active@example.test'
		const personId = testStableUserIdFromEmail(activeEmail)
		const email = 'other@example.test'
		await seedUser(sqlite, {
			id: 1,
			email: activeEmail,
			username: 'active-user',
			emailVerified: true,
		})
		await seedUser(sqlite, {
			id: 2,
			email,
			username: 'other-user',
			emailVerified: true,
		})
		if (mode.includes('challenge')) {
			sqlite.exec(`INSERT INTO verifications (type, target, secret, algorithm, digits, period, char_set)
				VALUES ('2fa', '2', 'test-secret', 'SHA1', 6, 30, '0123456789')`)
		}
		const active = getCookiePair(
			await createAuthCookie(
				{
					email: activeEmail,
					stableUserId: personId,
					rememberMe: true,
				},
				false,
			),
		)
		const url = 'http://example.com/auth'
		const previous = new Request(url, { headers: { Cookie: active } })
		const sessionId = (await readParsedAuthSession(previous))!.sessionId!
		const adding = mode === 'add challenge'
		const intent = adding
			? getCookiePair(
					await writeAddAccountIntent(previous, testCookieSecret, personId),
				)
			: null
		const submit = () =>
			createAuthHandler(env)({
				request: new Request(url, {
					method: 'POST',
					headers: { Cookie: intent ? active + '; ' + intent : active },
					body: JSON.stringify({
						email,
						password: mode === 'failed' ? 'wrong' : 'test-password',
						mode: 'login',
						addAccount: adding,
					}),
				}),
			})
		const response = await submit()
		expect(response.status).toBe(mode === 'failed' ? 401 : 200)
		if (mode.includes('challenge')) {
			expect(await response.json()).toMatchObject({ requiresTwoFactor: true })
		}
		const current = response.headers
			.getSetCookie()
			.find((cookie) => cookie.startsWith('kody_session='))
		if (mode === 'password') expect(current).toMatch(/^kody_session=.+/)
		else if (mode === 'challenge') expect(current).toContain('Max-Age=0')
		else expect(current).toBeUndefined()
		const marker = response.headers
			.getSetCookie()
			.find((cookie) => cookie.startsWith('kody_account_switch='))
		if (mode === 'password' || mode === 'challenge') {
			const next = new Request(url, {
				headers: { Cookie: [current!, marker!].map(getCookiePair).join('; ') },
			})
			const nextSession = await readParsedAuthSession(next)
			expect(
				await readAccountSwitchMarker(
					next,
					testCookieSecret,
					nextSession?.sessionId ?? null,
				),
			).toBeTruthy()
			expect(
				await readAccountSwitchMarker(next, testCookieSecret, sessionId),
			).toBeNull()
		} else expect(marker).toBeUndefined()
		expect(
			await isAuthSessionRevoked(db, {
				personId,
				sessionId,
				activationId: sessionId,
			}),
		).toBe(mode === 'password' || mode === 'challenge')
		expect(await isAuthSessionRevoked(db, { personId, sessionId })).toBe(false)
		if (mode === 'password' || mode === 'challenge') {
			const delayed = await submit()
			expect(delayed.status).toBe(409)
			expect(delayed.headers.getSetCookie()).toEqual([])
		}
	},
)

test('ordinary login succeeds and clears an abandoned add intent', async () => {
	const context = createAuthTestContext()
	const email = 'returning@example.test'
	await context.testDb.addUser(email, 'secret', 'returning')
	const response = await context.request(
		{ email, password: 'secret', mode: 'login' },
		'http://example.com/auth',
		'kody_add_account=stale',
	)
	expect(response.status).toBe(200)
	expect(response.headers.getSetCookie()).toEqual([
		expect.stringMatching(/^kody_session=.+/),
		expect.stringMatching(/^kody_add_account=.*Max-Age=0/),
	])
})

test('signup refuses hard-bounced recipients and over-cap addresses before creating a user', async () => {
	const bounced = createAuthTestContext({
		hardBouncedEmail: 'bounced@example.com',
	})
	const bounceResponse = await bounced.signup(
		'Bounced@Example.com',
		'bounced-jane',
	)
	expect(bounceResponse.status).toBe(409)
	expect(await bounceResponse.json()).toMatchObject({
		code: 'recipient_hard_bounce',
	})
	expect(bounced.testDb.users.size).toBe(0)
	expectAuthAudit('signup', 'failure', { reason: 'recipient_hard_bounce' })

	const capped = createAuthTestContext({ verificationCapExhausted: true })
	const capResponse = await capped.signup('capped@example.com', 'capped-jane')
	expect(capResponse.status).toBe(429)
	expect(capResponse.headers.get('Retry-After')).toBeTruthy()
	const capBody = (await capResponse.json()) as { error: string; code: string }
	expect(capBody.code).toBe('verification_email_cap')
	expect(capBody.error).toContain('5 verification emails')
	expect(capBody.error).toContain('24 hours')
	expect(capped.testDb.users.size).toBe(0)
})
