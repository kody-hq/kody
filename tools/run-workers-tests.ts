import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { registryTestFiles } from './ci/validation-suite.ts'
import { parseCiShard } from './ci-shard.ts'
import { isExecutedDirectly } from './node-runtime.ts'
import { testModuleMapVitestArgs } from './test-module-map.ts'
import { unitTestProjectArgs } from './unit-test-projects.ts'

export function workersUnitTestArgs(
	shardValue: string | undefined,
	group?: string,
) {
	const shard = parseCiShard(shardValue)
	if (group && group !== 'isolated' && group !== 'registry')
		throw new Error('Unknown Workers test group')
	if (group === 'registry' && shard)
		throw new Error('Registry tests must run as one complete group')
	return [
		'run',
		...unitTestProjectArgs('workers-unit'),
		...(group === 'registry' ? registryTestFiles : []),
		...(shard ? ['--shard', `${shard.current}/${shard.total}`] : []),
	]
}

if (isExecutedDirectly(import.meta.url)) {
	const registry = process.argv[2] === '--registry'
	const result = spawnSync(
		process.execPath,
		[
			fileURLToPath(
				new URL('../node_modules/vitest/vitest.mjs', import.meta.url),
			),
			...workersUnitTestArgs(
				process.env.WORKERS_TEST_SHARD,
				registry ? 'registry' : process.env.KODY_WORKERS_TEST_GROUP,
			),
			...testModuleMapVitestArgs(),
			...process.argv.slice(registry ? 3 : 2),
		],
		{
			stdio: 'inherit',
			env: registry
				? { ...process.env, KODY_WORKERS_TEST_GROUP: 'registry' }
				: process.env,
		},
	)
	if (result.error) throw result.error
	process.exitCode = result.status ?? 1
}
