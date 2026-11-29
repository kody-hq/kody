import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { kv as kvOutbound } from '@kody-internal/shared/effect/outbound.ts'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { listPackageSubscriptions } from '#worker/package-registry/manifest.ts'
import {
	listSavedPackagesByIds,
	listSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { loadManifestsForSavedPackages } from './saved-package-manifest-discovery.ts'

/**
 * Per-user KV cache of computed topic → package-id lists for package-event
 * subscription discovery.
 *
 * The package manifest remains the only source of truth. This key is a cache of
 * that computed projection: wakes read one KV value instead of every saved
 * package's manifest. Prefer a normalized source of truth plus a cache of
 * computed values over a denormalized topic-index table.
 *
 * Invalidation uses a generation stamp (no TTL): publish/unpublish bumps the
 * generation first so a failed delete or a late wake write cannot leave wakes
 * matching a pre-publish map. Incomplete scans (manifest load failures) never
 * write the map.
 */

export const packageSubscriptionTopicMapVersion = 1
export const packageSubscriptionTopicMapPrefix = 'package-subscription-topics'
export const packageSubscriptionTopicGenerationPrefix =
	'package-subscription-topics-gen'

export type PackageSubscriptionTopicMap = {
	version: typeof packageSubscriptionTopicMapVersion
	userId: string
	generation: number
	byTopic: Record<string, Array<string>>
	cachedAt: string
}

export type PackageSubscriptionTopicScanResult = {
	map: PackageSubscriptionTopicMap
	manifestLoadFailures: number
}

type SubscriptionTopicCacheEnv = Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV'>

function getSubscriptionTopicKv(env: SubscriptionTopicCacheEnv) {
	const kv = (env as { BUNDLE_ARTIFACTS_KV?: KVNamespace }).BUNDLE_ARTIFACTS_KV
	if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
		return null
	}
	return kv
}

export function buildPackageSubscriptionTopicMapKey(userId: string) {
	return [
		packageSubscriptionTopicMapPrefix,
		`v${packageSubscriptionTopicMapVersion}`,
		userId,
	].join(':')
}

export function buildPackageSubscriptionTopicGenerationKey(userId: string) {
	return [
		packageSubscriptionTopicGenerationPrefix,
		`v${packageSubscriptionTopicMapVersion}`,
		userId,
	].join(':')
}

function isPackageSubscriptionTopicMap(
	value: unknown,
	userId: string,
): value is PackageSubscriptionTopicMap {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return false
	}
	const record = value as Record<string, unknown>
	if (record['version'] !== packageSubscriptionTopicMapVersion) return false
	if (record['userId'] !== userId) return false
	if (
		typeof record['generation'] !== 'number' ||
		!Number.isFinite(record['generation']) ||
		record['generation'] < 0
	) {
		return false
	}
	const byTopic = record['byTopic']
	if (!byTopic || typeof byTopic !== 'object' || Array.isArray(byTopic)) {
		return false
	}
	for (const [topic, packageIds] of Object.entries(
		byTopic as Record<string, unknown>,
	)) {
		if (typeof topic !== 'string' || topic.trim().length === 0) return false
		if (!Array.isArray(packageIds)) return false
		if (
			!packageIds.every(
				(packageId) =>
					typeof packageId === 'string' && packageId.trim().length > 0,
			)
		) {
			return false
		}
	}
	return typeof record['cachedAt'] === 'string'
}

function emptyTopicMap(
	userId: string,
	generation: number,
	cachedAt: string,
): PackageSubscriptionTopicMap {
	return {
		version: packageSubscriptionTopicMapVersion,
		userId,
		generation,
		byTopic: {},
		cachedAt,
	}
}

function isMissingSavedPackagesTableError(error: unknown) {
	return (
		error instanceof Error &&
		error.message.toLowerCase().includes('no such table: saved_packages')
	)
}

export const readPackageSubscriptionTopicGeneration = Effect.fn(
	'package-invocations.subscription-topic-cache.readPackageSubscriptionTopicGeneration',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	userId: string
}): Effect.fn.Return<number, unknown> {
	const kv = getSubscriptionTopicKv(input.env)
	if (!kv) return 0
	const raw = yield* kvOutbound('subscription-topic-cache.readGeneration', () =>
		kv.get(buildPackageSubscriptionTopicGenerationKey(input.userId)),
	)
	const generation = Number(raw)
	return Number.isFinite(generation) && generation >= 0 ? generation : 0
})

const generationTokenBytes = 6

