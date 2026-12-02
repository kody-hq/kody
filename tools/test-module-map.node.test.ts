import { expect, test } from 'vitest'
import {
	capPrePushTests,
	prePushTestDistance,
	selectObservedTests,
} from './test-module-map.ts'

const runLog = 'packages/worker/src/run-records/run-log-do.ts'

test('prePushTestDistance ranks pushed tests, same-named tests, then directory steps', () => {
	const pushed = [
		runLog,
		'packages/worker/src/run-records/run-state.node.test.ts',
	]
	expect(
		prePushTestDistance(
			'packages/worker/src/run-records/run-state.node.test.ts',
			pushed,
		),
	).toBe(0)
	expect(
		prePushTestDistance(
			'packages/worker/src/run-records/run-log-do.workers.test.ts',
			pushed,
		),
	).toBe(1)
	expect(
		prePushTestDistance(
			'packages/worker/src/run-records/run-records.workers.test.ts',
			pushed,
		),
	).toBe(2)
	expect(
		prePushTestDistance(
			'packages/worker/src/mcp/tools/search.workers.test.ts',
			pushed,
		),
	).toBe(5)
	expect(
		prePushTestDistance('packages/worker/src/run-log-do.workers.test.ts', [
			runLog,
		]),
	).toBe(3)
})

test('capPrePushTests keeps the closest tests and reports the rest as skipped', () => {
	const selected = [
		'packages/worker/src/mcp/tools/search.workers.test.ts',
		'packages/worker/src/run-records/run-records.workers.test.ts',
		'packages/worker/src/app/home.workers.test.ts',
		'packages/worker/src/run-records/run-log-do.workers.test.ts',
	]
	expect(capPrePushTests({ selected, pushed: [runLog], cap: 2 })).toEqual({
		run: [
			'packages/worker/src/run-records/run-log-do.workers.test.ts',
			'packages/worker/src/run-records/run-records.workers.test.ts',
		],
		skipped: [
			'packages/worker/src/app/home.workers.test.ts',
			'packages/worker/src/mcp/tools/search.workers.test.ts',
		],
	})
	expect(
		capPrePushTests({ selected, pushed: [runLog], cap: 10 }).skipped,
	).toEqual([])
})

test('selectObservedTests picks tests that loaded a pushed path, plus unmapped tests', () => {
	const observed = new Map<string, ReadonlySet<string>>([
		['a.workers.test.ts', new Set(['a.workers.test.ts', runLog])],
		['b.workers.test.ts', new Set(['b.workers.test.ts', 'b.ts'])],
	])
	expect(
		selectObservedTests({
			observed,
			testFiles: [
				'a.workers.test.ts',
				'b.workers.test.ts',
				'new.workers.test.ts',
			],
			changed: new Set([runLog]),
		}),
	).toEqual({
		selected: ['a.workers.test.ts', 'new.workers.test.ts'],
		unmapped: ['new.workers.test.ts'],
	})
})
