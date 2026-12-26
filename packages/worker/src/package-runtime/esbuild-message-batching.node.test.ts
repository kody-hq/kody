import { expect, test } from 'vitest'
import {
	batchEsbuildMessagesOfBuildWithPlugin,
	createEsbuildMessageScheduler,
	esbuildMessageSchedulerKey,
	type EsbuildMessageScheduler,
} from './esbuild-message-batching.ts'

function createClock() {
	const timers: Array<() => void> = []
	const microtasks: Array<() => void> = []
	let timersSet = 0
	return {
		clock: {
			setTimeout(callback: () => void) {
				timersSet += 1
				timers.push(callback)
			},
			queueMicrotask(callback: () => void) {
				microtasks.push(callback)
			},
		},
		get timersSet() {
			return timersSet
		},
		get timersWaiting() {
			return timers.length
		},
		runMicrotasks() {
			while (microtasks.length > 0) microtasks.shift()!()
		},
		/** One event loop turn: the oldest timer, then every microtask. */
		runTurn() {
			timers.shift()?.()
			while (microtasks.length > 0) microtasks.shift()!()
		},
		runAll() {
			this.runMicrotasks()
			while (timers.length > 0) this.runTurn()
		},
	}
}

/**
 * One esbuild build as the scheduler sees it: esbuild asks for the build's
 * send functions once, and every send reaches the message hop before it
 * returns.
 */
function startBuild(
	scheduler: EsbuildMessageScheduler,
	input: { batch: boolean; delivered: Array<string>; name: string },
) {
	const plugin = { name: 'made-for-this-build' }
	if (input.batch) scheduler.batchBuildWithPlugin(plugin)
	const hop = (message: string) =>
		scheduler.schedule(() => {
			input.delivered.push(`${input.name}:${message}`)
		})
	const [sendRequest, sendResponse] = scheduler.sendsForBuild(
		{ plugins: [{ name: 'shared-by-every-build' }, plugin] },
		hop,
		hop,
	)
	return { sendRequest, sendResponse, hop }
}

test('a build that did not ask for batching keeps its own send functions and one timer for each message', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const delivered: Array<string> = []
	const build = startBuild(scheduler, { batch: false, delivered, name: 'a' })
	// The very functions esbuild made: nothing stands between it and the hop.
	expect(build.sendRequest).toBe(build.hop)
	expect(build.sendResponse).toBe(build.hop)
	for (let index = 0; index < 10; index += 1) build.sendResponse(`${index}`)
	fake.runMicrotasks()
	expect(delivered).toEqual([])
	expect(fake.timersSet).toBe(10)
	fake.runTurn()
	expect(delivered).toEqual(['a:0'])
	fake.runAll()
	expect(delivered).toEqual(
		Array.from({ length: 10 }, (_, index) => `a:${index}`),
	)
})

test('builds without plugins, and messages outside any build, take a timer each', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const send = () => {}
	for (const options of [undefined, null, {}, { plugins: 'no' }, 'text']) {
		expect(scheduler.sendsForBuild(options, send, send)).toEqual([send, send])
	}
	const delivered: Array<number> = []
	scheduler.schedule(() => delivered.push(1))
	fake.runMicrotasks()
	expect(delivered).toEqual([])
	fake.runAll()
	expect(delivered).toEqual([1])
})

test('a batched build delivers from microtasks, in order, and yields to the event loop', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const delivered: Array<string> = []
	const plugin = {}
	scheduler.batchBuildWithPlugin(plugin)
	// esbuild sends the next message from inside the previous delivery.
	const [, sendResponse] = scheduler.sendsForBuild(
		{ plugins: [plugin] },
		() => {},
		(index: number) =>
			scheduler.schedule(() => {
				delivered.push(`${index}`)
				if (index < 9) sendResponse(index + 1)
			}),
	)
	sendResponse(0)
	expect(delivered).toEqual([])
	fake.runMicrotasks()
	expect(delivered).toEqual(['0', '1', '2', '3'])
	expect(fake.timersSet).toBe(1)
	fake.runTurn()
	expect(delivered).toEqual(['0', '1', '2', '3', '4', '5', '6', '7'])
	fake.runAll()
	expect(delivered).toHaveLength(10)
	expect(fake.timersSet).toBe(2)
})

test('messages queued together are capped per turn too', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const delivered: Array<string> = []
	const build = startBuild(scheduler, { batch: true, delivered, name: 'a' })
	for (let index = 0; index < 10; index += 1) build.sendResponse(`${index}`)
	fake.runMicrotasks()
	expect(delivered).toEqual(['a:0', 'a:1', 'a:2', 'a:3'])
	// Nothing more is delivered however many microtasks run: a timer is due.
	fake.runMicrotasks()
	expect(delivered).toHaveLength(4)
	fake.runAll()
	expect(delivered).toEqual(
		Array.from({ length: 10 }, (_, index) => `a:${index}`),
	)
	expect(fake.timersSet).toBe(2)
})

