import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import {
	accountDeviceApproveRateLimit,
	accountDevicePollRateLimit,
	accountDeviceStartRateLimit,
	formatDeviceLocation,
	handleAccountDeviceSignInDocument,
	loadAccountDeviceSignInView,
	prepareDeviceSignInRecovery,
	startAccountDeviceSignIn,
} from '#app/account-device-sign-in.ts'
import {
	createAuthCookie,
	readParsedAuthSession,
	rememberedSessionMaxAgeMs,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import {
	writeAddAccountIntent,
	writeBackgroundAccounts,
} from '#app/account-switch-cookies.ts'
import {
	prepareBrowserSignOut,
	replaceBrowserSession,
	retryInterruptedAccountChange,
} from '#app/auth-session-revocation.ts'
import { signOutBrowserAccount } from '#app/browser-account-switch.ts'
import { readLiveAuthSession } from '#app/request-auth-cache.ts'
import {
	decideDeviceAuthorizationForPerson,
	lookupDeviceAuthorization,
} from '#worker/oauth-device/verification.ts'
import { checkRateLimit } from '#worker/rate-limit.ts'
import * as deviceStore from '#worker/oauth-device/store.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { accountDeviceSignInPath } from '#universal/oauth-paths.ts'

const testEnv = env as Env & {
	TEST_MIGRATIONS: Array<D1Migration>
	TEST_AUDIT_MIGRATIONS: Array<D1Migration>
}

const appOrigin = 'https://app.kody.test:8788'
const email = 'account-device@example.com'
const kindleUserAgent =
	'Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/80.0.3987.149 Safari/537.36 Kindle/3.0'
const person = { personId: testStableUserIdFromEmail(email), email }
let nextIp = 1

beforeAll(async () => {
	await applyD1Migrations(testEnv.APP_DB, testEnv.TEST_MIGRATIONS)
	await applyD1Migrations(testEnv.AUDIT_DB, testEnv.TEST_AUDIT_MIGRATIONS)
	const mutableEnv = env as unknown as Record<string, string | undefined>
	mutableEnv.APP_BASE_URL = appOrigin
	mutableEnv.SENTRY_ENVIRONMENT = 'test'
	await seedAccount({ db: env.APP_DB, email, username: 'accountdevice' })
	setAuthSessionSecret(env.COOKIE_SECRET)
})

afterEach(() => {
	vi.unstubAllGlobals()
})

function freshIp() {
	nextIp += 1
	return `203.0.113.${nextIp}`
}

/** The limited browser presses "Sign in with another device" on `/login`. */
async function startOnLimitedBrowser(
	input: {
		ip?: string
		redirectTo?: string
		rememberMe?: boolean
		cookie?: string
		path?: string
	} = {},
) {
	const body = new URLSearchParams()
	if (input.redirectTo) body.set('redirectTo', input.redirectTo)
	if (input.rememberMe) body.set('rememberMe', 'on')
	return startAccountDeviceSignIn({
		env,
		request: new Request(
			new URL(input.path ?? accountDeviceSignInPath, appOrigin),
			{
				method: 'POST',
				headers: {
					Origin: appOrigin,
					'Content-Type': 'application/x-www-form-urlencoded',
					'User-Agent': kindleUserAgent,
					'CF-Connecting-IP': input.ip ?? freshIp(),
					...(input.cookie ? { Cookie: input.cookie } : {}),
				},
				body,
				cf: { city: 'Lehi', region: 'Utah', country: 'US' },
			},
		),
	})
}

function withCookies(cookie: string, response: Response | Array<string>) {
	const pairs = new Map<string, string>()
	for (const pair of cookie.split('; ')) {
		if (pair) pairs.set(pair.split('=')[0]!, pair)
	}
	const lines = Array.isArray(response)
		? response
		: response.headers.getSetCookie()
	for (const line of lines) {
		const pair = line.split(';')[0]!
		const name = pair.split('=')[0]!
		if (line.includes('Max-Age=0')) pairs.delete(name)
		else pairs.set(name, pair)
	}
	return [...pairs.values()].join('; ')
}

type StartInput = Parameters<typeof startOnLimitedBrowser>[0]

/** Follow the browser's automatic POST, but never click a second time. */
async function submitDeviceForm(input: StartInput, initial?: Response) {
	let cookie = input?.cookie ?? ''
	let response = initial ?? (await startOnLimitedBrowser(input))
	if (response.status === 307) {
		cookie = withCookies(cookie, response)
		response = await startOnLimitedBrowser({
			...input,
			cookie,
			path: response.headers.get('Location')!,
		})
	}
	return { cookie: withCookies(cookie, response), response }
}

async function started(input: StartInput) {
	const { cookie, response } = await submitDeviceForm(input)
	expect(response.status).toBe(303)
	expect(response.headers.get('Location')).toBe('/login/device')
	const device = cookie
		.split('; ')
		.filter((pair) => pair.startsWith('__Host-kody_account_device'))
	const code = device.find((pair) =>
		pair.startsWith('__Host-kody_account_device='),
	)
	expect(code).toBeDefined()
	return [code, ...device.filter((pair) => pair !== code)].join('; ')
}

function limitedRequest(cookie: string, ip = '198.51.100.40') {
	return new Request(`${appOrigin}${accountDeviceSignInPath}`, {
		headers: { Cookie: cookie, 'CF-Connecting-IP': ip },
	})
}

async function pendingCode(cookie: string) {
	const view = await loadAccountDeviceSignInView({
		env,
		request: limitedRequest(cookie),
		error: null,
	})
	if (view.kind !== 'pending') throw new Error(`Expected pending, ${view.kind}`)
	return view
}

function approverRequest(country = 'US') {
	return new Request(`${appOrigin}/device`, {
		headers: { 'CF-Connecting-IP': freshIp() },
		cf: { country },
	})
}

function decide(
	userCode: string,
	decision: 'approve' | 'deny',
	confirmFullAccount: boolean,
) {
	return decideDeviceAuthorizationForPerson({
		request: approverRequest(),
		env,
		user: person,
		userCode,
		decision,
		orgSlug: null,
		confirmFullAccount,
	})
}

async function clearApproveLimit() {
	// Checking a canceled code counts as a miss before the approval step.
	// Keep both counters separate between tests that share the same person.
	await env.APP_DB.prepare('DELETE FROM _rate_limits WHERE key IN (?, ?)')
		.bind(
			`oauth-device:account-approve:person:${person.personId}`,
			`oauth-device:verify:person:${person.personId}`,
		)
		.run()
		.catch((error: unknown) => {
			// The first rate-limited request creates this table.
			if (!String(error).includes('no such table: _rate_limits')) throw error
		})
}

test('an approved full-account sign-in signs the browser in once and emails the account', async () => {
	await clearApproveLimit()
	const sent: Array<string> = []
	const mutableEnv = env as unknown as Record<string, string | undefined>
	mutableEnv.CLOUDFLARE_ACCOUNT_ID = 'test-account'
	mutableEnv.CLOUDFLARE_API_TOKEN = 'test-token'
	mutableEnv.CLOUDFLARE_API_BASE_URL = 'https://api.cloudflare.test/client/v4'
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			sent.push(`${String(input)} ${String(init?.body ?? '')}`)
			return Response.json({ success: true, result: {} })
		}),
	)

	const cookie = await started({ redirectTo: '/account/billing' })
	const view = await pendingCode(cookie)
	expect(view.userCode).toMatch(/^[B-Z]{4}-[B-Z]{4}$/)
	expect(view.verificationUriComplete).toBe(
		`${appOrigin}/device?user_code=${view.userCode}`,
	)
	expect(view.minutesLeft).toBe(5)
	await expect(
		handleAccountDeviceSignInDocument({ env, request: limitedRequest(cookie) }),
	).resolves.toEqual({ refreshSeconds: 5 })

	const lookup = await lookupDeviceAuthorization({
		request: approverRequest('CA'),
		env,
		user: person,
		userCode: view.userCode,
	})
	expect(lookup).toMatchObject({
		kind: 'account',
		request: {
			userCode: view.userCode,
			requester: 'Kindle browser (Chrome 80)',
			location: 'Lehi, Utah, US',
			requestedMinutesAgo: 0,
			differentCountry: true,
		},
	})
	if (lookup.kind !== 'account') throw new Error('Expected account lookup')
	expect(Math.abs(lookup.request.requestedAt - Date.now() / 1000)).toBeLessThan(
		60,
	)

	await expect(decide(view.userCode, 'approve', false)).resolves.toEqual({
		kind: 'confirm_required',
	})
	await expect(
		handleAccountDeviceSignInDocument({ env, request: limitedRequest(cookie) }),
	).resolves.toEqual({ refreshSeconds: 5 })
	await expect(decide(view.userCode, 'approve', true)).resolves.toEqual({
		kind: 'approved',
		account: true,
	})

	const finished = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(cookie),
	})
	if (!(finished instanceof Response)) throw new Error('Expected a redirect')
	expect(finished.status).toBe(303)
	expect(finished.headers.get('Location')).toBe('/account/billing')
	const setCookies = finished.headers.getSetCookie()
	expect(
		setCookies.some((c) => c.startsWith('__Host-kody_account_device=;')),
	).toBe(true)
	const session = setCookies.find((c) => !c.includes('kody_account_device'))
	const sessionRequest = new Request(appOrigin, {
		headers: { Cookie: session?.split(';')[0] ?? '' },
	})
	await expect(readParsedAuthSession(sessionRequest)).resolves.toMatchObject({
		session: { email, rememberMe: false },
	})

	await expect(
		handleAccountDeviceSignInDocument({ env, request: limitedRequest(cookie) }),
	).resolves.toEqual({ refreshSeconds: null })
	await expect(
		loadAccountDeviceSignInView({
			env,
			request: limitedRequest(cookie),
			error: null,
		}),
	).resolves.toMatchObject({ kind: 'none' })

	await vi.waitFor(() => {
		expect(
			sent.some((body) =>
				body.includes('A browser signed in to your Kody account'),
			),
		).toBe(true)
	})
	const notice = sent.find((body) =>
		body.includes('A browser signed in to your Kody account'),
	)
	expect(notice).toContain('Kindle browser (Chrome 80)')
	expect(notice).toContain('Lehi, Utah, US')
	delete mutableEnv.CLOUDFLARE_API_TOKEN
	delete mutableEnv.CLOUDFLARE_ACCOUNT_ID
})

