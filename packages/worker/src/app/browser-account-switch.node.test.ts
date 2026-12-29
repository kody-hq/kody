import { expect, test, vi } from 'vitest'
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
	getAuthSessionId,
	readParsedAuthSession,
	rememberedSessionMaxAgeMs,
	setAuthSessionSecret,
} from './auth-session.ts'
import {
	issueBrowserSession,
	loadBrowserAccountPicker,
	signOutBrowserAccount,
	startBrowserAccountAdd,
	switchBrowserAccount,
	switchToHintedBrowserAccount,
} from './browser-account-switch.ts'
import { readLiveAuthSession } from './request-auth-cache.ts'
import {
	isAuthSessionRevoked,
	replaceBrowserSession,
	retryInterruptedAccountChange,
} from './auth-session-revocation.ts'

async function accountBrowser() {
	const { sqlite, db } = createMigratedDb()
	const env = createAppEnv(db)
	setAuthSessionSecret(testCookieSecret)
	const now = Date.now()
	const makeAccount = async (id: number, username: string) => {
		const email = username + '@example.test'
		await seedUser(sqlite, { id, email, username, emailVerified: true })
		return {
			stableUserId: testStableUserIdFromEmail(email),
			email,
			rememberMe: true,
			issuedAt: now,
			lastActiveAt: now,
		}
	}
	const saved = await makeAccount(1, 'saved')
	const original = await makeAccount(2, 'original')
	const recovery = await makeAccount(3, 'recovery')
	const jar = new Map<string, string>()
	function deliver(cookies: Array<string>) {
		for (const cookie of cookies) {
			const name = cookie.split('=')[0]!
			if (cookie.includes('Max-Age=0')) jar.delete(name)
			else jar.set(name, cookie.split(';')[0]!)
		}
	}
	const request = () =>
		new Request('https://example.test/account', {
			headers: { Cookie: [...jar.values()].join('; ') },
		})
	return {
		env,
		db,
		sqlite,
		now,
		makeAccount,
		saved,
		original,
		recovery,
		jar,
		deliver,
		request,
	}
}

// The picker has checked the target. Commit a separate change just before
// D1 starts the transaction that would end the current visit.
function beforeAccountChange(db: D1Database, change: () => void) {
	const batch = db.batch.bind(db)
	let pending = true
	return vi.spyOn(db, 'batch').mockImplementation(async (statements) => {
		if (
			pending &&
			statements.some(
				(statement) =>
					'query' in statement &&
					String(statement.query).includes('INSERT INTO revoked_auth_sessions'),
			)
		) {
			pending = false
			change()
		}
		return batch(statements)
	})
}

