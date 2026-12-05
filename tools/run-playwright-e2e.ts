import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureGuideCatalogModules } from './build-guide-catalog-modules.ts'
import { ensureWorkerBundlerModules } from './build-worker-bundler-modules.ts'
import { isRetryableE2eFailure } from './ci/retry-classifiers.ts'
import {
	spawnInOwnProcessGroup,
	stopChildProcessTree,
} from './dev-process-utils.ts'
import { balancedE2eShardCount } from './e2e-shard-reporter.ts'
import { e2ePersistPath } from './e2e-persist-path.ts'
import { isExecutedDirectly } from './node-runtime.ts'

const playwright = fileURLToPath(
	new URL('../node_modules/playwright/cli.js', import.meta.url),
)
const workersPerJob = 2
const firstPort = 3847

function pairedE2eShards(value: string) {
	const pair = Number(value)
	if (
		!Number.isInteger(pair) ||
		pair < 1 ||
		pair > balancedE2eShardCount / workersPerJob
	) {
		throw new Error(`Invalid E2E pair: ${value}`)
	}
	return Array.from(
		{ length: workersPerJob },
		(_, slot) => (pair - 1) * workersPerJob + slot + 1,
	)
}

async function runSlot(shard: number, root: string, argv: Array<string>) {
	const slotDir = join(root, `shard-${shard}`)
	const port = firstPort + shard - 1
	const env: NodeJS.ProcessEnv = {
		...process.env,
		E2E_SHARD: `${shard}/${balancedE2eShardCount}`,
		KODY_E2E_SLOT_DIR: slotDir,
		KODY_E2E_ARTIFACTS_READY: '1',
		PLAYWRIGHT_PORT: String(port),
	}

	async function attempt() {
		const seed = join(e2ePersistPath(), 'v3', 'd1')
		if (
			env.GITHUB_ACTIONS === 'true' &&
			env.VALIDATE_NO_CACHE !== 'true' &&
			existsSync(seed) &&
			!argv.includes('--list')
		) {
			await cp(seed, join(e2ePersistPath(env), 'v3', 'd1'), { recursive: true })
		}
		const child = spawnInOwnProcessGroup(
			process.execPath,
			[playwright, 'test', ...argv],
			{
				env,
				stdio: ['ignore', 'pipe', 'pipe'],
			},
		)
		let interrupted = false
		const interrupt = () => {
			interrupted = true
			void stopChildProcessTree(child)
		}
		process.on('SIGTERM', interrupt)
		process.on('SIGINT', interrupt)
		let log = ''
		for (const [source, dest] of [
			[child.stdout, process.stdout],
			[child.stderr, process.stderr],
		] as const) {
			source?.setEncoding('utf8').on('data', (chunk: string) => {
				log += chunk
				dest.write(chunk)
			})
		}
		try {
			const status = await new Promise<number>((resolve, reject) => {
				child.once('error', reject)
				child.once('close', (code) => resolve(code ?? 1))
			})
			return {
				status,
				retryable: !interrupted && isRetryableE2eFailure(log, port),
			}
		} finally {
			process.off('SIGTERM', interrupt)
			process.off('SIGINT', interrupt)
		}
	}

	const result = await attempt()
	if (!result.status || !result.retryable) return result.status
	console.warn(
		`::warning::Playwright webServer died on start or mid-suite; retrying shard ${env.E2E_SHARD} once with a fresh server.`,
	)
	await rm(slotDir, { recursive: true, force: true })
	return (await attempt()).status
}

async function main(argv: Array<string>) {
	const pair = process.env.E2E_PAIR
	if (!pair) {
		return new Promise<number>((resolve, reject) => {
			const child = spawn(process.execPath, [playwright, 'test', ...argv], {
				stdio: 'inherit',
			})
			child.once('error', reject)
			child.once('close', (code) => resolve(code ?? 1))
		})
	}
	if (process.env.PLAYWRIGHT_BASE_URL || process.env.KODY_E2E_SLOT_DIR) {
		throw new Error('Paired Playwright requires two fresh, local server slots.')
	}
	const shards = pairedE2eShards(pair)
	if (!argv.includes('--list')) {
		const prepare = spawnSync(process.execPath, ['tools/prepare-e2e-env.ts'], {
			stdio: 'inherit',
		})
		if (prepare.error) throw prepare.error
		if (prepare.status !== 0) return prepare.status ?? 1
		await ensureWorkerBundlerModules()
		await ensureGuideCatalogModules()
	}
	const tmp = resolve('.tmp')
	await mkdir(tmp, { recursive: true })
	const root = await mkdtemp(join(tmp, 'playwright-pair-'))
	try {
		const results = await Promise.allSettled(
			shards.map((shard) => runSlot(shard, root, argv)),
		)
		for (const [index, result] of results.entries()) {
			console.log(
				`E2E shard ${shards[index]}/${balancedE2eShardCount}: ${result.status === 'fulfilled' ? result.value : result.reason}`,
			)
		}
		return results.every(
			(result) => result.status === 'fulfilled' && result.value === 0,
		)
			? 0
			: 1
	} finally {
		await rm(root, { recursive: true, force: true })
	}
}

if (isExecutedDirectly(import.meta.url)) {
	process.exitCode = await main(process.argv.slice(2))
}
