import { createAuthCookie, setAuthSessionSecret } from '#app/auth-session.ts'
import { endBrowserAccountActivation } from '#app/auth-session-revocation.ts'
import { writeAddAccountIntent } from '#app/account-switch-cookies.ts'
import { setOauthPendingSignupSecret } from '#app/oauth-pending-signup.ts'
import * as JobManager from '#worker/jobs/manager-client.ts'
import { softDeleteUserAccount } from '#worker/orgs/soft-delete.ts'
import { softDeleteRestoreDeadlineIso } from '#worker/soft-delete/window.ts'
import {
	createAppEnv,
	createMigratedDb,
	getCookiePair,
	runHandler,
	seedUser,
	startProviderFlow,
	testCookieSecret,
} from '#worker/test-support/auth-provider-harness.ts'
import { createAuditTestDb } from '#worker/test-support/create-audit-db.ts'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { HttpResponse, http } from 'msw'
import type { DatabaseSync } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'

vi.mock('#worker/identity/schedule-user-lifecycle-event.ts', () => ({
	scheduleUserCreatedEvent: vi.fn(),
	scheduleUserDeletedEvent: vi.fn(),
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({
		softDeleteJobsForUser: vi.fn(async () => 0),
		restoreJobsForUser: vi.fn(async () => 0),
	}),
	jobsService: () => null,
}))

const startRequest = vi.hoisted(() => ({ env: null as Env | null }))
vi.mock('../../start/server/request-env.ts', () => ({
	getStartRequestEnv() {
		if (!startRequest.env) throw new Error('no Start request env in this test')
		return startRequest.env
	},
}))

vi.spyOn(JobManager, 'syncJobManagerAlarm').mockResolvedValue({
	ok: true,
	userId: ownerIdFromStored('mock'),
	nextRunAt: null,
})

const { createAuthHandler } = await import('#app/handlers/auth.ts')
const { createAuthProviderCallbackHandler } =
	await import('#app/handlers/auth-provider.ts')
const { readLiveAuthSession } = await import('#app/request-auth-cache.ts')
const { leaveAccountRecovery, loadAccountRecoveryPage, restoreDeletedAccount } =
	await import('./account-recovery-operations.ts')

const { restoreAccountDocumentPost } =
	await import('../../start/server/auth-document-protocol.ts')

const msw = createMswNodeServer()
const email = 'returning@example.com'
const handle = 'returning-person'
const googleSub = 'google-sub-returning'
const dayMs = 24 * 60 * 60 * 1000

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

/** A Google and password account its owner deleted `daysAgo` days ago. */
async function seedDeletedAccount(daysAgo = 2) {
	const { sqlite, db } = createMigratedDb()
	const env = createAppEnv(db, {
		AUDIT_DB: createAuditTestDb(),
		USER_METER: createInMemoryUserMeterEnv().env.USER_METER,
	})
	const stableUserId = testStableUserIdFromEmail(email)
	await seedUser(sqlite, {
		id: 7,
		email,
		username: handle,
		stableUserId,
		emailVerified: true,
	})
	sqlite.exec(`
		INSERT INTO user_email_claims (user_id, email, status)
		VALUES (7, '${email}', 'claimed');
		INSERT INTO oauth_connections (provider_name, provider_id, user_id)
		VALUES ('google', '${googleSub}', 7);
	`)
	const deletedAt = new Date(Date.now() - daysAgo * dayMs)
	await softDeleteUserAccount({
		env,
		userId: ownerIdFromStored(stableUserId),
		now: deletedAt,
	})
	return { sqlite, db, env, stableUserId, deletedAt }
}

function deletedAtOf(sqlite: DatabaseSync) {
	return (
		sqlite.prepare(`SELECT deleted_at FROM users WHERE id = 7`).get() as {
			deleted_at: string | null
		}
	).deleted_at
}

function cookiePairs(headers: Headers) {
	return headers.getSetCookie().map(getCookiePair)
}