test.each([
	'password reset',
	'account suspension',
	'membership removal',
	'session revocation',
	'expiry',
	'account link',
	'saved list only',
	'sign-out promotion',
])(
	'a saved account cannot take over after a concurrent change (%s)',
	async (scenario) => {
		const browser = await accountBrowser()
		const { db, sqlite, env, now, request, deliver } = browser
		const { saved, original, recovery } = browser
		const target = saved.stableUserId
		const actor = scenario === 'saved list only' ? null : original.stableUserId

		// The Worker starts 10 seconds before the database runs the write.
		using _clock =
			scenario === 'expiry'
				? vi.spyOn(Date, 'now').mockReturnValue(now - 10_000)
				: undefined
		if (scenario === 'expiry')
			saved.issuedAt = now - rememberedSessionMaxAgeMs - 1
		if (actor) deliver([await createAuthCookie(original, true)])
		deliver([
			await writeBackgroundAccounts(request(), testCookieSecret, [
				saved,
				recovery,
			]),
		])
		const first = await readParsedAuthSession(request())
		using _change = beforeAccountChange(db, () => {
			if (scenario === 'session revocation')
				sqlite
					.prepare(
						'INSERT INTO revoked_auth_sessions (person_id, session_id, expires_at) VALUES (?, ?, ?)',
					)
					.run(target, getAuthSessionId(saved.issuedAt), now + 60_000)
			else if (scenario === 'membership removal')
				sqlite
					.prepare(
						'UPDATE org_memberships SET deleted_at=CURRENT_TIMESTAMP WHERE user_id=?',
					)
					.run(target)
			else if (scenario === 'account suspension')
				sqlite
					.prepare(
						'UPDATE users SET suspended_at=CURRENT_TIMESTAMP WHERE stable_user_id=?',
					)
					.run(target)
			else if (scenario !== 'expiry')
				sqlite
					.prepare(
						'UPDATE users SET password_changed_at=? WHERE stable_user_id=?',
					)
					.run(new Date(now).toISOString(), target)
		})

		if (scenario === 'sign-out promotion') {
			const signedOut = await signOutBrowserAccount(
				request(),
				env,
				actor,
				false,
			)
			expect(signedOut.location).toBe('/login')
			expect((await readLiveAuthSession(request(), env)).parsed).toBeNull()
			deliver(signedOut.cookies)
			expect(await readParsedAuthSession(request())).toBeNull()
		} else {
			if (scenario === 'account link')
				expect(
					await switchToHintedBrowserAccount(
						request(),
						env,
						{
							kind: 'id',
							value: target,
						},
						{
							confirmSwitch: false,
							allowSignIn: true,
							destination: '/account',
						},
					),
				).toEqual([])
			else
				await expect(
					switchBrowserAccount(request(), env, actor, 0, target),
				).rejects.toThrow('account changed')
			expect((await readLiveAuthSession(request(), env)).parsed).toEqual(first)
		}

		// Neither a rejected switch nor an explicit logout should strand
		// another valid account on the same saved list.
		const picker = await loadBrowserAccountPicker(request(), env)
		const other = picker.rows.find(
			(row) => row.targetId === recovery.stableUserId,
		)
		expect(other?.status).toBe('ready')
		deliver(
			await switchBrowserAccount(
				request(),
				env,
				picker.expectedActor,
				other!.index,
				other!.targetId,
			),
		)
		expect(
			(await readLiveAuthSession(request(), env)).parsed?.session.stableUserId,
		).toBe(recovery.stableUserId)
	},
)

test.each([1000, 999, -1])(
	'logout restores a saved account only if its cookie can still be issued (%i ms left after the write)',
	async (left) => {
		const { db, env, now, saved, original, recovery, request, deliver } =
			await accountBrowser()
		const expiresAt = now + 60_000
		saved.issuedAt = expiresAt - rememberedSessionMaxAgeMs
		deliver([
			await createAuthCookie(original, true, now),
			await writeBackgroundAccounts(request(), testCookieSecret, [
				saved,
				recovery,
			]),
		])
		const before = request()
		using clock = vi.spyOn(Date, 'now').mockReturnValue(now)
		const batch = db.batch.bind(db)
		using _delay = vi
			.spyOn(db, 'batch')
			.mockImplementation(async (statements) => {
				const results = await batch(statements)
				if (results.some(({ meta }) => meta.changes > 0))
					clock.mockReturnValue(expiresAt - left)
				return results
			})
		const logout = await signOutBrowserAccount(
			before,
			env,
			original.stableUserId,
			false,
		)
		expect(logout.location).toBe(left >= 1000 ? '/account' : '/login')
		expect((await readLiveAuthSession(request(), env)).parsed).toBeNull()
		deliver(logout.cookies)
		const picker = await loadBrowserAccountPicker(request(), env)
		expect(picker.expectedActor).toBe(left >= 1000 ? saved.stableUserId : null)
		expect(
			picker.rows.find((row) => row.targetId === saved.stableUserId)?.status,
		).toBe(left >= 1000 ? 'current' : left > 0 ? 'sign-in-again' : undefined)
		const next = picker.rows.find(
			(row) => row.targetId === recovery.stableUserId,
		)!
		expect(next.status).toBe('ready')
		deliver(
			await switchBrowserAccount(
				request(),
				env,
				picker.expectedActor,
				next.index,
				next.targetId,
			),
		)
		expect(
			(await readLiveAuthSession(request(), env)).parsed?.session.stableUserId,
		).toBe(recovery.stableUserId)
	},
)