/**
 * Mint a unique generation token. Do not read-then-increment: concurrent
 * refreshes that share `n+1` can both pass the write check and leave the
 * earlier (stale) map cached with no TTL.
 *
 * Uses a 48-bit crypto token, not a clock. `Date.now() * 1000` plus `% 1000`
 * entropy only had 1000 values per millisecond, so two same-ms bumps could
 * share a generation and the earlier scan could overwrite. Stays inside
 * `Number.MAX_SAFE_INTEGER` so KV stringification is exact. Never mints 0: a
 * missing key reads as 0.
 */
export function mintPackageSubscriptionTopicGeneration(): number {
	const bytes = new Uint8Array(generationTokenBytes)
	crypto.getRandomValues(bytes)
	let value = 0
	for (const byte of bytes) {
		value = value * 256 + byte
	}
	return value === 0 ? 1 : value
}

/**
 * Bump the per-user generation before rewriting the map. Each bump mints a
 * unique token (not `n+1`) so concurrent refreshes never share a generation.
 * Reads treat a map whose generation does not match as a miss, so a failed
 * delete or a late wake write cannot leave wakes matching a pre-publish
 * projection.
 */
export const bumpPackageSubscriptionTopicGeneration = Effect.fn(
	'package-invocations.subscription-topic-cache.bumpPackageSubscriptionTopicGeneration',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	userId: string
}): Effect.fn.Return<number, unknown> {
	const kv = getSubscriptionTopicKv(input.env)
	if (!kv) return 0
	const next = mintPackageSubscriptionTopicGeneration()
	// No expirationTtl: a TTL could hide a newly published subscription.
	yield* kvOutbound('subscription-topic-cache.bumpGeneration', () =>
		kv.put(
			buildPackageSubscriptionTopicGenerationKey(input.userId),
			String(next),
		),
	)
	return next
})

/**
 * Scan every saved package manifest for the user and build the topic map.
 * Callers must not write the map when `manifestLoadFailures > 0`.
 */
export const scanPackageSubscriptionTopicMap = Effect.fn(
	'package-invocations.subscription-topic-cache.scanPackageSubscriptionTopicMap',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	baseUrl: string
	userId: string
	generation?: number
}): Effect.fn.Return<PackageSubscriptionTopicScanResult, unknown> {
	const generation =
		input.generation ??
		(yield* readPackageSubscriptionTopicGeneration({
			env: input.env,
			userId: input.userId,
		}))
	const savedPackagesAttempt = yield* legacy(
		'package-registry.listSavedPackagesByUserId',
		() =>
			listSavedPackagesByUserId(input.env.APP_DB, {
				userId: input.userId,
			}),
	).pipe(
		Effect.map((value) => ({ ok: true as const, value })),
		Effect.catch((error) => {
			if (isMissingSavedPackagesTableError(error)) {
				return Effect.succeed({ ok: false as const })
			}
			return Effect.fail(error)
		}),
	)
	if (!savedPackagesAttempt.ok) {
		const cachedAt = DateTime.formatIso(yield* DateTime.now)
		return {
			map: emptyTopicMap(input.userId, generation, cachedAt),
			manifestLoadFailures: 0,
		}
	}
	const savedPackages = savedPackagesAttempt.value
	const byTopic = new Map<string, Set<string>>()
	let manifestLoadFailures = 0
	const settled = yield* loadManifestsForSavedPackages({
		env: input.env,
		userId: input.userId,
		savedPackages,
	})
	for (const [index, result] of settled.entries()) {
		if (result.status !== 'fulfilled') {
			manifestLoadFailures += 1
			const savedPackage = savedPackages[index]
			console.warn('package-subscription-topic-map-manifest-load-failed', {
				userId: input.userId,
				packageId: savedPackage?.id,
				sourceId: savedPackage?.sourceId,
				error: result.reason,
			})
			continue
		}
		for (const topic of listPackageSubscriptions(result.value.manifest).map(
			(subscription) => subscription.topic,
		)) {
			const packageIds = byTopic.get(topic) ?? new Set<string>()
			packageIds.add(result.value.savedPackage.id)
			byTopic.set(topic, packageIds)
		}
	}
	const serialized: Record<string, Array<string>> = {}
	for (const topic of [...byTopic.keys()].sort((left, right) =>
		left.localeCompare(right),
	)) {
		serialized[topic] = [...(byTopic.get(topic) ?? [])].sort((left, right) =>
			left.localeCompare(right),
		)
	}
	const cachedAt = DateTime.formatIso(yield* DateTime.now)
	return {
		map: {
			version: packageSubscriptionTopicMapVersion,
			userId: input.userId,
			generation,
			byTopic: serialized,
			cachedAt,
		},
		manifestLoadFailures,
	}
})

