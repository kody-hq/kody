import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { isRetryableE2eFailure } from './retry-classifiers.ts'
import {
	balancedE2eShard,
	balancedE2eShardCount,
} from '../e2e-shard-reporter.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const playwright = fileURLToPath(
	new URL('../../node_modules/playwright/cli.js', import.meta.url),
)
function collect(shard = '') {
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
	return output.split('\n').filter((line) => line.startsWith('  ['))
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
	'the two UI Verify jobs preserve the full Playwright inventory',
	{ timeout: 120_000 },
	() => {
		function list(shard?: string) {
			return execFileSync(
				process.execPath,
				[
					playwright,
					'test',
					'--list',
					'--reporter=list',
					'--config',
					'playwright.ui-verify.config.ts',
					...(shard ? ['--fully-parallel', `--shard=${shard}`] : []),
				],
				{
					cwd: root,
					encoding: 'utf8',
					timeout: 20_000,
				},
			)
				.split('\n')
				.filter((line) => line.startsWith('  ['))
		}
		const first = list('1/2')
		const second = list('2/2')
		expect(first.length).toBeGreaterThan(0)
		expect(second.length).toBeGreaterThan(0)
		expect([...first, ...second].sort()).toEqual(list().sort())
	},
)

test('the E2E retry classifier only matches the configured server port', () => {
	expect(
		isRetryableE2eFailure('ERR_CONNECTION_REFUSED at http://127.0.0.1:3847/'),
	).toBe(true)
	expect(
		isRetryableE2eFailure('ERR_CONNECTION_REFUSED at http://127.0.0.1:3848/'),
	).toBe(false)
})
