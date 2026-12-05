import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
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