async function savedAccount() {
	const account = { stableUserId: person.personId, email, rememberMe: true }
	const saved = (
		await writeBackgroundAccounts(limitedRequest(''), env.COOKIE_SECRET, [
			{ ...account, issuedAt: Date.now(), lastActiveAt: Date.now() },
		])
	).split(';')[0]!
	return { account, saved }
}

test.each(['pending', 'approved', 'retry'])(
	'signing out of all accounts cancels only this browser’s device sign-in (%s)',
	async (stage) => {
		await clearApproveLimit()
		const { saved, account } = await savedAccount()
		const device = await started({ cookie: saved })
		const cookie = device + '; ' + saved
		const { userCode } = await pendingCode(cookie)
		const other = await started({})
		const { userCode: otherCode } = await pendingCode(other)
		await decide(otherCode, 'approve', true)
		if (stage !== 'pending') await decide(userCode, 'approve', true)
		let poll = cookie
		if (stage === 'retry') {
			await replaceBrowserSession(limitedRequest(saved), env, account)
			const interrupted = await handleAccountDeviceSignInDocument({
				env,
				request: limitedRequest(cookie),
			})
			if (!(interrupted instanceof Response))
				throw new Error('Expected a retry')
			expect(interrupted.headers.get('Location')).toBe(accountDeviceSignInPath)
			poll += '; ' + interrupted.headers.getSetCookie()[0]!.split(';')[0]
		}
		const signedOut = await signOutBrowserAccount(
			limitedRequest(cookie),
			env,
			null,
			true,
		)
		if (stage === 'pending')
			await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
				kind: 'not_found',
			})
		for (const remaining of [poll, device]) {
			await expect(
				handleAccountDeviceSignInDocument({
					env,
					request: limitedRequest(remaining),
				}),
			).resolves.toEqual({ refreshSeconds: null })
		}
		expect(signedOut.cookies).toContainEqual(
			expect.stringMatching(/^__Host-kody_account_device=;.*Max-Age=0/i),
		)
		await expect(
			loadAccountDeviceSignInView({
				env,
				request: limitedRequest(device),
				error: null,
			}),
		).resolves.toMatchObject({ kind: 'none' })
		const finished = await handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(other),
		})
		if (!(finished instanceof Response)) throw new Error('Expected a redirect')
		expect(finished.headers.get('Location')).toBe('/account')
	},
)

test.each(['old list', 'new login retry', 'no list'])(
	'a late device request stops after full sign-out (%s)',
	async (stage) => {
		await clearApproveLimit()
		const { saved } = await savedAccount()
		const device = await started({ cookie: saved })
		// The sign-out request left before the device response reached this tab.
		await signOutBrowserAccount(limitedRequest(saved), env, null, true)
		const { userCode } = await pendingCode(device)
		await decide(userCode, 'approve', true)
		let cookie = stage === 'no list' ? device : device + '; ' + saved
		if (stage === 'new login retry') {
			const retry = await retryInterruptedAccountChange(
				limitedRequest(saved),
				env,
			)
			expect(retry).toBeTruthy()
			cookie += '; ' + retry!.split(';')[0]
		}
		await expect(
			handleAccountDeviceSignInDocument({
				env,
				request: limitedRequest(cookie),
			}),
		).resolves.toEqual({ refreshSeconds: null })
		await expect(
			loadAccountDeviceSignInView({
				env,
				request: limitedRequest(device),
				error: null,
			}),
		).resolves.toMatchObject({ kind: 'none' })
	},
)

test('full sign-out can cancel a device request even with no saved accounts', async () => {
	await clearApproveLimit()
	const device = await started({})
	const { userCode } = await pendingCode(device)
	await decide(userCode, 'approve', true)
	await signOutBrowserAccount(limitedRequest(device), env, null, true)
	await expect(
		handleAccountDeviceSignInDocument({ env, request: limitedRequest(device) }),
	).resolves.toEqual({ refreshSeconds: null })
})

test('a failed sign-out rolls back device cancellation with the saved accounts', async () => {
	await clearApproveLimit()
	const { saved } = await savedAccount()
	const cookie = (await started({ cookie: saved })) + '; ' + saved
	const { userCode } = await pendingCode(cookie)
	await decide(userCode, 'approve', true)
	const replacement = (await started({ cookie })) + '; ' + saved
	const next = await pendingCode(replacement)
	const post = (path: string, cookie: string) =>
		new Request(new URL(path, appOrigin), {
			method: 'POST',
			headers: { Cookie: cookie, Origin: appOrigin },
		})
	const path = '/_serverFn/signOutAllAccounts'
	const reservation = await prepareBrowserSignOut(post(path, replacement), env)
	if (!reservation) throw new Error('Expected the sign-out reservation')
	expect(reservation.status).toBe(307)
	const confirmed = withCookies(replacement, reservation)
	const follow = post(path + reservation.headers.get('Location'), confirmed)
	expect(await prepareBrowserSignOut(follow, env)).toBeNull()
	await env.APP_DB.prepare(`CREATE TRIGGER fail_device_sign_out BEFORE INSERT ON revoked_auth_sessions
		BEGIN SELECT RAISE(ABORT, 'sign-out failed'); END`).run()
	try {
		await expect(
			signOutBrowserAccount(follow, env, null, true),
		).rejects.toThrow(/sign-out failed/)
	} finally {
		await env.APP_DB.prepare('DROP TRIGGER fail_device_sign_out').run()
	}
	expect((await pendingCode(confirmed)).userCode).toBe(next.userCode)
	// After the failed sign-out the old code still works, and the person
	// can choose to request another code from the sign-in page.
	const retry = await visitSignIn(confirmed)
	await pendingCode(await started({ cookie: retry }))
	const finished = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(withCookies(cookie, reservation)),
	})
	if (!(finished instanceof Response)) throw new Error('Expected a redirect')
	expect(finished.headers.get('Location')).toBe('/account')
})

test('full sign-out stops a delayed check of an earlier approved code after a new code replaces it', async () => {
	await clearApproveLimit()
	const first = await started({})
	const { userCode } = await pendingCode(first)
	await decide(userCode, 'approve', true)
	const delayed = limitedRequest(first)
	const second = await started({ cookie: first })
	const { userCode: secondCode } = await pendingCode(second)
	const other = await started({})
	const { userCode: otherCode } = await pendingCode(other)

	await signOutBrowserAccount(limitedRequest(second), env, null, true)
	await expect(
		handleAccountDeviceSignInDocument({ env, request: delayed }),
	).resolves.toEqual({ refreshSeconds: null })
	await expect(decide(secondCode, 'approve', true)).resolves.toMatchObject({
		kind: 'not_found',
	})
	await expect(decide(otherCode, 'approve', true)).resolves.toMatchObject({
		kind: 'approved',
	})
	const finished = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(other),
	})
	if (!(finished instanceof Response)) throw new Error('Expected a redirect')
	expect(finished.headers.get('Location')).toBe('/account')
})

test('full sign-out covers every code even when two tabs request replacements at once', async () => {
	await clearApproveLimit()
	const first = await started({})
	const [second, third] = await Promise.all([
		started({ cookie: first }),
		started({ cookie: first }),
	])
	const pending = await Promise.all(
		[first, second, third].map((cookie) => pendingCode(cookie)),
	)
	await signOutBrowserAccount(limitedRequest(third), env, null, true)
	for (const { userCode } of pending)
		await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
			kind: 'not_found',
		})
})

test('two first requests share the browser before either tab receives a code', async () => {
	await clearApproveLimit()
	const [left, right] = await Promise.all([
		startOnLimitedBrowser(),
		startOnLimitedBrowser(),
	])
	for (const response of [left, right]) {
		expect(response.status).toBe(307)
		expect(response.headers.getSetCookie()).not.toContainEqual(
			expect.stringMatching(/^__Host-kody_account_device=/),
		)
	}
	const jar = withCookies(withCookies('', left), right)
	const follow = (response: Response) =>
		started({ cookie: jar, path: response.headers.get('Location')! })
	const [first, second] = await Promise.all([follow(left), follow(right)])
	const codes = await Promise.all([pendingCode(first), pendingCode(second)])
	const groups = await env.APP_DB.prepare(
		'SELECT DISTINCT account_browser_id FROM oauth_device_authorizations WHERE user_code IN (?, ?)',
	)
		.bind(...codes.map(({ userCode }) => userCode.replace('-', '')))
		.all()
	expect(groups.results).toHaveLength(1)
	expect(codes[0].userCode).not.toBe(codes[1].userCode)
	await decide(codes[0].userCode, 'approve', true)
	await signOutBrowserAccount(limitedRequest(second), env, null, true)
	await expect(
		handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(first),
		}),
	).resolves.toEqual({ refreshSeconds: null })
	await expect(
		decide(codes[1].userCode, 'approve', true),
	).resolves.toMatchObject({
		kind: 'not_found',
	})
})

