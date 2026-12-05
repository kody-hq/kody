import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { localGeneratedConfigBasename } from '../local-origin-dev-config.ts'
import { isRetryableE2eFailure } from './retry-classifiers.ts'
import {
	balancedE2eShard,
	balancedE2eShardCount,
} from '../e2e-shard-reporter.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const playwright = fileURLToPath(
	new URL('../../node_modules/playwright/cli.js', import.meta.url),
)
const pairedPlaywright = fileURLToPath(
	new URL('../run-playwright-e2e.ts', import.meta.url),
)

let fullInventory: Array<string> | undefined

function collect(shard = '') {
	if (!shard && fullInventory) return [...fullInventory]
	const output = execFileSync(
		process.execPath,
		[playwright, 'test', '--list'],
		{
			cwd: root,
			env: { ...process.env, CI: '', E2E_SHARD: shard },
			encoding: 'utf8',
			timeout: 20_000,
		},
	)
	const tests = output.split('\n').filter((line) => line.startsWith('  ['))
	if (!shard) fullInventory = [...tests]
	return tests
}

test(
	'balanced Playwright shards collect every test exactly once and keep each spec intact',
	{ timeout: 120_000 },
	() => {
		const full = collect()
		expect(full.length).toBeGreaterThan(0)
		const shards = Array.from({ length: balancedE2eShardCount }, (_, index) => {
			const tests = collect(`${index + 1}/${balancedE2eShardCount}`)
			expect(tests.length).toBeGreaterThan(0)
			for (const listed of tests) {
				const file = listed.match(/› (.+?):\d+:\d+ ›/)?.[1]
				expect(file).toBeDefined()
				expect(balancedE2eShard(file!)).toBe(index + 1)
			}
			return tests
		})
		expect(shards.flat().sort()).toEqual(full.sort())
	},
)

test(
	'three paired jobs preserve the same Playwright inventory',
	{ timeout: 120_000 },
	() => {
		const pairs = [1, 2, 3].flatMap((pair) =>
			execFileSync(process.execPath, [pairedPlaywright, '--list'], {
				cwd: root,
				env: { ...process.env, CI: '', E2E_PAIR: String(pair) },
				encoding: 'utf8',
				timeout: 20_000,
			})
				.split('\n')
				.filter((line) => line.startsWith('  [')),
		)
		expect(pairs.sort()).toEqual(collect().sort())
	},
)

test('a slot retries its own web server connection failure, not another port', () => {
	const log = 'ERR_CONNECTION_REFUSED at http://127.0.0.1:3849/'
	expect(isRetryableE2eFailure(log, 3849)).toBe(true)
	expect(isRetryableE2eFailure(log, 3850)).toBe(false)
	expect(isRetryableE2eFailure('ECONNREFUSED localhost:38490', 3849)).toBe(
		false,
	)
})

test('each slot has a distinct generated Wrangler config', () => {
	const env = { KODY_E2E_WEB_SERVER: '1', KODY_E2E_SLOT_DIR: '/slot' }
	expect(
		localGeneratedConfigBasename({ ...env, PLAYWRIGHT_PORT: '3849' }),
	).toBe('wrangler-local-e2e-3849.generated.json')
	expect(
		localGeneratedConfigBasename({ ...env, PLAYWRIGHT_PORT: '3850' }),
	).toBe('wrangler-local-e2e-3850.generated.json')
})