test('two overlapping builds, one batched and one not: each is delivered its own way and in its own order', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const delivered: Array<string> = []
	const plain = startBuild(scheduler, {
		batch: false,
		delivered,
		name: 'plain',
	})
	const batched = startBuild(scheduler, {
		batch: true,
		delivered,
		name: 'batched',
	})
	// Sent alternately, the plain build's first.
	for (let index = 0; index < 6; index += 1) {
		plain.sendResponse(`${index}`)
		batched.sendResponse(`${index}`)
		// The request function of each build is told apart the same way.
		plain.sendRequest(`request-${index}`)
		batched.sendRequest(`request-${index}`)
	}
	// One timer for each of the plain build's twelve messages, as without
	// any batched build in the isolate.
	expect(fake.timersSet).toBe(12)
	fake.runMicrotasks()
	// Only the batched build's messages left from the microtask, up to the
	// turn limit; none of the plain build's did.
	expect(delivered).toEqual([
		'batched:0',
		'batched:request-0',
		'batched:1',
		'batched:request-1',
	])
	fake.runAll()
	const of = (name: string) =>
		delivered.filter((entry) => entry.startsWith(`${name}:`))
	const sent = (name: string) =>
		Array.from({ length: 6 }, (_, index) => [
			`${name}:${index}`,
			`${name}:request-${index}`,
		]).flat()
	expect(of('plain')).toEqual(sent('plain'))
	expect(of('batched')).toEqual(sent('batched'))
	// Twelve plain timers and the batched build's turns (12 messages, 4 a turn).
	expect(fake.timersSet).toBe(12 + 2)
})

test('a plain build that starts while a batched one is running is never batched, and the reverse', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const delivered: Array<string> = []
	const first = startBuild(scheduler, { batch: true, delivered, name: 'first' })
	first.sendResponse('0')
	// The flag was turned off: the next build starts plain while the first
	// still has messages waiting, and the first stays batched to its end.
	const second = startBuild(scheduler, {
		batch: false,
		delivered,
		name: 'second',
	})
	second.sendResponse('0')
	first.sendResponse('1')
	second.sendResponse('1')
	expect(fake.timersSet).toBe(2)
	fake.runMicrotasks()
	expect(delivered).toEqual(['first:0', 'first:1'])
	fake.runAll()
	expect(delivered).toEqual(['first:0', 'first:1', 'second:0', 'second:1'])

	// The flag was turned on: a batched build starts while a plain one runs.
	delivered.length = 0
	const third = startBuild(scheduler, { batch: true, delivered, name: 'third' })
	second.sendResponse('2')
	third.sendResponse('0')
	second.sendResponse('3')
	fake.runMicrotasks()
	expect(delivered).toEqual(['third:0'])
	fake.runAll()
	expect(delivered).toEqual(['third:0', 'second:2', 'second:3'])
})

test('a busy batched build cannot keep an overlapping plain build or the event loop waiting', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const delivered: Array<string> = []
	const plain = startBuild(scheduler, {
		batch: false,
		delivered,
		name: 'plain',
	})
	const plugin = {}
	scheduler.batchBuildWithPlugin(plugin)
	// A batched build that always has another message to send.
	let sent = 0
	const [, sendResponse] = scheduler.sendsForBuild(
		{ plugins: [plugin] },
		() => {},
		() =>
			scheduler.schedule(() => {
				delivered.push('batched')
				sent += 1
				if (sent < 100) sendResponse()
			}),
	)
	sendResponse()
	plain.sendResponse('0')
	fake.runMicrotasks()
	// It stopped at the turn limit, with the plain message's timer next.
	expect(delivered).toEqual(Array.from({ length: 4 }, () => 'batched'))
	fake.runTurn()
	expect(delivered.at(-1)).toBe('plain:0')
	// Every later turn delivers at most the limit, never the whole build.
	fake.runTurn()
	expect(delivered).toHaveLength(4 + 1 + 4)
	fake.runAll()
	expect(delivered).toHaveLength(101)
})

test('a send that throws does not leave later messages marked as batched', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const plugin = {}
	scheduler.batchBuildWithPlugin(plugin)
	const [sendRequest] = scheduler.sendsForBuild(
		{ plugins: [plugin] },
		() => {
			throw new Error('The service is no longer running')
		},
		() => {},
	)
	expect(() => sendRequest()).toThrow('no longer running')
	const delivered: Array<number> = []
	scheduler.schedule(() => delivered.push(1))
	fake.runMicrotasks()
	expect(delivered).toEqual([])
	expect(fake.timersSet).toBe(1)
})