test.each(['first', 'second'])(
	'two tabs can refresh the same retained marker when the %s reply arrives last',
	async (last) => {
		const initial = await startOnLimitedBrowser()
		const cookie = withCookies('', initial)
		const path = initial.headers.get('Location')!
		const original = await pendingCode(await started({ cookie, path }))

		// Both tabs send the same old cookie, even across a clock tick.
		const now = Date.now()
		using clock = vi.spyOn(Date, 'now').mockReturnValue(now + 301_000)
		const left = await startOnLimitedBrowser({ cookie })
		clock.mockReturnValue(now + 303_000)
		const right = await startOnLimitedBrowser({ cookie })
		expect([left.status, right.status]).toEqual([307, 307])
		const jar = (last === 'first' ? [right, left] : [left, right]).reduce(
			withCookies,
			cookie,
		)
		const follow = (response: Response) =>
			started({ cookie: jar, path: response.headers.get('Location')! })
		const [first, second] = await Promise.all([follow(left), follow(right)])
		const codes = await Promise.all([pendingCode(first), pendingCode(second)])
		expect(codes[0].userCode).not.toBe(codes[1].userCode)
		const groups = await env.APP_DB.prepare(
			'SELECT DISTINCT account_browser_id FROM oauth_device_authorizations WHERE user_code IN (?, ?, ?)',
		)
			.bind(
				...[original, ...codes].map(({ userCode }) =>
					userCode.replace('-', ''),
				),
			)
			.all()
		expect(groups.results).toHaveLength(1)
		const stale = await startOnLimitedBrowser({ cookie: jar, path })
		expect(stale.headers.get('Location')).toBe(
			'/login/device?error=invalid_request',
		)

		await signOutBrowserAccount(limitedRequest(second), env, null, true)
		for (const tab of [first, second])
			await expect(
				loadAccountDeviceSignInView({
					env,
					request: limitedRequest(tab),
					error: null,
				}),
			).resolves.toMatchObject({ kind: 'none' })
	},
)

test('sign-out covers the first tab even if its redirect ran before the second response arrived', async () => {
	await clearApproveLimit()
	const [left, right] = await Promise.all([
		startOnLimitedBrowser(),
		startOnLimitedBrowser(),
	])
	const first = await started({
		cookie: withCookies('', left),
		path: left.headers.get('Location')!,
	})
	const { userCode } = await pendingCode(first)
	await decide(userCode, 'approve', true)
	const second = await started({
		cookie: withCookies(first, right),
		path: right.headers.get('Location')!,
	})
	await signOutBrowserAccount(limitedRequest(second), env, null, true)
	await expect(
		handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(first),
		}),
	).resolves.toEqual({ refreshSeconds: null })
})

test('a first redirect cannot issue a code without its cookie or after full sign-out', async () => {
	const redirect = await startOnLimitedBrowser()
	const path = redirect.headers.get('Location')!
	const signedOut = await signOutBrowserAccount(
		limitedRequest(''),
		env,
		null,
		true,
	)
	const current = withCookies('', signedOut.cookies)
	const late = withCookies(current, redirect)
	for (const cookie of ['', late]) {
		const result = await startOnLimitedBrowser({ cookie, path })
		expect(result.status).toBe(303)
		expect(result.headers.get('Location')).toBe(
			'/login/device?error=invalid_request',
		)
		expect(result.headers.getSetCookie()).toEqual([])
	}
	const fresh = await started({ cookie: late })
	await expect(pendingCode(fresh)).resolves.toMatchObject({ kind: 'pending' })
})

async function signedOutBrowser() {
	const result = await signOutBrowserAccount(
		limitedRequest(''),
		env,
		null,
		true,
	)
	return withCookies('', result.cookies)
}

async function visitSignIn(cookie: string) {
	const request = new Request(appOrigin + '/login', {
		headers: { Cookie: cookie },
	})
	const recovery = await prepareDeviceSignInRecovery(request, env)
	return recovery ? withCookies(cookie, [recovery]) : cookie
}

function confirmSignOut(reservation: Response, cookie: string) {
	return new Request(
		appOrigin +
			'/_serverFn/signOutAllAccounts' +
			reservation.headers.get('Location'),
		{
			method: 'POST',
			headers: { Cookie: cookie, Origin: appOrigin },
		},
	)
}

test.each(['before', 'after'])(
	'the first full sign-out covers a device completion that commits %s sign-out',
	async (order) => {
		await clearApproveLimit()
		// These first two requests share no cookies. The browser installs
		// the device marker and checks the approval before the other reply.
		const reservation = await prepareBrowserSignOut(limitedRequest(''), env)
		if (!reservation)
			throw new Error('Expected the browser to confirm sign-out')
		const device = await started({})
		const { userCode } = await pendingCode(device)
		await decide(userCode, 'approve', true)
		const pending = limitedRequest(device)
		const confirm = confirmSignOut(
			reservation,
			withCookies(device, reservation),
		)
		expect(await prepareBrowserSignOut(confirm, env)).toBeNull()
		const signOut = () => signOutBrowserAccount(confirm, env, null, true)
		const finish = () =>
			handleAccountDeviceSignInDocument({ env, request: pending })
		if (order === 'after') {
			await signOut()
			await expect(finish()).resolves.toEqual({ refreshSeconds: null })
		} else {
			const held = await finish()
			if (!(held instanceof Response)) throw new Error('Expected a sign-in')
			const result = await signOut()
			const late = withCookies(withCookies(device, result.cookies), held)
			expect(
				(await readLiveAuthSession(limitedRequest(late), env)).parsed,
			).toBeNull()
		}
	},
)

test.each([
	'no marker',
	'ready marker',
	'saved account',
	'expired epoch',
	'active account',
])('a fresh code works after a lost sign-out response (%s)', async (state) => {
	await clearApproveLimit()
	const epoch = await signedOutBrowser()
	const saved =
		state === 'saved account' || state === 'expired epoch'
			? (await savedAccount()).saved
			: state === 'active account'
				? (
						await createAuthCookie(
							{ stableUserId: person.personId, email, rememberMe: false },
							true,
						)
					).split(';')[0]!
				: ''
	const redirect = await startOnLimitedBrowser({ cookie: epoch })
	const old = withCookies(epoch, redirect)
	const path = redirect.headers.get('Location')!
	const previous =
		state === 'no marker' ? epoch : await started({ cookie: old, path })
	const cookie = saved ? previous + '; ' + saved : previous
	// The database committed the sign-out, but the browser kept its cookies.
	await signOutBrowserAccount(
		limitedRequest(cookie),
		env,
		state === 'active account' ? person.personId : null,
		true,
	)
	const delayed = await startOnLimitedBrowser({ cookie: old, path })
	expect(delayed.headers.get('Location')).toBe(
		'/login/device?error=invalid_request',
	)
	expect(delayed.headers.getSetCookie()).toEqual([])
	const fresh = await started({
		cookie: await visitSignIn(state === 'expired epoch' ? saved : cookie),
	})
	const { userCode } = await pendingCode(fresh)
	await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
		kind: 'approved',
	})
	const current = saved ? fresh + '; ' + saved : fresh
	const finish = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(current),
	})
	if (!(finish instanceof Response)) throw new Error('Expected a sign-in')
	expect(finish.headers.get('Location')).toBe('/account')
	const session = withCookies(current, finish)
	expect(
		(await readLiveAuthSession(limitedRequest(session), env)).parsed?.session
			.stableUserId,
	).toBe(person.personId)
})

test('another sign-out of the saved account cancels the new code too', async () => {
	await clearApproveLimit()
	const { saved } = await savedAccount()
	const signOut = () =>
		signOutBrowserAccount(limitedRequest(saved), env, null, true)
	await signOut()
	const fresh = await started({ cookie: saved })
	const { userCode } = await pendingCode(fresh)
	await decide(userCode, 'approve', true)
	// Only the saved account links these requests. The second sign-out
	// advances its revision before the device can finish.
	await signOut()
	await expect(
		handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(fresh + '; ' + saved),
		}),
	).resolves.toEqual({ refreshSeconds: null })
})

test('a new full sign-out cancels recovery even if the login page arrives later', async () => {
	const epoch = await signedOutBrowser()
	await signOutBrowserAccount(limitedRequest(epoch), env, null, true)
	const recovery = await prepareDeviceSignInRecovery(limitedRequest(epoch), env)
	if (!recovery) throw new Error('Expected recovery after sign-out')
	const reservation = await prepareBrowserSignOut(limitedRequest(epoch), env)
	if (!reservation) throw new Error('Expected the browser to confirm sign-out')
	const confirmed = withCookies(epoch, reservation)
	await signOutBrowserAccount(limitedRequest(confirmed), env, null, true)
	const delayed = await startOnLimitedBrowser({
		cookie: withCookies(confirmed, [recovery]),
	})
	expect(delayed.headers.get('Location')).toBe('/login')
	expect(delayed.headers.getSetCookie()).toEqual([])
})

