import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isExecutedDirectly } from '../node-runtime.ts'
import type { readTaskEvidence } from './task-evidence.ts'
import type { summarizeTests } from './test-evidence.ts'
import { eventsFor, requestIds, timelineFolder } from './ship-store.ts'
import { summarizeTrip } from './ship-timeline.ts'

type Tasks = ReturnType<typeof readTaskEvidence>
type Tests = ReturnType<typeof summarizeTests>
type Preparation = {
	tree: string
	suite: string
	shard?: string
	tasks: Tasks
	tests?: Tests
	fresh: boolean
	uploads?: Record<string, { result: string; at: string }>
	endedAt: string
	outcome: string
}
type Receipt = {
	run: string
	attempt?: string
	pr?: number
	target: string
	shard?: string
	tree: string
	tasks: Tasks
	tests?: Tests
}
type Trip = ReturnType<typeof summarizeTrip>

function percentile(values: Array<number>, p: number) {
	return (
		values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1] ?? null
	)
}

export function deliverySummary(requests: ReadonlyArray<Trip>) {
	const trips = requests
		.filter((trip) => trip.requestedAt)
		.sort((a, b) => Date.parse(a.requestedAt!) - Date.parse(b.requestedAt!))
		.slice(-100)
	const durations = trips.flatMap((trip) =>
		trip.requestToLiveMs === null ? [] : [trip.requestToLiveMs],
	)
	const prepared = trips.filter((trip) => trip.prepared)
	const onTime = trips.filter((trip) => trip.onTime).length
	return {
		requests: trips.length,
		onTime,
		cold: trips.length - prepared.length,
		prepared: prepared.length,
		preparedOnTime: prepared.filter((t) => t.onTime).length,
		mainMeasured: trips.filter((t) => t.mainReused !== null).length,
		mainReused: trips.filter((t) => t.mainReused).length,
		prRunnerMinutes:
			trips.reduce((sum, t) => sum + (t.prRunnerMs ?? 0), 0) / 60_000,
		p90MainIdleMs: percentile(
			trips.flatMap((t) =>
				t.mainUnoccupiedMs === null ? [] : [t.mainUnoccupiedMs],
			),
			0.9,
		),
		p90MainMs: percentile(
			trips.flatMap((t) => (t.mainMs === null ? [] : [t.mainMs])),
			0.9,
		),
		p90ProductionMs: percentile(
			trips.flatMap((t) => (t.productionMs === null ? [] : [t.productionMs])),
			0.9,
		),
		unverified: trips.length - durations.length,
		p90VerifiedMs: percentile(durations, 0.9),
		metTarget: trips.length === 100 && onTime >= 90,
	}
}

export function compareReceipt(
	receipt: Receipt,
	preparations: ReadonlyArray<Preparation>,
) {
	const suite = receipt.target.replace(/^test-/, '')
	const sameTask = preparations.filter(
		(p) => p.suite === suite && p.shard === receipt.shard,
	)
	const matching = sameTask
		.filter((p) => p.tree === receipt.tree)
		.sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt))
	const controls = matching.filter(
		(p) =>
			p.fresh &&
			p.tasks?.length &&
			p.tasks.every(
				(t) =>
					t.cacheStatus === 'cache-miss' &&
					receipt.tasks.some((r) => t.taskId === r.taskId && t.hash === r.hash),
			),
	)
	const rows = receipt.tasks.map((t) => {
		const offered = matching.filter(
			(p) =>
				!p.fresh &&
				p.outcome === 'pass' &&
				p.tasks.some(
					(item) =>
						item.taskId === t.taskId &&
						item.hash === t.hash &&
						item.status === 0,
				),
		)
		const write = offered
			.map((p) => p.uploads?.[t.hash])
			.find((row) => row?.result === 'uploaded')
		return {
			matched: !!offered.length,
			uploaded: !!write,
			late: !!write && Date.parse(write.at) > Date.parse(t.startTime),
			hit: t.cacheStatus === 'remote-cache-hit',
		}
	})
	const count = (key: keyof (typeof rows)[number]) =>
		rows.filter((row) => row[key]).length
	const tests = receipt.tests
	// A later pass must not obscure a real failure or an earlier disagreement.
	const failed = controls.some(
		(p) => p.tasks.some((t) => t.status !== 0) || p.tests?.failures,
	)
	const complete = controls.filter(
		(p) =>
			p.outcome === 'pass' &&
			p.tasks.length === receipt.tasks.length &&
			(suite === 'typecheck' || (tests && p.tests)),
	)
	const mismatch = complete.some(
		({ tests: reference }) =>
			suite !== 'typecheck' &&
			(tests?.ids !== reference?.ids ||
				tests?.results !== reference?.results ||
				tests?.count !== reference?.count ||
				tests?.skipped !== reference?.skipped ||
				tests?.retries !== reference?.retries),
	)
	const comparison =
		receipt.tasks.some((task) => task.status !== 0) || tests?.failures
			? 'failed'
			: failed || mismatch
				? 'mismatch'
				: !complete.length
					? 'missing'
					: 'matched'
	return {
		run: receipt.run,
		attempt: receipt.attempt,
		pr: receipt.pr,
		tree: receipt.tree,
		target: receipt.target,
		shard: receipt.shard,
		expected: rows.length,
		matched: count('matched'),
		uploaded: count('uploaded'),
		late: count('late'),
		remoteHits: count('hit'),
		restoredAfterUpload: rows.filter(
			(row) => row.hit && row.uploaded && !row.late,
		).length,
		actualTaskMs: receipt.tasks.reduce(
			(sum, t) => sum + Date.parse(t.endTime) - Date.parse(t.startTime),
			0,
		),
		comparison,
		differentTree: !!sameTask.length && !matching.length,
	}
}

