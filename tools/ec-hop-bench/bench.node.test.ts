import { expect, test } from 'vitest'
import { benchmarkClient, runBenchmark } from './bench.ts'
import { assertHopBudget } from './hop-budget.ts'

test('budget requires exact recorded counts', () => {
	expect(() =>
		assertHopBudget('serial-reads-50', { hops: 50, calls: 50 }),
	).not.toThrow()
	expect(() =>
		assertHopBudget('serial-reads-50', { hops: 51, calls: 50 }),
	).toThrow('expected 50 hops')
	expect(() => assertHopBudget('noop', { calls: 0 })).toThrow(
		'got missing hops',
	)
})

test('production rejects writes before executing anything', async () => {
	const client = benchmarkClient({
		origin: 'https://kody.codes',
		token: 'unused',
	})
	await expect(
		runBenchmark({
			client,
			context: 'bench',
			packageName: '@test/bench',
			cloud: true,
			writes: true,
			reps: 1,
		}),
	).rejects.toThrow('Write fixtures are restricted')
})
