import * as Effect from 'effect/Effect'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'

export function createCapabilityCache<A, E>(ttlMs: number, limit: number) {
	const cache = new PromiseLruCache<A>({ ttlMs, limit })
	const getOrCreate = Effect.fn('capabilityCache.getOrCreate')(function* (
		key: string,
		create: Effect.Effect<A, E>,
	) {
		return yield* cache.getOrCreate({
			cacheKey: key,
			create: () => create,
		})
	})
	return { clear: () => cache.clear(), getOrCreate }
}