test('a form already in flight cannot reopen a retired group before the sign-out reply arrives', async () => {
	const before = await signedOutBrowser()
	const submitted = { cookie: before, redirectTo: '/account/billing' }
	// The browser sent this form before the other tab signed out, but its
	// request reaches the server after sign-out committed.
	await signOutBrowserAccount(limitedRequest(before), env, null, true)
	const late = await startOnLimitedBrowser(submitted)
	expect(late.status).toBe(303)
	expect(late.headers.get('Location')).toBe(
		'/login?redirectTo=%2Faccount%2Fbilling',
	)
	expect(late.headers.getSetCookie()).toEqual([])
})

async function overlappingSignOuts(sameGroup = false) {
	const before = sameGroup ? await signedOutBrowser() : ''
	const [first, second] = await Promise.all([
		prepareBrowserSignOut(limitedRequest(before), env),
		prepareBrowserSignOut(limitedRequest(before), env),
	])
	if (!first || !second) throw new Error('Expected both reservations')
	const initial = withCookies(before, first)
	const confirmed = confirmSignOut(first, initial)
	expect(await prepareBrowserSignOut(confirmed, env)).toBeNull()
	// The second reservation reaches the browser after the first tab
	// sends its confirmation.
	return { confirmed, cookie: withCookies(initial, second), initial, second }
}

async function recoveryBeforeSecondSignOut() {
	const { confirmed, cookie, initial, second } = await overlappingSignOuts(true)
	// The first sign-out committed but its reply was lost. The sign-in
	// page was requested before the other tab received its reservation.
	await signOutBrowserAccount(confirmed, env, null, true)
	const page = await visitSignIn(initial)
	expect(page).not.toBe(initial)
	// The other tab confirms before the sign-in page arrives. Only the
	// request for a code sees both the new marker and this reservation.
	const other = confirmSignOut(second, cookie)
	expect(await prepareBrowserSignOut(other, env)).toBeNull()
	return { confirmed: other, cookie: withCookies(page, second) }
}

test('full sign-out needs both cookies from its redirect', async () => {
	const reservation = await prepareBrowserSignOut(limitedRequest(''), env)
	if (!reservation) throw new Error('Expected a reservation')
	const cookies = reservation.headers.getSetCookie()
	expect(cookies).toHaveLength(2)
	for (const cookie of cookies) {
		const request = confirmSignOut(reservation, withCookies('', [cookie]))
		await expect(prepareBrowserSignOut(request, env)).rejects.toThrow(
			'Allow cookies',
		)
	}
})

async function signOutsFromSameGroup() {
	const initial = await signedOutBrowser()
	const [left, right] = await Promise.all([
		prepareBrowserSignOut(limitedRequest(initial), env),
		prepareBrowserSignOut(limitedRequest(initial), env),
	])
	if (!left || !right) throw new Error('Expected both reservations')
	const cookie = withCookies(withCookies(initial, left), right)
	const first = confirmSignOut(left, cookie)
	const second = confirmSignOut(right, cookie)
	expect(await prepareBrowserSignOut(first, env)).toBeNull()
	expect(await prepareBrowserSignOut(second, env)).toBeNull()
	const result = await signOutBrowserAccount(first, env, null, true)
	return { confirmed: second, cookie: withCookies(cookie, result.cookies) }
}

test('two sign-outs from the same group keep separate confirmations', async () => {
	const { confirmed, cookie } = await signOutsFromSameGroup()
	// The other tab has sent its POST but it hasn't committed yet.
	const device = await started({ cookie })
	const { userCode } = await pendingCode(device)
	await signOutBrowserAccount(confirmed, env, null, true)
	await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
		kind: 'not_found',
	})
})

test.each(['before', 'after'])(
	'a competing reservation cannot start a device sign-in %s the other tab commits sign-out',
	async (order) => {
		const overlap = await overlappingSignOuts()
		const form = {
			cookie: overlap.cookie,
			redirectTo: '/account/billing',
		}
		const early =
			order === 'before' ? await startOnLimitedBrowser(form) : undefined
		const signedOut = await signOutBrowserAccount(
			overlap.confirmed,
			env,
			null,
			true,
		)
		const { cookie, response } = await submitDeviceForm(form, early)
		const code = await loadAccountDeviceSignInView({
			request: limitedRequest(cookie),
			env,
			error: null,
		})
		expect(code.kind).toBe('none')
		expect(response.status).toBe(303)
		expect(response.headers.get('Location')).toBe(
			'/login?redirectTo=%2Faccount%2Fbilling',
		)
		expect(response.headers.getSetCookie()).toEqual([])
		const current = withCookies(cookie, signedOut.cookies)
		const fresh = await started({ cookie: await visitSignIn(current) })
		await expect(pendingCode(fresh)).resolves.toMatchObject({ kind: 'pending' })
	},
)

const signOutDuringDeviceSignIn = [
	{
		source: 'a competing reservation',
		prepare: async () => {
			const { confirmed, cookie } = await overlappingSignOuts()
			return { confirmed, cookie: await visitSignIn(cookie) }
		},
	},
	{ source: 'a delayed recovery page', prepare: recoveryBeforeSecondSignOut },
]

test.each(
	signOutDuringDeviceSignIn.flatMap((scenario) =>
		['pending', 'approved', 'issued'].map((stage) => ({ ...scenario, stage })),
	),
)(
	'full sign-out covers the $stage device sign-in from $source even if the reply is lost',
	async ({ stage, prepare }) => {
		await clearApproveLimit()
		const other = await started({})
		const { confirmed, cookie } = await prepare()
		const device = await started({ cookie })
		const { userCode } = await pendingCode(device)
		if (stage !== 'pending')
			await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
				kind: 'approved',
			})
		const finish = () =>
			handleAccountDeviceSignInDocument({
				env,
				request: limitedRequest(device),
			})
		const held = stage === 'issued' ? await finish() : null

		// Neither tab gets the completion cookies. The database alone must
		// cancel the code, the approval or the sign-in it already issued.
		await signOutBrowserAccount(confirmed, env, null, true)
		if (stage === 'issued') {
			if (!(held instanceof Response)) throw new Error('Expected a sign-in')
			const late = limitedRequest(withCookies(device, held))
			expect((await readLiveAuthSession(late, env)).parsed).toBeNull()
		} else if (stage === 'approved') {
			await expect(finish()).resolves.toEqual({ refreshSeconds: null })
		} else {
			await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
				kind: 'not_found',
			})
		}
		await pendingCode(other)
		const fresh = await started({ cookie: await visitSignIn(device) })
		expect((await pendingCode(fresh)).userCode).not.toBe(userCode)
	},
)

test.each(signOutDuringDeviceSignIn)(
	'sign-out stops a code request from $source until the person visits sign-in again',
	async ({ prepare }) => {
		const { confirmed, cookie } = await prepare()
		await signOutBrowserAccount(confirmed, env, null, true)
		const late = await startOnLimitedBrowser({ cookie })
		expect(late.headers.get('Location')).toBe('/login')
		expect(late.headers.getSetCookie()).toEqual([])
		// A browser can send the two completed sign-outs in either order.
		const page = await visitSignIn(cookie)
		const fresh = await started({
			cookie: page.split('; ').reverse().join('; '),
		})
		await pendingCode(fresh)
	},
)

test.each(['before', 'after'])(
	'the first cookie expires with the second sign-out completed %s the recovery page loaded',
	async (when) => {
		const { confirmed, cookie, initial, second } =
			await overlappingSignOuts(true)
		const first = await signOutBrowserAccount(confirmed, env, null, true)
		// The two reservations arrive five minutes apart. Neither tab gets
		// its completion reply, so only the browser expires their cookies.
		const now = Date.now()
		using clock = vi.spyOn(Date, 'now').mockReturnValue(now + 300_000)
		const other = confirmSignOut(second, cookie)
		expect(await prepareBrowserSignOut(other, env)).toBeNull()
		const finish = () => signOutBrowserAccount(other, env, null, true)
		if (when === 'before') await finish()

		clock.mockReturnValue(now + 500_000)
		// A delayed page request may have left before the second reservation.
		const page = await visitSignIn(when === 'before' ? cookie : initial)
		if (when === 'after') await finish()

		clock.mockReturnValue(now + 602_000)
		const expired = first.cookies.filter((line) =>
			line.includes('_browser_pending_'),
		)
		expect(expired).toHaveLength(1)
		const remaining = withCookies(withCookies(page, second), expired)
		expect(
			remaining
				.split('; ')
				.filter((pair) => pair.includes('_browser_pending_')),
		).toHaveLength(1)
		const click = await startOnLimitedBrowser({ cookie: remaining })
		if (when === 'before') {
			expect(click.headers.get('Location')).toBe('/login/device')
			await pendingCode(withCookies(remaining, click))
		} else {
			expect(click.headers.get('Location')).toBe('/login')
			expect(click.headers.getSetCookie()).toEqual([])
			await pendingCode(await started({ cookie: await visitSignIn(remaining) }))
		}
	},
)

test('two tabs can refresh the same marker across sign-out cookie expiry', async () => {
	const { confirmed, initial } = await overlappingSignOuts(true)
	await signOutBrowserAccount(confirmed, env, null, true)
	const page = await visitSignIn(initial)
	// Only the long-lived device marker remains after the sign-out cookies expire.
	const retained = page
		.split('; ')
		.filter(
			(pair) =>
				!pair.includes('_browser_pending_') && !pair.includes('_signed_out='),
		)
		.join('; ')
	const now = Date.now()
	using clock = vi.spyOn(Date, 'now').mockReturnValue(now + 600_000)
	const left = await startOnLimitedBrowser({ cookie: page })
	clock.mockReturnValue(now + 602_000)
	const right = await startOnLimitedBrowser({ cookie: retained })
	expect([left.status, right.status]).toEqual([307, 307])
	const cookie = withCookies(retained, right)
	for (const redirect of [left, right]) {
		const path = redirect.headers.get('Location')!
		await pendingCode(await started({ cookie, path }))
	}
})

