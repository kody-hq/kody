import { expect, test } from 'vitest'
import { validateConcurrency, validatePlan } from './validate-gate.ts'

test('local validation runs the two Vite builds one at a time and profiles the checked bundle', () => {
	const inventories = [4, 16].map((cores) => {
		const slots = validateConcurrency({
			availableParallelism: cores,
			totalMemoryBytes: 64 * 1024 ** 3,
		})
		const { pools, startupTime } = validatePlan(slots, '.tmp/validate-test')
		const poolFor = (name: string) =>
			pools.find(({ legs }) => legs.some((leg) => leg.name === name))
		const vite = poolFor('mcp')
		expect(vite?.maxProcesses).toBe(1)
		expect(poolFor('startup')).toBe(vite)
		expect(poolFor('e2e') === vite).toBe(cores === 4)
		const legs = pools.flatMap((pool) => pool.legs)
		expect(legs.find((leg) => leg.name === 'startup')?.command).toContain(
			'--keep-outdir .tmp/validate-test',
		)
		expect(startupTime).toContain(
			'--origin-build-dir .tmp/validate-test/origin',
		)
		return legs.map((leg) => leg.name).sort()
	})
	expect(inventories[0]).toEqual(inventories[1])
	expect(new Set(inventories[0]).size).toBe(inventories[0]!.length)
})