function recoveryCookieFrom(headers: Headers) {
	return (
		cookiePairs(headers).find(
			(cookie) =>
				cookie.startsWith('kody_account_recovery=') &&
				cookie !== 'kody_account_recovery=',
		) ?? ''
	)
}

async function passwordLogin(env: Env, password = 'test-password') {
	return createAuthHandler(env)({
		request: new Request('http://example.com/auth', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ email, password, mode: 'login' }),
		}),
	})
}

function recoveryRequest(cookie: string) {
	return new Request('http://example.com/restore-account', {
		method: 'POST',
		headers: { Cookie: cookie },
	})
}

async function startPasswordRecovery(env: Env) {
	const login = await passwordLogin(env)
	const cookie = recoveryCookieFrom(login.headers)
	const page = await loadAccountRecoveryPage({
		env,
		request: recoveryRequest(cookie),
	})
	if (!page.ok) throw new Error('expected the restore page')
	return { login, cookie, page }
}

function mockGoogleUserinfo() {
	msw.use(
		http.post('https://oauth2.googleapis.com/token', () =>
			HttpResponse.json({ access_token: 'google-access-token' }),
		),
		http.get('https://openidconnect.googleapis.com/v1/userinfo', () =>
			HttpResponse.json({
				sub: googleSub,
				email,
				email_verified: true,
				name: 'Returning Person',
			}),
		),
	)
}

async function googleSignIn(env: Env) {
	mockGoogleUserinfo()
	const start = await startProviderFlow(
		env,
		'google',
		'http://example.com/auth/google',
	)
	return runHandler(
		createAuthProviderCallbackHandler(env),
		new Request(
			`http://example.com/auth/google/callback?code=google-auth-code&state=${start.state}`,
			{ headers: { Cookie: start.stateCookie } },
		),
		{ provider: 'google' },
	)
}

test('password sign-in to a deleted account opens the restore page without a session', async () => {
	const { sqlite, env, deletedAt } = await seedDeletedAccount()

	const { login, cookie, page } = await startPasswordRecovery(env)

	expect(login.status).toBe(200)
	expect(await login.json()).toMatchObject({
		ok: true,
		accountRestoreRequired: true,
	})
	expect(
		cookiePairs(login.headers).some(
			(pair) => pair.startsWith('kody_session=') && pair !== 'kody_session=',
		),
	).toBe(false)
	expect(page).toMatchObject({
		email,
		username: handle,
		canStartNewAccount: false,
		deletionDate: softDeleteRestoreDeadlineIso(deletedAt.toISOString()),
	})
	// The recovery cookie is not a session: the account stays deleted and
	// nothing signed-in resolves from it.
	expect(deletedAtOf(sqlite)).toBe(deletedAt.toISOString())
	const session = await readLiveAuthSession(recoveryRequest(cookie), env)
	expect(session.parsed).toBeNull()
})

test('adding a deleted password account clears only the add intent', async () => {
	const { sqlite, env, deletedAt } = await seedDeletedAccount()
	const activeEmail = 'active@example.com'
	const stableUserId = testStableUserIdFromEmail(activeEmail)
	await seedUser(sqlite, {
		id: 8,
		email: activeEmail,
		username: 'active-person',
		stableUserId,
		emailVerified: true,
	})
	const activeCookie = getCookiePair(
		await createAuthCookie(
			{ stableUserId, email: activeEmail, rememberMe: false },
			false,
		),
	)
	const request = new Request('http://example.com/auth', {
		headers: { Cookie: activeCookie },
	})
	const intent = getCookiePair(
		await writeAddAccountIntent(request, testCookieSecret, stableUserId),
	)
	const response = await createAuthHandler(env)({
		request: new Request(request.url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Cookie: `${activeCookie}; ${intent}`,
			},
			body: JSON.stringify({
				email,
				password: 'test-password',
				mode: 'login',
				addAccount: true,
			}),
		}),
	})
	expect(response.status).toBe(403)
	expect(await response.json()).toMatchObject({
		ok: false,
		error:
			'This account is scheduled for deletion. Sign out, then sign in to restore it.',
	})
	expect(cookiePairs(response.headers)).toEqual(['kody_add_account='])
	expect(deletedAtOf(sqlite)).toBe(deletedAt.toISOString())
})