// One PR can have several commits, attempts and shards. Include it once,
// and only after every on-time upload that CI restored has a fresh control.
export function cachePilot(
	checks: ReadonlyArray<ReturnType<typeof compareReceipt>>,
) {
	const touched = new Set<number>()
	const incomplete = new Set<number>()
	let missing = 0
	let unsafe = false
	for (const row of checks) {
		if (row.comparison === 'mismatch' || row.comparison === 'failed')
			unsafe = true
		if (!row.restoredAfterUpload) continue
		if (row.comparison === 'missing') missing++
		if (!row.pr || !Number.isSafeInteger(row.pr) || row.pr < 1) continue
		touched.add(row.pr)
		if (row.comparison !== 'matched') incomplete.add(row.pr)
	}
	const verified = touched.size - incomplete.size
	return {
		pullRequests: touched.size,
		verified,
		missingControls: missing,
		unsafe,
		readyForReview: verified >= 30 && !unsafe && missing === 0,
	}
}

export function readLogs(paths: Array<string>) {
	const receipts = new Map<string, Receipt>()
	const phases = new Map<string, Array<number>>()
	const observed = new Set<string>()
	let failures = 0
	for (const path of new Set(paths.map((path) => resolve(path)))) {
		for (const line of readFileSync(path, 'utf8').split('\n')) {
			const match = /\bKODY_(CI_CACHE|RELEASE_PHASE) (\{.*\})\s*$/.exec(line)
			if (!match) continue
			const row = JSON.parse(match[2]!)
			// Repeated downloads can include the same log. A retry, even in the
			// same job, has its own timings and must not erase an earlier failure.
			if (match[1] === 'CI_CACHE' && row.run && row.tree && row.tasks?.length)
				receipts.set(JSON.stringify(row), row)
			if (
				match[1] === 'RELEASE_PHASE' &&
				typeof row.phase === 'string' &&
				Number.isFinite(row.ms)
			) {
				// A job log and a run log have different prefixes but share the
				// original Actions timestamp. Equal durations alone mean nothing.
				const stamp = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/.exec(
					line.slice(0, match.index),
				)?.[0]
				if (stamp) {
					const key = stamp + ' ' + match[0].trimEnd()
					if (observed.has(key)) continue
					observed.add(key)
				}
				if (!row.ok) failures++
				const values = phases.get(row.phase) ?? []
				values.push(row.ms)
				phases.set(row.phase, values)
			}
		}
	}
	return {
		receipts: [...receipts.values()],
		failures,
		phases: Object.fromEntries(
			[...phases].map(([phase, values]) => [
				phase,
				{
					samples: values.length,
					p50Ms: percentile(values, 0.5),
					p90Ms: percentile(values, 0.9),
				},
			]),
		),
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const directory = '.tmp/ci-preparation'
	const preparations: Array<Preparation> = existsSync(directory)
		? readdirSync(directory)
				.filter((name) => name.endsWith('.json'))
				.map((name) => JSON.parse(readFileSync(join(directory, name), 'utf8')))
		: []
	const root = timelineFolder()
	const trips = requestIds(root).map((id) =>
		summarizeTrip(eventsFor(root, id).events()),
	)
	const { receipts, phases, failures } = readLogs(process.argv.slice(2))
	const checks = receipts.map((receipt) =>
		compareReceipt(receipt, preparations),
	)
	const pilot = cachePilot(checks)
	const failedPreparations = preparations.filter(
		(p) => p.outcome === 'failed',
	).length
	console.log(
		JSON.stringify(
			{
				delivery: deliverySummary(trips),
				candidate: { phases, failures },
				pilot,
				checks,
				failedPreparations,
				investigate:
					pilot.unsafe ||
					pilot.missingControls > 0 ||
					failures > 0 ||
					failedPreparations > 0,
			},
			null,
			2,
		),
	)
	if (pilot.unsafe) process.exitCode = 1
}
