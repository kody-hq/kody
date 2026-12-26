import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { browserWeights } from './browser-weights.ts'
import {
	checkKey,
	compareProvider,
	pickContext,
	validateAssignment,
	shadowResult,
} from './check-provider.ts'
import { summarizeTests } from './test-evidence.ts'

const offer = {
	context: 'fast',
	image: 'ubuntu-24.04-x64',
	approved: true,
	disposable: true,
	slots: 1,
	queueMs: 1,
	setupMs: 1,
	runMs: 10,
	returnMs: 2,
	cents: 0,
}
const snapshot = {
	head: '1'.repeat(40),
	base: '2'.repeat(40),
	tree: '3'.repeat(40),
	lock: '4'.repeat(40),
	workflow: '5'.repeat(40),
	node: '26.15.1',
}
const now = 1_798_092_640_000
const request = {
	...snapshot,
	suite: 'e2e' as const,
	shard: '2/4',
	expectedIds: 'a'.repeat(64),
	deadline: now + 10_000,
}
const plan = { offers: [offer], request, maxCents: 0, githubMs: 20 }

test('a named Kody command accepts only one fixed check key', () => {
	const spec = JSON.parse(
		readFileSync('tools/ci/kody-ci-shadow.json', 'utf8'),
	) as {
		name: string
		timeoutMs: number
		args: Array<Array<string | { pattern: string }>>
	}
	for (const [suite, shard] of [
		['node', '1/2'],
		['e2e', '4/4'],
	] as const) {
		const choice = pickContext(
			{ ...plan, request: { ...request, suite, shard } },
			now,
		)
		if (choice.route !== 'shadow') throw new Error('Missing assignment')
		expect(choice.command.capability).toBe(spec.name)
		expect(choice.command.timeoutMs).toBeLessThanOrEqual(spec.timeoutMs)
		expect(choice.command.timeoutMs).toBe(request.deadline - now)
		const matches = (args: Array<string>) =>
			spec.args.some(
				(shape) =>
					shape.length === args.length &&
					shape.every((rule, i) =>
						typeof rule === 'string'
							? args[i] === rule
							: new RegExp('^(?:' + rule.pattern + ')$', 'u').test(args[i]!),
					),
			)
		expect(matches(choice.command.args)).toBe(true)
		expect(matches(['deploy'])).toBe(false)
		expect(matches([...choice.command.args, '--publish'])).toBe(false)
	}
})

test('keep GitHub if the alternative is full, slow, costly or incompatible', () => {
	for (const override of [
		{ slots: 0 },
		{ cents: 1 },
		{ approved: false },
		{ disposable: false },
		{ image: 'macos' },
		{ queueMs: 10 },
		{ returnMs: 20 },
		{ setupMs: -1 },
	]) {
		expect(
			pickContext({ ...plan, offers: [{ ...offer, ...override }] }, now).route,
		).toBe('github')
	}
	expect(
		pickContext(
			{ ...plan, offers: [{ ...offer, context: 'slow', setupMs: 3 }, offer] },
			now,
		),
	).toMatchObject({ context: 'fast' })
	expect(pickContext(plan, now + 9999).route).toBe('github')
	expect(pickContext(plan, now - 30 * 60_000).route).toBe('github')
})

test.each([
	['node', '01/2'],
	['node', '1/02'],
	['e2e', '04/4'],
	['e2e', '2/04'],
] as const)(
	'rejects a %s shard the named command cannot accept (%s)',
	(suite, shard) => {
		const invalid = { ...request, suite, shard }
		expect(() => checkKey(invalid)).toThrow(/shard/i)
		expect(() => pickContext({ ...plan, request: invalid }, now)).toThrow(
			/shard/i,
		)
	},
)

test('a moved base, new workflow, expired request or unrelated task invalidates the assignment', () => {
	const key = checkKey(request)
	validateAssignment(key, request, snapshot, now)
	for (const field of Object.keys(snapshot))
		expect(() =>
			validateAssignment(
				key,
				request,
				{ ...snapshot, [field]: 'changed' },
				now,
			),
		).toThrow('mismatched')
	expect(() =>
		validateAssignment(key, request, snapshot, request.deadline),
	).toThrow('Stale')
	expect(() => checkKey({ ...request, shard: '2/3' })).toThrow('4-way')
	expect(checkKey({ ...request, deadline: now + 90_000 })).toBe(key)
	expect(checkKey({ ...request, shard: '1/4' })).not.toBe(key)
})

