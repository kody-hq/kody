import { expect, test } from 'vitest'
import type { RunRecord } from '#worker/run-records/types.ts'
import { formatRunRecord } from './shared.ts'

function run(overrides: Partial<RunRecord>): RunRecord {
	return {
		id: 'run-1',
		surface: 'execute',
		status: 'success',
		name: null,
		packageId: null,
		kodyId: null,
		sourceId: null,
		publishedCommit: null,
		storageId: null,
		jobId: null,
		workflowId: null,
		invocationId: null,
		sessionId: null,
		idempotencyKey: null,
		parentRunId: null,
		startedAt: '2026-01-01T00:00:00.000Z',
		finishedAt: '2026-01-01T00:00:01.000Z',
		durationMs: 1000,
		errorName: null,
		errorMessage: null,
		errorTriage: null,
		triageNote: null,
		triagedAt: null,
		triagedBy: null,
		startedBy: null,
		metadata: {},
		logCount: 0,
		...overrides,
	}
}

test('runGet adds ranOn to execute runs in the execute response shape', () => {
	expect(formatRunRecord(run({})).metadata.ranOn).toEqual({
		kind: 'cloud',
		id: 'cloud',
		name: 'Kody cloud',
		attempts: [],
		fellBackToCloud: false,
	})
	const executionContext = {
		id: 'ec_box',
		name: 'build-box',
		yours: true,
		attempts: [{ target: 'ec_box', name: 'build-box', outcome: 'ran' }],
		fellBackToCloud: false,
	}
	const formatted = formatRunRecord(run({ metadata: { executionContext } }))
	expect(formatted.metadata).toEqual({
		executionContext,
		ranOn: { kind: 'context', ...executionContext },
	})
	const skipped = {
		id: null,
		name: null,
		attempts: [
			{
				target: 'ec_box',
				name: 'build-box',
				outcome: 'skipped',
				reason: 'no_lan',
			},
		],
		fellBackToCloud: true,
	}
	expect(
		formatRunRecord(run({ metadata: { executionContext: skipped } })).metadata
			.ranOn,
	).toEqual({
		kind: 'cloud',
		id: 'cloud',
		name: 'Kody cloud',
		attempts: skipped.attempts,
		fellBackToCloud: true,
	})
})

test.each(['job', 'subscription', 'webhook', 'workflow'] as const)(
	'run history adds ranOn to %s records',
	(surface) => {
		const machine = { id: 'ec_box', name: 'build-box' }
		const attempts = [{ target: machine.id, outcome: 'offline' }]
		const cloud = {
			kind: 'cloud',
			id: 'cloud',
			name: 'Kody cloud',
			attempts: [],
			fellBackToCloud: false,
		}
		expect(formatRunRecord(run({ surface })).metadata.ranOn).toEqual(cloud)
		expect(
			formatRunRecord(run({ surface, metadata: { executionContext: machine } }))
				.metadata.ranOn,
		).toEqual({
			kind: 'context',
			...machine,
			attempts: [],
			fellBackToCloud: false,
		})
		const executionContext = { ...machine, attempts, fellBackToCloud: true }
		expect(
			formatRunRecord(run({ surface, metadata: { executionContext } })).metadata
				.ranOn,
		).toEqual({ ...cloud, attempts, fellBackToCloud: true })
	},
)

test('run history reports Local CLI for local execute runs instead of cloud', () => {
	const formatted = formatRunRecord(
		run({
			metadata: {
				ranOn: { kind: 'local', id: 'local', name: 'Local CLI' },
			},
		}),
	)
	expect(formatted.metadata.ranOn).toEqual({
		kind: 'local',
		id: 'local',
		name: 'Local CLI',
	})
})

test('run history leaves package app metadata unchanged', () => {
	expect(
		formatRunRecord(run({ surface: 'app_fetch', metadata: {} })).metadata,
	).toEqual({})
})