test.each([
	{ stage: 'page', prepare: () => overlappingSignOuts() },
	{ stage: 'same group page', prepare: () => overlappingSignOuts(true) },
	{ stage: 'redirect', prepare: signOutsFromSameGroup },
	{ stage: 'code request', prepare: recoveryBeforeSecondSignOut },
])(
	'a sign-out that commits during $stage preparation stops the device request',
	async ({ stage, prepare }) => {
		await clearApproveLimit()
		const { confirmed, cookie } = await prepare()
		const publish = deviceStore.linkAccountDeviceReservations
		using paused = vi
			.spyOn(deviceStore, 'linkAccountDeviceReservations')
			.mockImplementationOnce(async (...args) => {
				// The sign-in request already chose a group. Commit sign-out
				// before its link is written and drop the sign-out reply.
				await signOutBrowserAccount(confirmed, env, null, true)
				return publish(...args)
			})
		const form = { cookie, redirectTo: '/account/billing' }
		if (stage === 'page' || stage === 'same group page')
			expect(await visitSignIn(cookie)).toBe(cookie)
		const late = await startOnLimitedBrowser(form)
		expect(paused).toHaveBeenCalledOnce()
		expect(late.status).toBe(303)
		expect(late.headers.get('Location')).toBe(
			'/login?redirectTo=%2Faccount%2Fbilling',
		)
		expect(late.headers.getSetCookie()).toEqual([])

		// The same browser can intentionally start over, even if it still
		// carries the completed sign-out's cookies.
		const fresh = await started({ cookie: await visitSignIn(cookie) })
		const { userCode } = await pendingCode(fresh)
		await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
			kind: 'approved',
		})
		const finish = await handleAccountDeviceSignInDocument({
			request: limitedRequest(fresh),
			env,
		})
		if (!(finish instanceof Response)) throw new Error('Expected a sign-in')
		const session = await readLiveAuthSession(
			limitedRequest(withCookies(fresh, finish)),
			env,
		)
		expect(session.parsed?.session.stableUserId).toBe(person.personId)
	},
)

test('a leftover sign-out confirmation alone does not send a fresh start back to login', async () => {
	const { confirmed } = await overlappingSignOuts()
	await signOutBrowserAccount(confirmed, env, null, true)
	const remaining = confirmed.headers
		.get('Cookie')!
		.split('; ')
		.filter((pair) => pair.includes('_browser_pending_'))
	expect(remaining).toHaveLength(1)
	await pendingCode(await started({ cookie: remaining[0] }))
})

test('cleanup removes expired sign-out links and keeps a refreshed link', async () => {
	const db = env.APP_DB
	const now = deviceStore.nowSeconds()
	const current = crypto.randomUUID()
	const older = crypto.randomUUID()
	const group = crypto.randomUUID()
	await deviceStore.linkAccountDeviceReservations(
		db,
		[current],
		group,
		now + 60,
	)
	// A delayed write must not shorten an existing link or link a group to itself.
	await deviceStore.linkAccountDeviceReservations(
		db,
		[older, current, group],
		group,
		now - 1,
	)
	await deviceStore.purgeExpiredDeviceAuthorizations(db, now)
	const { results } = await db
		.prepare(
			'SELECT reservation_id FROM account_device_sign_out_links WHERE browser_id = ?',
		)
		.bind(group)
		.all()
	expect(results).toEqual([{ reservation_id: current }])
})

test('a failed sign-out keeps the other tab’s approval usable until a successful retry', async () => {
	await clearApproveLimit()
	const { confirmed, cookie } = await overlappingSignOuts()
	const device = await started({ cookie: await visitSignIn(cookie) })
	const { userCode } = await pendingCode(device)
	await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
		kind: 'approved',
	})
	await env.APP_DB.prepare(`CREATE TRIGGER fail_competing_sign_out BEFORE INSERT ON revoked_auth_sessions
		BEGIN SELECT RAISE(ABORT, 'sign-out failed'); END`).run()
	try {
		// Include a signed account so the failure happens after the device
		// writes, inside the same batch.
		const { saved } = await savedAccount()
		const request = limitedRequest(
			confirmed.headers.get('Cookie') + '; ' + saved,
		)
		await expect(
			signOutBrowserAccount(request, env, null, true),
		).rejects.toThrow(/sign-out failed/)
	} finally {
		await env.APP_DB.prepare('DROP TRIGGER fail_competing_sign_out').run()
	}
	const held = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(device),
	})
	if (!(held instanceof Response)) throw new Error('Expected a sign-in')
	const current = withCookies(device, held)
	const session = () => readLiveAuthSession(limitedRequest(current), env)
	expect((await session()).parsed).not.toBeNull()
	await signOutBrowserAccount(confirmed, env, null, true)
	expect((await session()).parsed).toBeNull()
})

test.each(['before', 'after'])(
	'a sign-in page opened during sign-out cannot leave a code active when clicked %s sign-out commits',
	async (order) => {
		const reservation = await prepareBrowserSignOut(limitedRequest(''), env)
		if (!reservation) throw new Error('Expected a reservation')
		const cookie = withCookies('', reservation)
		const prepared = await visitSignIn(cookie)
		expect(prepared).not.toBe(cookie)
		// The confirming request only has the reservation, even when the
		// other tab has already asked for a code.
		const pending =
			order === 'before' ? await started({ cookie: prepared }) : null
		if (pending) await pendingCode(pending)
		await signOutBrowserAccount(limitedRequest(cookie), env, null, true)
		if (pending) {
			const view = await loadAccountDeviceSignInView({
				request: limitedRequest(pending),
				env,
				error: null,
			})
			expect(view.kind).toBe('none')
		} else {
			const late = await startOnLimitedBrowser({ cookie: prepared })
			expect(late.headers.get('Location')).toBe('/login')
			expect(late.headers.getSetCookie()).toEqual([])
		}
		const fresh = await started({ cookie: await visitSignIn(prepared) })
		await expect(pendingCode(fresh)).resolves.toMatchObject({ kind: 'pending' })
	},
)

test.each([0, 1])(
	'a retired marker in slot %i cannot decide a fresh redirect',
	async (slot) => {
		// A missed reply can leave the retired marker in the browser long
		// after the short-lived sign-out cookie expires. Try both sort orders.
		const markers = await Promise.all([
			startOnLimitedBrowser(),
			startOnLimitedBrowser(),
		])
		markers.sort((a, b) =>
			a.headers.getSetCookie()[0]!.localeCompare(b.headers.getSetCookie()[0]!),
		)
		const old = markers[slot]!
		const fresh = markers[1 - slot]!
		const cookie = withCookies('', old)
		await signOutBrowserAccount(limitedRequest(cookie), env, null, true)
		const both = withCookies(cookie, fresh)
		const late = await startOnLimitedBrowser({
			cookie: both,
			path: old.headers.get('Location')!,
		})
		expect(late.headers.get('Location')).toBe(
			'/login/device?error=invalid_request',
		)
		const device = await started({
			cookie: both,
			path: fresh.headers.get('Location')!,
		})
		await expect(pendingCode(device)).resolves.toMatchObject({
			kind: 'pending',
		})
	},
)

test('a retired device group cannot consume an approval or publish its session', async () => {
	await clearApproveLimit()
	const device = await started({})
	const { userCode } = await pendingCode(device)
	await decide(userCode, 'approve', true)
	// Check the final write independently of the earlier cancellation.
	const key = userCode.replace('-', '')
	const retired = await env.APP_DB.prepare(
		`INSERT INTO revoked_account_device_browsers (browser_id, expires_at)
		 SELECT account_browser_id, unixepoch() + 600 FROM oauth_device_authorizations
		 WHERE user_code = ?`,
	)
		.bind(key)
		.run()
	expect(retired.meta.changes).toBe(1)
	await expect(
		handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(device),
		}),
	).resolves.toEqual({ refreshSeconds: null })
	const row = await env.APP_DB.prepare(
		`SELECT status, issued.session_id FROM oauth_device_authorizations AS code
		 LEFT JOIN account_device_session_links AS issued ON issued.browser_id = code.account_browser_id
		 WHERE code.user_code = ?`,
	)
		.bind(key)
		.first()
	expect(row).toEqual({ status: 'denied', session_id: null })
})

test('full sign-out blocks a first code even before the browser marker arrives', async () => {
	const before = await signedOutBrowser()
	const other = await started({ cookie: await signedOutBrowser() })
	const start = await startOnLimitedBrowser({ cookie: before })
	expect(start.status).toBe(307)
	const signOut = await signOutBrowserAccount(
		limitedRequest(before),
		env,
		null,
		true,
	)
	// The browser follows the first redirect before receiving the sign-out reply.
	const late = withCookies(before, start)
	const result = await startOnLimitedBrowser({
		cookie: late,
		path: start.headers.get('Location')!,
	})
	expect(result.headers.get('Location')).toBe(
		'/login/device?error=invalid_request',
	)
	expect(result.headers.getSetCookie()).toEqual([])
	const fresh = await started({ cookie: withCookies(late, signOut.cookies) })
	await expect(pendingCode(fresh)).resolves.toMatchObject({ kind: 'pending' })
	await expect(pendingCode(other)).resolves.toMatchObject({ kind: 'pending' })
})