test('a delivery that throws does not strand the messages behind it', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const plugin = {}
	scheduler.batchBuildWithPlugin(plugin)
	const delivered: Array<number> = []
	const [, sendResponse] = scheduler.sendsForBuild(
		{ plugins: [plugin] },
		() => {},
		(deliver: () => void) => scheduler.schedule(deliver),
	)
	sendResponse(() => {
		throw new Error('delivery failed')
	})
	sendResponse(() => delivered.push(2))
	expect(() => fake.runMicrotasks()).toThrow('delivery failed')
	fake.runMicrotasks()
	expect(delivered).toEqual([2])
})

test('nothing is installed for esbuild to call until a build asks for batching', async () => {
	const host = globalThis as { [key: symbol]: unknown }
	const key = Symbol.for(esbuildMessageSchedulerKey)
	expect(host[key]).toBeUndefined()

	const plugin = batchEsbuildMessagesOfBuildWithPlugin({ name: 'marker' })
	const installed = host[key] as EsbuildMessageScheduler
	const delivered: Array<number> = []
	const hop = (value: number) =>
		installed.schedule(() => {
			delivered.push(value)
		})
	const [, batched] = installed.sendsForBuild({ plugins: [plugin] }, hop, hop)
	const [, plain] = installed.sendsForBuild({ plugins: [{}] }, hop, hop)
	expect(plain).toBe(hop)
	plain(1)
	batched(2)
	batched(3)
	await Promise.resolve()
	expect(delivered).toEqual([2, 3])
	await new Promise((resolve) => setTimeout(resolve, 5))
	expect(delivered).toEqual([2, 3, 1])
})

test('two batched builds: one at its turn limit does not hold back the other', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const delivered: Array<string> = []
	const first = startBuild(scheduler, { batch: true, delivered, name: 'first' })
	const second = startBuild(scheduler, {
		batch: true,
		delivered,
		name: 'second',
	})
	for (let index = 0; index < 6; index += 1) {
		first.sendResponse(String(index))
	}
	fake.runMicrotasks()
	// The first build used its turn and waits for its own timer.
	expect(delivered).toEqual(['first:0', 'first:1', 'first:2', 'first:3'])
	expect(fake.timersWaiting).toBe(1)
	second.sendResponse('0')
	second.sendRequest('1')
	fake.runMicrotasks()
	// The second build has a turn of its own: no timer was needed for it.
	expect(delivered.slice(4)).toEqual(['second:0', 'second:1'])
	expect(fake.timersWaiting).toBe(1)
	fake.runAll()
	expect(delivered.slice(6)).toEqual(['first:4', 'first:5'])
})

test('every message is delivered from the request that sent it, also when two batched builds overlap', () => {
	// A clock that runs each microtask and timer in the request that set it,
	// as workerd does, and records the request a delivery ran in.
	let current = 'none'
	const timers: Array<() => void> = []
	const microtasks: Array<() => void> = []
	const inRequest = (request: string, callback: () => void) => () => {
		const before = current
		current = request
		try {
			callback()
		} finally {
			current = before
		}
	}
	const scheduler = createEsbuildMessageScheduler(
		{
			setTimeout: (callback) => void timers.push(inRequest(current, callback)),
			queueMicrotask: (callback) =>
				void microtasks.push(inRequest(current, callback)),
		},
		4,
	)
	const deliveredIn: Array<string> = []
	const build = (request: string) => {
		const plugin = {}
		scheduler.batchBuildWithPlugin(plugin)
		const hop = () =>
			scheduler.schedule(() => {
				deliveredIn.push(`${request} in ${current}`)
			})
		const [, sendResponse] = scheduler.sendsForBuild(
			{ plugins: [plugin] },
			hop,
			hop,
		)
		return inRequest(request, sendResponse)
	}
	const sendFirst = build('first')
	const sendSecond = build('second')
	const runMicrotasks = () => {
		while (microtasks.length > 0) microtasks.shift()!()
	}
	// Interleaved sends, enough that both builds pass their turn limit.
	for (let index = 0; index < 10; index += 1) {
		sendFirst()
		sendSecond()
		if (index % 3 === 0) runMicrotasks()
	}
	runMicrotasks()
	while (timers.length > 0) {
		timers.shift()!()
		runMicrotasks()
	}
	expect(deliveredIn).toHaveLength(20)
	expect(new Set(deliveredIn)).toEqual(
		new Set(['first in first', 'second in second']),
	)
})
