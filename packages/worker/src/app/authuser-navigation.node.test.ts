import { expect, test } from 'vitest'
import { setFeatureFlagGlobalState } from '#worker/feature-flags/service.ts'
import {
	createAppEnv,
	createMigratedDb,
	seedUser,
	testCookieSecret,
} from '#worker/test-support/auth-provider-harness.ts'
import { stripAccountHint, withAccountHint } from '#universal/authuser-link.ts'
import {
	readAccountSwitchMarker,
	writeBackgroundAccounts,
} from './account-switch-cookies.ts'
import {
	createAuthCookie,
	getAuthSessionExpiresAtMs,
	readParsedAuthSession,
	setAuthSessionSecret,
} from './auth-session.ts'
import {
	canSwitchOnDocumentNavigation,
	resolveAuthuserNavigation,
} from './authuser-navigation.ts'
import { parseAccountHint } from './browser-account-switch.ts'

const first = 'a'.repeat(64)
const second = 'b'.repeat(64)
const origin = 'https://kody.codes'
const navigation = {
	'Sec-Fetch-Mode': 'navigate',
	'Sec-Fetch-Dest': 'document',
	'Sec-Fetch-Site': 'same-origin',
}

test('only exact stable IDs and canonical current usernames qualify', () => {
	expect(parseAccountHint([first])).toEqual({ kind: 'id', value: first })
	expect(parseAccountHint(['  Alex-Example '])).toEqual({
		kind: 'username',
		value: 'alex-example',
	})
	for (const hints of [
		[],
		[''],
		['0'],
		['a@b.test'],
		['old--name'],
		[' ' + first],
		[first.toUpperCase()],
		[first, first],
	]) {
		expect(parseAccountHint(hints)).toBeNull()
	}
	expect(withAccountHint('/account?x=%20&x=+#section', first)).toBe(
		`/account?x=%20&x=+&authuser=${first}#section`,
	)
	const url = new URL('/account?authuser=old&?authuser=keep', origin)
	url.search = stripAccountHint(url)
	expect(url.searchParams.has('authuser')).toBe(false)
	expect(url.searchParams.get('?authuser')).toBe('keep')
	expect(withAccountHint(url.pathname + url.search, first)).toBe(
		`/account??authuser=keep&authuser=${first}`,
	)
})

test('only eligible top-level interactive or same-origin navigations switch', () => {
	const request = (headers: Record<string, string>, method = 'GET') =>
		new Request(origin, { headers, method })
	expect(canSwitchOnDocumentNavigation(request(navigation))).toBe(true)
	expect(canSwitchOnDocumentNavigation(request(navigation, 'HEAD'))).toBe(false)
	expect(canSwitchOnDocumentNavigation(request({}))).toBe(false)
	for (const site of ['cross-site', 'same-site', 'none']) {
		expect(
			canSwitchOnDocumentNavigation(
				request({ ...navigation, 'Sec-Fetch-Site': site }),
			),
		).toBe(false)
		expect(
			canSwitchOnDocumentNavigation(
				request({
					...navigation,
					'Sec-Fetch-Site': site,
					'Sec-Fetch-User': '?1',
				}),
			),
		).toBe(true)
	}
	const nonNavigationHeaders: Array<Record<string, string>> = [
		{ 'Sec-Fetch-Dest': 'iframe' },
		{ 'Sec-Fetch-Dest': 'image' },
		{ 'Sec-Fetch-Site': 'unknown' },
		{ 'Sec-Fetch-Mode': 'cors' },
		{ 'Sec-Purpose': 'prefetch;prerender' },
		{ Purpose: 'prefetch' },
	]
	for (const override of nonNavigationHeaders) {
		expect(
			canSwitchOnDocumentNavigation(request({ ...navigation, ...override })),
		).toBe(false)
	}
})

test('resolver strips only the hint, never caches, and rejects unsafe locations', async () => {
	const env = {} as Env
	const resolve = (path: string, headers: Record<string, string>) => {
		const request = new Request(origin + path, { headers })
		return resolveAuthuserNavigation(request, new URL(request.url), env)
	}
	const fallback = await resolve(
		'/account?x=%7E&authuser=old&x=+&%61uthuser=new&?authuser=keep&z',
		navigation,
	)
	expect(fallback?.status).toBe(303)
	expect(fallback?.headers.get('Location')).toBe(
		'/account?x=%7E&x=+&?authuser=keep&z',
	)
	expect(fallback?.headers.get('Referrer-Policy')).toBe('no-referrer')
	expect(fallback?.headers.get('Cache-Control')).toBe('private, no-store')
	expect(
		(await resolve('//not-kody.test/?authuser=old', navigation))?.status,
	).toBe(400)
	const speculation = await resolve('/account?authuser=old', {
		...navigation,
		'Sec-Purpose': 'prefetch',
	})
	expect(speculation?.status).toBe(204)
	expect(speculation?.headers.has('Location')).toBe(false)
	const oauth = await resolve(
		'/oauth/authorize?prompt=login&authuser=old',
		navigation,
	)
	expect(oauth?.headers.get('Location')).toBe('/oauth/authorize?prompt=login')
	expect(oauth?.headers.has('Set-Cookie')).toBe(false)
})

