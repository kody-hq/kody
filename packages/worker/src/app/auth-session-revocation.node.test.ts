import { DatabaseSync } from 'node:sqlite'
import { createCookie } from 'remix/cookie'
import { beforeEach, expect, test } from 'vitest'
import {
	clearPreviousAuthCookies,
	createAuthCookie,
	destroyAuthCookie,
	readParsedAuthSession,
	restoreAuthCookie,
	setAuthSessionSecret,
	updateAuthCookieEmail,
	type AuthSession,
} from '#app/auth-session.ts'
import {
	endBrowserAccountActivation,
	replaceBrowserSession,
	retryInterruptedAccountChange,
	revokeRequestAuthSession,
} from '#app/auth-session-revocation.ts'
import { createSessionHandler } from '#app/handlers/session.ts'
import { signOutBrowserAccount } from '#app/browser-account-switch.ts'
import {
	writeBackgroundAccounts,
	readBackgroundAccounts,
} from '#app/account-switch-cookies.ts'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import {
	allowReplicaReads,
	beginD1ReplicaReads,
	d1ReplicaReadsFlagKey,
	installD1ReplicaReads,
	refreshD1ReplicaReadRollout,
} from '#worker/d1-replica-reads.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

const testCookieSecret = 'test-cookie-secret-0123456789abcdef0123456789'
const email = 'revoke@example.com'
const stableUserId = testStableUserIdFromEmail(email)
const session: AuthSession = { stableUserId, email, rememberMe: false }
const dayMs = 24 * 60 * 60 * 1000

let env: Env

function createDatabase() {
	const db = new DatabaseSync(':memory:')
	applyAllMigrations(db, new URL('../../migrations/', import.meta.url))
	db.prepare(
		'INSERT INTO users (id, email, username, password_hash, stable_user_id, personal_org_id) VALUES (?, ?, ?, ?, ?, ?)',
	).run(1, email, 'revoke-user', 'x', stableUserId, stableUserId)
	db.prepare(
		'INSERT INTO feature_flags (key, enabled, rollout_percent) VALUES (?, 1, NULL)',
	).run(d1ReplicaReadsFlagKey)
	return db
}

beforeEach(() => {
	setAuthSessionSecret(testCookieSecret)
	env = {
		APP_DB: createD1FromSqlite(createDatabase()),
		COOKIE_SECRET: testCookieSecret,
	} as Env
})

function requestWith(...cookies: Array<string>) {
	return new Request('https://example.com/account', {
		headers: {
			Cookie: cookies.map((cookie) => cookie.split(';')[0]).join('; '),
		},
	})
}

async function isSignedIn(setCookie: string) {
	const resolved = await loadResolvedRequestAuth(requestWith(setCookie), env)
	if (!resolved.user) {
		expect(resolved.setCookie ?? '').toContain('Max-Age=0')
	}
	return resolved.user !== null
}

test('sign-out revokes copies of the cookie but not other sessions', async () => {
	const copied = await createAuthCookie(session, true)
	const otherDevice = await createAuthCookie(session, true)
	expect(await isSignedIn(copied)).toBe(true)

	await revokeRequestAuthSession(requestWith(copied), env)

	expect(await isSignedIn(copied)).toBe(false)
	expect(await isSignedIn(otherDevice)).toBe(true)
	expect(await isSignedIn(await createAuthCookie(session, true))).toBe(true)
})

test('a rollback still rejects ended visits, including a replacement lost before a retry', async () => {
	const original = await createAuthCookie(session, true)
	const otherDevice = await createAuthCookie(session, true)
	// This is the exact lookup used by Workers that predate account visits.
	const blockedBeforeUpgrade = async (cookie: string) => {
		const parsed = (await readParsedAuthSession(requestWith(cookie)))!
		return Boolean(
			await env.APP_DB.prepare(
				'SELECT 1 AS revoked FROM revoked_auth_sessions WHERE person_id = ? AND session_id = ? LIMIT 1',
			)
				.bind(parsed.session.stableUserId, parsed.sessionId)
				.first(),
		)
	}
	const lost = (await replaceBrowserSession(
		requestWith(original),
		env,
		session,
	))![0]!
	expect(await blockedBeforeUpgrade(original)).toBe(true)
	expect(await blockedBeforeUpgrade(lost)).toBe(false)
	const retry = (await retryInterruptedAccountChange(
		requestWith(original),
		env,
	))!
	const recovered = (await replaceBrowserSession(
		requestWith(original, retry),
		env,
		session,
	))![0]!
	expect(await blockedBeforeUpgrade(lost)).toBe(true)
	expect(await blockedBeforeUpgrade(otherDevice)).toBe(false)
	expect(await isSignedIn(recovered)).toBe(true)
	// A current Worker can still restore the saved account as a new visit.
	// Ending that visit must never undo a prior sign-out of its whole family.
	const parsed = (await readParsedAuthSession(requestWith(original)))!
	const saved = {
		...session,
		issuedAt: parsed.issuedAt!,
		sid: parsed.sessionId!,
	}
	const restored = await restoreAuthCookie(saved, true)
	expect(await isSignedIn(restored)).toBe(true)
	await revokeRequestAuthSession(requestWith(restored), env)
	await endBrowserAccountActivation(requestWith(restored), env)
	expect(await isSignedIn(await restoreAuthCookie(saved, true))).toBe(false)
	expect(await isSignedIn(otherDevice)).toBe(true)
})

