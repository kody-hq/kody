import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import {
	estimateRetainedBytes,
	packageArtifactCacheBudget,
	promiseLruCacheInFlightWaitMs,
	type RetainedByteBudget,
} from '#worker/package-registry/published-package-cache.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import type { PublishedBundleArtifact } from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'

/**
 * Per-isolate caches for invocation hot paths (host invoke contract check and
 * package-app HTTP serve), so a warm call of an already-warm package+commit
 * performs zero D1/KV loads before dispatch (see
 * docs/contributing/architecture/invocation-overhead-guardrails.md).
 *
 * Two tiers with different lifetimes:
 *
 * - **Freshness tier** (saved-package row, entity-source row): these rows can change on republish/rename, so they carry a short
 *   TTL. That TTL is the cross-isolate republish staleness bound; the isolate
 *   that runs the projection refresh also invalidates eagerly, so it picks
 *   the new publish up immediately. Misses are never retained — a package
 *   saved moments later is visible on the next lookup.
 * - **Commit tier** (prepared bundle artifact): keyed by the published commit
 *   taken from the freshness tier, and a published commit's artifact is
 *   immutable, so entries here are never a staleness source. The TTL only
 *   bounds memory.
 *
 * Every cache key starts with the caller's `userId`; entries are never shared
 * across users.
 */

/**
 * Cross-isolate republish staleness bound for invocation paths: after
 * `entity_sources.published_commit` (or the saved-package row) changes, other
 * isolates serve the previous contract for at most this long.
 */
export const invokeContractFreshnessTtlMs = 15_000
export const invokeContractFreshnessCacheLimit = 200

/**
 * Commit-keyed artifact entries are immutable; this TTL and the small limit
 * exist only to bound isolate memory (bundle payloads can be large).
 */
export const invokeContractArtifactCacheTtlMs = 5 * 60 * 1000
export const invokeContractArtifactCacheLimit = 20

export type CachedInvokeModuleArtifact = {
	artifact: PublishedBundleArtifact
	source: EntitySourceRow
	entryPoint: string
}

type EffectLruCacheEntry<T> = {
	expiresAt: number
	pending: Deferred.Deferred<T, unknown>
	settled: { value: T } | null
	bytes: number
	lastUsed: number
}

class EffectLruCache<T> {
	private readonly cache = new Map<string, EffectLruCacheEntry<T>>()
	private readonly ttlMs: number
	private readonly limit: number
	private readonly inFlightWaitMs: number
	private readonly byteBudget: RetainedByteBudget | null

	constructor(input: {
		ttlMs: number
		limit: number
		byteBudget?: RetainedByteBudget
	}) {
		this.ttlMs = input.ttlMs
		this.limit = input.limit
		this.inFlightWaitMs = promiseLruCacheInFlightWaitMs
		this.byteBudget = input.byteBudget ?? null
		this.byteBudget?.register(this)
	}

	oldestSizedEntry() {
		for (const [key, entry] of this.cache) {
			if (entry.bytes > 0) {
				return { key, lastUsed: entry.lastUsed }
			}
		}
		return null
	}

	delete(key: string) {
		const existing = this.cache.get(key)
		if (!existing) return
		this.cache.delete(key)
		if (existing.bytes > 0) {
			this.byteBudget?.adjust(-existing.bytes)
			existing.bytes = 0
		}
	}

	private touch(entry: EffectLruCacheEntry<T>) {
		if (this.byteBudget) {
			entry.lastUsed = this.byteBudget.tick()
		}
	}

