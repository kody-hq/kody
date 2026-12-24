import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import {
	cachePilot,
	compareReceipt,
	deliverySummary,
	readLogs,
} from './ship-metrics.ts'
import { summarizeTrip } from './ship-timeline.ts'
import { summarizeTests } from './test-evidence.ts'

const tests = summarizeTests(
	new Map([['case', { state: 'passed', retries: 0 }]]),
)
const at = (n: number) => new Date(n * 1000).toISOString()
const task = {
	taskId: 'worker:test-node',
	hash: '1234',
	status: 0,
	startTime: at(10),
	endTime: at(11),
	cacheStatus: 'remote-cache-hit' as const,
}
const ci = {
	tree: 'tree',
	target: 'test-node',
	shard: '1/2',
	tests,
	run: '42',
	tasks: [task],
}
const preparation = {
	tree: 'tree',
	suite: 'node',
	shard: '1/2',
	tests,
	tasks: [{ ...task, cacheStatus: 'cache-miss' as const }],
	fresh: false,
	outcome: 'pass',
	endedAt: at(15),
	uploads: { '1234': { result: 'uploaded', at: at(14) } },
}
const control = { ...preparation, fresh: true }

test('an overlapping log download does not hide failed checks before a retry', () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-log-'))
	const path = join(dir.path, 'attempts.log')
	const rows = [
		{ ...ci, attempt: '1', tasks: [{ ...task, status: 1 }] },
		{ ...ci, attempt: '1' },
		{ ...ci, attempt: '2' },
	]
	writeFileSync(
		path,
		rows.map((r) => 'Validate KODY_CI_CACHE ' + JSON.stringify(r)).join('\n'),
	)
	const { receipts } = readLogs([path, path])
	expect(receipts).toEqual(rows)
	expect(receipts.map((r) => compareReceipt(r, [control]).comparison)).toEqual([
		'failed',
		'matched',
		'matched',
	])
})

test('overlapping release logs count the same phase once and preserve separate attempts', () => {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'ship-log-'))
	const full = join(dir.path, 'full.log')
	const job = join(dir.path, 'job.log')
	const failure = 'KODY_RELEASE_PHASE {"phase":"publish","ms":100,"ok":false}'
	const retry = 'KODY_RELEASE_PHASE {"phase":"publish","ms":250,"ok":true}'
	const first = '2026-03-04T15:30:12.1234567Z ' + failure
	const second = '2026-03-04T15:30:12.1234568Z ' + failure
	writeFileSync(full, 'Deploy\tRelease\t' + first + '\r\n' + second)
	writeFileSync(
		job,
		[first, second, at(30) + ' ' + retry, retry, retry].join('\n'),
	)
	expect(readLogs([full, full, job, job])).toMatchObject({
		failures: 2,
		phases: { publish: { samples: 5, p50Ms: 250 } },
	})
})

test('a late upload, key match and actual restore are three separate observations', () => {
	const missed = { ...ci, tasks: preparation.tasks }
	expect(compareReceipt(missed, [preparation])).toMatchObject({
		expected: 1,
		matched: 1,
		late: 1,
		uploaded: 1,
		remoteHits: 0,
		comparison: 'missing',
	})
	expect(
		compareReceipt(ci, [{ ...preparation, tree: 'another' }]),
	).toMatchObject({
		differentTree: true,
		matched: 0,
		remoteHits: 1,
		comparison: 'missing',
	})
	expect(compareReceipt(ci, [preparation, control])).toMatchObject({
		comparison: 'matched',
		remoteHits: 1,
	})
	expect(
		compareReceipt(ci, [{ ...control, tests: { ...tests, ids: 'other' } }])
			.comparison,
	).toBe('mismatch')
	expect(
		compareReceipt(ci, [{ ...control, tests: { ...tests, retries: 1 } }])
			.comparison,
	).toBe('mismatch')
	const failed = {
		...control,
		outcome: 'failed',
		tasks: control.tasks.map((t) => ({ ...t, status: 1 })),
	}
	expect(compareReceipt(ci, [failed, control]).comparison).toBe('mismatch')
	expect(
		compareReceipt(ci, [
			control,
			{ ...control, tests: { ...tests, skipped: 1 } },
		]).comparison,
	).toBe('mismatch')
	expect(compareReceipt(ci, [{ ...failed, tasks: [] }]).comparison).toBe(
		'missing',
	)
	expect(compareReceipt(ci, [{ ...control, tasks: [task] }]).comparison).toBe(
		'missing',
	)
	expect(
		compareReceipt(ci, [{ ...control, outcome: 'failed' }]).comparison,
	).toBe('missing')
})

test('the pilot counts distinct PRs with timely restores and complete independent controls', () => {
	const early = {
		...preparation,
		uploads: { '1234': { result: 'uploaded', at: at(9) } },
	}
	const checks = Array.from({ length: 30 }, (_, i) =>
		compareReceipt({ ...ci, pr: i + 1 }, [early, control]),
	)
	const duplicate = { ...checks[0]!, attempt: '2' }
	expect(cachePilot([...checks.slice(0, 29), duplicate]).readyForReview).toBe(
		false,
	)
	expect(cachePilot([...checks, duplicate])).toMatchObject({
		verified: 30,
		readyForReview: true,
	})
	expect(
		cachePilot([...checks, compareReceipt({ ...ci, pr: 1 }, [early])]),
	).toMatchObject({ verified: 29, missingControls: 1, readyForReview: false })
	expect(
		cachePilot([...checks, { ...duplicate, comparison: 'mismatch' }]),
	).toMatchObject({ unsafe: true, readyForReview: false })
	expect(
		cachePilot([
			compareReceipt({ ...ci, pr: 1 }, [preparation, control]),
			compareReceipt(ci, [early, control]),
		]).pullRequests,
	).toBe(0)
})

test('the last hundred requests include cold starts, failures and missing page checks', () => {
	const trips = Array.from({ length: 100 }, (_, i) =>
		summarizeTrip([
			{ kind: 'request', at: at(i) },
			...(i < 90 ? [{ kind: 'live', at: at(i + 599) }] : []),
		]),
	)
	expect(deliverySummary(trips.slice(0, 99)).metTarget).toBe(false)
	expect(deliverySummary(trips)).toMatchObject({
		requests: 100,
		onTime: 90,
		cold: 100,
		unverified: 10,
		metTarget: true,
	})
	expect(
		deliverySummary([
			...trips,
			summarizeTrip([{ kind: 'request', at: at(100) }]),
		]),
	).toMatchObject({ onTime: 89, metTarget: false })
})