test('a lost switch response cannot leave an inactive cookie signed in or renew it', async () => {
	const issuedAt = Date.now() - 15 * dayMs
	const sid = 'a'.repeat(32)
	const account = { ...session, rememberMe: true, issuedAt, sid }
	const original = await restoreAuthCookie(account, true)
	const renewed = (await readParsedAuthSession(requestWith(original)))!
		.setCookie!
	expect(await isSignedIn(original)).toBe(true)
	await endBrowserAccountActivation(requestWith(original), env)

	// The switch response and the message to other tabs never arrive.
	for (const cookie of [original, renewed]) {
		const late = await loadResolvedRequestAuth(requestWith(cookie), env)
		expect(late.user).toBeNull()
		expect(late.setCookie).toBeUndefined()
		const response = await createSessionHandler(env)({
			request: requestWith(cookie),
		})
		expect(await response.json()).toEqual({ ok: false })
		expect(response.headers.has('Set-Cookie')).toBe(false)
	}
	// Only a sign-in page opened after the interruption offers a fresh attempt.
	expect(
		(await endBrowserAccountActivation(requestWith(original), env)).status,
	).toBe('stale')
	const retry = await retryInterruptedAccountChange(requestWith(original), env)
	expect(retry).toBeTruthy()
	const retryRequest = () =>
		new Request('https://example.com/login', {
			headers: { Cookie: original.split(';')[0] + '; ' + retry!.split(';')[0] },
		})
	expect((await loadResolvedRequestAuth(retryRequest(), env)).user).toBeNull()
	expect((await endBrowserAccountActivation(retryRequest(), env)).status).toBe(
		'ended',
	)
	expect((await endBrowserAccountActivation(retryRequest(), env)).status).toBe(
		'stale',
	)
	// An explicit selection from the saved accounts still starts a new visit.
	expect(await isSignedIn(await restoreAuthCookie(account, true))).toBe(true)
})

test('a session read that finishes after account replacement cannot rewrite the active visit', async () => {
	const original = await createAuthCookie(
		{ ...session, rememberMe: true },
		true,
		Date.now() - 15 * dayMs,
	)
	const response = await createSessionHandler(env)({
		request: requestWith(original),
	})
	expect(await response.json()).toMatchObject({ ok: true })
	const late = response.headers.get('Set-Cookie')!
	expect(late).toMatch(/^__Host-kody_session_renewal=/)
	const replacement = (await replaceBrowserSession(
		requestWith(original),
		env,
		session,
	))![0]!
	const next = await readParsedAuthSession(requestWith(replacement))
	for (const cookies of [
		[replacement, late],
		[late, replacement],
	]) {
		const request = requestWith(...cookies)
		expect((await readParsedAuthSession(request))?.sessionId).toBe(
			next?.sessionId,
		)
		expect((await loadResolvedRequestAuth(request, env)).user?.email).toBe(
			email,
		)
	}
	expect(
		(await loadResolvedRequestAuth(requestWith(late), env)).user,
	).toBeNull()
})