	getOrCreate(input: {
		cacheKey: string
		create: () => Effect.Effect<T, unknown>
	}): Effect.Effect<T, unknown> {
		const self = this
		return Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis
			const existing = self.cache.get(input.cacheKey)
			if (existing) {
				if (existing.expiresAt <= now) {
					self.delete(input.cacheKey)
				} else {
					self.cache.delete(input.cacheKey)
					self.cache.set(input.cacheKey, existing)
					self.touch(existing)
					if (existing.settled) {
						return existing.settled.value
					}
					const waited = yield* Deferred.await(existing.pending).pipe(
						Effect.timeoutOption(Duration.millis(self.inFlightWaitMs)),
						Effect.exit,
					)
					if (Exit.isSuccess(waited) && Option.isSome(waited.value)) {
						return waited.value.value
					}
					// In-flight waiter timed out or failed: evict if still the same entry
					// and rebuild in this request.
					if (self.cache.get(input.cacheKey) === existing) {
						self.delete(input.cacheKey)
					}
				}
			}

			const pending = yield* Deferred.make<T, unknown>()
			const entry: EffectLruCacheEntry<T> = {
				expiresAt: now + self.ttlMs,
				pending,
				settled: null,
				bytes: 0,
				lastUsed: 0,
			}
			self.touch(entry)
			self.cache.set(input.cacheKey, entry)
			while (self.cache.size > self.limit) {
				const oldestKey = self.cache.keys().next().value
				if (oldestKey === undefined || oldestKey === input.cacheKey) break
				self.delete(oldestKey)
			}

			const exit = yield* Effect.exit(input.create())
			if (Exit.isFailure(exit)) {
				if (self.cache.get(input.cacheKey) === entry) {
					self.delete(input.cacheKey)
				}
				yield* Deferred.failCause(pending, exit.cause)
				return yield* Effect.failCause(exit.cause)
			}
			const value = exit.value
			if (self.cache.get(input.cacheKey) === entry) {
				entry.settled = { value }
				if (self.byteBudget) {
					const bytes = estimateRetainedBytes(value)
					if (bytes > self.byteBudget.maxBytes) {
						self.delete(input.cacheKey)
					} else {
						entry.bytes = bytes
						self.byteBudget.adjust(bytes)
						self.touch(entry)
						self.byteBudget.enforce()
					}
				}
			}
			yield* Deferred.succeed(pending, value)
			return value
		})
	}
}

function createFreshnessCache<T>() {
	return new EffectLruCache<T>({
		ttlMs: invokeContractFreshnessTtlMs,
		limit: invokeContractFreshnessCacheLimit,
	})
}

function createArtifactCache() {
	return new EffectLruCache<CachedInvokeModuleArtifact>({
		ttlMs: invokeContractArtifactCacheTtlMs,
		limit: invokeContractArtifactCacheLimit,
		byteBudget: packageArtifactCacheBudget,
	})
}

/**
 * Package-app host slug lookup: the URL path segment may be a retired slug.
 * Cached under a distinct key prefix from live-only {@link resolveSavedPackage}
 * so following redirects never teaches invocation paths to serve at an old path.
 */
export type PackageAppSlugLookup = {
	savedPackage: SavedPackageRecord
	/**
	 * True when the URL slug is retired and the package now lives at a different
	 * leaf. Callers must 308 to the current leaf instead of serving.
	 */
	retired: boolean
}

const savedPackageCache = createFreshnessCache<SavedPackageRecord | null>()
const packageAppSlugCache = createFreshnessCache<PackageAppSlugLookup | null>()
const sourceRowCache = createFreshnessCache<EntitySourceRow>()
const moduleArtifactCache = createArtifactCache()

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
	if (value && typeof value === 'object') {
		const objectValue = value as object
		if (seen.has(objectValue)) {
			return value
		}
		seen.add(objectValue)
		for (const child of Object.values(value as Record<string, unknown>)) {
			deepFreeze(child, seen)
		}
		Object.freeze(objectValue)
	}
	return value
}

function savedPackageCacheKey(input: {
	userId: string
	packageIdOrKodyId: string
}) {
	return JSON.stringify([
		'saved-package',
		input.userId,
		input.packageIdOrKodyId,
	])
}

function packageAppSlugCacheKey(input: { userId: string; slug: string }) {
	return JSON.stringify(['saved-package-app-slug', input.userId, input.slug])
}

function sourceRowCacheKey(input: { userId: string; sourceId: string }) {
	return JSON.stringify(['source-row', input.userId, input.sourceId])
}

export const resolveSavedPackageWithFreshnessCache = Effect.fn(
	'package-invocations.invoke-contract-cache.resolveSavedPackageWithFreshnessCache',
)(function* (input: {
	userId: string
	packageIdOrKodyId: string
	load: () => Effect.Effect<SavedPackageRecord | null, unknown>
}): Effect.fn.Return<SavedPackageRecord | null, unknown> {
	const cacheKey = savedPackageCacheKey(input)
	return yield* savedPackageCache.getOrCreate({
		cacheKey,
		create: () =>
			Effect.gen(function* () {
				const record = yield* input.load()
				if (!record) {
					// Do not retain misses: a package saved moments later must be
					// visible on the next lookup instead of after the TTL.
					savedPackageCache.delete(cacheKey)
					return null
				}
				return deepFreeze(record)
			}),
	})
})

/**
 * Freshness-cached package-app host lookup. Follows slug redirects but marks
 * `retired` so the host can 308 to the canonical path instead of serving at
 * the old URL (cookies, caches, and storage stay on one origin/path).
 */