test.each(['sign-in', 'sign-out promotion'])(
	'a successful retry stays active when the database returns a late %s result',
	async (action) => {
		const { db, env, now, saved, original, recovery, deliver, request } =
			await accountBrowser()
		deliver([
			await createAuthCookie(original, true, now),
			await writeBackgroundAccounts(request(), testCookieSecret, [saved]),
		])
		using clock = vi.spyOn(Date, 'now').mockReturnValue(now + 1000)
		const batch = db.batch.bind(db)
		let retried = false
		using _delay = vi
			.spyOn(db, 'batch')
			.mockImplementation(async (statements) => {
				const results = await batch(statements)
				if (!retried && results.some(({ meta }) => meta.changes > 0)) {
					// The change committed, but its caller has not received the result.
					// Another tab still has the old cookies and completes a retry.
					retried = true
					clock.mockReturnValue(now + 2000)
					deliver([(await retryInterruptedAccountChange(request(), env))!])
					deliver(
						(await replaceBrowserSession(request(), env, recovery, {
							issuedAt: now,
						}))!,
					)
					clock.mockReturnValue(now + 3000)
				}
				return results
			})
		const late =
			action === 'sign-in'
				? (await replaceBrowserSession(request(), env, saved))!
				: (
						await signOutBrowserAccount(
							request(),
							env,
							original.stableUserId,
							false,
						)
					).cookies
		expect(retried).toBe(true)
		// The visit starts before the write. Issuing a new credential still
		// uses the current time, and promoting a saved one keeps its lifetime.
		const first = new Request(request(), {
			headers: {
				Cookie: late.map((cookie) => cookie.split(';')[0]).join('; '),
			},
		})
		expect(await readParsedAuthSession(first)).toMatchObject({
			session: { stableUserId: saved.stableUserId },
			activatedAt: now + 1000,
			issuedAt: action === 'sign-in' ? now + 3000 : now,
		})
		deliver(late)
		expect((await readLiveAuthSession(request(), env)).parsed).toMatchObject({
			session: { stableUserId: recovery.stableUserId },
			activatedAt: now + 2000,
			issuedAt: now,
		})
	},
)

async function expiredRecovery() {
	const browser = await accountBrowser()
	const { env, now, saved, original, recovery, jar, deliver, request } = browser
	deliver([
		await createAuthCookie({ ...original, rememberMe: false }, true, now),
		await writeBackgroundAccounts(request(), testCookieSecret, [saved]),
	])
	const late = await switchBrowserAccount(
		request(),
		env,
		original.stableUserId,
		0,
		saved.stableUserId,
	)
	deliver([(await retryInterruptedAccountChange(request(), env))!])
	deliver(
		(await replaceBrowserSession(request(), env, {
			...recovery,
			rememberMe: false,
		}))!,
	)
	deliver(late)
	// The browser drops the two session cookies and the short-lived shared list.
	// Only the remembered account in the recovery list remains.
	for (const name of jar.keys())
		if (!name.startsWith('__Host-kody_accounts_retry_')) jar.delete(name)
	expect(jar.size).toBe(1)
	return browser
}

test('a remembered account remains available after the recovered sign-in and shared list expire', async () => {
	const { env, saved, request, deliver } = await expiredRecovery()
	const picker = await loadBrowserAccountPicker(request(), env)
	expect(picker.expectedActor).toBeNull()
	expect(picker.rows).toMatchObject([
		{ targetId: saved.stableUserId, status: 'ready' },
	])
	deliver(
		await switchBrowserAccount(request(), env, null, 0, saved.stableUserId),
	)
	expect(
		(await readLiveAuthSession(request(), env)).parsed?.session.stableUserId,
	).toBe(saved.stableUserId)
})