test('sign out of all accounts ends every visit sent by this browser and leaves other devices alone', async () => {
	const now = Date.now()
	const current = await createAuthCookie(session, true, now)
	const otherDevice = await createAuthCookie(session, true, now)
	const recovery = await createAuthCookie(
		session,
		true,
		now - dayMs,
		undefined,
		undefined,
		{ generation: 1 },
	)
	const remembered = await createAuthCookie(
		{ ...session, rememberMe: true },
		true,
		now - 15 * dayMs,
		undefined,
		undefined,
		{ generation: 2 },
	)
	const renewal = (await readParsedAuthSession(
		requestWith(remembered),
		now - 1000,
	))!.setCookie!
	// An email update can finish preparing its response while the older
	// visit is still active. That update keeps the sign-in family.
	const earlier = (await readParsedAuthSession(requestWith(recovery)))!
	const emailUpdate = (await updateAuthCookieEmail(
		requestWith(recovery),
		earlier,
		'changed@example.com',
	))!
	expect(
		(await readParsedAuthSession(requestWith(emailUpdate)))?.issuedAt,
	).toBe(earlier.issuedAt)
	expect(Number(emailUpdate.match(/Max-Age=(\d+)/)?.[1])).toBeLessThanOrEqual(
		6 * 86400,
	)
	expect(await isSignedIn(recovery)).toBe(true)
	const result = await signOutBrowserAccount(
		requestWith(recovery, current, renewal),
		env,
		stableUserId,
		true,
	)
	expect(result.location).toBe('/login')
	for (const cookie of [current, recovery, remembered, renewal, emailUpdate]) {
		expect(
			(await loadResolvedRequestAuth(requestWith(cookie), env)).user,
		).toBeNull()
	}
	expect(await isSignedIn(otherDevice)).toBe(true)
})

test.each([0, 190])(
	'a fresh sign-in after expiry wins over a delayed recovery in either header order (%i ms apart)',
	async (delay) => {
		const now = Date.now()
		const original = await createAuthCookie(
			session,
			true,
			now - 7 * dayMs + 100,
		)
		await replaceBrowserSession(requestWith(original), env, session, {
			issuedAt: now,
		})
		const retry = (await retryInterruptedAccountChange(
			requestWith(original),
			env,
		))!
		const recovery = (await replaceBrowserSession(
			requestWith(original, retry),
			env,
			session,
			{ issuedAt: now + 10 },
		))!
		const fresh = (await replaceBrowserSession(requestWith(), env, session, {
			issuedAt: now + 10 + delay,
		}))![0]!
		const newest = await readParsedAuthSession(requestWith(fresh))
		for (const cookies of [
			[fresh, recovery[0]!],
			[recovery[0]!, fresh],
		]) {
			const selected = await readParsedAuthSession(requestWith(...cookies))
			expect(selected?.sessionId).toBe(newest?.sessionId)
		}
		expect(recovery).not.toContainEqual(
			expect.stringMatching(/^__Host-kody_session=/),
		)
		const next = (await replaceBrowserSession(
			requestWith(recovery[0]!, fresh),
			env,
			session,
		))!
		expect(next[0]).toMatch(/^__Host-kody_session=/)
		expect(next[1]).toMatch(/^__Host-kody_session_retry_1=.*Max-Age=0/)
	},
)

test('an ordinary sign-in using a recovery slot wins a tie with an unrelated retry', async () => {
	const issuedAt = Date.now()
	const original = await createAuthCookie(session, true, issuedAt - 1000)
	await replaceBrowserSession(requestWith(original), env, session)
	const attempt = (await retryInterruptedAccountChange(
		requestWith(original),
		env,
	))!
	const delayed = (await replaceBrowserSession(
		requestWith(original, attempt),
		env,
		session,
		{ issuedAt },
	))![0]!
	expect(delayed).toMatch(/^__Host-kody_session_retry_1=/)
	// An ordinary sign-in after recovery reuses the current cookie name.
	const previous = await createAuthCookie(
		session,
		true,
		issuedAt - 500,
		undefined,
		undefined,
		{ generation: 2 },
	)
	const fresh = (await replaceBrowserSession(
		requestWith(previous),
		env,
		session,
		{ issuedAt },
	))![0]!
	expect(fresh).toMatch(/^__Host-kody_session_retry_2=/)
	const current = await readParsedAuthSession(requestWith(fresh))
	for (const pair of [
		[delayed, fresh],
		[fresh, delayed],
	]) {
		const selected = await readParsedAuthSession(requestWith(...pair))
		expect(selected?.sessionId).toBe(current?.sessionId)
	}
})

