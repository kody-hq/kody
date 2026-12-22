import { expect, test } from 'vitest'
import { chatCostMicroUsd } from '#universal/chat-pricing.ts'
import { chatMonthlyCharges } from './chat-usage.ts'

const gb = 1_000_000_000

test('prices actual R2 units with a 5% markup and no per-customer whole-unit rounding', () => {
	const days = Array.from({ length: 30 }, (_, i) => ({
		day: `2026-11-${String(i + 1).padStart(2, '0')}`,
		peakBytes: gb,
		writes: 0,
		reads: 0,
	}))
	expect(chatCostMicroUsd(days)).toBe(15_750)
	expect(
		chatCostMicroUsd(
			days.map((day) => ({
				...day,
				day: day.day.replace('2026-11', '2027-04'),
			})),
		),
	).toBe(19_425)
	const day = { day: '2026-11-01', peakBytes: 0, writes: 0, reads: 0 }
	expect(chatCostMicroUsd([{ ...day, writes: 1_000_000 }])).toBe(4_725_000)
	expect(chatCostMicroUsd([{ ...day, reads: 1_000_000 }])).toBe(378_000)
	expect(chatCostMicroUsd([{ ...day, writes: 1, reads: 1 }])).toBe(5)
	expect(chatCostMicroUsd([{ ...day, peakBytes: 1_500_000, reads: 1 }])).toBe(1)
	expect(
		chatCostMicroUsd(days.map((day) => ({ ...day, peakBytes: 1, reads: 1 }))),
	).toBe(11)
})

test('an idle attachment spans months and changes rates on March 15 UTC even after a long gap', () => {
	const rows = [
		{ day: '2026-10-20', bytes: gb, peakBytes: gb, writes: 1, reads: 0 },
	]
	expect(chatMonthlyCharges(rows, new Date('2027-03-16T00:00:00Z'))).toEqual({
		'2027-02': 14_700,
		'2027-03': 8_645,
	})
})

test('only the daily high water counts and the closing balance carries through idle days', () => {
	const rows = [
		{ day: '2026-11-01', bytes: gb, peakBytes: 2 * gb, writes: 2, reads: 0 },
		{ day: '2026-11-04', bytes: 0, peakBytes: gb, writes: 0, reads: 2 },
	]
	// Five GB-days + two PUTs + two GETs, floored once.
	expect(chatMonthlyCharges(rows, new Date('2026-12-31T23:59:59Z'))).toEqual({
		'2026-11': 2_635,
		'2026-12': 0,
	})
})
