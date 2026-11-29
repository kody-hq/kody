import { readMonotonicTimeMs } from './tool-timing.ts'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { callerHasRole } from '#mcp/capabilities/access-control.ts'
import { buildMemoryRetrievalQuery } from '#mcp/tools/memory-tool-context.ts'
import { getPackageAppBaseUrl } from '#worker/app-base-url.ts'
import { resolvePublicUsername } from '#worker/identity/user-lookup.ts'
import {
	createTextEmbeddingCache,
	isCapabilitySearchOffline,
} from '#worker/vectorize/embedding.ts'

import { consumeSearchRateLimit } from '#worker/search-rate-limit.ts'
import { getUserPlan } from '#worker/entitlements/service.ts'
import { isPaidPlan, type PlanName } from '#universal/plans.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'

import { resolvePackageIdentitySearch } from './package-search-identity.ts'
import { buildExactPackageSearchResult, searchUnified } from './search-core.ts'
import { searchQueryUsesRankingEmbedding } from './search-domain-overview.ts'
import { loadSearchRowsAndRegistry } from './search-loaders.ts'
import {
	launchSearchMemoryEnrichment,
	settleSearchMemoryEnrichment,
} from './search-memory.ts'
import { elapsedMs } from './search-timing.ts'
import type {
	SearchMemoryEnrichmentSettlement,
	SearchPhaseTimings,
	SearchRowsAndRegistry,
	SearchUnifiedResult,
} from './search-types.ts'
import type { SearchToolArgs } from './search-tool-definition.ts'
import { queryMatchesSynthesizedProvider } from './search-provider-overview.ts'
import { normalizeSearchText } from './understand-search-query.ts'

export type SearchListExecutionResult = {
	result: SearchUnifiedResult
	username: string | null
	warnings: Array<string>
	memorySettlement: SearchMemoryEnrichmentSettlement
	phaseTimings: Partial<SearchPhaseTimings>
	capabilityGuidance?: string
}

type ExecuteSearchListInput = {
	env: Env
	callerContext: McpCallerContext
	conversationId: string
	query: string
	memoryQuery?: string
	limit: number
	userId: OwnerId | null
	includeHiddenPackages: boolean
	memoryContext?: SearchToolArgs['memoryContext']
	/** Optional capability domain id; scopes ranked results to that domain's capabilities. */
	domain?: string
	/**
	 * Filled as each phase finishes, so a caller that abandons the search at
	 * its deadline can still report which phases completed.
	 */
	phaseTimings?: Partial<SearchPhaseTimings>
	/** Aborted when the caller's search deadline passes; later phases stop. */
	signal?: AbortSignal
}

