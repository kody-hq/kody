import { expect, test } from 'vitest'
import { cloudflareSnapshot } from './admin-insights-cloudflare-snapshot.ts'

const { lastFull, current } = cloudflareSnapshot.periods

test('the closed invoice reconciles and the open estimate adds its fee only once', () => {
	expect(lastFull.invoice.usd).toBe(404.44)
	expect(lastFull.reconciliationUsd).toBe(-16.63)
	expect(lastFull.usageApiUsd + lastFull.reconciliationUsd).toBeCloseTo(
		lastFull.invoice.usd,
		2,
	)
	expect(current.planFeeUsd).toBe(5)
	expect(current.usageApiUsd + current.planFeeUsd).toBeCloseTo(178.47, 2)
	expect(lastFull.lines).toHaveLength(17)
	expect(current.lines).toHaveLength(13)
})

for (const period of [lastFull, current]) {
	test(`${period.label} reconciles usage lines and area allocations`, () => {
		for (const rows of [period.lines, period.areas]) {
			expect(rows.reduce((n, r) => n + r.usd, 0)).toBeCloseTo(
				period.usageApiUsd,
				2,
			)
		}
		expect(
			period.areas.find((s) => s.area === 'Unattributed')?.usd,
		).toBeCloseTo(period === lastFull ? 19.64 : 9.59, 2)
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
