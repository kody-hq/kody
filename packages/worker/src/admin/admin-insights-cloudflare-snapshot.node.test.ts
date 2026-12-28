import { expect, test } from 'vitest'
import { billBreakdown } from '#client/routes/admin-insights-bill.ts'
import { cloudflareSnapshot } from './admin-insights-cloudflare-snapshot.ts'

const { lastFull, current } = cloudflareSnapshot.periods

test('the closed invoice reconciles and the open estimate adds its fee only once', () => {
	expect(billBreakdown(lastFull)).toMatchObject({
		total: 404.44,
		adjustment: -16.63,
	})
	expect(billBreakdown(current)).toMatchObject({ total: 178.47, adjustment: 5 })
	expect(lastFull.lines).toHaveLength(17)
	expect(current.lines).toHaveLength(13)
})

for (const period of [lastFull, current]) {
	test(`${period.label} reconciles usage lines, area allocations and chart slices`, () => {
		const { slices, other, total, adjustment } = billBreakdown(period)
		expect(period.usageApiUsd + adjustment).toBeCloseTo(total, 2)
		for (const rows of [period.lines, period.areas, slices]) {
			expect(rows.reduce((n, r) => n + r.usd, 0)).toBeCloseTo(
				period.usageApiUsd,
				2,
			)
		}
		expect(slices.find((s) => s.area === 'Unattributed')?.usd).toBeCloseTo(
			period === lastFull ? 19.64 : 9.59,
			2,
		)
		expect(slices.at(-1)?.usd).toBeCloseTo(
			period === lastFull ? 26.86 : 7.44,
			2,
		)
		expect(other.some((a) => a.area === 'Jobs and queues')).toBe(
			period === lastFull,
		)
		for (const line of period.lines) {
			const sum = Object.values(line.areas).reduce((n, v) => n + v, 0)
			// The source omits some sub-cent amounts within individual splits.
			expect(Math.abs(sum - line.usd)).toBeLessThan(0.01)
			for (const area of Object.keys(line.areas))
				expect(period.areas.some((a) => a.area === area)).toBe(true)
		}
		for (const item of period.areas) {
			const sum = period.lines.reduce(
				(n, l) => n + (l.areas[item.area] ?? 0),
				0,
			)
			expect(Math.abs(sum - item.usd)).toBeLessThan(0.01)
		}
	})
}
test('exactly 2% is shown individually and unattributed stays explicit even below that', () => {
	const { slices } = billBreakdown({
		...current,
		usageApiUsd: 100,
		areas: [
			{ area: 'Primary', usd: 96 },
			{ area: 'Boundary', usd: 2 },
			{ area: 'Small', usd: 1 },
			{ area: 'Unattributed', usd: 1 },
		],
	})
	expect(slices.map((a) => a.area)).toEqual([
		'Primary',
		'Boundary',
		'Unattributed',
		'Other areas (each under 2%)',
	])
})