export const executeSearchList = Effect.fn('mcp.executeSearchList')(function* (
	input: ExecuteSearchListInput,
): Effect.fn.Return<SearchListExecutionResult, unknown> {
	const phaseTimings: Partial<SearchPhaseTimings> = input.phaseTimings ?? {}
	// Team-bound search keys discovery to request.org.id; pair that OwnerId with
	// a blank email so plan / rate-limit reverse-resolve the org (member email
	// against a team id always misses and falls through to public free).
	const entitlementEmail = input.userId
		? entitlementEmailForOwner(input.callerContext, input.userId)
		: null
	// Jev eligibility reads the plan fresh, alongside the rate-limit writes;
	// only the abuse ceilings use the cached plan. A failed read keeps hybrid
	// order, like any other Jev failure, instead of failing the search.
	const ownerId = input.userId
	const jevPlan: Effect.Effect<PlanName> =
		input.userId && input.env.APP_DB && ownerId
			? legacy('getUserPlan.searchJev', () =>
					getUserPlan(input.env.APP_DB, {
						userId: ownerId,
						email: entitlementEmail,
					}),
				).pipe(Effect.orElseSucceed(() => 'free' as const))
			: Effect.succeed('free')
	const jevPlanFiber = yield* Effect.forkDetach(jevPlan, {
		startImmediately: true,
	})
	const rateLimitStart = readMonotonicTimeMs()
	// Abuse ceiling only (not an entitlement): reject before embeddings / Jev.
	yield* legacy('consumeSearchRateLimit', () =>
		consumeSearchRateLimit({
			db: input.env.APP_DB,
			userId: input.userId,
			email: entitlementEmail,
		}),
	)
	phaseTimings.rateLimitMs = elapsedMs(rateLimitStart)
	const domainFilter = input.domain?.trim() || undefined
	const usernameStart = readMonotonicTimeMs()
	// Team-bound search must label packages with the org slug, not the actor
	// person handle (otherwise exact URLs and hosted app links go to /@actor/…).
	const boundOrg = input.callerContext.request?.org
	const actor = input.callerContext.user
	const boundToTeamOrg =
		Boolean(boundOrg?.slug?.trim()) &&
		Boolean(actor) &&
		boundOrg!.id !== personalOrgIdForPerson(actor!)
	const username = boundToTeamOrg
		? boundOrg!.slug!.trim()
		: yield* legacy('resolvePublicUsername.searchList', () =>
				resolvePublicUsername({
					db: input.env.APP_DB,
					username: input.callerContext.user?.username ?? null,
					email: input.callerContext.user?.email ?? null,
				}),
			)
	phaseTimings.usernameLookupMs = elapsedMs(usernameStart)
	// Domain-scoped searches rank capabilities only; exact package identity
	// resolution does not apply.
	const identityStart = readMonotonicTimeMs()
	const identityResolution =
		input.query && !domainFilter
			? yield* resolvePackageIdentitySearch({
					db: input.env.APP_DB,
					env: input.env,
					userId: input.userId,
					query: input.query,
					baseUrl: input.callerContext.baseUrl,
					packageAppBaseUrl: getPackageAppBaseUrl({ env: input.env }),
					packageAppLegacyHosts: input.env.PACKAGE_APP_LEGACY_HOSTS,
					username,
					includeHiddenPackages: input.includeHiddenPackages,
				})
			: { recognized: false as const }
	let preloadedSearchRows: SearchRowsAndRegistry | null = null
	let identityMatchesProvider = false
	if (
		identityResolution.recognized &&
		identityResolution.match &&
		input.query.trim().toLowerCase() ===
			identityResolution.match.kodyId.toLowerCase()
	) {
		preloadedSearchRows = yield* loadSearchRowsAndRegistry({
			env: input.env,
			callerContext: input.callerContext,
			userId: input.userId,
			includeHiddenPackages: input.includeHiddenPackages,
		})
		identityMatchesProvider = queryMatchesSynthesizedProvider({
			query: input.query,
			registry: preloadedSearchRows.registry,
		})
	}
	// Includes the exact-identity registry preload so it is not unaccounted.
	phaseTimings.identityResolutionMs = elapsedMs(identityStart)
	const memoryContextRetrievalQuery = buildMemoryRetrievalQuery(
		input.memoryContext,
	)
	const shouldEnrichMemory =
		(Boolean(input.query) || Boolean(memoryContextRetrievalQuery)) &&
		(!identityResolution.recognized || identityMatchesProvider)
	const willRankSearch = !(
		identityResolution.recognized && !identityMatchesProvider
	)
	const embeddingCache = createTextEmbeddingCache(input.env)
	const normalizedQuery = normalizeSearchText(input.query).trim()
	const loadAndRankStart = willRankSearch ? readMonotonicTimeMs() : null
	if (
		willRankSearch &&
		searchQueryUsesRankingEmbedding({
			query: input.query,
			domain: domainFilter,
		}) &&
		normalizedQuery &&
		!isCapabilitySearchOffline(input.env)
	) {
		yield* Effect.forkDetach(
			legacy('embedText.searchWarmup', () =>
				embeddingCache.embedText(normalizedQuery),
			).pipe(Effect.ignore),
			{ startImmediately: true },
		)
	}
	const memoryLaunch = shouldEnrichMemory
		? yield* launchSearchMemoryEnrichment({
				env: input.env,
				callerContext: input.callerContext,
				conversationId: input.conversationId,
				query: input.memoryQuery,
				memoryContext: input.memoryContext,
				embedText: embeddingCache.embedText,
			})
		: null
	const memoryEnrichmentPromise = memoryLaunch?.promise ?? Effect.succeed(null)
	const memoryEnrichmentLaunchedAtMs = memoryLaunch?.launchedAtMs
	let warnings: Array<string> = []
	let result: SearchUnifiedResult
	let capabilityGuidance: string | undefined

	if (identityResolution.recognized && !identityMatchesProvider) {
		result = buildExactPackageSearchResult({
			env: input.env,
			query: input.query,
			match: identityResolution.match,
		})
		const memorySettlement: SearchMemoryEnrichmentSettlement = {
			warnings: [],
			phaseTimings: {},
		}
		warnings.push(...(preloadedSearchRows?.warnings ?? []))
		return {
			result,
			username,
			warnings,
			memorySettlement,
			phaseTimings,
		}
	}

	const rowAndRegistryLoadStart = readMonotonicTimeMs()
	const rows = (
		preloadedSearchRows
			? Effect.succeed(preloadedSearchRows)
			: loadSearchRowsAndRegistry({
					env: input.env,
					callerContext: input.callerContext,
					userId: input.userId,
					includeHiddenPackages: input.includeHiddenPackages,
				})
	).pipe(
		Effect.map((rows) => {
			phaseTimings.rowAndRegistryLoadMs = elapsedMs(rowAndRegistryLoadStart)
			return rows
		}),
	)
	const [searchRows, plan] = yield* Effect.all(
		[rows, Fiber.join(jevPlanFiber)],
		{ concurrency: 2 },
	)
	if (input.signal?.aborted) return yield* Effect.fail(input.signal.reason)
	warnings = searchRows.warnings
	const jevRerankPlanEligible = isPaidPlan(plan)
	const searchUnifiedStart = readMonotonicTimeMs()
	result = yield* searchUnified({
		env: input.env,
		query: input.query,
		limit: input.limit,
		userId: input.userId ?? undefined,
		registry: searchRows.registry,
		optionalRows: searchRows,
		embedText: embeddingCache.embedText,
		...(domainFilter ? { domain: domainFilter } : {}),
		...(callerHasRole(input.callerContext, 'admin')
			? { includeAdminGuides: true }
			: {}),
		...(jevRerankPlanEligible ? { jevRerankPlanEligible: true } : {}),
		...(input.signal ? { signal: input.signal } : {}),
	})
	if (input.signal?.aborted) return yield* Effect.fail(input.signal.reason)
	phaseTimings.searchUnifiedMs = elapsedMs(searchUnifiedStart)
	capabilityGuidance = result.guidance
	const returnsDomainIndex =
		result.matches.length > 0 &&
		result.matches.every((match) => match.type === 'domain')
	const memorySettlement =
		shouldEnrichMemory &&
		(!returnsDomainIndex || Boolean(memoryContextRetrievalQuery))
			? yield* settleSearchMemoryEnrichment({
					promise: memoryEnrichmentPromise,
					launchedAtMs: memoryEnrichmentLaunchedAtMs,
				})
			: ({
					warnings: [],
					phaseTimings: {},
				} satisfies SearchMemoryEnrichmentSettlement)
	Object.assign(phaseTimings, memorySettlement.phaseTimings)
	warnings.push(...memorySettlement.warnings)
	if (loadAndRankStart != null) {
		phaseTimings.loadAndRankMs = elapsedMs(loadAndRankStart)
	}

	return {
		result,
		username,
		warnings,
		memorySettlement,
		phaseTimings,
		...(capabilityGuidance ? { capabilityGuidance } : {}),
	}
})
