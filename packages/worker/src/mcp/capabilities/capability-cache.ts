import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'
import { promiseLruCacheInFlightWaitMs } from '#worker/package-registry/published-package-cache.ts'

type Entry<A, E> = {
	expiresAt: number
	result: Deferred.Deferred<A, E>
}

export function createCapabilityCache<A, E>(ttlMs: number, limit: number) {
	const entries = new Map<string, Entry<A, E>>()
	const clear = () => entries.clear()

	const getOrCreate = Effect.fn('capabilityCache.getOrCreate')(function* (
		key: string,
		create: Effect.Effect<A, E>,
	) {
		const read = Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			const entry = entries.get(key)
			if (!entry) return undefined
			entries.delete(key)
			if (entry.expiresAt <= now) return undefined
			entries.set(key, entry)
			return entry
		})
		const start = Effect.uninterruptibleMask((restore) =>
			Effect.gen(function* () {
				const now = yield* Clock.currentTimeMillis
				const result = Deferred.makeUnsafe<A, E>()
				const entry = { expiresAt: now + ttlMs, result }
				entries.delete(key)
				entries.set(key, entry)
				while (entries.size > limit) {
					const oldest = entries.keys().next()
					if (oldest.done) break
					entries.delete(oldest.value)
				}
				const exit = yield* Effect.exit(restore(create))
				if (Exit.isFailure(exit) && entries.get(key) === entry) {
					entries.delete(key)
				}
				yield* Deferred.done(result, exit)
				return yield* exit
			}),
		)
		const wait = (entry: Entry<A, E>) =>
			Effect.exit(Deferred.await(entry.result)).pipe(
				Effect.timeoutOption(promiseLruCacheInFlightWaitMs),
			)
		const existing = yield* read
		if (!existing) return yield* start
		const result = yield* wait(existing)
		if (Option.isSome(result) && Exit.isSuccess(result.value)) {
			return result.value.value
		}
		if (entries.get(key) === existing) entries.delete(key)
		const replacement = yield* read
		if (replacement) {
			const result = yield* wait(replacement)
			if (Option.isSome(result) && Exit.isSuccess(result.value)) {
				return result.value.value
			}
			if (entries.get(key) === replacement) entries.delete(key)
		}
		return yield* start
	})

	return { clear, getOrCreate }
}
