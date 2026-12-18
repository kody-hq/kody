/**
 * A small FIFO with a fixed lifetime. Prune on activity, with no request-owned
 * timers. Replacing a value moves it to the end. Entries are valid through
 * their last whole second, like the refresh decision.
 */
export class RefreshWindow<T> {
	readonly #entries = new Map<string, { value: T; until: number }>()
	readonly #seconds: number
	readonly #limit: number
	constructor(seconds: number, limit: number) {
		this.#seconds = seconds
		this.#limit = limit
	}
	#expire(now: number) {
		for (const [key, entry] of this.#entries) {
			if (entry.until >= now) break
			this.#entries.delete(key)
		}
	}
	get(key: string, now: number) {
		this.#expire(now)
		const entry = this.#entries.get(key)
		return entry && entry.until >= now ? entry.value : undefined
	}
	set(key: string, value: T, now: number) {
		this.#expire(now)
		this.#entries.delete(key)
		if (this.#entries.size >= this.#limit) {
			const oldest = this.#entries.keys().next()
			if (!oldest.done) this.#entries.delete(oldest.value)
		}
		this.#entries.set(key, { value, until: now + this.#seconds })
	}
	delete(key: string) {
		this.#entries.delete(key)
	}
	clear() {
		this.#entries.clear()
	}
}