test('only a timely fresh receipt for this exact assignment is comparable', () => {
	const tests = {
		...summarizeTests(new Map([['ok', { state: 'passed', retries: 0 }]])),
		ids: request.expectedIds,
	}
	const task = {
		taskId: 'worker:test-e2e',
		status: 0,
		cacheStatus: 'cache-miss' as const,
		hash: '1234',
		startTime: new Date(now).toISOString(),
		endTime: new Date(now + 1).toISOString(),
	}
	const pass = {
		...request,
		fresh: true,
		outcome: 'pass',
		tests,
		tasks: [task],
	}
	expect(shadowResult(request, pass, now + 2)).toMatchObject({
		key: checkKey(request),
		tests,
	})
	for (const change of [
		{ tree: '0'.repeat(40) },
		{ suite: 'node' as const },
		{ shard: '1/4' },
		{ fresh: false },
		{ outcome: 'failed' },
		{ tests: undefined },
		{ tests: { ...tests, ids: 'b'.repeat(64) } },
		{ tests: { ...tests, failures: 1 } },
		{ tests: { ...tests, skipped: 1 } },
		{ tasks: [] },
		{ tasks: [{ ...task, status: 1 }] },
		{ tasks: [{ ...task, taskId: 'worker:test-node' }] },
		{ tasks: [{ ...task, cacheStatus: 'remote-cache-hit' as const }] },
	])
		expect(() =>
			shadowResult(request, { ...pass, ...change }, now + 10),
		).toThrow('shadow result')
	expect(() => shadowResult(request, pass, request.deadline + 1)).toThrow(
		'Late',
	)
})

test('a pilot needs 30 independent changes, full outcomes, real budget headroom and a faster gate or lower peak demand', () => {
	const tests = summarizeTests(
		new Map([['ok', { state: 'passed', retries: 0 }]]),
	)
	const task = {
		taskId: 'worker:test-e2e',
		status: 0,
		cacheStatus: 'cache-miss' as const,
		hash: '1234',
		startTime: new Date(now).toISOString(),
		endTime: new Date(now + 1).toISOString(),
	}
	const samples = Array.from({ length: 30 }, (_, i) => {
		const req = {
			...request,
			tree: (i + 1).toString(16).padStart(40, '0'),
			expectedIds: tests.ids,
		}
		return {
			request: req,
			github: {
				tree: req.tree,
				target: 'test-e2e',
				shard: req.shard,
				tests,
				tasks: [task],
			},
			shadow: { key: checkKey(req), finishedAt: now + 1, tasks: [task], tests },
			githubMs: 600000,
			otherMs: 460000,
			returnedMs: 100000,
			verdictMs: 20000,
			runnerMs: 1_000_000,
			replaceableMs: 100000,
			cents: 1,
			peak: i < 10,
			cold: i === 0,
		}
	})
	const first = samples[0]!
	expect(
		compareProvider({ samples: [...samples, first], maxCents: 30 }),
	).toMatchObject({
		changes: 30,
		cents: 30,
		meetsPilotTargets: true,
		projectedP90Ms: 480000,
	})
	expect(compareProvider({ samples, maxCents: 29 }).meetsPilotTargets).toBe(
		false,
	)
	const blocked = samples.map((s) => ({ ...s, otherMs: 580000 }))
	expect(
		compareProvider({ samples: blocked, maxCents: 30 }).meetsPilotTargets,
	).toBe(false)
	const freed = blocked.map((s) => ({ ...s, replaceableMs: 250000 }))
	expect(
		compareProvider({ samples: freed, maxCents: 30 }).meetsPilotTargets,
	).toBe(true)
	expect(
		compareProvider({
			samples: freed.map((s) => ({ ...s, returnedMs: 600000 })),
			maxCents: 30,
		}).meetsPilotTargets,
	).toBe(false)
	expect(
		compareProvider({
			samples: [{ ...first, shadow: undefined }, ...samples.slice(1)],
			maxCents: 30,
		}),
	).toMatchObject({ changes: 29, missing: 1, meetsPilotTargets: false })
	for (const change of [
		{ key: 'wrong' },
		{ finishedAt: request.deadline + 1 },
		{ tests: { ...tests, retries: 1 } },
		{ tasks: [{ ...task, status: 1 }] },
		{ tests: { ...tests, results: 'wrong' } },
	]) {
		const broken = { ...first, shadow: { ...first.shadow, ...change } }
		expect(
			compareProvider({ samples: [broken, ...samples.slice(1)], maxCents: 30 }),
		).toMatchObject({ changes: 29, disagreements: 1, meetsPilotTargets: false })
	}
})

test('IDs, skips, failures and retries are comparable independently of completion order', () => {
	const tests = new Map([
		['second', { state: 'passed', retries: 1 }],
		['first', { state: 'skipped', retries: 0 }],
	])
	const original = summarizeTests(tests)
	expect(original).toEqual(summarizeTests(new Map([...tests].reverse())))
	expect(original).toMatchObject({
		failures: 0,
		skipped: 1,
		retries: 1,
		count: 2,
	})
	tests.set('second', { state: 'failed', retries: 1 })
	expect(summarizeTests(tests).results).not.toBe(original.results)
	expect(summarizeTests(tests).ids).toBe(original.ids)
	tests.delete('second')
	expect(summarizeTests(tests).ids).not.toBe(original.ids)
})

test('browser timing uses the last five complete runs and rejects duplicate fixtures', () => {
	const runs = [99, 4, 2, 3, 7, 1].map((n) => ({
		shards: [1, 2, 3, 4].map((i) => ({ groups: { [`${i}.spec.ts`]: i * n } })),
	}))
	expect(browserWeights(runs)['1.spec.ts']).toBe(3)
	expect(() => browserWeights(runs.slice(2))).toThrow('five')
	runs[1]!.shards[0] = runs[1]!.shards[1]!
	expect(() => browserWeights(runs)).toThrow('duplicate')
})
