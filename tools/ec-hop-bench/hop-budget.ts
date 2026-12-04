import type { FixtureName } from './fixtures.ts'

const hopBudget: Record<FixtureName, { hops: number; calls: number }> = {
	noop: { hops: 0, calls: 0 },
	'serial-reads-50': { hops: 50, calls: 50 },
	'parallel-reads-6x10': { hops: 60, calls: 60 },
	'serial-writes-20': { hops: 20, calls: 20 },
	'package-export-fresh': { hops: 0, calls: 1 },
	'package-export-repeat': { hops: 0, calls: 1 },
}

export function assertHopBudget(
	name: FixtureName,
	actual: { hops?: number; calls: number },
) {
	const expected = hopBudget[name]
	if (actual.hops !== expected.hops || actual.calls !== expected.calls) {
		throw new Error(
			`${name}: expected ${expected.hops} hops / ${expected.calls} calls, got ${actual.hops ?? 'missing'} hops / ${actual.calls} calls.`,
		)
	}
}
