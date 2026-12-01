/**
 * Runs `work` after every earlier holder of `key` in `locks` releases. A
 * holder whose request ended can never settle its tail, and the runtime
 * rejects that tail for later requests
 * (`handle_cross_request_promise_resolution`). That holder's work is gone,
 * so a rejected tail counts as released: the waiter proceeds, and its own
 * tail starts from that settled wait so the rejection never reaches later
 * waiters.
 */
export async function runInKeyedLockChain<T>(input: {
	locks: Map<string, Promise<void>>
	key: string
	work: () => Promise<T>
}): Promise<T> {
	const { locks, key } = input
	let release = () => {}
	const held = new Promise<void>((resolve) => {
		release = resolve
	})
	const previous = (locks.get(key) ?? Promise.resolve()).catch(
		(error: unknown) => {
			console.info('keyed-lock-chain-previous-holder-ended', error)
		},
	)
	const tail = previous.then(() => held)
	locks.set(key, tail)
	try {
		await previous
		return await input.work()
	} finally {
		release()
		if (locks.get(key) === tail) {
			locks.delete(key)
		}
	}
}