test('valid signed roster targets switch by ID or current username and share normal session checks', async () => {
	const { db, sqlite } = createMigratedDb()
	const firstAccount = {
		stableUserId: first,
		email: 'alex@example.test',
		rememberMe: false,
	}
	const secondAccount = {
		stableUserId: second,
		email: 'sam@example.test',
		rememberMe: false,
	}
	await seedUser(sqlite, {
		...firstAccount,
		id: 1,
		username: 'alex-example',
		emailVerified: true,
	})
	await seedUser(sqlite, {
		...secondAccount,
		id: 2,
		username: 'sam-sample',
		emailVerified: true,
	})
	const limited: Array<string> = []
	let throttle = false
	const env = createAppEnv(db, {
		AUTH_RATE_LIMITER: {
			limit: async ({ key }: { key: string }) => {
				limited.push(key)
				return { success: !throttle }
			},
		},
	})
	for (const key of ['browser-account-switching', 'authuser-links'] as const) {
		await setFeatureFlagGlobalState(db, {
			key,
			enabled: true,
			audience: 'everyone',
			rolloutPercent: null,
			updatedBy: 1,
		})
	}
	setAuthSessionSecret(testCookieSecret)
	const now = Date.now()
	const toRequest = (url: string, cookies: Array<string>) =>
		new Request(url, {
			headers: {
				...navigation,
				Cookie: cookies.map((cookie) => cookie.split(';')[0]).join('; '),
			},
		})
	const active = await createAuthCookie(firstAccount, true, now)
	const roster = await writeBackgroundAccounts(
		toRequest(origin, []),
		testCookieSecret,
		[{ ...secondAccount, issuedAt: now, lastActiveAt: now }],
	)
	const resolve = (hint: string, cookies = [active, roster]) => {
		const request = toRequest(`${origin}/account?authuser=${hint}`, cookies)
		return resolveAuthuserNavigation(request, new URL(request.url), env)
	}
	const byId = await resolve(second)
	const cookies = byId!.headers.getSetCookie()
	const follow = toRequest(origin, cookies)
	const parsed = await readParsedAuthSession(follow)
	expect(parsed?.session.stableUserId).toBe(second)
	expect(
		await readAccountSwitchMarker(follow, testCookieSecret, parsed!.sessionId!),
	).toEqual(expect.any(String))
	expect((await resolve('SAM-SAMPLE'))?.headers.getSetCookie()).toHaveLength(4)
	expect(
		(await resolve(second, [roster]))?.headers.getSetCookie(),
	).toHaveLength(4)
	expect((await resolve(first))?.headers.getSetCookie()).toEqual([])
	expect((await resolve(second, [active]))?.headers.getSetCookie()).toEqual([])
	for (const segment of ['approve-publish', '%61pprove-publish', '%ZZ']) {
		const approval = toRequest(
			`${origin}/account/packages/example/${segment}?authuser=${second}`,
			[active, roster],
		)
		expect(
			(
				await resolveAuthuserNavigation(approval, new URL(approval.url), env)
			)?.headers.getSetCookie(),
		).toEqual([])
	}
	const lifetime =
		getAuthSessionExpiresAtMs({ ...secondAccount, issuedAt: now }) - now
	const expiringRoster = await writeBackgroundAccounts(
		toRequest(origin, []),
		testCookieSecret,
		[
			{
				...secondAccount,
				issuedAt: Date.now() - lifetime + 900,
				lastActiveAt: now,
			},
		],
	)
	expect(
		(await resolve(second, [active, expiringRoster]))?.headers.getSetCookie(),
	).toEqual([])

	sqlite.exec("UPDATE users SET username = 'sam-new' WHERE id = 2")
	expect((await resolve('sam-sample'))?.headers.getSetCookie()).toEqual([])
	expect((await resolve('sam-new'))?.headers.getSetCookie()).toHaveLength(4)
	throttle = true
	expect((await resolve(second))?.headers.getSetCookie()).toEqual([])
	expect(limited).toEqual(
		expect.arrayContaining([
			expect.stringMatching(/^authuser:ip:/),
			expect.stringMatching(/^authuser:session:/),
		]),
	)
})
