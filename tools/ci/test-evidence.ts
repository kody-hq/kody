import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Observation = { state: string; retries: number }
const digest = (rows: unknown) =>
	createHash('sha256').update(JSON.stringify(rows)).digest('hex')

// A count by itself cannot detect two reports for one test and none for
// another. Retries are folded into the final observation by the reporter.
export function completeSelection(
	planned: Iterable<string>,
	completed: Iterable<string>,
) {
	const missing = new Set<string>()
	for (const id of planned) {
		if (missing.has(id)) return false
		missing.add(id)
	}
	if (!missing.size) return false
	for (const id of completed) if (!missing.delete(id)) return false
	return missing.size === 0
}

export function summarizeTests(tests: ReadonlyMap<string, Observation>) {
	const ids = [...tests.keys()].sort()
	const results = ids.map((id) => [id, tests.get(id)!.state])
	const trials = [...tests.values()]
	return {
		count: ids.length,
		ids: digest(ids),
		results: digest(results),
		retries: trials.reduce((sum, t) => sum + t.retries, 0),
		failures: trials.filter(
			(test) => !['passed', 'skipped'].includes(test.state),
		).length,
		skipped: trials.filter((test) => test.state === 'skipped').length,
	}
}

export function recordTests(
	target: string,
	tests: ReadonlyMap<string, Observation>,
	suiteRetries = 0,
) {
	if (!tests.size) return
	const report = summarizeTests(tests)
	report.retries += suiteRetries
	mkdirSync('.tmp/test-evidence', { recursive: true })
	writeFileSync(`.tmp/test-evidence/${target}.json`, JSON.stringify(report))
}

export function readTests(cwd: string, target: string) {
	if (!['test-e2e', 'test-node', 'test-workers'].includes(target))
		return undefined
	try {
		const { count, ids, results, retries, failures, skipped } = JSON.parse(
			readFileSync(join(cwd, '.tmp/test-evidence', target + '.json'), 'utf8'),
		) as ReturnType<typeof summarizeTests>
		if (
			[count, retries, failures, skipped].every(
				(i) => Number.isSafeInteger(i) && i >= 0,
			) &&
			count > skipped &&
			failures + skipped <= count &&
			[ids, results].every((s) => /^[a-f0-9]{64}$/.test(s))
		)
			return { count, ids, results, retries, failures, skipped }
	} catch {
		// Missing evidence is a pilot miss. Only the actual test command sets CI's verdict.
	}
	return undefined
}
