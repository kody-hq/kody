import { expect, test, vi } from 'vitest'
import {
	benchmarkClient,
	compare,
	reportRun,
	runBenchmark,
	type Benchmark,
} from './bench.ts'
import { assertHopBudget } from './hop-budget.ts'

const measured = (hops: number, p50: number): Benchmark => ({
	version: 1,
	rows: [
		{
			fixture: 'serial-reads-50',
			target: 'context',
			reps: 5,
			hops: [hops],
			calls: 50,
			metrics: { wallMs: { p50, p95: 150 } },
			cache: {},
		},
	],
})

test('reporting one run requests samples through runGet', async () => {
	const hopSamples = [{ op: 'storageSet', atMs: 0, ms: 10, writeLeaseMs: 5 }]
	const fetcher = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(Response.json({ hop_samples: hopSamples }))
	try {
		const client = benchmarkClient({
			origin: 'http://localhost:3742',
			token: 'test-token',
			org: 'team',
		})
		expect(await reportRun(client, 'run_1')).toEqual({
			hop_samples: hopSamples,
		})
		expect(fetcher.mock.calls[0]?.[0]?.toString()).toBe(
			'http://localhost:3742/v1/runs/run_1?org=team&include_hop_samples=true',
		)
	} finally {
		fetcher.mockRestore()
	}
})

test('comparison detects hop increases and p50 regressions, not p95 changes', () => {
	expect(compare(measured(50, 100), measured(50, 119)).regressions).toEqual([])
	const { markdown, regressions } = compare(
		measured(50, 100),
		measured(51, 121),
	)
	expect(markdown).toContain(
		'| serial-reads-50 | context | wallMs | 100 / 150 | 121 / 150 |',
	)
	expect(regressions).toHaveLength(2)
})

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
