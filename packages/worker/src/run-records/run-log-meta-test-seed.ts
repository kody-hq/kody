type RunLogCounters = {
	setMeta(key: string, value: number): void
	finishesSinceRetention: number
}

/**
 * Seed the retention counters. `run_count` goes through the DO write path so
 * its in-isolate memo stays coherent: raw SQL would leave it stale.
 * `finishesSinceRetention` lives only in memory, so an eviction clears it.
 */
export function seedRunLogMeta(
	instance: object,
	input: {
		finishesSinceRetention?: number
		runCount?: number
	},
) {
	const counters = instance as RunLogCounters
	if (typeof input.finishesSinceRetention === 'number') {
		counters.finishesSinceRetention = input.finishesSinceRetention
	}
	if (typeof input.runCount === 'number') {
		counters.setMeta('run_count', input.runCount)
	}
}
