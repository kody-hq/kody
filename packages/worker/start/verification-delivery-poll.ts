/** Fence delivery reads against resend, timeout, and leaving the page. */
export function createVerificationDeliveryPoll() {
	let generation = 0
	let active: AbortController | undefined
	function invalidate() {
		generation += 1
		active?.abort()
		active = undefined
	}

	async function read<T>(
		fetch: (signal: AbortSignal) => Promise<T>,
	): Promise<{ current: true; value: T } | { current: false }> {
		invalidate()
		const controller = new AbortController()
		active = controller
		const started = generation
		const timeout = setTimeout(() => controller.abort(), 10_000)
		// Aborting is a request to the transport. The timer must also release
		// the poll loop when a stalled transport never settles its promise.
		let stop!: () => void
		const stopped = new Promise<{ current: false }>((resolve) => {
			stop = () => resolve({ current: false })
		})
		controller.signal.addEventListener('abort', stop, { once: true })
		try {
			const result = await Promise.race([
				stopped,
				fetch(controller.signal).then((value) => ({
					current: true as const,
					value,
				})),
			])
			return !controller.signal.aborted && started === generation
				? result
				: { current: false }
		} finally {
			clearTimeout(timeout)
			controller.signal.removeEventListener('abort', stop)
			if (active === controller) active = undefined
		}
	}

	function start<T>(
		fetch: (signal: AbortSignal) => Promise<T>,
		apply: (value: T) => Promise<'finished' | void>,
	) {
		let disposed = false
		const schedule = () => setTimeout(() => void poll(), 15_000)
		async function poll() {
			try {
				const result = await read(fetch)
				if (
					!disposed &&
					result.current &&
					(await apply(result.value)) === 'finished'
				)
					return
			} catch {
				// Retry both a failed read and a navigation that did not complete.
			}
			if (!disposed) timer = schedule()
		}
		let timer = schedule()
		return () => {
			disposed = true
			clearTimeout(timer)
			invalidate()
		}
	}

	return { invalidate, read, start }
}
