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
	const background = await writeBackgroundAccounts(
		request([]),
		testCookieSecret,
		[
			{ ...valid!, issuedAt: now - 500, lastActiveAt: now - 500 },
			{ ...expired!, issuedAt: now - 8 * 86_400_000, lastActiveAt: now - 300 },
		],
		now - 2 * 86_400_000,
	)
	const signedOut = request([background])
	expect((await readLiveAuthSession(signedOut, env)).parsed).toBeNull()
	const signedIn = request([
		await createAuthCookie(current!, false, now),
		background,
	])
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
	expect(
		(await readLiveAuthSession(new Request(signedIn), env)).parsed,
	).toBeNull()
	sqlite.exec(
		"INSERT INTO feature_flags (key, enabled) VALUES ('browser-account-switching', 1)",
	)
	const signedInAgain = request([
		await createAuthCookie(current!, false, now),
		background,
	])
	const promoted = await signOutBrowserAccount(
		signedInAgain,
		env,
		current!.stableUserId,
		false,
	)
	expect(promoted.location).toBe('/account')
	expect(await readParsedAuthSession(request(promoted.cookies))).toMatchObject({
		session: valid,
		issuedAt: now - 500,
	})
	const promotedRequest = request(promoted.cookies)
	const switchFrom = request([
		await createAuthCookie(current!, false, now),
		background,
	])
	const switched = await switchBrowserAccount(
		switchFrom,
		env,
		current!.stableUserId,
		0,
		valid!.stableUserId,
	)
	const holdingCurrent = request(switched)
	const currentInBackground = (
		await loadBrowserAccountPicker(holdingCurrent, env)
	).rows.find((row) => row.targetId === current!.stableUserId)!
	const restored = await switchBrowserAccount(
		holdingCurrent,
		env,
		valid!.stableUserId,
		currentInBackground.index,
		current!.stableUserId,
	)
	expect((await readParsedAuthSession(request(restored)))?.sessionId).toBe(
		(await readParsedAuthSession(switchFrom))?.sessionId,
	)
	const all = await signOutBrowserAccount(
		request(restored),
		env,
		current!.stableUserId,
		true,
	)
	expect(all.location).toBe('/login')
	expect(all.cookies.every((cookie) => cookie.includes('Max-Age=0'))).toBe(true)
	expect((await readLiveAuthSession(promotedRequest, env)).parsed).toBeNull()
	await expect(
		switchBrowserAccount(
			request([await createAuthCookie(current!, false, now), background]),
			env,
			current!.stableUserId,
			0,
			valid!.stableUserId,
		),
	).rejects.toThrow('Sign in again')
})