test('ordinary sign-ins leave the only saved copy of a recovered account intact', async () => {
	const { env, saved, original, recovery, request, deliver } =
		await expiredRecovery()
	for (const user of [original, recovery]) {
		deliver((await replaceBrowserSession(request(), env, user))!)
		const picker = await loadBrowserAccountPicker(request(), env)
		expect(picker.expectedActor).toBe(user.stableUserId)
		expect(picker.rows).toContainEqual(
			expect.objectContaining({
				targetId: saved.stableUserId,
				status: 'ready',
			}),
		)
	}
})

test('sign out of all accounts revokes a remembered account held only in the recovery list', async () => {
	const { env, db, saved, request, jar, deliver } = await expiredRecovery()
	const remaining = request()
	const result = await signOutBrowserAccount(request(), env, null, true)
	expect(result.location).toBe('/login')
	deliver(result.cookies)
	// The only remaining cookie stops a device redirect that has not
	// reached this browser yet. It grants no account access.
	expect([...jar.keys()]).toEqual(['__Host-kody_account_device_signed_out'])
	expect((await readLiveAuthSession(request(), env)).parsed).toBeNull()
	expect(
		await isAuthSessionRevoked(db, {
			personId: saved.stableUserId,
			sessionId: getAuthSessionId(saved.issuedAt),
		}),
	).toBe(true)
	await expect(
		switchBrowserAccount(remaining, env, null, 0, saved.stableUserId),
	).rejects.toThrow('Sign in again')
})

test('sign out of all accounts still works while a saved account switch response is in flight', async () => {
	const { env, saved, request, deliver } = await accountBrowser()
	deliver([await writeBackgroundAccounts(request(), testCookieSecret, [saved])])
	const late = await switchBrowserAccount(
		request(),
		env,
		null,
		0,
		saved.stableUserId,
	)
	const result = await signOutBrowserAccount(request(), env, null, true)
	expect(result.location).toBe('/login')
	deliver(result.cookies)
	deliver(late)
	expect((await readLiveAuthSession(request(), env)).parsed).toBeNull()
})

async function signOutThenDeliver(
	browser: Awaited<ReturnType<typeof accountBrowser>>,
	actor: string | null,
	pending: Array<string> | null,
) {
	const { env, request, deliver } = browser
	expect(pending).not.toBeNull()
	const signedOut = await signOutBrowserAccount(request(), env, actor, true)
	deliver(signedOut.cookies)
	deliver(pending!)
	// Distinguish a revoked sign-in from a response that never set its cookie.
	return {
		cookieActor: (await readParsedAuthSession(request()))?.session.stableUserId,
		signedIn: Boolean((await readLiveAuthSession(request(), env)).parsed),
	}
}

test('sign out of all accounts ends a pending credential sign-in from a saved list', async () => {
	const browser = await expiredRecovery()
	const { env, original, request } = browser
	const pending = await replaceBrowserSession(request(), env, original)
	await expect(signOutThenDeliver(browser, null, pending)).resolves.toEqual({
		cookieActor: original.stableUserId,
		signedIn: false,
	})
})

test.each(['shared', 'recovered', 'revised'])(
	'full sign-out cancels a sign-in from the %s list even after another account becomes active',
	async (list) => {
		const browser =
			list === 'recovered' ? await expiredRecovery() : await accountBrowser()
		const { env, original, saved, recovery, request, deliver, jar } = browser
		if (list !== 'recovered')
			deliver([
				await writeBackgroundAccounts(request(), testCookieSecret, [saved]),
			])
		if (list === 'revised')
			deliver((await replaceBrowserSession(request(), env, original))!)
		else deliver([await createAuthCookie(original, true)])
		const first = await replaceBrowserSession(request(), env, original)
		// The sign-in cookie expires while the first response is missing.
		// Another sign-in now starts from the list that is still present.
		jar.delete('__Host-kody_session')
		const pending = await replaceBrowserSession(request(), env, recovery)
		deliver(first!)
		await expect(
			signOutThenDeliver(browser, original.stableUserId, pending),
		).resolves.toEqual({ cookieActor: recovery.stableUserId, signedIn: false })
	},
)

