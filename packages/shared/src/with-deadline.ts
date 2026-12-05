/**
 * Outbound calls that can hang (fetch, R2, Durable Object RPC, the Artifacts
 * repo, queue sends, routed context runs) go through `withDeadline` so a hung
 * call fails with a typed `DeadlineExceededError` instead of stalling the
 * caller. There is no default deadline: each call site names its label and
 * timeout. `kody-custom/require-outbound-deadline` enforces this for deployed
 * server code (see `tools/oxlint/oxlint-rules.json`).
 */

export type DeadlineClock = {
	/** Run `onExpire` after `ms`; returns a function that cancels it. */
	setTimer: (ms: number, onExpire: () => void) => () => void
}

export const systemDeadlineClock: DeadlineClock = {
	setTimer: (ms, onExpire) => {
		const handle = setTimeout(onExpire, ms)
		return () => clearTimeout(handle)
	},
}

/** Per-call ceilings for outbound calls. */
export const outboundTimeoutMs = {
	d1: 30_000,
	kv: 15_000,
	r2: 30_000,
	durableObject: 150_000,
	http: 30_000,
	artifacts: 30_000,
	queue: 15_000,
	/** isomorphic-git fetch and clone move whole packfiles. */
	git: 5 * 60_000,
	/**
	 * Durable Object calls that do minutes of work in one call (publish,
	 * isolated builds and checks, storage copy pages, routed context runs). It
	 * sits past the 10 minute publish build context run limit.
	 */
	durableObjectLongWork: 15 * 60_000,
} as const

export class DeadlineExceededError extends Error {
	readonly kind = 'deadline_exceeded'
	readonly label: string
	readonly timeoutMs: number
	constructor(label: string, timeoutMs: number) {
		super(`${label} exceeded its ${timeoutMs}ms deadline`)
		this.name = 'DeadlineExceededError'
		this.label = label
		this.timeoutMs = timeoutMs
	}
}

export function isDeadlineExceededError(
	error: unknown,
): error is DeadlineExceededError {
	return error instanceof DeadlineExceededError
}

/**
 * `drainMs` keeps the deadline rejection back until the aborted call settles
 * (or `drainMs` passes), so cleanup the abort starts (cancelling a context
 * run, finishing its ledger row) lands before the caller moves on. Without it
 * a queue consumer can return while the work it gave up on is still running.
 */
export function withDeadline<T>(
	deadline: {
		label: string
		timeoutMs: number
		drainMs?: number
		clock?: DeadlineClock
	},
	call: (signal: AbortSignal) => T,
): Promise<Awaited<T>> {
	const { label, timeoutMs } = deadline
	const controller = new AbortController()
	if (!(timeoutMs > 0)) {
		const error = new DeadlineExceededError(label, timeoutMs)
		controller.abort(error)
		return Promise.reject(error)
	}
	const clock = deadline.clock ?? systemDeadlineClock
	const drainMs = deadline.drainMs ?? 0
	let cancel = () => {}
	let endDrain = () => {}
	// The executor runs `call` now, so a synchronous throw rejects `pending`.
	const pending = new Promise<T>((resolve) => resolve(call(controller.signal)))
	const expired = new Promise<never>((_, reject) => {
		cancel = clock.setTimer(timeoutMs, () => {
			const error = new DeadlineExceededError(label, timeoutMs)
			controller.abort(error)
			if (!(drainMs > 0)) return reject(error)
			const stopDrain = clock.setTimer(drainMs, () => reject(error))
			endDrain = () => {
				stopDrain()
				reject(error)
			}
		})
	})
	// Once the deadline fired, how the drained call settled does not matter:
	// the caller gets the deadline failure.
	const settled = pending.then(
		(value) => {
			if (!controller.signal.aborted) return value
			endDrain()
			return expired
		},
		(error: unknown) => {
			if (!controller.signal.aborted) throw error
			endDrain()
			return expired
		},
	)
	return Promise.race([settled, expired]).finally(() => cancel())
}