test('a late renewal keeps its visit start and restoring a saved account starts a new visit', async () => {
	const now = Date.now()
	const remembered = { ...session, rememberMe: true }
	const old = await createAuthCookie(
		remembered,
		true,
		now - 15 * dayMs,
		undefined,
		undefined,
		{ generation: 1 },
	)
	const renewal = (await readParsedAuthSession(requestWith(old), now))!
		.setCookie!
	const fresh = await createAuthCookie(session, true, now - dayMs)
	const active = await readParsedAuthSession(requestWith(fresh))
	for (const cookies of [
		[old, renewal, fresh],
		[fresh, renewal],
	]) {
		expect(
			(await readParsedAuthSession(requestWith(...cookies)))?.sessionId,
		).toBe(active?.sessionId)
	}
	const restored = await restoreAuthCookie(
		{ ...remembered, issuedAt: now - 20 * dayMs },
		true,
		now,
	)
	const selected = await readParsedAuthSession(requestWith(renewal, restored))
	expect(selected?.issuedAt).toBe(now - 20 * dayMs)
	expect(selected?.activatedAt).toBe(now)
})

test('ordinary sign-in leaves a reusable saved-account list after the active account expires', async () => {
	const now = Date.now()
	const savedEmail = 'saved@example.com'
	const rows = [
		{
			email: savedEmail,
			stableUserId: testStableUserIdFromEmail(savedEmail),
			rememberMe: true,
			issuedAt: now,
			lastActiveAt: now,
		},
	]
	const saved = await writeBackgroundAccounts(
		requestWith(),
		testCookieSecret,
		rows,
	)
	const first = (await replaceBrowserSession(requestWith(saved), env, session))!
	const revision = first.find((cookie) =>
		cookie.startsWith('__Host-kody_picker_revision='),
	)!
	expect(revision).toBeDefined()
	expect(first).not.toContainEqual(
		expect.stringMatching(/^__Host-kody_accounts=/),
	)
	expect(
		await replaceBrowserSession(requestWith(saved), env, session),
	).toBeNull()
	expect(
		await readBackgroundAccounts(
			requestWith(saved, revision),
			testCookieSecret,
		),
	).toEqual(rows)
	const second = await replaceBrowserSession(
		requestWith(first[0]!, saved, revision),
		env,
		session,
	)
	expect(second).not.toBeNull()
	// Only the saved accounts remain after the active cookie expires.
	const retry = await retryInterruptedAccountChange(
		requestWith(saved, revision),
		env,
	)
	expect(retry).toBeUndefined()
	const signedIn = await replaceBrowserSession(
		requestWith(saved, revision),
		env,
		session,
	)
	expect(signedIn).not.toBeNull()
	expect(await isSignedIn(signedIn![0]!)).toBe(true)
})

test('delivering the original sign-in after a retry cannot remove a newly saved account', async () => {
	const now = Date.now()
	const account = (email: string) => ({
		email,
		stableUserId: testStableUserIdFromEmail(email),
		rememberMe: true,
		issuedAt: now,
		lastActiveAt: now,
	})
	const rows = [account('saved@example.com')]
	const saved = await writeBackgroundAccounts(
		requestWith(),
		testCookieSecret,
		rows,
	)
	const late = (await replaceBrowserSession(requestWith(saved), env, session))!
	const attempt = (await retryInterruptedAccountChange(
		requestWith(saved),
		env,
	))!
	const recovered = (await replaceBrowserSession(
		requestWith(saved, attempt),
		env,
		session,
	))!
	const updated = [account('new@example.com'), ...rows]
	const added = await writeBackgroundAccounts(
		requestWith(...recovered),
		testCookieSecret,
		updated,
	)
	const jar = new Map<string, string>()
	for (const cookie of [saved, ...recovered, added, ...late])
		jar.set(cookie.split('=')[0]!, cookie)
	const browser = requestWith(...jar.values())
	expect(await readBackgroundAccounts(browser, testCookieSecret)).toEqual(
		updated,
	)
	// A late revision for the old list must not split claims on the new list.
	const revision = jar.get('__Host-kody_picker_revision')!
	expect(
		await replaceBrowserSession(requestWith(added), env, session),
	).not.toBeNull()
	expect(
		await replaceBrowserSession(requestWith(added, revision), env, session),
	).toBeNull()
})