test.each(['pending', 'approved', 'issued'])(
	'full sign-out covers the %s sign-in when only the earlier sign-out cookie was sent',
	async (stage) => {
		await clearApproveLimit()
		const before = await signedOutBrowser()
		const request = limitedRequest(before)
		// Both requests left the browser before it received the new marker.
		const device = await started({ cookie: before })
		const { userCode } = await pendingCode(device)
		if (stage !== 'pending')
			await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
				kind: 'approved',
			})
		const finish = () =>
			handleAccountDeviceSignInDocument({
				env,
				request: limitedRequest(device),
			})
		if (stage === 'issued') {
			const held = await finish()
			if (!(held instanceof Response)) throw new Error('Expected a sign-in')
			const cookie = withCookies(device, held)
			const session = () => readLiveAuthSession(limitedRequest(cookie), env)
			expect((await session()).parsed).not.toBeNull()
			await signOutBrowserAccount(request, env, null, true)
			expect((await session()).parsed).toBeNull()
		} else {
			await signOutBrowserAccount(request, env, null, true)
			await expect(finish()).resolves.toEqual({ refreshSeconds: null })
		}
	},
)

test('the first sign-out reply stops an unseen code issued before that reply arrived', async () => {
	await clearApproveLimit()
	const redirect = await startOnLimitedBrowser()
	const signedOut = await signedOutBrowser()
	const now = Date.now()
	using clock = vi.spyOn(Date, 'now').mockReturnValue(now + 295_000)
	const device = await started({
		cookie: withCookies('', redirect),
		path: redirect.headers.get('Location')!,
	})
	const { userCode } = await pendingCode(device)
	clock.mockReturnValue(now + 305_000)
	await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
		kind: 'approved',
	})
	const current = device + '; ' + signedOut
	await expect(
		handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(current),
		}),
	).resolves.toEqual({ refreshSeconds: null })
	const fresh = await started({ cookie: current })
	await expect(pendingCode(fresh)).resolves.toMatchObject({ kind: 'pending' })
})

test('a new sign-in can finish after the sign-out cookie expires', async () => {
	await clearApproveLimit()
	const device = await started({ cookie: await signedOutBrowser() })
	const { userCode } = await pendingCode(device)
	await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
		kind: 'approved',
	})
	const remaining = device
		.split('; ')
		.filter(
			(pair) => !pair.startsWith('__Host-kody_account_device_signed_out='),
		)
	const result = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(remaining.join('; ')),
	})
	if (!(result instanceof Response)) throw new Error('Expected a sign-in')
	expect(result.headers.get('Location')).toBe('/account')
})

test('full sign-out retires the browser before an in-flight replacement can insert', async () => {
	const cookie = await started({})
	let signedOut = ''
	const insert = deviceStore.insertDeviceAuthorization
	const paused = vi
		.spyOn(deviceStore, 'insertDeviceAuthorization')
		.mockImplementationOnce(async (db, row) => {
			const result = await signOutBrowserAccount(
				limitedRequest(cookie),
				env,
				null,
				true,
			)
			signedOut = withCookies(cookie, result.cookies)
			return insert(db, row)
		})
	try {
		const result = await startOnLimitedBrowser({ cookie })
		expect(paused).toHaveBeenCalled()
		expect(result.headers.get('Location')).toBe(
			'/login/device?error=invalid_request',
		)
		expect(result.headers.getSetCookie()).toEqual([])
	} finally {
		paused.mockRestore()
	}
	const fresh = await started({ cookie: signedOut })
	await expect(pendingCode(fresh)).resolves.toMatchObject({ kind: 'pending' })
})

test.each([false, true])(
	'a delayed response can be revoked after the request is purged (remember = %s)',
	async (rememberMe) => {
		await clearApproveLimit()
		const device = await started({ rememberMe })
		const { userCode } = await pendingCode(device)
		await decide(userCode, 'approve', true)
		const finished = await handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(device),
		})
		if (!(finished instanceof Response)) throw new Error('Expected a redirect')
		const session = finished.headers
			.getSetCookie()
			.find((value) => value.startsWith('__Host-kody_session='))!
			.split(';')[0]!
		const marker = device
			.split('; ')
			.filter((pair) => pair.includes('_browser'))
			.join('; ')
		using _clock = vi
			.spyOn(Date, 'now')
			.mockReturnValue(Date.now() + 2 * 86_400_000)
		await deviceStore.purgeExpiredDeviceAuthorizations(env.APP_DB)
		expect(
			await env.APP_DB.prepare(
				'SELECT 1 FROM oauth_device_authorizations WHERE user_code = ?',
			)
				.bind(userCode.replace('-', ''))
				.first(),
		).toBeNull()
		const issued = await readParsedAuthSession(limitedRequest(session))
		if (!issued?.sessionId || !issued.issuedAt)
			throw new Error('Expected an issued session')
		const remaining = await env.APP_DB.prepare(
			'SELECT expires_at FROM account_device_session_links WHERE session_id = ?',
		)
			.bind(issued.sessionId)
			.first<number>('expires_at')
		const expectedDays = rememberMe ? 30 : 7
		expect(remaining).toBe(
			Math.ceil(issued.issuedAt / 1000) + expectedDays * 86400,
		)
		const independent = await createAuthCookie(
			{ stableUserId: person.personId, email, rememberMe: false },
			true,
		)
		await signOutBrowserAccount(
			limitedRequest(marker + '; ' + independent.split(';')[0]),
			env,
			person.personId,
			true,
		)
		expect(
			(await readLiveAuthSession(limitedRequest(session), env)).parsed,
		).toBeNull()
		expect(
			await env.APP_DB.prepare(
				'SELECT 1 FROM account_device_session_links WHERE session_id = ?',
			)
				.bind(issued.sessionId)
				.first(),
		).toBeNull()
	},
)

test.each([1, 2])(
	'full sign-out covers a delayed remember-me renewal after device history expires (renewal %i)',
	async (count) => {
		await clearApproveLimit()
		const otherEmail = 'device-second@example.com'
		const otherId = testStableUserIdFromEmail(otherEmail)
		await seedAccount({
			db: env.APP_DB,
			email: otherEmail,
			username: 'devicesecond',
		})
		const device = await started({ rememberMe: true })
		const { userCode } = await pendingCode(device)
		await decide(userCode, 'approve', true)
		const result = await handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(device),
		})
		if (!(result instanceof Response)) throw new Error('Expected a sign-in')
		const day = 86_400_000
		const start = Date.now()
		using clock = vi.spyOn(Date, 'now')
		async function renew(cookie: string, elapsedDays: number) {
			clock.mockReturnValue(start + elapsedDays * day)
			const renewal = await readLiveAuthSession(limitedRequest(cookie), env)
			if (!renewal.setCookie || !renewal.parsed?.sessionId)
				throw new Error('Expected a renewal')
			return {
				sessionId: renewal.parsed.sessionId,
				cookie: withCookies('', [renewal.setCookie].flat()),
			}
		}
		const first = withCookies(device, result)
		// On the second renewal the initial device marker and primary
		// session have both expired. Only the first renewal reached us.
		const current = count === 1 ? first : (await renew(first, 29)).cookie
		const held = await renew(current, count * 29)
		clock.mockReturnValue(start + (count * 29 + 3) * day)
		await deviceStore.purgeExpiredDeviceAuthorizations(env.APP_DB)
		const active = () => readLiveAuthSession(limitedRequest(held.cookie), env)
		expect((await active()).parsed?.sessionId).toBe(held.sessionId)
		const marker = current
			.split('; ')
			.find((pair) =>
				pair.startsWith('__Host-kody_account_device_browser_renewal_'),
			)
		if (!marker) throw new Error('Expected a sign-out key')
		const other = await createAuthCookie(
			{ stableUserId: otherId, email: otherEmail, rememberMe: false },
			true,
		)
		await signOutBrowserAccount(
			limitedRequest(withCookies(marker, [other])),
			env,
			otherId,
			true,
		)
		expect((await active()).parsed).toBeNull()
	},
)

test('a marker left after the code cookie clears can cancel requests but cannot sign in', async () => {
	await clearApproveLimit()
	const response = await startOnLimitedBrowser()
	const [marker] = response.headers.getSetCookie()
	expect(marker).toMatch(/^__Host-kody_account_device_browser_/)
	expect(Number(marker!.match(/Max-Age=(\d+)/)?.[1])).toBeGreaterThan(
		rememberedSessionMaxAgeMs / 1000 + 300,
	)
	for (const flag of ['HttpOnly', 'SameSite=Lax', 'Path=/', 'Secure'])
		expect(marker).toContain(flag)
	const browserOnly = marker!.split(';')[0]!
	const code = await startOnLimitedBrowser({
		cookie: browserOnly,
		path: response.headers.get('Location')!,
	})
	expect(code.headers.getSetCookie()[0]).toContain('Max-Age=300;')
	const first = code.headers.getSetCookie()[0]!.split(';')[0]!
	const { userCode } = await pendingCode(first)
	await expect(
		loadAccountDeviceSignInView({
			env,
			request: limitedRequest(browserOnly),
			error: null,
		}),
	).resolves.toMatchObject({ kind: 'none' })
	await decide(userCode, 'approve', true)
	await expect(
		handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(browserOnly),
		}),
	).resolves.toEqual({ refreshSeconds: null })
	const signedOut = await signOutBrowserAccount(
		limitedRequest(browserOnly),
		env,
		null,
		true,
	)
	expect(signedOut.cookies).toContainEqual(
		expect.stringMatching(
			/^__Host-kody_account_device_browser_.+=;.*Max-Age=0/i,
		),
	)
	await expect(
		handleAccountDeviceSignInDocument({ env, request: limitedRequest(first) }),
	).resolves.toEqual({ refreshSeconds: null })
})

