import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import { allocateTestShards } from './ci-shard.ts'
import { unitTestShardWeight } from './unit-test-shard-plan.ts'

export class UnitTestShardSequencer extends BaseSequencer {
	override async shard(files: Array<TestSpecification>) {
		const { config } = this.ctx
		const slots = process.env.KODY_UNIT_TEST_SHARD_SLOTS?.split(',').map(Number)
		const shard = config.shard
		if (
			!shard ||
			!slots ||
			slots.length !== shard.count ||
			slots.some((slot) => !Number.isInteger(slot) || slot < 1)
		) {
			throw new Error('Invalid local unit-test shard slot allocation')
		}
		const weights = JSON.parse(
			readFileSync(
				new URL('./unit-test-shard-weights.json', import.meta.url),
				'utf8',
			),
		) as Record<string, number>
		return allocateTestShards(
			files.map((file) => {
				const key = relative(config.root, file.moduleId).replaceAll('\\', '/')
				return {
					value: file,
					key,
					weight: unitTestShardWeight(file.project.name, weights[key]),
				}
			}),
			slots,
		)[shard.index - 1]!
	}
}