test('a wrong password for a deleted account reads as any failed sign-in', async () => {
	const { env } = await seedDeletedAccount()

	const login = await passwordLogin(env, 'not-the-password')

	expect(login.status).toBe(401)
	expect(await login.json()).toEqual({ error: 'Invalid email or password.' })
	expect(recoveryCookieFrom(login.headers)).toBe('')
})

test('sign-in after the restore window offers no restore', async () => {
	const { env } = await seedDeletedAccount(31)

	const login = await passwordLogin(env)

	expect(login.status).toBe(401)
	expect(recoveryCookieFrom(login.headers)).toBe('')
})

test('restore brings the account back and signs the person in', async () => {
	const { sqlite, env, stableUserId } = await seedDeletedAccount()
	const { cookie, page } = await startPasswordRecovery(env)

	const restored = await restoreDeletedAccount({
		env,
		request: recoveryRequest(cookie),
		body: { csrf: page.csrf },
	})

	expect(restored.status).toBe(200)
	expect(restored.data).toEqual({ ok: true, redirectTo: '/account' })
	expect(deletedAtOf(sqlite)).toBeNull()
	const pairs = cookiePairs(restored.headers)
	expect(pairs).toContain('kody_account_recovery=')
	const sessionCookie =
		pairs.find(
			(pair) => pair.startsWith('kody_session=') && pair !== 'kody_session=',
		) ?? ''
	const session = await readLiveAuthSession(
		new Request('http://example.com/account', {
			headers: { Cookie: sessionCookie },
		}),
		env,
	)
	expect(session.parsed?.session.stableUserId).toBe(stableUserId)

	// The spent recovery cookie no longer matches a deleted account.
	const again = await loadAccountRecoveryPage({
		env,
		request: recoveryRequest(cookie),
	})
	expect(again).toMatchObject({ ok: false, redirectTo: '/login' })
})

test('a completed restore asks for sign-in when another tab changed accounts', async () => {
	const { sqlite, env, stableUserId } = await seedDeletedAccount()
	const { cookie, page } = await startPasswordRecovery(env)
	const active = getCookiePair(
		await createAuthCookie(
			{
				stableUserId,
				email: 'before@example.test',
				rememberMe: false,
			},
			false,
		),
	)
	await endBrowserAccountActivation(recoveryRequest(active), env)
	const restored = await restoreDeletedAccount({
		env,
		request: recoveryRequest(cookie + '; ' + active),
		body: { csrf: page.csrf },
	})
	expect(restored.status).toBe(200)
	expect(restored.data).toEqual({
		ok: true,
		redirectTo: '/login?intent=add-account&formError=account_restored_sign_in',
	})
	expect(deletedAtOf(sqlite)).toBeNull()
	expect(cookiePairs(restored.headers)).toEqual(['kody_account_recovery='])
})

test('restore needs the page csrf token', async () => {
	const { sqlite, env, deletedAt } = await seedDeletedAccount()
	const { cookie } = await startPasswordRecovery(env)

	const restored = await restoreDeletedAccount({
		env,
		request: recoveryRequest(cookie),
		body: { csrf: 'wrong' },
	})

	expect(restored.status).toBe(401)
	expect(restored.data).toMatchObject({ ok: false, code: 'recovery_expired' })
	expect(deletedAtOf(sqlite)).toBe(deletedAt.toISOString())
})

test('restore without a recovery cookie is refused', async () => {
	const { sqlite, env, deletedAt } = await seedDeletedAccount()

	const restored = await restoreDeletedAccount({
		env,
		request: recoveryRequest(''),
		body: { csrf: '' },
	})

	expect(restored.status).toBe(401)
	expect(deletedAtOf(sqlite)).toBe(deletedAt.toISOString())
})

