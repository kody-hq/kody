import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { isRetryableE2eFailure } from './retry-classifiers.ts'

const { jobs } = parse(
	readFileSync(
		new URL('../../.github/workflows/validate.yml', import.meta.url),
		'utf8',
	),
) as {
	jobs: {
		e2e: {
			env: { E2E_SHARD: string }
			strategy: { 'fail-fast': boolean; matrix: { shard: Array<number> } }
		}
	}
}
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
	'CI collects every Playwright test once, splitting independent Office tests and preserving file fixtures',
	{ timeout: 120_000 },
	() => {
		const indexes = jobs.e2e.strategy.matrix.shard
		expect(jobs.e2e.env.E2E_SHARD).toBe(
			'${{ matrix.shard }}/${{ strategy.job-total }}',
		)
		expect(jobs.e2e.strategy['fail-fast']).toBe(false)
		const full = collect()
		expect(full.length).toBeGreaterThan(0)
		const locations = new Map<string, Set<number>>()
		const shards = indexes.map((index) => {
			const tests = collect(`${index}/${indexes.length}`)
			expect(tests.length).toBeGreaterThan(0)
			for (const listed of tests) {
				const file = listed.match(/› (.+?):\d+:\d+ ›/)?.[1]
				if (!file)
					throw new Error(`Missing spec path in Playwright listing: ${listed}`)
				const assigned = locations.get(file) ?? new Set<number>()
				assigned.add(index)
				locations.set(file, assigned)
			}
			return tests
		})
		expect(shards.flat().sort()).toEqual(full.sort())
		expect(locations.get('workspace-office.spec.ts')?.size).toBeGreaterThan(1)
		for (const [file, assigned] of locations) {
			if (file !== 'workspace-office.spec.ts') expect(assigned.size).toBe(1)
		}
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
