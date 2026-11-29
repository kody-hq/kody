// effect-edge: Cachified Cache SDK methods require Promises
/**
 * KV-backed cache adapter for `@epic-web/cachified`, used for short-TTL
 * derived read models (for example the admin usage rollup page). Entries are
 * stored as JSON in `BUNDLE_ARTIFACTS_KV` under the documented key prefix
 * `derived-cache:v1:` and expire via KV `expirationTtl`, so no eviction code
 * is needed.
 *
 * All KV failures are swallowed: a broken cache must degrade to the direct
 * query, never break the read path. Callers own key uniqueness below the
 * prefix and must scope every key by user id(s) — cross-user data sharing is
 * a bug.
 */

import { totalTtl, type Cache, type CacheEntry } from '@epic-web/cachified'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	kv as kvCall,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'

export const derivedCacheKeyPrefix = 'derived-cache:v1:'

/** KV rejects expirationTtl values below 60 seconds. */
const minimumKvExpirationTtlSeconds = 60

export function createKvCachifiedCache(kv: KVNamespace): Cache {
	return {
		name: 'kv-derived-cache',
		get(key) {
			return runEdge(
				kvCall('kvCachified.get', () =>
					kv.get<CacheEntry>(derivedCacheKeyPrefix + key, 'json'),
				).pipe(
					Effect.mapError(outboundCause),
					Effect.catchCause((cause) =>
						Effect.sync(() => {
							console.debug('kv-cachified-get-failed', key, Cause.squash(cause))
							return null
						}),
					),
				),
			)
		},
		set(key, entry) {
			return runEdge(
				kvCall('kvCachified.set', () => {
					const ttlMs = totalTtl(entry.metadata)
					const expirationTtl = Number.isFinite(ttlMs)
						? Math.max(Math.ceil(ttlMs / 1000), minimumKvExpirationTtlSeconds)
						: undefined
					return kv.put(derivedCacheKeyPrefix + key, JSON.stringify(entry), {
						expirationTtl,
					})
				}).pipe(
					Effect.catch((error) =>
						Effect.sync(() =>
							console.debug(
								'kv-cachified-set-failed',
								key,
								outboundCause(error),
							),
						),
					),
				),
			)
		},
		delete(key) {
			return runEdge(
				kvCall('kvCachified.delete', () =>
					kv.delete(derivedCacheKeyPrefix + key),
				).pipe(
					Effect.catch((error) =>
						Effect.sync(() =>
							console.debug(
								'kv-cachified-delete-failed',
								key,
								outboundCause(error),
							),
						),
					),
				),
			)
		},
	}
}