test('a rejected sign-in expires the main cookie and its renewal on the first response', async () => {
	const primary = await createAuthCookie(
		{ ...session, rememberMe: true },
		true,
		Date.now() - 15 * dayMs,
	)
	const renewal = (await readParsedAuthSession(requestWith(primary)))!
		.setCookie!
	await revokeRequestAuthSession(requestWith(primary), env)
	const response = await createSessionHandler(env)({
		request: requestWith(primary, renewal),
	})
	expect(await response.json()).toMatchObject({ ok: false })
	const expired = response.headers.getSetCookie()
	expect(expired.map((value) => value.split('=')[0]).sort()).toEqual([
		'__Host-kody_session',
		'__Host-kody_session_renewal',
	])
	expect(expired.every((cookie) => cookie.includes('Max-Age=0'))).toBe(true)
})

test('retries in the same millisecond supersede the original visit and all earlier responses', async () => {
	const issuedAt = Date.now()
	const original = await createAuthCookie(session, true, issuedAt)
	const lost = (await replaceBrowserSession(
		requestWith(original),
		env,
		session,
		{ issuedAt },
	))![0]!
	const firstRetry = (await retryInterruptedAccountChange(
		requestWith(original),
		env,
	))!
	const firstRequest = () => requestWith(original, firstRetry)
	const retry = (await replaceBrowserSession(firstRequest(), env, session, {
		issuedAt,
	}))![0]!
	expect(await replaceBrowserSession(firstRequest(), env, session)).toBeNull()
	const nextRetry = (await retryInterruptedAccountChange(
		requestWith(original),
		env,
	))!
	const recovered = (await replaceBrowserSession(
		requestWith(original, nextRetry),
		env,
		session,
		{ issuedAt },
	))![0]!
	for (const stale of [original, lost, retry]) {
		const resolved = await loadResolvedRequestAuth(requestWith(stale), env)
		expect(resolved.user).toBeNull()
		expect(resolved.setCookie).toBeUndefined()
	}
	const delivered = requestWith(lost, recovered, retry)
	expect((await loadResolvedRequestAuth(delivered, env)).user?.email).toBe(
		email,
	)
	const current = await readParsedAuthSession(requestWith(recovered))
	for (const earlier of [original, lost]) {
		for (const order of [
			[earlier, recovered, retry],
			[retry, recovered, earlier],
		]) {
			expect(
				(await readParsedAuthSession(requestWith(...order)))?.sessionId,
			).toBe(current?.sessionId)
		}
	}
	const cleared = await clearPreviousAuthCookies(delivered)
	expect(cleared.map((cookie) => cookie.split('=')[0]).sort()).toEqual([
		'__Host-kody_session',
		'__Host-kody_session_retry_1',
		'__Host-kody_session_retry_2',
	])
	expect(cleared.every((cookie) => cookie.includes('Max-Age=0'))).toBe(true)
	const next = (await replaceBrowserSession(delivered, env, session))![0]!
	expect(next).toMatch(/^__Host-kody_session_retry_2=/)
	const staleRetry = (await retryInterruptedAccountChange(
		requestWith(original),
		env,
	))!
	expect(
		await replaceBrowserSession(
			requestWith(original, staleRetry),
			env,
			session,
		),
	).toBeNull()
	expect(await isSignedIn(next)).toBe(true)
})

test('a rolling renewal can outlive its original cookie, including after recovery', async () => {
	const now = Date.now()
	const remembered = { ...session, rememberMe: true }
	const original = await createAuthCookie(
		remembered,
		true,
		now - 15 * dayMs,
		undefined,
		undefined,
		{ generation: 2 },
	)
	const renewed = (await readParsedAuthSession(requestWith(original), now))!
		.setCookie!
	expect(renewed).toMatch(/^__Host-kody_session_retry_2_renewal=/)
	const remaining = requestWith(renewed)
	expect(await isSignedIn(renewed)).toBe(true)
	expect(await destroyAuthCookie(remaining)).toMatch(
		/^__Host-kody_session_retry_2_renewal=.*Max-Age=0/,
	)
	expect(
		await readParsedAuthSession(
			requestWith(renewed.replace('_retry_2', '_retry_3')),
		),
	).toBeNull()
	const replacement = await replaceBrowserSession(remaining, env, session)
	expect(replacement![0]).toMatch(/^__Host-kody_session_retry_2=/)
	expect(replacement![1]).toMatch(
		/^__Host-kody_session_retry_2_renewal=.*Max-Age=0/,
	)
	const retired = await loadResolvedRequestAuth(requestWith(renewed), env)
	expect(retired.user).toBeNull()
	expect(retired.setCookie).toBeUndefined()
	expect(await isSignedIn(replacement![0]!)).toBe(true)
})