export const resolvePackageAppSlugWithFreshnessCache = Effect.fn(
	'package-invocations.invoke-contract-cache.resolvePackageAppSlugWithFreshnessCache',
)(function* (input: {
	userId: string
	slug: string
	load: () => Effect.Effect<PackageAppSlugLookup | null, unknown>
}): Effect.fn.Return<PackageAppSlugLookup | null, unknown> {
	const cacheKey = packageAppSlugCacheKey(input)
	return yield* packageAppSlugCache.getOrCreate({
		cacheKey,
		create: () =>
			Effect.gen(function* () {
				const lookup = yield* input.load()
				if (!lookup) {
					packageAppSlugCache.delete(cacheKey)
					return null
				}
				return deepFreeze(lookup)
			}),
	})
})

export const loadSourceRowWithFreshnessCache = Effect.fn(
	'package-invocations.invoke-contract-cache.loadSourceRowWithFreshnessCache',
)(function* (input: {
	userId: string
	sourceId: string
	load: () => Effect.Effect<EntitySourceRow, unknown>
}): Effect.fn.Return<EntitySourceRow, unknown> {
	return yield* sourceRowCache.getOrCreate({
		cacheKey: sourceRowCacheKey(input),
		create: () => Effect.map(input.load(), (row) => deepFreeze(row)),
	})
})

export const loadModuleArtifactWithCommitCache = Effect.fn(
	'package-invocations.invoke-contract-cache.loadModuleArtifactWithCommitCache',
)(function* (input: {
	userId: string
	sourceId: string
	publishedCommit: string | null
	artifactName: string
	entryPoint: string
	load: () => Effect.Effect<CachedInvokeModuleArtifact, unknown>
}): Effect.fn.Return<CachedInvokeModuleArtifact, unknown> {
	if (!input.publishedCommit) {
		return yield* input.load()
	}
	const cacheKey = JSON.stringify([
		'module-artifact',
		input.userId,
		input.sourceId,
		input.publishedCommit,
		input.artifactName,
		input.entryPoint,
	])
	return yield* moduleArtifactCache.getOrCreate({
		cacheKey,
		create: () =>
			Effect.gen(function* () {
				const value = yield* input.load()
				if (value.artifact.publishedCommit !== input.publishedCommit) {
					// The bundle-artifact identity row can briefly point at a different
					// commit than the source row (e.g. mid-republish). Serve it, but do
					// not retain it under this commit's key — retaining would extend
					// staleness past the freshness-tier TTL.
					moduleArtifactCache.delete(cacheKey)
					return value
				}
				return deepFreeze(value)
			}),
	})
})

function evictPackageAppSlugCache(input: { userId: string; slug: string }) {
	const slug = input.slug.trim()
	if (!slug) return
	packageAppSlugCache.delete(
		packageAppSlugCacheKey({ userId: input.userId, slug }),
	)
}

/**
 * Eager same-isolate invalidation for publish / projection-refresh / delete
 * flows. Cross-isolate pickup is bounded by
 * {@link invokeContractFreshnessTtlMs}. The commit-tier artifact cache needs
 * no invalidation: a republish changes the commit and therefore the key.
 */
export function invalidateInvokeContractFreshness(input: {
	userId: string
	/**
	 * Every lookup key the package resolves under: its package id plus any
	 * current (and, on rename, previous) kody ids / `kody:@scope/name` refs.
	 */
	packageIdOrKodyIds: Array<string>
	/**
	 * Package-app URL leaves to evict (current leaf, previous leaf on rename,
	 * and retired redirect slugs about to be released). Callers must pass
	 * these explicitly: {@link packageIdOrKodyIds} are often package ids or
	 * `kody:@scope/name` refs, not the name-leaf keys this cache uses.
	 */
	packageAppSlugs?: Array<string>
	sourceId?: string | null
}) {
	for (const packageIdOrKodyId of input.packageIdOrKodyIds) {
		savedPackageCache.delete(
			savedPackageCacheKey({ userId: input.userId, packageIdOrKodyId }),
		)
		if (packageIdOrKodyId.startsWith('kody:@')) {
			// Derive the URL leaf from the scoped name so rename/delete also
			// clears the package-app slug cache (keys are never `kody:@…`).
			evictPackageAppSlugCache({
				userId: input.userId,
				slug: getPackageNameLeaf(packageIdOrKodyId.slice('kody:'.length)),
			})
		} else {
			// When kodyId still equals the leaf, this also clears the slug entry.
			evictPackageAppSlugCache({
				userId: input.userId,
				slug: packageIdOrKodyId,
			})
		}
	}
	for (const slug of input.packageAppSlugs ?? []) {
		evictPackageAppSlugCache({ userId: input.userId, slug })
	}
	if (input.sourceId) {
		sourceRowCache.delete(
			sourceRowCacheKey({ userId: input.userId, sourceId: input.sourceId }),
		)
	}
}
