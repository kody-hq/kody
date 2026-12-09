import { expect, test } from 'vitest'
import {
	createAppEnv,
	createMigratedDb,
	seedUser,
	testCookieSecret,
} from '#worker/test-support/auth-provider-harness.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { writeBackgroundAccounts } from './account-switch-cookies.ts'
import {
	createAuthCookie,
	readParsedAuthSession,
	setAuthSessionSecret,
} from './auth-session.ts'
import {
	loadBrowserAccountPicker,
	signOutBrowserAccount,
	switchBrowserAccount,
} from './browser-account-switch.ts'
import { readLiveAuthSession } from './request-auth-cache.ts'

test('background sessions never authenticate requests and promotion skips expired rows', async () => {
	const { sqlite, db } = createMigratedDb()
	const env = createAppEnv(db)
	const now = Date.now()
	const users = await Promise.all(
		['current-account', 'valid-account', 'expired-account'].map(
			async (username, index) => {
				const email = `${username}@example.test`
				await seedUser(sqlite, {
					id: index + 1,
					email,
					username,
					emailVerified: true,
				})
				return {
					email,
					stableUserId: testStableUserIdFromEmail(email),
					rememberMe: false,
				}
			},
		),
	)
	const [current, valid, expired] = users
	const request = (cookies: Array<string>) =>
		new Request('http://example.test/account', {
			headers: {
				Cookie: cookies.map((cookie) => cookie.split(';')[0]).join('; '),
			},
		})
	setAuthSessionSecret(testCookieSecret)
	// Auth resolves once per Request object; a copy re-checks revocation.
	const copy = (original: Request) =>
		new Request(original.url, { headers: original.headers })
	const writeBackground = (sessionIds: [string, string]) =>
		writeBackgroundAccounts(
			request([]),
			testCookieSecret,
			[
				{
					...valid!,
					issuedAt: now - 500,
					sessionId: sessionIds[0],
					lastActiveAt: now - 500,
				},
				{
					...expired!,
					issuedAt: now - 8 * 86_400_000,
					sessionId: sessionIds[1],
					lastActiveAt: now - 300,
				},
			],
			now - 2 * 86_400_000,
		)
	const signIn = async (sessionIds: [string, string]) =>
		request([
			await createAuthCookie(current!, false, now),
			await writeBackground(sessionIds),
		])
	const background = await writeBackground(['a'.repeat(32), 'b'.repeat(32)])
	const signedOut = request([background])
	expect((await readLiveAuthSession(signedOut, env)).parsed).toBeNull()
	const signedIn = await signIn(['a'.repeat(32), 'b'.repeat(32)])
	await expect(
		switchBrowserAccount(
			signedIn,
			env,
			valid!.stableUserId,
			0,
			valid!.stableUserId,
		),
	).rejects.toThrow('account changed')
	await expect(
		switchBrowserAccount(
			signedIn,
			env,
			current!.stableUserId,
			1,
			expired!.stableUserId,
		),
	).rejects.toThrow('Sign in again')
	await expect(
		switchBrowserAccount(
			signedIn,
			env,
			current!.stableUserId,
			0,
			expired!.stableUserId,
		),
	).rejects.toThrow('This account is no longer available.')
	expect((await loadBrowserAccountPicker(signedIn, env)).rows).toMatchObject([
		{ status: 'current' },
		{ status: 'sign-in-again' },
		{ status: 'ready' },
	])
	const disabled = await signOutBrowserAccount(
		signedIn,
		env,
		current!.stableUserId,
		false,
	)
	expect(disabled.location).toBe('/login')
	expect(await readParsedAuthSession(request(disabled.cookies))).toBeNull()
	expect((await readLiveAuthSession(copy(signedIn), env)).parsed).toBeNull()
	expect(
		sqlite
			.prepare(
				'SELECT session_id FROM revoked_auth_sessions ORDER BY session_id',
			)
			.all()
			.map((row) => (row as { session_id: string }).session_id),
	).toEqual(expect.arrayContaining(['a'.repeat(32), 'b'.repeat(32)]))
	sqlite.exec(
		"INSERT INTO feature_flags (key, enabled) VALUES ('browser-account-switching', 1)",
	)
	const promotedBrowser = await signIn(['c'.repeat(32), 'd'.repeat(32)])
	const promoted = await signOutBrowserAccount(
		promotedBrowser,
		env,
		current!.stableUserId,
		false,
	)
	expect(promoted.location).toBe('/account')
	expect(await readParsedAuthSession(request(promoted.cookies))).toMatchObject({
		session: valid,
		issuedAt: now - 500,
		sessionId: 'c'.repeat(32),
	})
	expect(
		(await readLiveAuthSession(copy(promotedBrowser), env)).parsed,
	).toBeNull()
	expect(
		(await readLiveAuthSession(request(promoted.cookies), env)).parsed,
	).not.toBeNull()
	const all = await signOutBrowserAccount(
		await signIn(['e'.repeat(32), 'f'.repeat(32)]),
		env,
		current!.stableUserId,
		true,
	)
	expect(all.location).toBe('/login')
	expect(all.cookies.every((cookie) => cookie.includes('Max-Age=0'))).toBe(true)
})
