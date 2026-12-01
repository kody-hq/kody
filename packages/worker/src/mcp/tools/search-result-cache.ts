import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import type {
	BuildSavedPackageSearchRowsResult,
	OptionalSearchRowsResult,
	PackageSearchRow,
	SearchUnifiedResult,
} from './search-types.ts'

/**
 * Isolate-local search caches. Both are keyed by a catalog version derived
 * from the rows the caller can see right now, so any package, secret,
 * integration, or capability change (including visibility changes such as
 * hiding a package or a permission edit) produces a new key on the next
 * search. TTLs only bound how long an unchanged catalog is reused.
 */

/** Ranked `search({ query })` results: burst and repeat queries. */
export const rankedSearchResultCacheTtlMs = 60_000
/** Per-org package rows, including their memoized source hydrations. */
export const searchPackageRowsCacheTtlMs = 5 * 60_000

const rankedSearchResultCache = new PromiseLruCache<SearchUnifiedResult>({
	ttlMs: rankedSearchResultCacheTtlMs,
	limit: 200,
})

const searchPackageRowsCache =
	new PromiseLruCache<BuildSavedPackageSearchRowsResult>({
		ttlMs: searchPackageRowsCacheTtlMs,
		limit: 64,
		retainSettled: true,
	})

const packageCatalogVersionByRows = new WeakMap<
	ReadonlyArray<PackageSearchRow>,
	string
>()

/**
 * Reuse the caller's package rows (lean projections plus any source
 * hydration already done) while the visible records are unchanged. The
 * key hashes every visible record, so an edit, publish (`updatedAt`),
 * hide, delete, fork-listing change, or permission change misses.
 */
export async function loadCachedSearchPackageRows(input: {
	ownerId: string
	baseUrl: string
	records: ReadonlyArray<PackageSearchRow['record']>
	build: () => Promise<BuildSavedPackageSearchRowsResult>
}): Promise<BuildSavedPackageSearchRowsResult> {
	const catalogVersion = await sha256Hex(JSON.stringify(input.records))
	const result = await searchPackageRowsCache.getOrCreate({
		cacheKey: [input.ownerId, input.baseUrl, catalogVersion].join('\n'),
		create: input.build,
	})
	// Ranking writes hydrated exports and READMEs onto the rows it reads.
	// Hand out shallow copies so those writes stay in this search; the
	// memoized `hydrate` source load is still shared.
	const rows = result.rows.map((row) => ({ ...row }))
	packageCatalogVersionByRows.set(rows, catalogVersion)
	return { ...result, rows }
}

/**
 * Catalog version for a ranked search: the visible package records, secret
 * and integration rows, and capability names in the filtered registry.
 */
export async function searchCatalogVersion(input: {
	rows: OptionalSearchRowsResult
	capabilityNames: ReadonlyArray<string>
}): Promise<string> {
	const packageVersion =
		packageCatalogVersionByRows.get(input.rows.packageRows) ??
		(await sha256Hex(
			JSON.stringify(input.rows.packageRows.map((row) => row.record)),
		))
	return await sha256Hex(
		JSON.stringify([
			packageVersion,
			input.rows.userSecretRows,
			input.rows.userIntegrationRows,
			[...input.capabilityNames].sort(),
		]),
	)
}

/**
 * Everything that changes what a ranked search may return for this caller.
 * Entity-detail lookups never use this cache.
 */
export type RankedSearchCacheScope = {
	personId: string
	orgId: string
	/** Ranking owner (personal or team); routes may rank for different owners. */
	ownerId: string
	query: string
	limit: number
	domain: string | null
	includeHiddenPackages: boolean
	includeAdminGuides: boolean
	jevRerankPlanEligible: boolean
	confidentMatchDetail: boolean
	catalogVersion: string
}

export function rankedSearchCacheKey(scope: RankedSearchCacheScope): string {
	return JSON.stringify([
		scope.personId,
		scope.orgId,
		scope.ownerId,
		scope.query,
		scope.limit,
		scope.domain,
		scope.includeHiddenPackages,
		scope.includeAdminGuides,
		scope.jevRerankPlanEligible,
		scope.confidentMatchDetail,
		scope.catalogVersion,
	])
}

/** A deep copy so formatting on one response never edits the cached result. */
export async function readRankedSearchResult(
	key: string,
): Promise<SearchUnifiedResult | null> {
	const cached = rankedSearchResultCache.get(key)
	if (!cached) return null
	const copy = structuredClone(await cached)
	// The original phase timings described the miss, not this response.
	copy.phaseTimings = {
		queryUnderstandingMs: 0,
		candidateGenerationMs: 0,
		rerankingMs: 0,
	}
	// No model call ran for this response.
	const jevRerank = copy.telemetry.jevRerank
	if (jevRerank) {
		jevRerank.aiCallCount = 0
		jevRerank.usage = { inputTokens: null, outputTokens: null }
	}
	return copy
}

/**
 * Cache only complete answers: offline ranking and Jev timeouts or errors
 * should get a fresh attempt on the next search.
 */
export function writeRankedSearchResult(
	key: string,
	result: SearchUnifiedResult,
): void {
	if (result.offline) return
	const outcome = result.telemetry.jevRerank?.outcome
	if (outcome && outcome !== 'applied' && !outcome.startsWith('skipped')) {
		return
	}
	let copy: SearchUnifiedResult
	try {
		copy = structuredClone(result)
	} catch (error: unknown) {
		// The next identical search ranks again instead of hitting the cache.
		console.warn('search-ranked-result-cache-write-failed', error)
		return
	}
	rankedSearchResultCache.set(key, Promise.resolve(copy))
}
