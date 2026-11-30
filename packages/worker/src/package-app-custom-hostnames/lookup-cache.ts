import * as Effect from 'effect/Effect'
import { lookupPackageAppCustomHostname } from '#worker/package-app-custom-hostnames/lookup.ts'
import type { PackageAppCustomHostnameLookup } from '#worker/package-app-custom-hostnames/types.ts'
import { createPromiseLruCacheByBinding } from '#worker/package-registry/published-package-cache.ts'

/**
 * Short-TTL per-isolate cache for Host-header → custom-hostname mapping.
 * Staleness of up to {@link packageAppCustomHostnameLookupCacheTtlMs} is ok
 * for serve routing; mutations invalidate the hostname key in this isolate.
 * Other isolates re-read within the TTL (same pattern as entitlements).
 */
export const packageAppCustomHostnameLookupCacheTtlMs = 60_000

const lookupCacheLimit = 2_000

const caches =
	createPromiseLruCacheByBinding<PackageAppCustomHostnameLookup | null>({
		ttlMs: packageAppCustomHostnameLookupCacheTtlMs,
		limit: lookupCacheLimit,
	})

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
	return yield* caches.for(input.db).getOrCreate({
		cacheKey: key,
		create: () => lookupPackageAppCustomHostname(input),
	})
})

/** Drop one hostname from this isolate's lookup cache after a mutation. */
export function invalidateCachedPackageAppCustomHostname(
	db: D1Database,
	hostname: string,
): void {
	const key = hostname.trim().toLowerCase()
	if (!key) return
	caches.for(db).delete(key)
}

/** Drop every hostname this isolate cached for a db (package renames). */
export function clearCachedPackageAppCustomHostnames(db: D1Database): void {
	caches.for(db).clear()
}