test('a replacement inherits an older code even when neither request has the browser marker', async () => {
	await clearApproveLimit()
	const first = (await started({})).split(';')[0]!
	const { userCode } = await pendingCode(first)
	// An account row written by the previous Worker has no browser ID.
	const legacy = await env.APP_DB.prepare(
		"UPDATE oauth_device_authorizations SET account_browser_id = NULL WHERE kind = 'account' AND user_code = ?",
	)
		.bind(userCode.replace('-', ''))
		.run()
	expect(legacy.meta.changes).toBe(1)
	const second = (await started({ cookie: first })).split(';')[0]!
	await signOutBrowserAccount(limitedRequest(second), env, null, true)
	await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
		kind: 'not_found',
	})
})

test.each(['original', 'replacement'])(
	'full sign-out revokes a completed sign-in before its response arrives (%s code)',
	async (stage) => {
		await clearApproveLimit()
		const device = await started({})
		const { userCode } = await pendingCode(device)
		await decide(userCode, 'approve', true)
		const finished = await handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(device),
		})
		if (!(finished instanceof Response)) throw new Error('Expected a redirect')
		const session = finished.headers
			.getSetCookie()
			.find((value) => value.startsWith('__Host-kody_session='))
		expect(session).toBeDefined()
		const { saved } = await savedAccount()
		const current =
			stage === 'replacement' ? await started({ cookie: device }) : device
		await signOutBrowserAccount(
			limitedRequest(current + '; ' + saved),
			env,
			null,
			true,
		)
		const live = await readLiveAuthSession(
			limitedRequest(session!.split(';')[0]!),
			env,
		)
		expect(live.parsed).toBeNull()
	},
)

test('a stale saved-account choice leaves the device approval available for a fresh attempt', async () => {
	await clearApproveLimit()
	const { saved, account } = await savedAccount()
	const device = await started({ cookie: saved })
	const cookie = device + '; ' + saved
	const { userCode } = await pendingCode(cookie)
	await decide(userCode, 'approve', true)
	// A competing sign-in commits but its response never reaches the device.
	expect(
		await replaceBrowserSession(limitedRequest(saved), env, account),
	).not.toBeNull()
	const interrupted = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(cookie),
	})
	expect((await pendingCode(cookie)).userCode).toBe(userCode)
	if (!(interrupted instanceof Response))
		throw new Error('Expected another attempt')
	expect(interrupted.headers.get('Location')).toBe(accountDeviceSignInPath)
	const retry = interrupted.headers
		.getSetCookie()
		.find((value) => value.startsWith('__Host-kody_account_retry='))
	expect(retry).toBeTruthy()
	const retried = limitedRequest(cookie + '; ' + retry!.split(';')[0])
	const finished = await handleAccountDeviceSignInDocument({
		env,
		request: retried,
	})
	if (!(finished instanceof Response))
		throw new Error('Expected a successful redirect')
	expect(finished.headers.get('Location')).toBe('/account')
	expect(finished.headers.getSetCookie()).toContainEqual(
		expect.stringMatching(/^__Host-kody_session_retry_1=/),
	)
	expect(
		await handleAccountDeviceSignInDocument({ env, request: retried }),
	).toEqual({ refreshSeconds: null })
})

test.each([false, true])(
	'a device retry after a missed sign-out can replace a pending login unless signed out again (sign out = %s)',
	async (signOutAgain) => {
		await clearApproveLimit()
		const { saved, account } = await savedAccount()
		const signOut = () =>
			signOutBrowserAccount(limitedRequest(saved), env, null, true)
		await signOut()
		const device = await started({ cookie: saved })
		const cookie = device + '; ' + saved
		const { userCode } = await pendingCode(cookie)
		await decide(userCode, 'approve', true)
		const next = await retryInterruptedAccountChange(limitedRequest(saved), env)
		if (!next) throw new Error('Expected a new login attempt')
		const held = await replaceBrowserSession(
			limitedRequest(withCookies(saved, [next])),
			env,
			account,
		)
		if (!held) throw new Error('Expected a sign-in')
		const finish = (value: string) =>
			handleAccountDeviceSignInDocument({ env, request: limitedRequest(value) })
		const retry = await finish(cookie)
		if (!(retry instanceof Response)) throw new Error('Expected a retry')
		expect(retry.headers.get('Location')).toBe(accountDeviceSignInPath)
		const retried = withCookies(cookie, retry)
		if (signOutAgain) {
			await signOut()
			const later = await retryInterruptedAccountChange(
				limitedRequest(retried),
				env,
			)
			if (!later) throw new Error('Expected a new login attempt')
			await expect(finish(withCookies(retried, [later]))).resolves.toEqual({
				refreshSeconds: null,
			})
		} else {
			const result = await finish(retried)
			if (!(result instanceof Response))
				throw new Error('Expected successful device sign-in')
			expect(result.headers.get('Location')).toBe('/account')
			expect(
				(
					await readLiveAuthSession(
						limitedRequest(withCookies(retried, result)),
						env,
					)
				).parsed,
			).not.toBeNull()
		}
		expect(
			(await readLiveAuthSession(limitedRequest(withCookies('', held)), env))
				.parsed,
		).toBeNull()
	},
)

test.each([false, true])(
	'failure to save a revocation link rolls back approval (saved account = %s)',
	async (withAccount) => {
		await clearApproveLimit()
		const saved = withAccount ? (await savedAccount()).saved : ''
		const cookie = [await started({ cookie: saved }), saved]
			.filter(Boolean)
			.join('; ')
		const { userCode } = await pendingCode(cookie)
		await decide(userCode, 'approve', true)
		const finish = () =>
			handleAccountDeviceSignInDocument({
				env,
				request: limitedRequest(cookie),
			})
		await env.APP_DB.prepare(`CREATE TRIGGER fail_device_link BEFORE INSERT ON account_device_session_links
		BEGIN SELECT RAISE(ABORT, 'link failed'); END`).run()
		try {
			await expect(finish()).rejects.toThrow(/link failed/)
		} finally {
			await env.APP_DB.prepare('DROP TRIGGER fail_device_link').run()
		}
		expect((await pendingCode(cookie)).userCode).toBe(userCode)
		const result = await finish()
		if (!(result instanceof Response)) throw new Error('Expected a redirect')
		expect(result.headers.get('Location')).toBe('/account')
	},
)

test('a failed device approval write rolls back the account change too', async () => {
	await clearApproveLimit()
	const { saved } = await savedAccount()
	const cookie = (await started({ cookie: saved })) + '; ' + saved
	const { userCode } = await pendingCode(cookie)
	await decide(userCode, 'approve', true)
	const finish = () =>
		handleAccountDeviceSignInDocument({ env, request: limitedRequest(cookie) })
	await env.APP_DB.prepare(`CREATE TRIGGER fail_device_consumption BEFORE UPDATE OF status ON oauth_device_authorizations
		WHEN NEW.status = 'consumed' BEGIN SELECT RAISE(ABORT, 'consumption failed'); END`).run()
	try {
		await expect(finish()).rejects.toThrow(/consumption failed/)
	} finally {
		await env.APP_DB.prepare('DROP TRIGGER fail_device_consumption').run()
	}
	expect((await pendingCode(cookie)).userCode).toBe(userCode)
	const completions = await Promise.all([finish(), finish()])
	const winners = completions.filter(
		(value): value is Response => value instanceof Response,
	)
	expect(winners).toHaveLength(1)
	const result = winners[0]!
	expect(result.headers.get('Location')).toBe('/account')
	const session = result.headers
		.getSetCookie()
		.find((value) => value.startsWith('__Host-kody_session='))
	expect(session).toBeDefined()
	const live = await readLiveAuthSession(
		limitedRequest(session!.split(';')[0]!),
		env,
	)
	expect(live.parsed?.session.stableUserId).toBe(person.personId)
})

test('remember-me on the asking browser carries into the session', async () => {
	await clearApproveLimit()
	const cookie = await started({ rememberMe: true })
	const { userCode } = await pendingCode(cookie)
	await decide(userCode, 'approve', true)
	const finished = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(cookie),
	})
	if (!(finished instanceof Response)) throw new Error('Expected a redirect')
	expect(finished.headers.get('Location')).toBe('/account')
	const session = finished.headers
		.getSetCookie()
		.find((c) => !c.includes('kody_account_device'))
	expect(session).toMatch(/Max-Age=\d+/)
	await expect(
		readParsedAuthSession(
			new Request(appOrigin, {
				headers: { Cookie: session?.split(';')[0] ?? '' },
			}),
		),
	).resolves.toMatchObject({ session: { rememberMe: true } })
})

