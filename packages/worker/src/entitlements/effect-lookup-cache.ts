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

export class EffectLookupCache<A, E> {
	private readonly entries = new Map<string, Entry<A, E>>()
	private readonly ttlMs: number
	private readonly limit: number
	private readonly retainSettled: boolean

	constructor(ttlMs: number, limit: number, retainSettled = true) {
		this.ttlMs = ttlMs
		this.limit = limit
		this.retainSettled = retainSettled
	}

	clear() {
		this.entries.clear()
	}

	deleteWhere(matches: (key: string) => boolean) {
		for (const key of this.entries.keys()) {
			if (matches(key)) this.entries.delete(key)
		}
	}

	getOrCreate(key: string, create: Effect.Effect<A, E>) {
		const entries = this.entries
		const { limit, ttlMs, retainSettled } = this
		const getEntry = Effect.fn('EffectLookupCache.getEntry')(function* () {
			const now = yield* Clock.currentTimeMillis
			const entry = entries.get(key)
			entries.delete(key)
			if (!entry || entry.expiresAt <= now) return undefined
			entries.set(key, entry)
			return entry
		})
		return Effect.gen(function* () {
			let entry = yield* getEntry()
			for (let waits = 0; entry && waits < 2; waits++) {
				const result = yield* Deferred.await(entry.result).pipe(
					Effect.timeoutOption(promiseLruCacheInFlightWaitMs),
					Effect.catchCause(() => Effect.succeed(Option.none())),
				)
				if (Option.isSome(result)) return result.value
				if (entries.get(key) === entry) entries.delete(key)
				entry = yield* getEntry()
			}

			const now = yield* Clock.currentTimeMillis
			const inserted: Entry<A, E> = {
				expiresAt: now + ttlMs,
				result: Deferred.makeUnsafe<A, E>(),
			}
			entries.delete(key)
			entries.set(key, inserted)
			while (entries.size > limit) {
				const oldest = entries.keys().next()
				if (oldest.done) break
				entries.delete(oldest.value)
			}
			return yield* create.pipe(
				Effect.onExit((exit) => {
					if (
						(!retainSettled || Exit.isFailure(exit)) &&
						entries.get(key) === inserted
					) {
						entries.delete(key)
					}
					return Deferred.done(inserted.result, exit)
				}),
			)
		})
	}
}
