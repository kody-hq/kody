import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	spawnInOwnProcessGroup,
	stopChildProcessTree,
} from './dev-process-utils.ts'
import { isExecutedDirectly } from './node-runtime.ts'
import { unitTestProjectArgs } from './unit-test-projects.ts'
import { unitTestShardPlan } from './unit-test-shard-plan.ts'
import setupWorkers from './vitest-global-setup-workers.ts'

const vitest = fileURLToPath(
	new URL('../node_modules/vitest/vitest.mjs', import.meta.url),
)
const projects = ['node-unit', 'workers-unit'].flatMap(unitTestProjectArgs)

async function main(args: Array<string>, cpus = availableParallelism()) {
	const jsonArg = args.find((arg) => arg.startsWith('--json-report='))
	const jsonPath = jsonArg?.slice('--json-report='.length)
	if (jsonArg && !jsonPath) throw new Error('--json-report requires a path')
	const jsonReporter = jsonPath
		? ['--reporter=json', `--outputFile.json=${resolve(jsonPath)}`]
		: []
	const vitestArgs = args.filter((arg) => arg !== jsonArg)
	const children = new Set<ReturnType<typeof spawnInOwnProcessGroup>>()
	let interrupted = false
	const interrupt = () => {
		interrupted = true
		for (const child of children) void stopChildProcessTree(child)
	}
	process.on('SIGINT', interrupt)
	process.on('SIGTERM', interrupt)
	async function run(args: Array<string>, env = process.env) {
		const child = spawnInOwnProcessGroup(
			process.execPath,
			[vitest, 'run', ...args],
			{
				env,
				stdio: 'inherit',
			},
		)
		children.add(child)
		try {
			return await new Promise<number>((resolve, reject) => {
				child.once('error', reject)
				child.once('close', (code) => resolve(code ?? 1))
			})
		} finally {
			children.delete(child)
		}
	}
	try {
		if (vitestArgs.length > 0 || cpus === 1) {
			return await run([...projects, ...vitestArgs, ...jsonReporter])
		}
		const started = performance.now()
		const temp = resolve('.tmp')
		await mkdir(temp, { recursive: true })
		const reports = await mkdtemp(join(temp, 'unit-test-blobs-'))
		try {
			await setupWorkers()
			if (interrupted) return 1
			const shards = unitTestShardPlan(cpus).flatMap(({ suite, slots }) =>
				slots.map((workers, index) => {
					const shard = `${index + 1}/${slots.length}`
					const label = `${suite}-${index + 1}`
					console.log(`Vitest ${suite} ${shard}: ${workers} workers`)
					return run(
						[
							...unitTestProjectArgs(suite),
							'--shard',
							shard,
							'--maxWorkers',
							String(workers),
							'--no-cache',
							'--reporter=blob',
							`--outputFile.blob=${join(reports, `${label}.json`)}`,
						],
						{ ...process.env, KODY_UNIT_TEST_SHARD_SLOTS: slots.join(',') },
					).then((status) => {
						if (status !== 0)
							console.error(`Vitest ${suite} ${shard} exited with ${status}`)
						return status
					})
				}),
			)
			const results = await Promise.allSettled(shards)
			const failed = results.some((result) => {
				if (result.status === 'fulfilled') return result.value !== 0
				console.error(result.reason)
				return true
			})
			if (interrupted) return 1
			const merged = await run([
				...projects,
				'--merge-reports',
				reports,
				'--reporter=dot',
				...jsonReporter,
			])
			console.log(
				`Unit test wall time: ${((performance.now() - started) / 1_000).toFixed(2)}s`,
			)
			return failed ? 1 : merged
		} finally {
			await rm(reports, { recursive: true, force: true })
		}
	} finally {
		process.off('SIGINT', interrupt)
		process.off('SIGTERM', interrupt)
	}
}

if (isExecutedDirectly(import.meta.url)) {
	process.exitCode = await main(process.argv.slice(2))
}
