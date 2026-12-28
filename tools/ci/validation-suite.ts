import { spawnSync } from 'node:child_process'
import { parseCiShard } from '../ci-shard.ts'
import { isExecutedDirectly, resolvePnpmCommand } from '../node-runtime.ts'

export const shardCounts = { node: 2, workers: 2, e2e: 4 } as const
export type ValidationSuite = keyof typeof shardCounts

export const registryTestFiles = [
	'packages/worker/src/package-runtime/module-graph.workers.test.ts',
	'packages/worker/src/publish-offload/npm-dependency-install.workers.test.ts',
] as const

function cleanEnvironment(source: NodeJS.ProcessEnv) {
	const env: NodeJS.ProcessEnv = { ...source, CI: '1' }
	for (const name of [
		'E2E_SHARD',
		'WORKERS_TEST_SHARD',
		'NODE_TEST_SHARD',
		'KODY_WORKERS_TEST_GROUP',
		'KODY_TEST_MODULE_MAP_OUT',
		'KODY_UNIT_TEST_SHARD_SLOTS',
	])
		delete env[name]
	return env
}

export function suiteEnvironment(
	suite: ValidationSuite,
	shard: string,
	source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
	const parsed = parseCiShard(shard)
	if (
		!parsed ||
		parsed.total !== shardCounts[suite] ||
		shard !== `${parsed.current}/${parsed.total}`
	)
		throw new Error(
			`Expected a ${shardCounts[suite]}-way ${suite} shard, got ${shard}`,
		)
	const env = cleanEnvironment(source)
	if (suite === 'e2e') {
		env.E2E_SHARD = shard
		// A diagnostic run against another server must never warm a CI key.
		for (const name of [
			'PLAYWRIGHT_BASE_URL',
			'PLAYWRIGHT_PORT',
			'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH',
		])
			delete env[name]
		env.VITE_KODY_PERF_PROBE = '1'
	} else {
		env.KODY_TEST_MODULE_MAP_OUT = `.tmp/test-module-map/${suite}-unit.json`
		if (suite === 'workers') {
			env.WORKERS_TEST_SHARD = shard
			env.KODY_WORKERS_TEST_GROUP = 'isolated'
		} else env.NODE_TEST_SHARD = shard
	}
	return env
}

export const suiteScripts = {
	node: 'test:node',
	workers: 'test:workers',
	e2e: 'test:e2e:run',
} as const

// Each CI runner owns a checkout. In one local checkout serialize shards so
// Vitest maps, browser reports, ports and the D1 database never race.
export async function runValidationSuite(
	suite: ValidationSuite,
	source = process.env,
) {
	const run = (script: string, env: NodeJS.ProcessEnv) => {
		const result = spawnSync(resolvePnpmCommand(), ['run', script], {
			stdio: 'inherit',
			env,
			shell: process.platform === 'win32',
		})
		if (result.error) throw result.error
		return result.status ?? 1
	}
	const env = cleanEnvironment(source)
	if (suite === 'e2e') env.VITE_KODY_PERF_PROBE = '1'
	// A local-only validation can start each expensive test harness just once.
	if (!env.NX_SELF_HOSTED_REMOTE_CACHE_SERVER && env.KODY_CI_SHARDS !== '1')
		return run(suiteScripts[suite], env)
	if (suite === 'node') {
		// Match the base used by the migration tests. A stale branch gets
		// a different key until it is projected onto the current main.
		const { resolveTrustedMigrationBase } =
			await import('../check-migrations.ts')
		const base = await resolveTrustedMigrationBase({ env })
		if (base) env.MIGRATION_VALIDATION_BASE = base
	}
	const count = shardCounts[suite]
	for (let i = 1; i <= count; i++) {
		const result = run(
			suiteScripts[suite],
			suiteEnvironment(suite, `${i}/${count}`, env),
		)
		if (result !== 0) return result
	}
	return suite === 'workers' ? run('test:workers:registry', env) : 0
}

if (isExecutedDirectly(import.meta.url)) {
	const suite = process.argv[2]
	if (suite !== 'node' && suite !== 'workers' && suite !== 'e2e')
		throw new Error('Expected node, workers or e2e.')
	void runValidationSuite(suite).then((status) => {
		process.exitCode = status
	})
}
