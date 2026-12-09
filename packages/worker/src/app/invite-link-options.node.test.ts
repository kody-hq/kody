import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { readInviteLinkOptions } from '#app/invite-link-options.ts'

const now = Date.parse('2026-01-01T00:00:00.000Z')
const dayMs = 24 * 60 * 60 * 1000
const rangeError = 'Expiry must be between 1 and 365 days from now.'

beforeEach(() => {
	vi.useFakeTimers()
	vi.setSystemTime(now)
})

afterEach(() => {
	vi.useRealTimers()
})

test('exact expiresAt within 365 days is accepted', () => {
	const expiresAt = new Date(now + 365 * dayMs).toISOString()
	expect(readInviteLinkOptions({ expiresAt })).toEqual({
		ok: true,
		options: { allowedEmailDomains: [], maxUses: null, expiresAt },
	})
})

test('exact expiresAt beyond 365 days is rejected like expiresInDays', () => {
	expect(
		readInviteLinkOptions({ expiresAt: '2126-12-09T00:00:00.000Z' }),
	).toEqual({ ok: false, error: rangeError })
	expect(
		readInviteLinkOptions({
			expiresAt: new Date(now + 365 * dayMs + 1).toISOString(),
		}),
	).toEqual({ ok: false, error: rangeError })
	expect(readInviteLinkOptions({ expiresInDays: 366 })).toEqual({
		ok: false,
		error: rangeError,
	})
})

test('exact expiresAt in the past is rejected', () => {
	expect(
		readInviteLinkOptions({ expiresAt: '2025-12-31T00:00:00.000Z' }),
	).toEqual({ ok: false, error: rangeError })
	expect(readInviteLinkOptions({ expiresInDays: 0 })).toEqual({
		ok: false,
		error: rangeError,
	})
})

test('expiresInDays within range sets an expiry that many days out', () => {
	expect(readInviteLinkOptions({ expiresInDays: '30' })).toEqual({
		ok: true,
		options: {
			allowedEmailDomains: [],
			maxUses: null,
			expiresAt: new Date(now + 30 * dayMs).toISOString(),
		},
	})
})