test('sign out clears the recovery cookie and leaves the account deleted', async () => {
	const { sqlite, env, deletedAt } = await seedDeletedAccount()
	const { cookie, page } = await startPasswordRecovery(env)

	const left = await leaveAccountRecovery({
		env,
		request: recoveryRequest(cookie),
		body: { csrf: page.csrf },
	})

	expect(left.data).toEqual({ ok: true, redirectTo: '/login' })
	expect(cookiePairs(left.headers)).toEqual(['kody_account_recovery='])
	expect(deletedAtOf(sqlite)).toBe(deletedAt.toISOString())
})

test('a password proof cannot release the deleted account for a new one', async () => {
	const { sqlite, env } = await seedDeletedAccount()
	const { cookie, page } = await startPasswordRecovery(env)

	await leaveAccountRecovery({
		env,
		request: recoveryRequest(cookie),
		body: { csrf: page.csrf, startNewAccount: true },
	})

	expect(
		sqlite.prepare(`SELECT email, username FROM users WHERE id = 7`).get(),
	).toEqual({ email, username: handle })
})

test('google sign-in inside the restore window opens the restore page instead of a fresh signup', async () => {
	const { sqlite, env, deletedAt } = await seedDeletedAccount()

	const callback = await googleSignIn(env)

	expect(callback.status).toBe(302)
	expect(callback.headers.get('Location')).toBe('/restore-account')
	const cookie = recoveryCookieFrom(callback.headers)
	const page = await loadAccountRecoveryPage({
		env,
		request: recoveryRequest(cookie),
	})
	expect(page).toMatchObject({ ok: true, email, canStartNewAccount: true })
	expect(deletedAtOf(sqlite)).toBe(deletedAt.toISOString())
	expect(
		sqlite.prepare(`SELECT email, username FROM users WHERE id = 7`).get(),
	).toEqual({ email, username: handle })
})

test('a google proof can give up the deleted account and start a new one', async () => {
	const { sqlite, env } = await seedDeletedAccount()
	const first = await googleSignIn(env)
	const cookie = recoveryCookieFrom(first.headers)
	const page = await loadAccountRecoveryPage({
		env,
		request: recoveryRequest(cookie),
	})
	if (!page.ok) throw new Error('expected the restore page')

	const left = await leaveAccountRecovery({
		env,
		request: recoveryRequest(cookie),
		body: { csrf: page.csrf, startNewAccount: true },
	})

	expect(left.data).toEqual({ ok: true, redirectTo: '/signup' })
	const tombstone = sqlite
		.prepare(`SELECT email, username, deleted_at FROM users WHERE id = 7`)
		.get() as { email: string; username: string; deleted_at: string | null }
	expect(tombstone.deleted_at).not.toBeNull()
	expect(tombstone.email).not.toBe(email)
	expect(tombstone.username).not.toBe(handle)

	// The next Google sign-in is a plain new signup.
	const second = await googleSignIn(env)
	expect(second.headers.get('Location')).toBe('/signup/choose-username')
})