export const readPackageSubscriptionTopicMap = Effect.fn(
	'package-invocations.subscription-topic-cache.readPackageSubscriptionTopicMap',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	userId: string
}): Effect.fn.Return<PackageSubscriptionTopicMap | null, unknown> {
	const kv = getSubscriptionTopicKv(input.env)
	if (!kv) return null
	const [raw, generation] = yield* Effect.all(
		[
			kvOutbound('subscription-topic-cache.readMap', () =>
				kv.get(buildPackageSubscriptionTopicMapKey(input.userId), {
					type: 'json',
				}),
			),
			readPackageSubscriptionTopicGeneration(input),
		],
		{ concurrency: 'unbounded' },
	)
	if (!isPackageSubscriptionTopicMap(raw, input.userId)) return null
	// Stale write from a wake that finished after a publish bump is a miss.
	if (raw.generation !== generation) return null
	return raw
})

export const writePackageSubscriptionTopicMap = Effect.fn(
	'package-invocations.subscription-topic-cache.writePackageSubscriptionTopicMap',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	map: PackageSubscriptionTopicMap
}): Effect.fn.Return<void, unknown> {
	const kv = getSubscriptionTopicKv(input.env)
	if (!kv) return
	const generation = yield* readPackageSubscriptionTopicGeneration({
		env: input.env,
		userId: input.map.userId,
	})
	if (input.map.generation !== generation) {
		// A publish/unpublish bumped generation while this scan ran — do not
		// overwrite the newer (or pending) projection.
		return
	}
	// No expirationTtl: a TTL could hide a newly published subscription.
	yield* kvOutbound('subscription-topic-cache.writeMap', () =>
		kv.put(
			buildPackageSubscriptionTopicMapKey(input.map.userId),
			JSON.stringify(input.map),
		),
	)
})

/**
 * Drop the cached map so the next wake cannot match a stale projection.
 * Prefer this before a rebuild when a publish/unpublish changes manifests.
 */
export const invalidatePackageSubscriptionTopicMap = Effect.fn(
	'package-invocations.subscription-topic-cache.invalidatePackageSubscriptionTopicMap',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	userId: string
}): Effect.fn.Return<void, unknown> {
	const kv = getSubscriptionTopicKv(input.env)
	if (!kv || typeof kv.delete !== 'function') return
	yield* kvOutbound('subscription-topic-cache.invalidateMap', () =>
		kv.delete(buildPackageSubscriptionTopicMapKey(input.userId)),
	)
})

/**
 * Remove map and generation keys for account deletion.
 */
export const deletePackageSubscriptionTopicCacheForUser = Effect.fn(
	'package-invocations.subscription-topic-cache.deletePackageSubscriptionTopicCacheForUser',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	userId: string
}): Effect.fn.Return<void, unknown> {
	const kv = getSubscriptionTopicKv(input.env)
	if (!kv || typeof kv.delete !== 'function') return
	yield* Effect.all(
		[
			kvOutbound('subscription-topic-cache.deleteMap', () =>
				kv.delete(buildPackageSubscriptionTopicMapKey(input.userId)),
			),
			kvOutbound('subscription-topic-cache.deleteGeneration', () =>
				kv.delete(buildPackageSubscriptionTopicGenerationKey(input.userId)),
			),
		],
		{ concurrency: 'unbounded', discard: true },
	)
})

/**
 * Bump generation, delete the map, then recompute. Generation bumps first so a
 * failed delete still forces the next wake to miss (and rescan) instead of
 * matching a pre-publish map. Incomplete scans do not write.
 */
export const refreshPackageSubscriptionTopicMap = Effect.fn(
	'package-invocations.subscription-topic-cache.refreshPackageSubscriptionTopicMap',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	baseUrl: string
	userId: string
}): Effect.fn.Return<PackageSubscriptionTopicMap | null, unknown> {
	const kv = getSubscriptionTopicKv(input.env)
	if (!kv) return null
	const generation = yield* bumpPackageSubscriptionTopicGeneration(input)
	yield* invalidatePackageSubscriptionTopicMap(input).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('package-subscription-topic-map-invalidate-failed', {
					userId: input.userId,
					error,
				})
			}),
		),
	)
	const scanned = yield* scanPackageSubscriptionTopicMap({
		...input,
		generation,
	})
	if (scanned.manifestLoadFailures > 0) {
		// Leave the key missing so the next wake rescans rather than trusting
		// a partial map that dropped subscribers.
		return null
	}
	yield* writePackageSubscriptionTopicMap({
		env: input.env,
		map: scanned.map,
	})
	return scanned.map
})

