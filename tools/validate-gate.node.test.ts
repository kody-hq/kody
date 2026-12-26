import { execFileSync } from 'node:child_process'
import { expect, test } from 'vitest'
import { validateConcurrency, validatePlan } from './validate-gate.ts'

test('interrupting local validation fails both active and queued checks', () => {
	// Deliver Ctrl+C inside a child so the test runner stays alive.
	const script = `
		import { runValidatePool } from './tools/run-validate.ts'
		const pool = runValidatePool({
			maxProcesses: 1,
			legs: ['active', 'queued'].map(name => ({
				name, command: 'node -e "setTimeout(() => {}, 3000)"',
			})),
		})
		process.emit('SIGINT', 'SIGINT')
		console.log(JSON.stringify(await pool))
	`
	const output = execFileSync(
		process.execPath,
		['--input-type=module', '-e', script],
		{ encoding: 'utf8' },
	)
	expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual({
		ok: false,
		failed: ['active (interrupted)', 'queued (interrupted)'],
	})
})

test('local validation runs the two Vite builds one at a time and profiles the checked bundle', () => {
	const inventories = [4, 16].map((cores) => {
		const slots = validateConcurrency({
			availableParallelism: cores,
			totalMemoryBytes: 64 * 1024 ** 3,
		})
		const { pools, startupTime } = validatePlan(slots, '.tmp/validate-test')
		const poolFor = (name: string) =>
			pools.find(({ legs }) => legs.some((leg) => leg.name === name))
		const vite = poolFor('mcp')
		expect(vite?.maxProcesses).toBe(1)
		expect(poolFor('startup')).toBe(vite)
		expect(poolFor('e2e') === vite).toBe(cores === 4)
		const legs = pools.flatMap((pool) => pool.legs)
		// pnpm forwards a standalone -- to the bundle check, which rejects it.
		expect(legs.find((leg) => leg.name === 'startup')?.command).toBe(
			'pnpm run worker-startup-bundles:check --keep-outdir .tmp/validate-test',
		)
		expect(legs.find((leg) => leg.name === 'cli')?.command).toContain(
			'KODY_VALIDATE_LOAD=1 pnpm run cli:validate',
		)
		expect(startupTime).toBe(
			'pnpm run worker-startup-time:check --origin-build-dir .tmp/validate-test/origin',
		)
		return legs.map((leg) => leg.name).sort()
	})
	expect(inventories[0]).toEqual(inventories[1])
	expect(new Set(inventories[0]).size).toBe(inventories[0]!.length)
})

test('local validation bounds concurrency on large machines', () => {
	expect(
		validateConcurrency({
			availableParallelism: 16,
			totalMemoryBytes: 128 * 1024 ** 3,
		}),
	).toEqual({
		suite: 2,
		build: 4,
		check: 8,
	})
})