test('the plain form post gives up the deleted account and clears the recovery cookie', async () => {
	const { sqlite, env } = await seedDeletedAccount()
	const first = await googleSignIn(env)
	const cookie = recoveryCookieFrom(first.headers)
	const page = await loadAccountRecoveryPage({
		env,
		request: recoveryRequest(cookie),
	})
	if (!page.ok) throw new Error('expected the restore page')
	startRequest.env = env

	const response = await restoreAccountDocumentPost({
		request: new Request('https://kody.test/restore-account', {
			method: 'POST',
			headers: {
				Cookie: cookie,
				Origin: 'https://kody.test',
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams({ csrf: page.csrf, intent: 'new-account' }),
		}),
	})

	expect(response.status).toBe(303)
	expect(response.headers.get('Location')).toBe('/signup')
	expect(cookiePairs(response.headers)).toContain('kody_account_recovery=')
	const tombstone = sqlite
		.prepare(`SELECT email, deleted_at FROM users WHERE id = 7`)
		.get() as { email: string; deleted_at: string | null }
	expect(tombstone.deleted_at).not.toBeNull()
	expect(tombstone.email).not.toBe(email)
})

test('restore with two-factor on issues the code challenge, not a session', async () => {
	const { sqlite, env } = await seedDeletedAccount()
	sqlite.exec(`
		INSERT INTO verifications (target, type, secret, algorithm, digits, period, char_set)
		VALUES ('7', '2fa', 'sealed', 'SHA-1', 6, 30, '0123456789');
	`)
	const { cookie, page } = await startPasswordRecovery(env)

	const restored = await restoreDeletedAccount({
		env,
		request: recoveryRequest(cookie),
		body: { csrf: page.csrf },
	})

	expect(restored.data).toEqual({ ok: true, redirectTo: '/verify' })
	expect(deletedAtOf(sqlite)).toBeNull()
	const pairs = cookiePairs(restored.headers)
	expect(pairs.some((pair) => pair.startsWith('kody_session='))).toBe(false)
	expect(
		pairs.some(
			(pair) => pair.startsWith('kody_verify=') && pair !== 'kody_verify=',
		),
	).toBe(true)
})

test('restore keeps the "Keep me signed in" choice from the sign-in', async () => {
	const { env } = await seedDeletedAccount()
	const login = await createAuthHandler(env)({
		request: new Request('http://example.com/auth', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				email,
				password: 'test-password',
				mode: 'login',
				rememberMe: true,
			}),
		}),
	})
	const cookie = recoveryCookieFrom(login.headers)
	const page = await loadAccountRecoveryPage({
		env,
		request: recoveryRequest(cookie),
	})
	if (!page.ok) throw new Error('expected the restore page')

	const restored = await restoreDeletedAccount({
		env,
		request: recoveryRequest(cookie),
		body: { csrf: page.csrf },
	})

	const sessionCookie = restored.headers
		.getSetCookie()
		.find((value) => value.startsWith('kody_session='))
	expect(sessionCookie).toContain(`Max-Age=${30 * 24 * 60 * 60}`)
})

test('a google sign-in that only matches a deleted unverified signup by email offers no restore', async () => {
	const { sqlite, env } = await seedDeletedAccount()
	sqlite.exec(`
		DELETE FROM oauth_connections WHERE user_id = 7;
		UPDATE users SET email_verified_at = NULL WHERE id = 7;
	`)

	const callback = await googleSignIn(env)

	expect(callback.headers.get('Location')).not.toBe('/restore-account')
	expect(recoveryCookieFrom(callback.headers)).toBe('')
})

test('a google identity linked to a live account signs in there, not into a deleted account with the same email', async () => {
	const { sqlite, env } = await seedDeletedAccount()
	await seedUser(sqlite, {
		id: 8,
		email: 'live@example.com',
		username: 'live-person',
		stableUserId: testStableUserIdFromEmail('live@example.com'),
		emailVerified: true,
	})
	sqlite.exec(`UPDATE oauth_connections SET user_id = 8 WHERE user_id = 7;`)

	const callback = await googleSignIn(env)

	expect(callback.headers.get('Location')).not.toBe('/restore-account')
	expect(recoveryCookieFrom(callback.headers)).toBe('')
	expect(
		cookiePairs(callback.headers).some(
			(pair) => pair.startsWith('kody_session=') && pair !== 'kody_session=',
		),
	).toBe(true)
})

test('a deleted account with no usable password reads as any failed password sign-in', async () => {
	const { sqlite, env } = await seedDeletedAccount()
	sqlite.exec(
		`UPDATE users SET password_hash = 'oauth_created_no_usable_password' WHERE id = 7;`,
	)

	const deriveBits = vi.spyOn(crypto.subtle, 'deriveBits')

	const login = await passwordLogin(env, 'oauth_created_no_usable_password')

	expect(login.status).toBe(401)
	expect(recoveryCookieFrom(login.headers)).toBe('')
	// One key derivation, the same work an unknown address costs.
	expect(deriveBits).toHaveBeenCalledTimes(1)
	deriveBits.mockRestore()
})
