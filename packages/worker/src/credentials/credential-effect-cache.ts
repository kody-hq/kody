import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'
import { promiseLruCacheInFlightWaitMs } from '#worker/package-registry/published-package-cache.ts'

export const memoizeCredentialEffect = Effect.fn(
	'credential-effect-cache.memoize',
)(function* <K, A, E>(
	cache: Map<K, Effect.Effect<A, E>>,
	key: K,
	load: Effect.Effect<A, E>,
) {
	const existing = cache.get(key)
	if (existing != null) return yield* existing
	const pending = yield* Effect.cached(
		load.pipe(
			Effect.onExit((exit) =>
				Effect.sync(() => {
					if (Exit.isFailure(exit) && cache.get(key) === pending)
						cache.delete(key)
				}),
			),
		),
	)
	cache.set(key, pending)
	return yield* pending
})

type Entry<A> = {
	expiresAt: number
	pending: Effect.Effect<A, unknown>
	settled: { value: A } | null
}

export function createCredentialEffectLru<A>(options: {
	ttlMs: number
	limit: number
	retainSettled?: boolean
}) {
	const entries = new Map<string, Entry<A>>()
	const getOrCreate = Effect.fn('credential-effect-cache.getOrCreate')(
		function* (
			key: string,
			load: Effect.Effect<A, unknown>,
		): Effect.fn.Return<A, unknown> {
			for (let attempt = 0; attempt < 2; attempt++) {
				const entry = entries.get(key)
				if (!entry) break
				entries.delete(key)
				if (entry.expiresAt <= (yield* Clock.currentTimeMillis)) break
				entries.set(key, entry)
				if (entry.settled) return entry.settled.value
				const result = yield* entry.pending.pipe(
					Effect.exit,
					Effect.timeoutOption(promiseLruCacheInFlightWaitMs),
				)
				if (Option.isSome(result) && Exit.isSuccess(result.value))
					return result.value.value
				if (entries.get(key) === entry) entries.delete(key)
			}
			const entry: Entry<A> = {
				expiresAt: (yield* Clock.currentTimeMillis) + options.ttlMs,
				pending: yield* Effect.cached(
					load.pipe(
						Effect.onExit((exit) =>
							Effect.sync(() => {
								if (Exit.isSuccess(exit) && options.retainSettled !== false) {
									entry.settled = { value: exit.value }
								} else if (entries.get(key) === entry) {
									entries.delete(key)
								}
							}),
						),
					),
				),
				settled: null,
			}
			entries.set(key, entry)
			while (entries.size > options.limit) {
				const oldest = entries.keys().next()
				if (oldest.done) break
				entries.delete(oldest.value)
			}
			return yield* entry.pending
		},
	)
	return {
		getOrCreate,
		clear: () => entries.clear(),
		delete: (key: string) => {
			entries.delete(key)
		},
	}
}
