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
 * Each batched build has a queue, a microtask and a turn timer of its own. A
 * message is therefore always delivered from the request or Durable Object
 * that sent it, as it is with a timer for each. One queue for every batched
 * build let one build's microtask or timer deliver another build's messages;
 * when the two builds ran in two Durable Objects of one isolate, the second
 * build's work continued inside the first object, workerd refused it ("Cannot
 * perform I/O on behalf of a different Durable Object") and the build never
 * finished.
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

/** Messages one build delivers from microtasks before the event loop gets a turn. */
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
	/** What one batched build has waiting, and how far into its turn it is. */
	type BuildQueue = {
		/** Messages waiting for this build's next drain, oldest first. */
		queue: Array<Deliver>
		drainScheduled: boolean
		deliveredSinceTurn: number
	}
	/** The batched build whose send function is running, if any. */
	let sendingForBuild: BuildQueue | null = null

	function scheduleDrain(build: BuildQueue) {
		if (build.drainScheduled) return
		build.drainScheduled = true
		if (build.deliveredSinceTurn >= messagesPerTurn) {
			clock.setTimeout(() => {
				build.deliveredSinceTurn = 0
				drain(build)
			})
			return
		}
		clock.queueMicrotask(() => drain(build))
	}

	function drain(build: BuildQueue) {
		build.drainScheduled = false
		while (build.queue.length > 0) {
			if (build.deliveredSinceTurn >= messagesPerTurn) {
				scheduleDrain(build)
				return
			}
			build.deliveredSinceTurn += 1
			const deliver = build.queue.shift()!
			try {
				deliver()
			} catch (error) {
				// esbuild's hop catches its own errors; never strand the rest.
				if (build.queue.length > 0) scheduleDrain(build)
				throw error
			}
		}
	}

	function batched<T extends Send>(build: BuildQueue, send: T): T {
		return ((...args: Parameters<T>) => {
			const before = sendingForBuild
			sendingForBuild = build
			try {
				return send(...args)
			} finally {
				sendingForBuild = before
			}
		}) as T
	}

	return {
		schedule(deliver) {
			const build = sendingForBuild
			if (!build) {
				clock.setTimeout(deliver)
				return
			}
			build.queue.push(deliver)
			scheduleDrain(build)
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
			const build: BuildQueue = {
				queue: [],
				drainScheduled: false,
				deliveredSinceTurn: 0,
			}
			return [batched(build, sendRequest), batched(build, sendResponse)]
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
