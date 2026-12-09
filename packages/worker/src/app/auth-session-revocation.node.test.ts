import { DatabaseSync } from 'node:sqlite'
import { createCookie } from 'remix/cookie'
import { beforeEach, expect, test } from 'vitest'
import {
	createAuthCookie,
	readParsedAuthSession,
	setAuthSessionSecret,
	type AuthSession,
} from '#app/auth-session.ts'
import { revokeRequestAuthSession } from '#app/auth-session-revocation.ts'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'

const testCookieSecret = 'test-cookie-secret-0123456789abcdef0123456789'
const email = 'revoke@example.com'
const stableUserId = testStableUserIdFromEmail(email)
const session: AuthSession = { stableUserId, email, rememberMe: false }
const dayMs = 24 * 60 * 60 * 1000

let env: Env

beforeEach(() => {
	setAuthSessionSecret(testCookieSecret)
	const db = new DatabaseSync(':memory:')
	applyAllMigrations(db, new URL('../../migrations/', import.meta.url))
	db.prepare(
		'INSERT INTO users (id, email, username, password_hash, stable_user_id, personal_org_id) VALUES (?, ?, ?, ?, ?, ?)',
	).run(1, email, 'revoke-user', 'x', stableUserId, stableUserId)
	env = {
		APP_DB: createD1FromSqlite(db),
		COOKIE_SECRET: testCookieSecret,
	} as Env
})

function requestWith(setCookie: string) {
	return new Request('https://example.com/account', {
		headers: { Cookie: setCookie.split(';')[0]! },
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

test('remember-me renewal keeps the session id, so sign-out revokes renewed copies', async () => {
	const now = Date.now()
	const original = await createAuthCookie(
		{ ...session, rememberMe: true },
		true,
		now - 15 * dayMs,
	)
	const parsed = await readParsedAuthSession(requestWith(original), now)
	expect(parsed?.setCookie).toBeTruthy()
	const renewed = parsed!.setCookie!
	const renewedParsed = await readParsedAuthSession(requestWith(renewed), now)
	expect(renewedParsed?.sessionId).toBe(parsed?.sessionId)
	expect(renewedParsed?.issuedAt).toBe(now)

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
