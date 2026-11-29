import * as DateTime from 'effect/DateTime'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
/**
 * Short-TTL in-isolate cache for **public, viewer-independent** server data.
 *
 * Trade-off: entries live only in the current worker isolate and expire after
 * `defaultTtlMs` (or sooner on explicit invalidation). That is ideal for
 * anonymous community listings — no cross-user leakage, no KV binding — but
 * cache hits are not shared across isolates or deploys. Production still
 * benefits from skipping repeated D1 reads within hot isolates.
 */

export type DataCacheLookup = 'hit' | 'miss'

type CacheEntry<T> = {
	value: T
	expiresAt: number
}

const defaultTtlMs = 60_000
const maxCacheEntries = 256

const store = new Map<string, CacheEntry<unknown>>()

let communityPublicCacheVersion = 0

export function getCommunityPublicCacheVersion() {
	return communityPublicCacheVersion
}

export function invalidateCommunityPublicCache() {
	communityPublicCacheVersion += 1
	store.clear()
}

export function buildCommunityIndexCacheKey(input: {
	query: string
	limit: number
	sort: string
	category: string | null
	overview: boolean
}) {
	return `community-index:v${communityPublicCacheVersion}:q=${input.query}:sort=${input.sort}:category=${input.category ?? ''}:overview=${String(input.overview)}:limit=${input.limit}`
}

export function buildCommunityDetailListingCacheKey(listingId: string) {
	return `community-detail-listing:v${communityPublicCacheVersion}:id=${listingId}`
}

export function buildCommunityFeaturedCacheKey(limit: number) {
	return `community-featured:v${communityPublicCacheVersion}:limit=${limit}`
}

export function buildCommunityOnboardingMcpPackagesCacheKey() {
	return `community-onboarding-mcp-packages:v${communityPublicCacheVersion}`
}

function sweepExpiredEntries(
	now = DateTime.toEpochMillis(DateTime.nowUnsafe()),
) {
	for (const [key, entry] of store) {
		if (entry.expiresAt <= now) {
			store.delete(key)
		}
	}
}

function evictOldestEntry() {
	const oldestKey = store.keys().next().value
	if (oldestKey !== undefined) {
		store.delete(oldestKey)
	}
}

export function peekDataCache<T>(key: string): T | undefined {
	const entry = store.get(key)
	if (!entry) return undefined
	if (entry.expiresAt <= DateTime.toEpochMillis(DateTime.nowUnsafe())) {
		store.delete(key)
		return undefined
	}
	return entry.value as T
}

export function setDataCache<T>(
	key: string,
	value: T,
	ttlMs: number = defaultTtlMs,
) {
	if (store.has(key)) {
		store.delete(key)
	}
	sweepExpiredEntries()
	store.set(key, {
		value,
		expiresAt: DateTime.toEpochMillis(DateTime.nowUnsafe()) + ttlMs,
	})
	while (store.size > maxCacheEntries) {
		evictOldestEntry()
	}
}

export const getOrSetDataCache = Effect.fn('data-cache.getOrSetDataCache')(
	function* <T>(input: {
		key: string
		ttlMs?: number
		load: () => Promise<T>
	}): Effect.fn.Return<{ value: T; lookup: DataCacheLookup }, unknown> {
		const cached = peekDataCache<T>(input.key)
		if (cached !== undefined) {
			return { value: cached, lookup: 'hit' }
		}

		const value = yield* legacy('data-cache.load', () => input.load())
		setDataCache(input.key, value, input.ttlMs)
		return { value, lookup: 'miss' }
	},
)