/**
 * Wake path: one KV get on hit; on miss, scan once, fill KV only when the
 * scan was complete and generation is unchanged, return the map.
 */
export const getOrFillPackageSubscriptionTopicMap = Effect.fn(
	'package-invocations.subscription-topic-cache.getOrFillPackageSubscriptionTopicMap',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	baseUrl: string
	userId: string
}): Effect.fn.Return<PackageSubscriptionTopicMap, unknown> {
	const cached = yield* readPackageSubscriptionTopicMap(input)
	if (cached) return cached
	const generation = yield* readPackageSubscriptionTopicGeneration(input)
	const scanned = yield* scanPackageSubscriptionTopicMap({
		...input,
		generation,
	})
	if (scanned.manifestLoadFailures === 0) {
		yield* writePackageSubscriptionTopicMap({
			env: input.env,
			map: scanned.map,
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('package-subscription-topic-map-write-failed', {
						userId: input.userId,
						error,
					})
				}),
			),
		)
	}
	return scanned.map
})

/**
 * Resolve candidate package ids for a topic from the per-user map (hit or
 * miss-fill). When KV is unavailable, returns null so callers can fall back to
 * a full uncached scan.
 */
export const resolvePackageIdsForSubscriptionTopic = Effect.fn(
	'package-invocations.subscription-topic-cache.resolvePackageIdsForSubscriptionTopic',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	baseUrl: string
	userId: string
	topic: string
}): Effect.fn.Return<Array<string> | null, unknown> {
	if (!getSubscriptionTopicKv(input.env)) return null
	const map = yield* getOrFillPackageSubscriptionTopicMap(input)
	return map.byTopic[input.topic] ?? []
})

export const listSavedPackagesForSubscriptionTopic = Effect.fn(
	'package-invocations.subscription-topic-cache.listSavedPackagesForSubscriptionTopic',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	baseUrl: string
	userId: string
	topic: string
}): Effect.fn.Return<
	{
		savedPackages: Array<SavedPackageRecord>
		/**
		 * True when the topic map was consulted (hit or miss-fill). False when KV
		 * was unavailable and the caller must scan every saved package.
		 */
		usedTopicMap: boolean
	},
	unknown
> {
	const packageIds = yield* resolvePackageIdsForSubscriptionTopic(input)
	if (packageIds === null) {
		return { savedPackages: [], usedTopicMap: false }
	}
	if (packageIds.length === 0) {
		return { savedPackages: [], usedTopicMap: true }
	}
	const savedPackages = yield* legacy(
		'package-registry.listSavedPackagesByIds',
		() =>
			listSavedPackagesByIds(input.env.APP_DB, {
				userId: input.userId,
				packageIds,
			}),
	)
	return { savedPackages, usedTopicMap: true }
})

/**
 * Read the topic map when present and generation-current. Returns `null` when
 * KV is unavailable, the key is missing, or the map is stale.
 */
export const tryReadPackageSubscriptionTopicMap = Effect.fn(
	'package-invocations.subscription-topic-cache.tryReadPackageSubscriptionTopicMap',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	userId: string
}): Effect.fn.Return<PackageSubscriptionTopicMap | null, unknown> {
	if (!getSubscriptionTopicKv(input.env)) return null
	return yield* readPackageSubscriptionTopicMap(input)
})

/**
 * Write a wake-built map only when it matches the current generation and the
 * scan had no manifest failures. Returns whether the write was attempted.
 */
export const fillPackageSubscriptionTopicMapFromWakeScan = Effect.fn(
	'package-invocations.subscription-topic-cache.fillPackageSubscriptionTopicMapFromWakeScan',
)(function* (input: {
	env: SubscriptionTopicCacheEnv
	userId: string
	generation: number
	byTopic: Record<string, Array<string>>
	manifestLoadFailures: number
}): Effect.fn.Return<boolean, unknown> {
	if (input.manifestLoadFailures > 0) return false
	const cachedAt = DateTime.formatIso(yield* DateTime.now)
	yield* writePackageSubscriptionTopicMap({
		env: input.env,
		map: {
			version: packageSubscriptionTopicMapVersion,
			userId: input.userId,
			generation: input.generation,
			byTopic: input.byTopic,
			cachedAt,
		},
	})
	return true
})
