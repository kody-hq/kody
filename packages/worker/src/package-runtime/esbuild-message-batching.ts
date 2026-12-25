/**
 * Delivery of esbuild's JavaScript-to-Go messages without a timer for each.
 *
 * The bundler runs esbuild's WebAssembly build on the calling thread. Every
 * message JavaScript sends to it (each answer to a resolve or load callback,
 * so several for every file in the build) waits for its own
 * `setTimeout(…, 0)`. A build of `lodash-es` sends 2,944 of them and spends
 * about four fifths of its wall time idle between timers.
 *
 * The messages of a build that asked for batching are delivered from a
 * microtask instead, in the order they were sent, and the event loop still
 * gets a turn after every {@link esbuildMessagesPerTurn} of them. The Go side
 * is entered only from an empty JavaScript stack either way: a microtask runs
 * after the current call has returned, as a timer callback does.
 *
 * The choice is made for each build, not for the isolate. esbuild is one
 * service with one message channel for every build in the isolate, but it
 * hands each build its own two send functions. `sendsForBuild` wraps those
 * for a batched build so the scheduler knows, while such a send is running,
 * that the message it is handed belongs to that build. Every other message
 * (another build's, or the service's own) takes a `setTimeout` of its own, as
 * it always has. A batched build's messages can therefore reach esbuild ahead
 * of an overlapping plain build's; esbuild pairs every message with its
 * request by id, and the messages of one build keep their order.
 *
 * `tools/build-worker-bundler-modules.ts` makes esbuild read the scheduler
 * from {@link esbuildMessageSchedulerKey} in two places: its message hop and
 * the start of a build. Until a batched build has run in an isolate nothing is
 * installed and esbuild calls `setTimeout` itself.
 *
 * Keep this file free of imports: the generator's test loads it under Node.
 */

/** `Symbol.for` key of the scheduler esbuild's message hop looks up. */
export const esbuildMessageSchedulerKey = 'kody.esbuild.message-scheduler'

/** Messages delivered from microtasks before the event loop gets a turn. */
export const esbuildMessagesPerTurn = 64

type Deliver = () => void

type SchedulerClock = {
	setTimeout(callback: () => void): unknown
	queueMicrotask(callback: () => void): void
}

/** One of the two functions esbuild gives a build to send messages with. */
type Send = (...args: Array<never>) => unknown

export type EsbuildMessageScheduler = {
	/** What esbuild calls in place of `setTimeout` for one message. */
	schedule(deliver: Deliver): void
	/**
	 * What esbuild calls at the start of a build with the build's options and
	 * its two send functions. Returns the functions the build must use.
	 */
	sendsForBuild<Request extends Send, Response extends Send>(
		options: unknown,
		sendRequest: Request,
		sendResponse: Response,
	): [Request, Response]
	/** Batch the build whose `plugins` option holds this object. */
	batchBuildWithPlugin(plugin: object): void
}

export function createEsbuildMessageScheduler(
	clock: SchedulerClock = {
		setTimeout: (callback) => setTimeout(callback),
		queueMicrotask: (callback) => queueMicrotask(callback),
	},
	messagesPerTurn = esbuildMessagesPerTurn,
): EsbuildMessageScheduler {
	/** One plugin object of each build that asked for batching. */
	const batchedBuildPlugins = new WeakSet<object>()
	/** True only while a batched build's send function is running. */
	let sendingForBatchedBuild = false
	/** Batched messages waiting for the next drain, oldest first. */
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

	function batched<T extends Send>(send: T): T {
		return ((...args: Parameters<T>) => {
			const before = sendingForBatchedBuild
			sendingForBatchedBuild = true
			try {
				return send(...args)
			} finally {
				sendingForBatchedBuild = before
			}
		}) as T
	}

	return {
		schedule(deliver) {
			if (!sendingForBatchedBuild) {
				clock.setTimeout(deliver)
				return
			}
			queue.push(deliver)
			scheduleDrain()
		},
		sendsForBuild(options, sendRequest, sendResponse) {
			const plugins = (options as { plugins?: unknown } | null)?.plugins
			const batch =
				Array.isArray(plugins) &&
				plugins.some(
					(plugin) =>
						typeof plugin === 'object' &&
						plugin !== null &&
						batchedBuildPlugins.has(plugin),
				)
			if (!batch) return [sendRequest, sendResponse]
			return [batched(sendRequest), batched(sendResponse)]
		},
		batchBuildWithPlugin(plugin) {
			batchedBuildPlugins.add(plugin)
		},
	}
}

type SchedulerHost = { [key: symbol]: unknown }

let installedScheduler: EsbuildMessageScheduler | null = null

function installEsbuildMessageScheduler() {
	if (installedScheduler) return installedScheduler
	installedScheduler = createEsbuildMessageScheduler()
	;(globalThis as SchedulerHost)[Symbol.for(esbuildMessageSchedulerKey)] =
		installedScheduler
	return installedScheduler
}

/**
 * Batch the messages of the one esbuild build that is given `plugin` in its
 * `plugins` option. The object must be made for that build and passed to no
 * other, because it is what tells the build apart from every other build in
 * the isolate. Call it before the build starts.
 */
export function batchEsbuildMessagesOfBuildWithPlugin<T extends object>(
	plugin: T,
): T {
	installEsbuildMessageScheduler().batchBuildWithPlugin(plugin)
	return plugin
}
