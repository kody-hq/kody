import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { setAuthSessionSecret } from '#app/auth-session.ts'
import { authenticateWebsite } from '#worker/identity/auth-operations.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createPasswordHash } from '@kody-internal/shared/password-hash.ts'
import { changeAccountPassword } from './account-password.ts'

import {
	initialPasswordLockoutState,
	isPasswordAttemptLockedOut,
	recordPasswordAttemptFailure,
	recordPasswordAttemptSuccess,
} from '#worker/password-change-lockout.ts'

const minute = 60_000
const day = 24 * 60 * minute
const startingTime = Date.parse('2026-01-15T12:00:00Z')
const email = 'lockout-fixture@example.test'
const password = 'acceptance-original-password'
const replacement = 'acceptance-replacement-password'
const incorrect = 'incorrect-fixture-password'
const cookieSecret = 'fixture-cookie-secret-for-lockout-acceptance'
const stableId = testStableUserIdFromEmail(email)

let sqlite: DatabaseSync | undefined
let passwordHash: string

beforeAll(async () => {
	passwordHash = await createPasswordHash(password)
	setAuthSessionSecret(cookieSecret)
})

beforeEach(() => vi.setSystemTime(startingTime))
afterEach(() => {
	sqlite?.close()
	sqlite = undefined
	vi.useRealTimers()
})

function seedAccount() {
	sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../../migrations/', import.meta.url))
	sqlite
		.prepare(`
		INSERT INTO users (id, username, email, stable_user_id, password_hash, email_verified_at)
		VALUES (1, 'lockout_fixture', ?, ?, ?, CURRENT_TIMESTAMP)
	`)
		.run(email, stableId, passwordHash)
	return createD1FromSqlite(sqlite)
}

function passwordHandler() {
	const APP_DB = seedAccount()
	const env = {
		APP_DB,
		COOKIE_SECRET: cookieSecret,
		SENTRY_ENVIRONMENT: 'test',
		OAUTH_PROVIDER: {
			listUserGrants: async () => ({ items: [] }),
			revokeGrant: async () => {},
		},
	} as unknown as Env
	const user = {
		userId: 1,
		email,
		sessionUserId: stableId,
	} as AuthenticatedAppUser
	return {
		change(currentPassword: string, newPassword = replacement) {
			const request = new Request('https://example.test/account/security', {
				method: 'POST',
			})
			return changeAccountPassword({
				env,
				request,
				user,
				body: { currentPassword, newPassword },
			})
		},
		signIn(password: string) {
			const url = new URL('https://example.test/login')
			const request = new Request(url, { method: 'POST' })
			return authenticateWebsite({
				env,
				request,
				url,
				body: { email, password, mode: 'login' },
			})
		},
	}
}

function policy() {
	let state = initialPasswordLockoutState
	return {
		fail: () => {
			state = recordPasswordAttemptFailure(state, Date.now())
		},
		succeed: () => {
			state = recordPasswordAttemptSuccess()
		},
		retryAfter: () =>
			isPasswordAttemptLockedOut(state, Date.now()) &&
			state.lockedUntilMs !== null
				? Math.ceil((state.lockedUntilMs - Date.now()) / 1000)
				: null,
	}
}

test('a fresh account is unlocked', async () => {
	expect(await policy().retryAfter()).toBeNull()
})

test('the first failure starts a one-minute lockout', async () => {
	const lockout = policy()
	await lockout.fail()
	expect(await lockout.retryAfter()).toBe(60)
})

test('the second and third consecutive failures double the duration', async () => {
	const lockout = policy()
	await lockout.fail()
	vi.setSystemTime(startingTime + minute)
	await lockout.fail()
	expect(await lockout.retryAfter()).toBe(120)
	vi.setSystemTime(startingTime + 3 * minute)
	await lockout.fail()
	expect(await lockout.retryAfter()).toBe(240)
})

test('the lockout ends at the exact expiry instant', async () => {
	const lockout = policy()
	await lockout.fail()
	vi.setSystemTime(startingTime + minute - 1)
	expect(await lockout.retryAfter()).toBe(1)
	vi.setSystemTime(startingTime + minute)
	expect(await lockout.retryAfter()).toBeNull()
})

test('an expired lockout remains open when read later', async () => {
	const lockout = policy()
	await lockout.fail()
	vi.setSystemTime(startingTime + 2 * minute)
	expect(await lockout.retryAfter()).toBeNull()
})

test('caps at 24 hours and stays capped on subsequent failures', async () => {
	const lockout = policy()
	let now = startingTime
	for (let i = 0; i < 14; i++) {
		vi.setSystemTime(now)
		await lockout.fail()
		const expected = Math.min(2 ** i * minute, day)
		expect(await lockout.retryAfter()).toBe(expected / 1000)
		now += expected
	}
})

test('success clears the streak and the next failure starts at one minute', async () => {
	const lockout = policy()
	await lockout.fail()
	vi.setSystemTime(startingTime + minute)
	await lockout.fail()
	await lockout.succeed()
	expect(await lockout.retryAfter()).toBeNull()
	await lockout.fail()
	expect(await lockout.retryAfter()).toBe(60)
})

test('the real password-change handler blocks a correct password during lockout', async () => {
	const account = passwordHandler()
	expect((await account.change(incorrect)).status).toBe(401)
	expect(await account.change(password)).toMatchObject({
		status: 429,
		retryAfter: '60',
		payload: { ok: false },
	})
})

test('the real password-change handler accepts the correct password at exact expiry', async () => {
	const account = passwordHandler()
	expect((await account.change(incorrect)).status).toBe(401)
	vi.setSystemTime(startingTime + minute)
	expect((await account.change(password)).status).toBe(200)
})

test('a completed password change resets the production failure streak', async () => {
	const account = passwordHandler()
	expect((await account.change(incorrect)).status).toBe(401)
	vi.setSystemTime(startingTime + minute)
	expect((await account.change(incorrect)).status).toBe(401)
	vi.setSystemTime(startingTime + 3 * minute)
	expect((await account.change(password)).status).toBe(200)
	expect((await account.change(incorrect, password)).status).toBe(401)
	expect(await account.change(replacement, password)).toMatchObject({
		status: 429,
		retryAfter: '60',
	})
})

test('the real password sign-in handler enforces lockout after a failed sign-in', async () => {
	const account = passwordHandler()
	expect((await account.signIn(incorrect)).status).toBe(401)
	const locked = await account.signIn(password)
	expect(locked.status).toBeGreaterThanOrEqual(400)
	expect(new Headers(locked.headers).has('Set-Cookie')).toBe(false)
})
