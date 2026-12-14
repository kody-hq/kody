import { expect, test, vi } from 'vitest'
import { readInviteLinkOptions } from '#worker/orgs/invite-link-options.ts'

const now = Date.parse('2026-01-01T00:00:00.000Z')
const dayMs = 24 * 60 * 60 * 1000
const rangeError = 'Expiry must be between 1 and 365 days from now.'

test('absolute and relative invite expiries share the 365-day limit', () => {
	try {
		vi.useFakeTimers()
		vi.setSystemTime(now)
		const expiresAt = new Date(now + 365 * dayMs).toISOString()
		for (const [input, expiry] of [
			[{ expiresAt }, expiresAt],
			[{ expiresInDays: '30' }, new Date(now + 30 * dayMs).toISOString()],
		] as const) {
			expect(readInviteLinkOptions(input)).toEqual({
				ok: true,
				options: { allowedEmailDomains: [], maxUses: null, expiresAt: expiry },
			})
		}
		for (const input of [
			{ expiresAt: '2126-12-09T00:00:00.000Z' },
			{ expiresAt: new Date(now + 365 * dayMs + 1).toISOString() },
			{ expiresAt: '2025-12-31T00:00:00.000Z' },
			{ expiresInDays: 366 },
			{ expiresInDays: 0 },
		])
			expect(readInviteLinkOptions(input)).toEqual({
				ok: false,
				error: rangeError,
			})
	} finally {
		vi.useRealTimers()
	}
})