test('the code screen saves Keep this browser signed in on the request', async () => {
	await clearApproveLimit()
	const cookie = await started({})
	await expect(pendingCode(cookie)).resolves.toMatchObject({
		rememberMe: false,
	})
	const save = (rememberMe: boolean, origin = appOrigin) => {
		const body = new URLSearchParams({ intent: 'remember' })
		if (rememberMe) body.set('rememberMe', 'on')
		return startAccountDeviceSignIn({
			env,
			request: new Request(`${appOrigin}${accountDeviceSignInPath}`, {
				method: 'POST',
				headers: {
					Cookie: cookie,
					Origin: origin,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body,
			}),
		})
	}
	const crossOrigin = await save(true, 'https://evil.example')
	expect(crossOrigin.status).toBe(403)
	const saved = await save(true)
	expect(saved.status).toBe(303)
	expect(saved.headers.get('Location')).toBe('/login/device')
	// Saving never starts a second sign-in.
	expect(saved.headers.get('Set-Cookie')).toBeNull()
	const { userCode, rememberMe } = await pendingCode(cookie)
	expect(rememberMe).toBe(true)
	await expect(save(false)).resolves.toMatchObject({ status: 303 })
	await expect(pendingCode(cookie)).resolves.toMatchObject({
		rememberMe: false,
	})
	await save(true)

	await decide(userCode, 'approve', true)
	const finished = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(cookie),
	})
	if (!(finished instanceof Response)) throw new Error('Expected a redirect')
	const session = finished.headers
		.getSetCookie()
		.find((c) => !c.includes('kody_account_device'))
	await expect(
		readParsedAuthSession(
			new Request(appOrigin, {
				headers: { Cookie: session?.split(';')[0] ?? '' },
			}),
		),
	).resolves.toMatchObject({ session: { rememberMe: true } })
})

test('device sign-in only starts and finishes on a signed-out browser', async () => {
	await clearApproveLimit()
	const activeEmail = 'device-active@example.com'
	await seedAccount({
		db: env.APP_DB,
		email: activeEmail,
		username: 'device-active',
	})
	const stableUserId = testStableUserIdFromEmail(activeEmail)
	const pair = (cookie: string) => cookie.split(';')[0]!
	const active = pair(
		await createAuthCookie(
			{ stableUserId, email: activeEmail, rememberMe: true },
			true,
		),
	)
	const intent = pair(
		await writeAddAccountIntent(
			limitedRequest(active),
			env.COOKIE_SECRET,
			stableUserId,
		),
	)

	const device = await started({})
	const { userCode } = await pendingCode(device)
	expect(await decide(userCode, 'approve', true)).toEqual({
		kind: 'approved',
		account: true,
	})
	for (const cookie of [active, `${active}; ${intent}`]) {
		const response = await startOnLimitedBrowser({ cookie })
		expect(response.headers.get('Location')).toBe('/account')
		expect(response.headers.getSetCookie()).toEqual([])

		const finish = await handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(`${device}; ${cookie}`),
		})
		if (!(finish instanceof Response)) throw new Error('Expected a redirect')
		expect(finish.headers.get('Location')).toBe('/account')
		expect(finish.headers.getSetCookie()).toEqual([
			expect.stringMatching(/^__Host-kody_account_device=;/),
		])
	}
	const finished = await handleAccountDeviceSignInDocument({
		env,
		request: limitedRequest(device),
	})
	if (!(finished instanceof Response)) throw new Error('Expected a redirect')
	expect(finished.headers.getSetCookie()).toEqual([
		expect.stringMatching(/^__Host-kody_account_device=;/),
		expect.stringMatching(/^__Host-kody_session=.+/),
	])
})

test('a denied full-account sign-in leaves the browser signed out', async () => {
	const cookie = await started({})
	const { userCode } = await pendingCode(cookie)
	await expect(decide(userCode, 'deny', false)).resolves.toEqual({
		kind: 'denied',
		account: true,
	})
	await expect(
		handleAccountDeviceSignInDocument({ env, request: limitedRequest(cookie) }),
	).resolves.toEqual({ refreshSeconds: null })
	await expect(
		loadAccountDeviceSignInView({
			env,
			request: limitedRequest(cookie),
			error: null,
		}),
	).resolves.toEqual({ kind: 'denied', startAgainUrl: '/login' })
})

test('an expired code cannot be approved', async () => {
	const cookie = await started({ redirectTo: '/account' })
	const { userCode } = await pendingCode(cookie)
	await env.APP_DB.prepare(
		'UPDATE oauth_device_authorizations SET expires_at = ? WHERE user_code = ?',
	)
		.bind(Math.floor(Date.now() / 1000) - 1, userCode.replace('-', ''))
		.run()
	await expect(decide(userCode, 'approve', true)).resolves.toEqual({
		kind: 'not_found',
	})
	await expect(
		loadAccountDeviceSignInView({
			env,
			request: limitedRequest(cookie),
			error: null,
		}),
	).resolves.toEqual({
		kind: 'expired',
		startAgainUrl: '/login?redirectTo=%2Faccount',
	})
})

test('starting is limited per network and refused cross-origin', async () => {
	const ip = freshIp()
	for (let i = 0; i < accountDeviceStartRateLimit.maxRequests; i += 1) {
		await started({ ip })
	}
	// The redirect confirms the cookie. Only the POST that asks the
	// database for a code uses the network's allowance.
	const firstVisit = await startOnLimitedBrowser({ ip })
	expect(firstVisit.status).toBe(307)
	const limited = await startOnLimitedBrowser({
		ip,
		path: firstVisit.headers.get('Location')!,
		cookie: withCookies('', firstVisit),
	})
	expect(limited.headers.get('Location')).toBe(
		'/login/device?error=rate_limited',
	)
	expect(limited.headers.get('Set-Cookie')).toBeNull()

	const crossOrigin = await startAccountDeviceSignIn({
		env,
		request: new Request(`${appOrigin}${accountDeviceSignInPath}`, {
			method: 'POST',
			headers: {
				Origin: 'https://evil.example',
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams(),
		}),
	})
	expect(crossOrigin.status).toBe(403)
})

test('checking too often slows the asking browser down', async () => {
	const cookie = await started({})
	const ip = freshIp()
	for (let i = 0; i < accountDevicePollRateLimit.maxRequests; i += 1) {
		await checkRateLimit(
			env.APP_DB,
			`oauth-device:account-poll:ip:${ip}`,
			accountDevicePollRateLimit,
		)
	}
	await expect(
		handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(cookie, ip),
		}),
	).resolves.toEqual({ refreshSeconds: 30 })
})

test('approvals are limited per person', async () => {
	await clearApproveLimit()
	for (let i = 0; i < accountDeviceApproveRateLimit.maxRequests; i += 1) {
		const { userCode } = await pendingCode(await started({}))
		await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
			kind: 'approved',
		})
	}
	const { userCode } = await pendingCode(await started({}))
	await expect(decide(userCode, 'approve', true)).resolves.toMatchObject({
		kind: 'rate_limited',
	})
	// Denying is never limited.
	await expect(decide(userCode, 'deny', false)).resolves.toMatchObject({
		kind: 'denied',
	})
	await clearApproveLimit()
})

test('an account code is not a CLI or package-app code', async () => {
	const { userCode } = await pendingCode(await started({}))
	const row = await env.APP_DB.prepare(
		`SELECT kind, client_id FROM oauth_device_authorizations WHERE user_code = ?`,
	)
		.bind(userCode.replace('-', ''))
		.first<{ kind: string; client_id: string }>()
	expect(row).toEqual({ kind: 'account', client_id: 'kody-account' })
})

test('locations read as city, region, country', () => {
	expect(
		formatDeviceLocation({ city: 'Lehi', region: 'Utah', country: 'US' }),
	).toBe('Lehi, Utah, US')
	expect(
		formatDeviceLocation({ city: null, region: null, country: 'US' }),
	).toBe('US')
	expect(formatDeviceLocation(null)).toBeNull()
})

test('on HTTPS only the __Host- device cookie counts, and cross-site navigations cannot finish', async () => {
	await clearApproveLimit()
	const cookie = await started({})
	const plainCookie = cookie.replace(/^__Host-/, '')
	await expect(
		loadAccountDeviceSignInView({
			env,
			request: limitedRequest(plainCookie),
			error: null,
		}),
	).resolves.toMatchObject({ kind: 'none' })

	const { userCode } = await pendingCode(cookie)
	await decide(userCode, 'approve', true)

	await expect(
		handleAccountDeviceSignInDocument({
			env,
			request: limitedRequest(plainCookie),
		}),
	).resolves.toEqual({ refreshSeconds: null })
	for (const site of ['cross-site', 'same-site']) {
		for (const method of ['GET', 'HEAD']) {
			await expect(
				handleAccountDeviceSignInDocument({
					env,
					request: new Request(`${appOrigin}${accountDeviceSignInPath}`, {
						method,
						headers: {
							Cookie: cookie,
							'CF-Connecting-IP': freshIp(),
							'Sec-Fetch-Site': site,
						},
					}),
				}),
			).resolves.toEqual({ refreshSeconds: null })
		}
	}

	const finished = await handleAccountDeviceSignInDocument({
		env,
		request: new Request(`${appOrigin}${accountDeviceSignInPath}`, {
			headers: {
				Cookie: cookie,
				'CF-Connecting-IP': freshIp(),
				'Sec-Fetch-Site': 'same-origin',
			},
		}),
	})
	if (!(finished instanceof Response)) throw new Error('Expected a redirect')
	expect(finished.status).toBe(303)
	await expect(
		handleAccountDeviceSignInDocument({ env, request: limitedRequest(cookie) }),
	).resolves.toEqual({ refreshSeconds: null })
})
