import { expect, test } from 'vitest'
import { allocateTestShards } from './ci-shard.ts'
import { unitTestShardWeight } from './unit-test-shard-plan.ts'

test('shards include every discovered file once, accounting for unequal capacity', () => {
	const files = [
		{ key: 'heavy', weight: 12 },
		{ key: 'medium', weight: 6 },
		...['unknown-a', 'unknown-b', 'unknown-c'].map((key) => ({
			key,
			weight: unitTestShardWeight('workers-unit', undefined),
		})),
	].map((file) => ({ ...file, value: file.key }))
	const bins = allocateTestShards(files, [2, 1])
	expect(bins[0]).toContain('heavy')
	expect(bins.flat().sort()).toEqual(files.map((file) => file.key).sort())
	expect(allocateTestShards(files.toReversed(), [2, 1])).toEqual(bins)
	expect(unitTestShardWeight('workers-unit-runtime', undefined)).toBeLessThan(
		unitTestShardWeight('workers-unit', undefined),
	)
})