test('full sign-out cancels a pending retry from an older signed visit', async () => {
	const browser = await accountBrowser()
	const { env, original, saved, recovery, request, deliver } = browser
	deliver([await writeBackgroundAccounts(request(), testCookieSecret, [saved])])
	const first = await replaceBrowserSession(request(), env, original)
	deliver([(await retryInterruptedAccountChange(request(), env))!])
	const second = await replaceBrowserSession(request(), env, recovery)
	// The first response arrives after the retry has ended its visit.
	deliver(first!)
	expect((await readLiveAuthSession(request(), env)).parsed).toBeNull()
	deliver([(await retryInterruptedAccountChange(request(), env))!])
	const earlierRequest = request()
	deliver(second!)
	const pending = await replaceBrowserSession(earlierRequest, env, saved)
	await expect(
		signOutThenDeliver(browser, recovery.stableUserId, pending),
	).resolves.toEqual({ cookieActor: saved.stableUserId, signedIn: false })
})

test('full sign-out follows a restored visit after it moves to the saved list', async () => {
	const browser = await accountBrowser()
	const { env, original, saved, recovery, request, deliver, now } = browser
	deliver([
		await createAuthCookie(original, true, now, 'a'.repeat(32), 'b'.repeat(32)),
		await writeBackgroundAccounts(request(), testCookieSecret, [saved]),
	])
	const switched = await switchBrowserAccount(
		request(),
		env,
		original.stableUserId,
		0,
		saved.stableUserId,
	)
	deliver([(await retryInterruptedAccountChange(request(), env))!])
	const pending = await replaceBrowserSession(request(), env, recovery)
	deliver(switched)
	await expect(
		signOutThenDeliver(browser, saved.stableUserId, pending),
	).resolves.toEqual({ cookieActor: recovery.stableUserId, signedIn: false })
})

test('full sign-out follows a renewal even when the same family has a newer visit', async () => {
	const browser = await accountBrowser()
	const { env, original, recovery, request, deliver, now } = browser
	const family = 'a'.repeat(32)
	deliver([
		await createAuthCookie(
			original,
			true,
			now - 15 * 86_400_000,
			family,
			'b'.repeat(32),
		),
	])
	const renewal = (await readParsedAuthSession(request()))!.setCookie!
	const pending = await replaceBrowserSession(request(), env, recovery)
	deliver([
		renewal,
		await createAuthCookie(original, true, now, family, 'c'.repeat(32)),
	])
	await expect(
		signOutThenDeliver(browser, original.stableUserId, pending),
	).resolves.toEqual({ cookieActor: recovery.stableUserId, signedIn: false })
})

test('full sign-out follows consecutive replacements when the middle cookie is missing', async () => {
	const browser = await accountBrowser()
	const { env, original, saved, recovery, request, deliver } = browser
	const first = await createAuthCookie(original, true)
	deliver([first])
	deliver((await replaceBrowserSession(request(), env, saved))!)
	const pending = await replaceBrowserSession(request(), env, recovery)
	// Sign-out was sent from the first tab before either response arrived.
	deliver([first])
	await expect(
		signOutThenDeliver(browser, original.stableUserId, pending),
	).resolves.toEqual({ cookieActor: recovery.stableUserId, signedIn: false })
})

test('sign out of all accounts cancels a sign-in retry already offered to another tab', async () => {
	const { env, original, recovery, request, deliver } = await expiredRecovery()
	const held = await replaceBrowserSession(request(), env, original)
	expect(held).not.toBeNull()
	deliver([(await retryInterruptedAccountChange(request(), env))!])
	const retry = request()
	await signOutBrowserAccount(request(), env, null, true)
	expect(await replaceBrowserSession(retry, env, recovery)).toBeNull()
	// Even if the sign-out response was lost, reloading the sign-in page
	// offers a new attempt that can still complete.
	deliver([(await retryInterruptedAccountChange(request(), env))!])
	deliver((await replaceBrowserSession(request(), env, recovery))!)
	expect(
		(await readLiveAuthSession(request(), env)).parsed?.session.stableUserId,
	).toBe(recovery.stableUserId)
})

