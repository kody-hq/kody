import * as Effect from 'effect/Effect'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'

export class EffectLookupCache<A, E> {
	private readonly cache: PromiseLruCache<A>

	constructor(ttlMs: number, limit: number, retainSettled = true) {
		this.cache = new PromiseLruCache({ ttlMs, limit, retainSettled })
	}

	clear() {
		this.cache.clear()
	}

	deleteWhere(matches: (key: string) => boolean) {
		this.cache.deleteWhere(matches)
	}

	getOrCreate(key: string, create: Effect.Effect<A, E>) {
		return this.cache.getOrCreate({
			cacheKey: key,
			create: () => create,
		})
	}
}
