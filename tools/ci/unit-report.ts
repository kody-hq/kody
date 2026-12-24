import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { isTestModuleMapShard } from '../test-module-map.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import { shardCounts } from './validation-suite.ts'

type UnitSuite = 'node' | 'workers'

export function matchesUnitReport(
	report: unknown,
	tree: string,
	suite: UnitSuite,
	index: number,
) {
	const count = suite === 'workers' ? shardCounts.workers + 1 : shardCounts.node
	return (
		isTestModuleMapShard(report) &&
		report.tree === tree &&
		report.shard?.index === index &&
		report.shard.count === count &&
		Object.keys(report.projects).length === 1 &&
		Object.keys(report.projects[`${suite}-unit`] ?? {}).length > 0
	)
}

// The tests may legitimately be a hit across an unrelated tree edit. Keep
// their verdict, but don't advertise an older import graph as current.
export function markUnitReport(suite: UnitSuite, index: number) {
	const output = process.env.GITHUB_OUTPUT
	if (!output) return
	try {
		const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], {
			encoding: 'utf8',
		}).trim()
		const report: unknown = JSON.parse(
			readFileSync(`.tmp/test-module-map/${suite}-unit.json`, 'utf8'),
		)
		if (matchesUnitReport(report, tree, suite, index)) {
			appendFileSync(output, 'map_ready=true\n')
			return
		}
	} catch {
		// Pre-push can always fall back to Vitest's dependency graph.
	}
	console.warn(
		'::warning::Skipping an absent, stale or incomplete unit test map.',
	)
}

if (isExecutedDirectly(import.meta.url))
	markUnitReport('workers', shardCounts.workers + 1)
