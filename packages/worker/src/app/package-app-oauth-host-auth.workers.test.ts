import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, test } from 'vitest'
import { revokeAuthSessions } from '#app/auth-session-revocation.ts'
import {
	createPackageAppSessionCookie,
	readPackageAppSession,
} from '#app/package-app-session.ts'
import { packageAppOauthPaths } from '#universal/package-app-oauth-paths.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

const packageAppOrigin = 'https://packages.isolated.test'
const ownerUsername = 'pkglogout'
const ownerPackageAppOrigin = `https://${ownerUsername}.packages.isolated.test`
const stableUserId = testStableUserIdFromEmail('pkg-logout-owner@example.com')

// The shared host looks up the owner's profile package on every auth route.
beforeEach(async () => {
	await ensureOrgsTestSchema(env.APP_DB)
})

function configureOrigins() {
	const mutableEnv = env as unknown as Record<string, string | undefined>
	mutableEnv.APP_BASE_URL = 'https://app.kody.test:8788'
	mutableEnv.PACKAGE_APP_BASE_URL = packageAppOrigin
	mutableEnv.SENTRY_ENVIRONMENT = 'test'
}

async function workerFetch(url: string | URL, init: RequestInit = {}) {
	return await exports.default.fetch(
		new Request(url, { redirect: 'manual', ...init }),
	)
}

function remainingCookiesAfterLogout(
	cookieHeader: string,
	logout: Response,
): string {
	const clearedNames = new Set(
		logout.headers
			.getSetCookie()
			.map((header) => header.split('=')[0]?.trim())
			.filter(Boolean),
	)
	return cookieHeader
		.split(';')
		.map((part) => part.trim())
		.filter((part) => {
			const name = part.split('=')[0]
			return name && !clearedNames.has(name)
		})
		.join('; ')
}

test.each(['lookup unavailable', 'revoked'])(
	'frame logout leaves the browser visit alone (%s)',
	async (state) => {
		resetIsolateState()
		configureOrigins()
		const origin = `https://notes--${ownerUsername}.packages.isolated.test`
		const session = { stableUserId, username: ownerUsername }
		const frame = {
			origin,
			sessionId: 'a'.repeat(32),
			activationId: 'b'.repeat(32),
		}
		const options = {
			env,
			slug: 'notes',
			secure: true,
			expiresAt: Date.now() + 60_000,
		}
		const [ordinary] = await createPackageAppSessionCookie({
			...options,
			session,
		})
		const [embedded] = await createPackageAppSessionCookie({
			...options,
			session: { ...session, frame },
		})
		const browserCookie = ordinary!.split(';')[0]!
		const frameCookie = embedded!.split(';')[0]!
		const headers = {
			Referer: origin + '/',
			'Sec-Fetch-Dest': 'iframe',
			'Sec-Fetch-Site': 'same-origin',
		}
		// Prove that a normal read cannot authorize this visit in either case.
		if (state === 'revoked') {
			await ensureUsersTestSchema({ db: env.APP_DB, columns: ['avatar_key'] })
			await revokeAuthSessions(env.APP_DB, [
				{ personId: stableUserId, sessionId: frame.sessionId },
			])
		}
		const read = readPackageAppSession({
			...options,
			request: new Request(origin, {
				headers: { ...headers, Cookie: frameCookie },
			}),
		})
		if (state === 'revoked') await expect(read).resolves.toBeNull()
		else
			await expect(read).rejects.toThrow(/no such table: revoked_auth_sessions/)
		for (const Cookie of [
			frameCookie,
			browserCookie + '; ' + frameCookie,
			browserCookie,
		]) {
			const logout = await workerFetch(origin + packageAppOauthPaths.logout, {
				headers: { ...headers, Cookie },
			})
			expect(logout.status).toBe(302)
			expect(logout.headers.get('Location')).toBe('/')
			expect(remainingCookiesAfterLogout(Cookie, logout)).toBe(
				Cookie === frameCookie ? '' : browserCookie,
			)
			const cleared = logout.headers
				.getSetCookie()
				.filter((cookie) => cookie.includes('_frame='))
			expect(cleared).toHaveLength(Cookie === browserCookie ? 1 : 2)
			expect(
				cleared.some((cookie) => cookie.includes('kody_pkg_ticket_')),
			).toBe(true)
			for (const cookie of cleared) {
				expect(cookie).toContain('Max-Age=0')
				expect(cookie).toContain('Partitioned')
			}
		}
	},
)