test.each([
	{ all: false, readFirst: false },
	{ all: false, readFirst: true },
	{ all: true, readFirst: false },
	{ all: true, readFirst: true },
])(
	'a tab can end its own signed account while a switch response is pending (all: $all, read before switch: $readFirst)',
	async ({ all, readFirst }) => {
		const { env, db, now, original, saved, request, deliver } =
			await accountBrowser()
		const sessionId = 'a'.repeat(32)
		const originalKey = { personId: original.stableUserId, sessionId }
		deliver([
			await createAuthCookie(original, true, now, sessionId),
			await writeBackgroundAccounts(request(), testCookieSecret, [saved]),
		])
		const signOutRequest = request()
		if (readFirst)
			expect(
				(await readLiveAuthSession(signOutRequest, env)).parsed,
			).not.toBeNull()
		const held = await switchBrowserAccount(
			request(),
			env,
			original.stableUserId,
			0,
			saved.stableUserId,
		)
		expect((await readLiveAuthSession(request(), env)).parsed).toBeNull()
		// A different actor, even a saved one, cannot authorize the sign-out.
		await expect(
			signOutBrowserAccount(request(), env, saved.stableUserId, all),
		).rejects.toThrow('account changed')
		expect(await isAuthSessionRevoked(db, originalKey)).toBe(false)
		const result = await signOutBrowserAccount(
			signOutRequest,
			env,
			original.stableUserId,
			all,
		)
		expect(result.location).toBe('/login')
		if (!all) expect(result.cookies).toEqual([])
		expect(await isAuthSessionRevoked(db, originalKey)).toBe(true)
		deliver(result.cookies)
		deliver(held)
		const active = (await readLiveAuthSession(request(), env)).parsed
		if (all) expect(active).toBeNull()
		else {
			expect(active?.session.stableUserId).toBe(saved.stableUserId)
			// The old tab no longer has a matching signed cookie after delivery.
			await expect(
				signOutBrowserAccount(request(), env, original.stableUserId, true),
			).rejects.toThrow('account changed')
			expect((await readLiveAuthSession(request(), env)).parsed).not.toBeNull()
		}
	},
)

test.each([
	{ active: false, add: false, usePicker: false },
	{ active: true, add: false, usePicker: false },
	{ active: true, add: true, usePicker: false },
	{ active: true, add: false, usePicker: true },
])(
	'a delayed switch keeps saved accounts after recovery (active account: $active, later addition: $add, picker recovery: $usePicker)',
	async ({ active, add, usePicker }) => {
		const {
			env,
			db,
			now,
			makeAccount,
			saved,
			original,
			recovery,
			deliver,
			request,
			jar,
		} = await accountBrowser()
		deliver([
			await writeBackgroundAccounts(
				request(),
				testCookieSecret,
				usePicker ? [saved, recovery] : [saved],
			),
		])
		const originalSid = 'a'.repeat(32)
		if (active)
			deliver([await createAuthCookie(original, true, now, originalSid)])
		const late = await switchBrowserAccount(
			request(),
			env,
			active ? original.stableUserId : null,
			0,
			saved.stableUserId,
		)
		deliver([(await retryInterruptedAccountChange(request(), env))!])
		deliver(
			usePicker
				? await switchBrowserAccount(
						request(),
						env,
						null,
						1,
						recovery.stableUserId,
					)
				: (await replaceBrowserSession(request(), env, recovery))!,
		)
		let current = recovery
		if (add) {
			current = await makeAccount(4, 'added')
			deliver([
				await startBrowserAccountAdd(
					request(),
					env,
					recovery.stableUserId,
					undefined,
				),
			])
			deliver(await issueBrowserSession(request(), env, current))
		}
		deliver(late)
		const picker = await loadBrowserAccountPicker(request(), env)
		expect(picker.expectedActor).toBe(current.stableUserId)
		const target = picker.rows.find(
			(row) => row.targetId === saved.stableUserId,
		)
		expect(target?.status).toBe('ready')
		if (add) {
			expect(
				picker.rows.find((row) => row.targetId === recovery.stableUserId)
					?.status,
			).toBe('ready')
			const result = await signOutBrowserAccount(
				request(),
				env,
				current.stableUserId,
				true,
			)
			deliver(result.cookies)
			expect(
				[...jar.keys()].filter((name) =>
					name.startsWith('__Host-kody_accounts'),
				),
			).toEqual([])
			// The late switch saved the previous account to the shared list.
			// Signing out of all accounts covers both lists, including that one.
			for (const account of [original, saved]) {
				expect(
					await isAuthSessionRevoked(db, {
						personId: account.stableUserId,
						sessionId:
							account === original
								? originalSid
								: getAuthSessionId(account.issuedAt),
					}),
				).toBe(true)
			}
			return
		}
		deliver(
			await switchBrowserAccount(
				request(),
				env,
				current.stableUserId,
				target!.index,
				saved.stableUserId,
			),
		)
		expect(
			(await readLiveAuthSession(request(), env)).parsed?.session.stableUserId,
		).toBe(saved.stableUserId)
	},
)

