import { readFileSync } from 'node:fs'
import { isExecutedDirectly } from '../node-runtime.ts'
import { shardCounts } from './validation-suite.ts'

type BrowserRun = { shards: Array<{ groups: Record<string, number> }> }

// Use the same five-run window as the historical replay. Every group is a
// file, except for independent Office tests that create their own fixtures.
export function browserWeights(runs: Array<BrowserRun>) {
	if (runs.length < 5)
		throw new Error('Supply five or more complete runs in chronological order.')
	const times = new Map<string, Array<number>>()
	for (const { shards } of runs.slice(-5)) {
		if (shards.length !== shardCounts.e2e)
			throw new Error('Missing browser shard.')
		const seen = new Set<string>()
		for (const { groups } of shards) {
			if (!Object.keys(groups).length) throw new Error('Empty browser shard.')
			for (const [key, seconds] of Object.entries(groups)) {
				if (
					seen.has(key) ||
					!Number.isFinite(seconds) ||
					seconds < 0 ||
					!/\.spec\.ts(?:#.+)?$/.test(key)
				)
					throw new Error('Invalid or duplicate browser group ' + key)
				seen.add(key)
				const values = times.get(key) ?? []
				values.push(seconds)
				times.set(key, values)
			}
		}
	}
	return Object.fromEntries(
		[...times.keys()].sort().map((key) => {
			const values = times.get(key)!.sort((a, b) => a - b)
			const middle = Math.floor(values.length / 2)
			const median =
				values.length % 2
					? values[middle]!
					: (values[middle]! + values[middle - 1]!) / 2
			// The source is integer milliseconds. A median of an even number
			// of observations can also contain half a millisecond.
			return [key, Math.max(0.001, Number(median.toFixed(4)))]
		}),
	)
}

if (isExecutedDirectly(import.meta.url)) {
	const file = process.argv[2]
	if (!file)
		throw new Error('Supply a JSON file containing complete browser runs.')
	console.log(
		JSON.stringify(
			browserWeights(JSON.parse(readFileSync(file, 'utf8'))),
			null,
			'\t',
		),
	)
}
