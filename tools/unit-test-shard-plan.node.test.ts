import { expect, test } from 'vitest'
import {
	allocateUnitTestShards,
	unitTestShardPlan,
	unitTestShardWeight,
} from './unit-test-shard-plan.ts'

test('the local runner budgets exactly one worker slot per CPU', () => {
	for (const cpus of [2, 3, 4, 8, 16]) {
		const slots = unitTestShardPlan(cpus).flatMap((suite) => suite.slots)
		expect(slots.every((slot) => slot >= 1)).toBe(true)
		expect(slots.reduce((sum, slot) => sum + slot, 0)).toBe(cpus)
	}
	expect(unitTestShardPlan(8)).toEqual([
		{ suite: 'node-unit', slots: [2, 2] },
		{ suite: 'workers-unit', slots: [2, 1, 1] },
	])
	expect(unitTestShardPlan(16)[1]?.slots).toEqual([2, 2, 2, 2])
})

test('shards include every discovered file once, accounting for unequal capacity', () => {
	const files = [
		{ key: 'heavy', weight: 12 },
		{ key: 'medium', weight: 6 },
		...['unknown-a', 'unknown-b', 'unknown-c'].map((key) => ({
			key,
			weight: unitTestShardWeight('workers-unit', undefined),
		})),
	].map((file) => ({ ...file, value: file.key }))
	const bins = allocateUnitTestShards(files, [2, 1])
	expect(bins[0]).toContain('heavy')
	expect(bins.flat().sort()).toEqual(files.map((file) => file.key).sort())
	expect(allocateUnitTestShards(files.toReversed(), [2, 1])).toEqual(bins)
	expect(unitTestShardWeight('workers-unit-runtime', undefined)).toBeLessThan(
		unitTestShardWeight('workers-unit', undefined),
	)
})
