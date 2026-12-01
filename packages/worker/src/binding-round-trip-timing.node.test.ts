import { expect, test } from 'vitest'
import {
	getRequestContext,
	runWithRequestContext,
} from '#worker/request-context.ts'
import {
	beginRoundTrip,
	roundTripServerTiming,
	roundTripTraceHeader,
	timeBindingCalls,
} from './binding-round-trip-timing.ts'

function tick() {
	return new Promise((resolve) => setTimeout(resolve, 1))
}

async function roundTrip(binding: string | null) {
	const settle = beginRoundTrip(binding)
	await tick()
	settle()
}

test('parallel round trips share a level and sequential ones add depth', async () => {
	const request = new Request('https://kody.test/_serverFn/x')
	await runWithRequestContext(request, async () => {
		await Promise.all([roundTrip(null), roundTrip(null), roundTrip('RUN_LOG')])
		await roundTrip(null)
		await roundTrip('JOBS')
	})
	const totals = getRequestContext(request)?.roundTrips
	expect(totals?.depth).toBe(3)
	expect(totals?.d1Depth).toBe(2)
	const header = roundTripServerTiming(totals)
	expect(header).toEqual([
		{ name: 'depth', durationMs: 0, desc: '3' },
		{ name: 'd1-depth', durationMs: 0, desc: '2' },
		{ name: 'binding-JOBS', durationMs: expect.any(Number), desc: '1' },
		{ name: 'binding-RUN_LOG', durationMs: expect.any(Number), desc: '1' },
	])
})

test('a timed stub returns its results unchanged and records the call', async () => {
	const request = new Request('https://kody.test/_serverFn/y')
	const stub = {
		label: 'stub',
		async summarize(value: number) {
			await tick()
			return value * 2
		},
	}
	const result = await runWithRequestContext(request, () =>
		timeBindingCalls('RUN_LOG', stub).summarize(21),
	)
	expect(result).toBe(42)
	expect(
		getRequestContext(request)?.roundTrips?.bindings.get('RUN_LOG')?.calls,
	).toBe(1)
	expect(timeBindingCalls('RUN_LOG', stub)).toBe(stub)
})

test('the trace header names the deepest chain, not parallel side calls', async () => {
	const request = new Request('https://kody.test/_serverFn/z')
	await runWithRequestContext(request, async () => {
		await Promise.all([roundTrip(null), roundTrip('RUN_LOG')])
		const settle = beginRoundTrip('JOBS', () => 'JOBS.listJobsForUser')
		await tick()
		settle()
	})
	const totals = getRequestContext(request)?.roundTrips
	expect(totals?.chain.map((step) => step.label)).toEqual([
		expect.stringMatching(/^(D1|RUN_LOG)$/),
		'JOBS.listJobsForUser',
	])
	expect(roundTripTraceHeader(totals)).toMatch(
		/^depth=2; ms=\d+; chain="(D1|RUN_LOG) \d+ms > JOBS\.listJobsForUser \d+ms"$/,
	)
	expect(roundTripTraceHeader(undefined)).toBe('depth=0; ms=0; chain=""')
})
