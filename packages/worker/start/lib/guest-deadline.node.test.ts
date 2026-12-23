import { expect, test } from 'vitest'
import { formatGuestDeadline } from './guest-deadline.ts'

test.each([
	['2026-12-24T00:58:00Z', 'Dec 23, 5:58 PM MT'],
	['2026-01-01T07:05:00Z', 'Jan 1, 12:05 AM MT'],
	['2026-07-01T18:00:00Z', 'Jul 1, 12:00 PM MT'],
	['2026-03-08T08:59:00Z', 'Mar 8, 1:59 AM MT'],
	['2026-03-08T09:00:00Z', 'Mar 8, 3:00 AM MT'],
])('guest deadlines use stable Mountain Time copy for %s', (iso, expected) => {
	expect(formatGuestDeadline(iso)).toBe(expected)
})
