import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'
import { lookupPackageAppCustomHostname } from '#worker/package-app-custom-hostnames/lookup.ts'
import type { PackageAppCustomHostnameLookup } from '#worker/package-app-custom-hostnames/types.ts'
import { promiseLruCacheInFlightWaitMs } from '#worker/package-registry/published-package-cache.ts'

/**
 * Short-TTL per-isolate cache for Host-header → custom-hostname mapping.
 * Staleness of up to {@link packageAppCustomHostnameLookupCacheTtlMs} is ok
 * for serve routing; mutations invalidate the hostname key in this isolate.
 * Other isolates re-read within the TTL (same pattern as entitlements).
 */
export const packageAppCustomHostnameLookupCacheTtlMs = 60_000

const lookupCacheLimit = 2_000

type CacheEntry = {
	expiresAt: number
	deferred: Deferred.Deferred<PackageAppCustomHostnameLookup | null, unknown>
	settled: { value: PackageAppCustomHostnameLookup | null } | null
}

const cachesByBinding = new WeakMap<D1Database, Map<string, CacheEntry>>()

function cacheFor(db: D1Database): Map<string, CacheEntry> {
	let cache = cachesByBinding.get(db)
	if (!cache) {
		cache = new Map()
		cachesByBinding.set(db, cache)
	}
	return cache
}

/**
 * Cached {@link lookupPackageAppCustomHostname} for the package-app Host
 * allowlist hot path. Prefer the uncached lookup when an admin needs a
 * fresh row after a mutation in the same request.
 */
export const lookupCachedPackageAppCustomHostname = Effect.fn(
	'package-app-custom-hostnames.lookup-cache.lookupCachedPackageAppCustomHostname',
)(function* (input: { db: D1Database; hostname: string }) {
	const key = input.hostname.trim().toLowerCase()
	if (!key) return null
	const cache = cacheFor(input.db)
	const now = yield* Clock.currentTimeMillis
	const existing = cache.get(key)
	if (existing) {
		if (existing.expiresAt > now) {
			cache.delete(key)
			cache.set(key, existing)
			if (existing.settled !== null) {
				return existing.settled.value
			}
			const awaited = yield* Effect.exit(
				Deferred.await(existing.deferred).pipe(
					Effect.timeoutOption(Duration.millis(promiseLruCacheInFlightWaitMs)),
				),
			)
			if (Exit.isSuccess(awaited) && Option.isSome(awaited.value)) {
				return awaited.value.value
			}
			if (cache.get(key) === existing) {
				cache.delete(key)
			}
		} else {
			cache.delete(key)
		}
	}

	const deferred = yield* Deferred.make<
		PackageAppCustomHostnameLookup | null,
		unknown
	>()
	const entry: CacheEntry = {
		expiresAt: now + packageAppCustomHostnameLookupCacheTtlMs,
		deferred,
		settled: null,
	}
	cache.set(key, entry)
	while (cache.size > lookupCacheLimit) {
		const oldestKey = cache.keys().next().value
		if (oldestKey === undefined) break
		cache.delete(oldestKey)
	}

	const exit = yield* Effect.exit(lookupPackageAppCustomHostname(input))
	if (Exit.isSuccess(exit)) {
		entry.settled = { value: exit.value }
		yield* Deferred.succeed(deferred, exit.value)
		return exit.value
	}
	if (cache.get(key) === entry) {
		cache.delete(key)
	}
	yield* Deferred.failCause(deferred, exit.cause)
	return yield* Effect.failCause(exit.cause)
})

/** Drop one hostname from this isolate's lookup cache after a mutation. */
export function invalidateCachedPackageAppCustomHostname(
	db: D1Database,
	hostname: string,
): void {
	const key = hostname.trim().toLowerCase()
	if (!key) return
	cacheFor(db).delete(key)
}

/** Drop every hostname this isolate cached for a db (package renames). */
export function clearCachedPackageAppCustomHostnames(db: D1Database): void {
	cachesByBinding.get(db)?.clear()
}