test('remember-me renewal keeps the restored activation and sign-out revokes renewed copies', async () => {
	const now = Date.now()
	const retryRoot = 'c'.repeat(32)
	const original = await restoreAuthCookie(
		{
			...session,
			rememberMe: true,
			issuedAt: now - 15 * dayMs,
			sid: 'a'.repeat(32),
		},
		true,
		now,
		undefined,
		{ generation: 1, retryRoot },
	)
	const parsed = await readParsedAuthSession(requestWith(original), now)
	expect(parsed?.setCookie).toBeTruthy()
	const renewed = parsed!.setCookie!
	const renewedParsed = await readParsedAuthSession(requestWith(renewed), now)
	expect(renewedParsed?.sessionId).toBe(parsed?.sessionId)
	expect(parsed?.activationId).toBeTruthy()
	expect(renewedParsed?.activationId).toBe(parsed?.activationId)
	expect(renewedParsed?.retryRoot).toBe(retryRoot)
	expect(renewedParsed?.generation).toBe(1)
	expect(renewedParsed?.issuedAt).toBe(now)
	expect(
		await readParsedAuthSession(requestWith(original, renewed), now),
	).toEqual(renewedParsed)

	await revokeRequestAuthSession(requestWith(original), env)

	expect(await isSignedIn(original)).toBe(false)
	expect(await isSignedIn(renewed)).toBe(false)
})

test('cookies minted before session ids are revoked by their signed issuedAt', async () => {
	const legacyCookie = createCookie('__Host-kody_session', {
		httpOnly: true,
		secure: true,
		sameSite: 'Lax',
		path: '/',
		secrets: [testCookieSecret],
	})
	const now = Date.now()
	const legacy = await legacyCookie.serialize(
		JSON.stringify({
			v: 2,
			stableUserId,
			email,
			rememberMe: true,
			issuedAt: now - 15 * dayMs,
		}),
	)
	const renewed = (await readParsedAuthSession(requestWith(legacy), now))
		?.setCookie
	expect(renewed).toBeTruthy()
	expect(await isSignedIn(legacy)).toBe(true)

	await revokeRequestAuthSession(requestWith(legacy), env)

	expect(await isSignedIn(legacy)).toBe(false)
	expect(await isSignedIn(renewed!)).toBe(false)
})

test('a replica that has not seen the sign-out does not accept a copied cookie', async () => {
	const copied = await createAuthCookie(session, true)
	await revokeRequestAuthSession(requestWith(copied), env)
	// The replica is a copy taken before the sign-out reached it.
	const replica = createD1FromSqlite(createDatabase())
	const sessions = new Array<string>()
	Object.assign(env.APP_DB, {
		withSession(start: string) {
			sessions.push(start)
			return replica
		},
	})
	installD1ReplicaReads(env)
	await refreshD1ReplicaReadRollout(env)
	const request = requestWith(copied)

	const resolved = await runWithRequestContext(request, () => {
		beginD1ReplicaReads(request, env)
		allowReplicaReads(request)
		return loadResolvedRequestAuth(request, env)
	})

	expect(sessions).toEqual(['first-unconstrained'])
	expect(resolved.user).toBeNull()
	expect(resolved.setCookie ?? '').toContain('Max-Age=0')
})

test('a failed primary revocation read fails the request closed', async () => {
	const cookie = await createAuthCookie(session, true)
	const replica = createD1FromSqlite(createDatabase())
	const prepare = env.APP_DB.prepare.bind(env.APP_DB)
	let failures = 1
	Object.assign(env.APP_DB, {
		withSession: () => replica,
		prepare(sql: string) {
			const statement = prepare(sql)
			if (!sql.includes('revoked_auth_sessions')) return statement
			return {
				...statement,
				bind: (...params: Array<unknown>) => ({
					...statement.bind(...params),
					async first() {
						if (failures-- > 0) throw new Error('primary unavailable')
						return statement.bind(...params).first()
					},
				}),
			}
		},
	})
	installD1ReplicaReads(env)
	await refreshD1ReplicaReadRollout(env)
	const request = requestWith(cookie)

	await expect(
		runWithRequestContext(request, () => {
			beginD1ReplicaReads(request, env)
			allowReplicaReads(request)
			return loadResolvedRequestAuth(request, env)
		}),
	).rejects.toThrow('primary unavailable')
})
