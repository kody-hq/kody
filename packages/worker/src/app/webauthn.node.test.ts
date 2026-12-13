import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	consumeWebAuthnChallenge,
	createWebAuthnChallengeCookie,
	setWebAuthnChallengeSecret,
} from './webauthn.ts'

setWebAuthnChallengeSecret('test-cookie-secret-for-webauthn-challenge')

function createDb() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	return createD1FromSqlite(sqlite)
}

function verifyRequest(cookie: string) {
	return new Request('https://example.com/webauthn/authentication', {
		headers: { Cookie: cookie.split(';')[0]! },
	})
}

afterEach(() => {
	vi.useRealTimers()
})

test('webauthn challenge verifies once and rejects a replayed cookie copy', async () => {
	const db = createDb()
	const cookie = await createWebAuthnChallengeCookie(
		{ challenge: 'challenge-1' },
		false,
		db,
	)
	expect(await consumeWebAuthnChallenge(verifyRequest(cookie), db)).toEqual({
		challenge: 'challenge-1',
		webauthnUserId: undefined,
		stableUserId: undefined,
	})
	expect(await consumeWebAuthnChallenge(verifyRequest(cookie), db)).toBeNull()
})

test('webauthn challenge expires server-side after ten minutes', async () => {
	const db = createDb()
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
	const cookie = await createWebAuthnChallengeCookie(
		{ challenge: 'challenge-1' },
		false,
		db,
	)
	vi.setSystemTime(new Date('2026-01-01T00:10:01Z'))
	expect(await consumeWebAuthnChallenge(verifyRequest(cookie), db)).toBeNull()
})
