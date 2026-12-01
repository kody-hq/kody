/**
 * Runs `work` after every earlier entrant for `key` in `locks` (holder or
 * waiter) finishes. Each entrant waits on every earlier entrant's own promise,
 * never on a promise derived from another waiter, because a promise whose
 * request ended can never settle and the runtime rejects it for later
 * requests (`handle_cross_request_promise_resolution`). A rejection means
 * that entrant's request is gone with its work, so it counts as released and
 * is dropped, while a live holder still blocks.
 */
export async function runInKeyedLockChain<T>(input: {
	locks: Map<string, Set<Promise<void>>>
	key: string
	work: () => Promise<T>
}): Promise<T> {
	const { locks, key } = input
	let entrants = locks.get(key)
	if (!entrants) {
		entrants = new Set()
		locks.set(key, entrants)
	}
	const earlier = [...entrants]
	let release = () => {}
	const held = new Promise<void>((resolve) => {
		release = resolve
	})
	entrants.add(held)
	try {
		await Promise.all(
			earlier.map((entrant) =>
				entrant.catch((error: unknown) => {
					entrants.delete(entrant)
					console.info('keyed-lock-chain-entrant-request-ended', error)
				}),
			),
		)
		return await input.work()
	} finally {
		release()
		entrants.delete(held)
		if (entrants.size === 0 && locks.get(key) === entrants) {
			locks.delete(key)
		}
	}
}
