import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseCiShard } from './ci-shard.ts'
import { isExecutedDirectly } from './node-runtime.ts'
import { testModuleMapVitestArgs } from './test-module-map.ts'
import { unitTestProjectArgs } from './unit-test-projects.ts'

export function nodeUnitTestArgs(shardValue: string | undefined) {
	const shard = parseCiShard(shardValue)
	return [
		'run',
		...unitTestProjectArgs('node-unit'),
		...(shard ? ['--shard', `${shard.current}/${shard.total}`] : []),
	]
}

if (isExecutedDirectly(import.meta.url)) {
	const result = spawnSync(
		process.execPath,
		[
			fileURLToPath(
				new URL('../node_modules/vitest/vitest.mjs', import.meta.url),
			),
			...nodeUnitTestArgs(process.env.NODE_TEST_SHARD),
			...testModuleMapVitestArgs(),
			...process.argv.slice(2),
		],
		{ stdio: 'inherit' },
	)
	if (result.error) throw result.error
	process.exitCode = result.status ?? 1
}
