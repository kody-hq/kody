import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	consumeOauthLoginState,
	createOauthLoginStateCookie,
	setOauthLoginStateSecret,
} from './oauth-login-state.ts'

setOauthLoginStateSecret('test-cookie-secret-for-oauth-login-state')

const state = {
	provider: 'github' as const,
	state: 'csrf-state',
	codeVerifier: 'pkce-verifier',
	redirectTo: '/onboarding',
}

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	return createD1FromSqlite(sqlite)
}

function callbackRequest(cookie: string) {
	return new Request('https://example.com/auth/github/callback', {
		headers: { Cookie: cookie.split(';')[0]! },
	})
}

afterEach(() => {
	vi.useRealTimers()
})

test('oauth login state cookie round-trips provider, PKCE, and redirect', async () => {
	const db = createDb()
	const cookie = await createOauthLoginStateCookie(state, false, db)
	expect(await consumeOauthLoginState(callbackRequest(cookie), db)).toEqual(
		state,
	)
})

test('oauth login state is single-use even when the cookie copy is replayed', async () => {
	const db = createDb()
	const cookie = await createOauthLoginStateCookie(state, false, db)
	expect(await consumeOauthLoginState(callbackRequest(cookie), db)).toEqual(
		state,
	)
	expect(await consumeOauthLoginState(callbackRequest(cookie), db)).toBeNull()
})

test('oauth login state expires server-side after ten minutes', async () => {
	const db = createDb()
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
	const cookie = await createOauthLoginStateCookie(state, false, db)
	vi.setSystemTime(new Date('2026-01-01T00:10:01Z'))
	expect(await consumeOauthLoginState(callbackRequest(cookie), db)).toBeNull()
})
