/**
 * Delivery of esbuild's JavaScript-to-Go messages without a timer for each.
 *
 * The bundler runs esbuild's WebAssembly build on the calling thread. Every
 * message JavaScript sends to it (each answer to a resolve or load callback,
 * so several for every file in the build) waits for its own
 * `setTimeout(…, 0)`. A build of `lodash-es` sends 2,944 of them and spends
 * about four fifths of its wall time idle between timers.
 *
 * While a build that asked for batching runs, messages are delivered from a
 * microtask instead, in the order they were sent, and the event loop still
 * gets a turn after every {@link esbuildMessagesPerTurn} messages. The Go
 * side is entered only from an empty JavaScript stack either way: a microtask
 * runs after the current call has returned, as a timer callback does.
 *
 * `tools/build-worker-bundler-modules.ts` makes esbuild's message hop read the
 * scheduler from {@link esbuildMessageSchedulerKey}. Until a batched build
 * has run in an isolate nothing is installed and esbuild calls `setTimeout`
 * itself, as it always has.
 *
 * Keep this file free of imports: the generator's test loads it under Node.
 */

/** `Symbol.for` key of the scheduler esbuild's message hop looks up. */
export const esbuildMessageSchedulerKey = 'kody.esbuild.message-scheduler'

/** Messages delivered from microtasks before the event loop gets a turn. */
export const esbuildMessagesPerTurn = 128

type Deliver = () => void

type SchedulerClock = {
	setTimeout(callback: () => void): unknown
	queueMicrotask(callback: () => void): void
}

export type EsbuildMessageScheduler = {
	/** What esbuild calls in place of `setTimeout` for one message. */
	schedule(deliver: Deliver): void
	/** Start batching for one build. Call the result when the build ends. */
	beginBatching(): () => void
}

export function createEsbuildMessageScheduler(
	clock: SchedulerClock = {
		setTimeout: (callback) => setTimeout(callback),
		queueMicrotask: (callback) => queueMicrotask(callback),
	},
	messagesPerTurn = esbuildMessagesPerTurn,
): EsbuildMessageScheduler {
	/** Builds running now that asked for batching. */
	let batchingBuilds = 0
	/** Messages waiting on a timer of their own. */
	let timersPending = 0
	/** Messages waiting for the next drain, oldest first. */
	const queue: Array<Deliver> = []
	let drainScheduled = false
	let deliveredSinceTurn = 0

	function scheduleDrain() {
		if (drainScheduled) return
		drainScheduled = true
		if (deliveredSinceTurn >= messagesPerTurn) {
			clock.setTimeout(() => {
				deliveredSinceTurn = 0
				drain()
			})
			return
		}
		clock.queueMicrotask(drain)
	}

	function drain() {
		drainScheduled = false
		while (queue.length > 0) {
			if (deliveredSinceTurn >= messagesPerTurn) {
				scheduleDrain()
				return
			}
			deliveredSinceTurn += 1
			const deliver = queue.shift()!
			try {
				deliver()
			} catch (error) {
				// esbuild's hop catches its own errors; never strand the rest.
				if (queue.length > 0) scheduleDrain()
				throw error
			}
		}
	}

	return {
		schedule(deliver) {
			// A message never overtakes an earlier one: while messages wait on
			// timers the next one takes a timer too, and while messages wait in
			// the queue the next one joins it, whatever the mode is by then.
			if (queue.length === 0 && (batchingBuilds === 0 || timersPending > 0)) {
				timersPending += 1
				clock.setTimeout(() => {
					timersPending -= 1
					deliver()
				})
				return
			}
			queue.push(deliver)
			scheduleDrain()
		},
		beginBatching() {
			batchingBuilds += 1
			let ended = false
			return () => {
				if (ended) return
				ended = true
				batchingBuilds -= 1
			}
		},
	}
}

type SchedulerHost = { [key: symbol]: unknown }

let installedScheduler: EsbuildMessageScheduler | null = null

function installEsbuildMessageScheduler() {
	if (installedScheduler) return installedScheduler
	installedScheduler = createEsbuildMessageScheduler()
	;(globalThis as SchedulerHost)[Symbol.for(esbuildMessageSchedulerKey)] =
		installedScheduler.schedule
	return installedScheduler
}

const noop = () => {}

/**
 * Start one bundler build. With `batch` its messages to esbuild are batched
 * until the returned function is called; without it nothing happens. esbuild
 * is one service for the whole isolate, so another build that overlaps a
 * batched one has its messages batched for that time too.
 */
export function beginEsbuildMessageBatching(batch: boolean): () => void {
	if (!batch) return noop
	return installEsbuildMessageScheduler().beginBatching()
}