test('shared-host logout clears only the requesting app session', async () => {
	resetIsolateState()
	configureOrigins()

	const expiresAt = Date.now() + 60 * 60 * 1000
	const session = { stableUserId, username: ownerUsername }
	const cookiesA = await createPackageAppSessionCookie({
		env,
		session,
		slug: 'notes',
		secure: true,
		expiresAt,
	})
	const cookiesB = await createPackageAppSessionCookie({
		env,
		session,
		slug: 'worlds',
		secure: true,
		expiresAt,
	})
	const pairA = cookiesA[0]?.split(';')[0] ?? ''
	const pairB = cookiesB[0]?.split(';')[0] ?? ''
	const cookieHeader = `${pairA}; ${pairB}`

	const logout = await workerFetch(
		`${ownerPackageAppOrigin}${packageAppOauthPaths.logout}?app=notes&return_to=${encodeURIComponent('/packages/notes')}`,
		{
			headers: {
				Cookie: cookieHeader,
				Referer: `${ownerPackageAppOrigin}/packages/notes/home`,
			},
		},
	)
	expect(logout.status).toBe(302)
	expect(logout.headers.get('Location')).toBe('/packages/notes')
	for (const returnTo of [
		`${ownerPackageAppOrigin}//elsewhere.example`,
		'/\t/elsewhere.example',
	]) {
		const offSite = await workerFetch(
			`${ownerPackageAppOrigin}${packageAppOauthPaths.logout}?app=notes&return_to=${encodeURIComponent(returnTo)}`,
		)
		expect(offSite.headers.get('Location')).toBe('/')
	}
	const withFragment = await workerFetch(
		`${ownerPackageAppOrigin}${packageAppOauthPaths.logout}?app=notes&return_to=${encodeURIComponent('/packages/notes#/documents/42')}`,
	)
	expect(withFragment.headers.get('Location')).toBe(
		'/packages/notes#/documents/42',
	)
	const cleared = logout.headers.getSetCookie()
	const clearedNames = new Set(
		cleared.map((header) => header.split('=')[0]?.trim()).filter(Boolean),
	)
	expect(clearedNames.has(pairA.split('=')[0] ?? '')).toBe(true)
	expect(clearedNames.has(pairB.split('=')[0] ?? '')).toBe(false)

	const remaining = remainingCookiesAfterLogout(cookieHeader, logout)
	await expect(
		readPackageAppSession({
			request: new Request(`${ownerPackageAppOrigin}/packages/notes`, {
				headers: { Cookie: remaining },
			}),
			env,
			slug: 'notes',
		}),
	).resolves.toBeNull()
	await expect(
		readPackageAppSession({
			request: new Request(`${ownerPackageAppOrigin}/packages/worlds`, {
				headers: { Cookie: remaining },
			}),
			env,
			slug: 'worlds',
		}),
	).resolves.toMatchObject({ session })
})

test('shared-host logout prefers Referer leaf over a sibling ?app=', async () => {
	resetIsolateState()
	configureOrigins()
	const expiresAt = Date.now() + 60 * 60 * 1000
	const session = { stableUserId, username: ownerUsername }
	const cookiesA = await createPackageAppSessionCookie({
		env,
		session,
		slug: 'notes',
		secure: true,
		expiresAt,
	})
	const cookiesB = await createPackageAppSessionCookie({
		env,
		session,
		slug: 'worlds',
		secure: true,
		expiresAt,
	})
	const pairA = cookiesA[0]?.split(';')[0] ?? ''
	const pairB = cookiesB[0]?.split(';')[0] ?? ''
	const cookieHeader = `${pairA}; ${pairB}`

	// Sibling "notes" navigates to logout?app=worlds — Referer wins.
	const logout = await workerFetch(
		`${ownerPackageAppOrigin}${packageAppOauthPaths.logout}?app=worlds&return_to=/`,
		{
			headers: {
				Cookie: cookieHeader,
				Referer: `${ownerPackageAppOrigin}/notes/settings`,
			},
		},
	)
	expect(logout.status).toBe(302)
	const remaining = remainingCookiesAfterLogout(cookieHeader, logout)
	await expect(
		readPackageAppSession({
			request: new Request(`${ownerPackageAppOrigin}/packages/notes`, {
				headers: { Cookie: remaining },
			}),
			env,
			slug: 'notes',
		}),
	).resolves.toBeNull()
	await expect(
		readPackageAppSession({
			request: new Request(`${ownerPackageAppOrigin}/packages/worlds`, {
				headers: { Cookie: remaining },
			}),
			env,
			slug: 'worlds',
		}),
	).resolves.toMatchObject({ session })
})

test('shared-host logout without Referer does not guess a per-app cookie', async () => {
	resetIsolateState()
	configureOrigins()
	const expiresAt = Date.now() + 60 * 60 * 1000
	const cookies = await createPackageAppSessionCookie({
		env,
		session: { stableUserId, username: ownerUsername },
		slug: 'notes',
		secure: true,
		expiresAt,
	})
	const pair = cookies[0]?.split(';')[0] ?? ''
	const response = await workerFetch(
		`${ownerPackageAppOrigin}${packageAppOauthPaths.logout}?app=notes&return_to=/`,
		{ headers: { Cookie: pair } },
	)
	expect(response.status).toBe(302)
	expect(response.headers.get('Location')).toBe('/')
	const cleared = response.headers.getSetCookie()
	expect(
		cleared.some((header) => header.startsWith('__Host-kody_pkg_session=')),
	).toBe(false)
	expect(
		cleared.some((header) => header.startsWith(`${pair.split('=')[0]}=`)),
	).toBe(false)
	await expect(
		readPackageAppSession({
			request: new Request(`${ownerPackageAppOrigin}/packages/notes`, {
				headers: { Cookie: pair },
			}),
			env,
			slug: 'notes',
		}),
	).resolves.toMatchObject({
		session: { stableUserId, username: ownerUsername },
	})
})