test('two tabs switching from the same activation can publish only one replacement', async () => {
	const { sqlite, db } = createMigratedDb()
	const env = createAppEnv(db)
	setAuthSessionSecret(testCookieSecret)
	const now = Date.now()
	const accounts = await Promise.all(
		['first', 'second', 'third'].map(async (name, index) => {
			const email = name + '@example.test'
			await seedUser(sqlite, {
				id: index + 1,
				email,
				username: name,
				emailVerified: true,
			})
			return {
				stableUserId: testStableUserIdFromEmail(email),
				email,
				rememberMe: true,
				issuedAt: now,
				lastActiveAt: now,
			}
		}),
	)
	const request = (cookies: Array<string>) =>
		new Request('https://example.test/account', {
			headers: {
				Cookie: cookies.map((cookie) => cookie.split(';')[0]).join('; '),
			},
		})
	const first = accounts[0]!
	const others = accounts.slice(1)
	const initial = [
		await createAuthCookie(first, true),
		await writeBackgroundAccounts(request([]), testCookieSecret, others),
	]
	const savedOnly = await Promise.allSettled(
		others.map((target, index) =>
			switchBrowserAccount(
				request([initial[1]!]),
				env,
				null,
				index,
				target.stableUserId,
			),
		),
	)
	expect(
		savedOnly.filter((result) => result.status === 'fulfilled'),
	).toHaveLength(1)
	expect(
		savedOnly.find((result) => result.status === 'rejected')?.reason,
	).toMatchObject({
		message: expect.stringContaining('account changed'),
	})
	const savedWinner = savedOnly.find(
		(result) => result.status === 'fulfilled',
	)!.value
	// The account picker and a retry of its missing response may complete
	// within one millisecond. Both changes came from the same signed list.
	const savedVisit = await readParsedAuthSession(request(savedWinner))
	expect(savedVisit?.activatedAt).toBeDefined()
	const retry = await retryInterruptedAccountChange(request([initial[1]!]), env)
	const recovered = await replaceBrowserSession(
		request([initial[1]!, retry!]),
		env,
		first,
		{ issuedAt: savedVisit!.activatedAt },
	)
	expect(
		(await readLiveAuthSession(request(savedWinner), env)).parsed,
	).toBeNull()
	// A previous Worker only knows the restored account's family ID.
	expect(
		sqlite
			.prepare(
				'SELECT 1 AS revoked FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ? LIMIT 1',
			)
			.get(savedVisit!.session.stableUserId, savedVisit!.sessionId),
	).toMatchObject({ revoked: 1 })
	expect(
		(await readLiveAuthSession(request([...savedWinner, ...recovered!]), env))
			.parsed?.session.stableUserId,
	).toBe(first.stableUserId)
	const results = await Promise.allSettled(
		others.map((target, index) =>
			switchBrowserAccount(
				request(initial),
				env,
				first.stableUserId,
				index,
				target.stableUserId,
			),
		),
	)
	const winners = results.filter((result) => result.status === 'fulfilled')
	expect(winners).toHaveLength(1)
	const winner = request(winners[0]!.value)
	const active = (await readParsedAuthSession(winner))!
	const second = active.session.stableUserId
	const visit = {
		personId: second,
		sessionId: active.sessionId!,
		activationId: active.activationId!,
	}
	// No tab notification is needed. A late request cannot set a third cookie.
	const third = others.find((account) => account.stableUserId !== second)!
	await expect(
		switchBrowserAccount(
			request(initial),
			env,
			first.stableUserId,
			others.indexOf(third),
			third.stableUserId,
		),
	).rejects.toThrow('account changed')
	expect(await isAuthSessionRevoked(db, visit)).toBe(false)
	const picker = await loadBrowserAccountPicker(winner, env)
	const target = picker.rows.find((row) => row.targetId === third.stableUserId)!
	const switched = await switchBrowserAccount(
		winner,
		env,
		second,
		target.index,
		target.targetId,
	)
	expect(await isAuthSessionRevoked(db, visit)).toBe(true)
	const next = await loadBrowserAccountPicker(request(switched), env)
	expect(
		next.rows
			.filter((row) => row.status === 'ready')
			.map((row) => row.targetId)
			.sort(),
	).toEqual([first.stableUserId, second].sort())

	// Signing out also switches accounts when a saved account can take over.
	const saved = next.rows.find((row) => row.targetId === first.stableUserId)!
	const [logout, change] = await Promise.allSettled([
		signOutBrowserAccount(request(switched), env, third.stableUserId, false),
		switchBrowserAccount(
			request(switched),
			env,
			third.stableUserId,
			saved.index,
			saved.targetId,
		),
	])
	if (logout.status === 'rejected') throw logout.reason
	if (change.status === 'fulfilled') {
		expect(logout.value.cookies).toEqual([])
	} else {
		expect(change.reason).toMatchObject({
			message: expect.stringContaining('account changed'),
		})
	}
	const replacement =
		change.status === 'fulfilled' ? change.value : logout.value.cookies
	expect(
		(await readLiveAuthSession(request(replacement), env)).parsed,
	).not.toBeNull()
	expect(
		await isAuthSessionRevoked(db, {
			personId: third.stableUserId,
			sessionId: getAuthSessionId(third.issuedAt),
		}),
	).toBe(true)
})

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
	// A family write failure must roll back the visit claim as well. The
	// original sign-out can then be retried with the same browser cookies.
	sqlite.exec(`CREATE TRIGGER reject_family BEFORE INSERT ON revoked_auth_sessions
		WHEN NEW.session_id NOT LIKE 'activation:%'
		BEGIN SELECT RAISE(ABORT, 'family write failed'); END`)
	await expect(
		signOutBrowserAccount(
			new Request(signedIn),
			env,
			current!.stableUserId,
			true,
		),
	).rejects.toThrow('family write failed')
	expect(
		sqlite.prepare('SELECT COUNT(*) AS count FROM revoked_auth_sessions').get(),
	).toMatchObject({ count: 0 })
	expect(
		(await readLiveAuthSession(new Request(signedIn), env)).parsed,
	).not.toBeNull()
	sqlite.exec('DROP TRIGGER reject_family')
	const promoted = await signOutBrowserAccount(
		signedIn,
		env,
		current!.stableUserId,
		false,
	)
	expect(promoted.location).toBe('/account')
	expect(await readParsedAuthSession(request(promoted.cookies))).toMatchObject({
		session: valid,
		issuedAt: now - 500,
	})
	expect(
		(await readLiveAuthSession(new Request(signedIn), env)).parsed,
	).toBeNull()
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
	expect(all.cookies.filter((cookie) => !cookie.includes('Max-Age=0'))).toEqual(
		[
			expect.stringMatching(
				/^kody_account_device_signed_out=.+;.*Max-Age=601;/,
			),
		],
	)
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
