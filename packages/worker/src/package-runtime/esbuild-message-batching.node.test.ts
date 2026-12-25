import { expect, test } from 'vitest'
import {
	beginEsbuildMessageBatching,
	createEsbuildMessageScheduler,
	esbuildMessageSchedulerKey,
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

test('without batching every message waits for a timer of its own', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const delivered: Array<number> = []
	for (let index = 0; index < 10; index += 1) {
		scheduler.schedule(() => delivered.push(index))
	}
	fake.runMicrotasks()
	expect(delivered).toEqual([])
	expect(fake.timersSet).toBe(10)
	fake.runTurn()
	expect(delivered).toEqual([0])
	fake.runAll()
	expect(delivered).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test('a batched build delivers from microtasks, in order, and yields to the event loop', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const end = scheduler.beginBatching()
	const delivered: Array<number> = []
	// esbuild sends the next message from inside the previous delivery.
	const send = (index: number) =>
		scheduler.schedule(() => {
			delivered.push(index)
			if (index < 9) send(index + 1)
		})
	send(0)
	expect(delivered).toEqual([])
	fake.runMicrotasks()
	expect(delivered).toEqual([0, 1, 2, 3])
	expect(fake.timersSet).toBe(1)
	fake.runTurn()
	expect(delivered).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
	fake.runAll()
	expect(delivered).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
	expect(fake.timersSet).toBe(2)
	end()
})

test('messages queued together are capped per turn too', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	scheduler.beginBatching()
	const delivered: Array<number> = []
	for (let index = 0; index < 10; index += 1) {
		scheduler.schedule(() => delivered.push(index))
	}
	fake.runMicrotasks()
	expect(delivered).toEqual([0, 1, 2, 3])
	fake.runAll()
	expect(delivered).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test('a message never overtakes an earlier one when batching starts or ends', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const delivered: Array<string> = []
	scheduler.schedule(() => delivered.push('timer-1'))
	const end = scheduler.beginBatching()
	// A timer is still waiting, so this one takes a timer behind it.
	scheduler.schedule(() => delivered.push('timer-2'))
	fake.runMicrotasks()
	expect(delivered).toEqual([])
	fake.runAll()
	expect(delivered).toEqual(['timer-1', 'timer-2'])

	scheduler.schedule(() => delivered.push('queued-1'))
	end()
	// The queue still holds a message, so this one joins it.
	scheduler.schedule(() => delivered.push('queued-2'))
	expect(fake.timersWaiting).toBe(0)
	fake.runMicrotasks()
	expect(delivered).toEqual(['timer-1', 'timer-2', 'queued-1', 'queued-2'])

	// Batching has ended and nothing waits: back to a timer for each.
	scheduler.schedule(() => delivered.push('timer-3'))
	fake.runMicrotasks()
	expect(delivered).toHaveLength(4)
	fake.runAll()
	expect(delivered.at(-1)).toBe('timer-3')
})

test('batching lasts until every overlapping build has ended', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	const endFirst = scheduler.beginBatching()
	const endSecond = scheduler.beginBatching()
	endFirst()
	endFirst()
	const delivered: Array<number> = []
	scheduler.schedule(() => delivered.push(1))
	fake.runMicrotasks()
	expect(delivered).toEqual([1])
	endSecond()
	scheduler.schedule(() => delivered.push(2))
	fake.runMicrotasks()
	expect(delivered).toEqual([1])
	fake.runAll()
	expect(delivered).toEqual([1, 2])
})

test('a delivery that throws does not strand the messages behind it', () => {
	const fake = createClock()
	const scheduler = createEsbuildMessageScheduler(fake.clock, 4)
	scheduler.beginBatching()
	const delivered: Array<number> = []
	scheduler.schedule(() => {
		throw new Error('delivery failed')
	})
	scheduler.schedule(() => delivered.push(2))
	expect(() => fake.runMicrotasks()).toThrow('delivery failed')
	fake.runMicrotasks()
	expect(delivered).toEqual([2])
})

test('a build that does not batch installs nothing for esbuild to call', async () => {
	const host = globalThis as { [key: symbol]: unknown }
	const key = Symbol.for(esbuildMessageSchedulerKey)
	expect(host[key]).toBeUndefined()
	beginEsbuildMessageBatching(false)()
	expect(host[key]).toBeUndefined()

	const end = beginEsbuildMessageBatching(true)
	const schedule = host[key] as (deliver: () => void) => void
	expect(schedule).toBeTypeOf('function')
	const delivered: Array<number> = []
	schedule(() => delivered.push(1))
	schedule(() => delivered.push(2))
	await Promise.resolve()
	expect(delivered).toEqual([1, 2])
	end()
	// Still installed, and back to one timer for each message.
	schedule(() => delivered.push(3))
	await Promise.resolve()
	expect(delivered).toEqual([1, 2])
	await new Promise((resolve) => setTimeout(resolve, 5))
	expect(delivered).toEqual([1, 2, 3])
})
