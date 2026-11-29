// effect-edge: Promise callback for a framework or external API
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Cause from 'effect/Cause'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { EmailVerificationDelivery } from '#universal/email-verification-delivery.ts'
import {
	buildForkPrompt,
	toOnboardingFeaturedListing,
	toPublicCommunityListing,
	toViewerListingInstall,
	type OnboardingFeaturedListing,
	type PublicCommunityListing,
	type ViewerListingInstall,
} from '#app/community-public.ts'
import {
	buildCommunityDetailListingCacheKey,
	buildCommunityFeaturedCacheKey,
	buildCommunityIndexCacheKey,
	buildCommunityOnboardingMcpPackagesCacheKey,
	getOrSetDataCache,
} from '#app/data-cache.ts'
import { parseCommunityListingCategory } from '#universal/community-categories.ts'
import { listOnboardingFeaturedMcpListingIds } from '#universal/onboarding-mcp-chooser.ts'
import { parseCommunityListingSort } from '#universal/community-search.ts'
import { fallbackDefaultBranchName } from '#universal/package-files.ts'
import type {
	CommunityDetailLoaderData,
	CommunityIndexLoaderData,
} from '#universal/loader-data.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadViewerPrivateCommunityForks } from '#app/community-forks-data.ts'
import { setRequestDataCacheLookup } from '#app/request-cache.ts'
import {
	countCommunityForksByListingIds,
	listCommunityForksByListingIdsAndUser,
} from '#worker/community/repo.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { resolveCachedArtifactSourceHead } from '#worker/repo/artifact-head-cache.ts'
import { recordServerTiming } from '#worker/request-context.ts'
import {
	getCommunityCategoryCounts,
	getCommunityListingWithAggregates,
	getCommunityListingsByIds,
	listCommunityIndexOverview,
	listCommunityListingsWithAggregates,
	listFeaturedCommunityListingsWithAggregates,
	searchCommunityListings,
} from '#worker/community/service.ts'
import { getUserSocialRowByUsername } from '#worker/community/profile-repo.ts'
import { loadOwnerProfilePublic } from '#worker/orgs/org-public-profile.ts'
import { resolveListingPinAncestry } from '#worker/community/fork-listing-relation.ts'
import { resolveViewerListingInstalls } from '#worker/community/viewer-install.ts'
import {
	listSavedPackagesByIds,
	listSavedPackagesBySlugs,
} from '#worker/package-registry/repo.ts'
import {
	getMcpUserPackageScope,
	getPackageScopeByUserId,
} from '#worker/package-registry/user-scope.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { resolveCommunityInstallOwner } from '#app/community-install-org.ts'

const onboardingFeaturedListingLimit = 12

function isCommunityDataCacheEnabled(env: Env) {
	const sentryEnv = (env as { SENTRY_ENVIRONMENT?: string }).SENTRY_ENVIRONMENT
	return sentryEnv !== 'test'
}

const loadWithCommunityCache = Effect.fn(
	'community-data.loadWithCommunityCache',
)(function* <T>(
	env: Env,
	request: Request,
	key: string,
	load: () => Effect.Effect<T, unknown>,
): Effect.fn.Return<T, unknown> {
	if (!isCommunityDataCacheEnabled(env)) {
		setRequestDataCacheLookup(request, 'miss')
		return yield* load()
	}

	const { value, lookup } = yield* getOrSetDataCache({
		key,
		load: () => runEdge(load()),
	})
	setRequestDataCacheLookup(request, lookup)
	return value
})

type CommunityIndexInput = {
	query: string
	sort: string | null
	category: string | null
	limit: number
	/** Org whose installs badge the listings; null keeps the personal org. */
	installOrg?: string | null
}
const requestIndexDataStore = new WeakMap<
	Request,
	Map<string, Effect.Effect<CommunityIndexLoaderData, unknown>>
>()

export const loadCommunityIndexData = Effect.fn(
	'community-data.loadCommunityIndexData',
)(function* (env: Env, request: Request, resource: CommunityIndexInput) {
	let reads = requestIndexDataStore.get(request)
	if (!reads) {
		reads = new Map()
		requestIndexDataStore.set(request, reads)
	}
	const key = JSON.stringify(resource)
	let pending = reads.get(key)
	if (!pending) {
		pending = yield* Effect.cached(
			loadCommunityIndexDataUncached(env, request, resource),
		)
		reads.set(key, pending)
	}
	return yield* pending
})

const loadCommunityIndexDataUncached = Effect.fn(
	'community-data.loadCommunityIndexDataUncached',
)(function* (
	env: Env,
	request: Request,
	resource: CommunityIndexInput,
): Effect.fn.Return<CommunityIndexLoaderData, unknown> {
	const query = resource.query.trim()
	const sort = parseCommunityListingSort(resource.sort)
	const category = parseCommunityListingCategory(resource.category)
	const overview = query.length === 0 && category == null
	const limit = Math.min(100, Math.max(1, Math.floor(resource.limit)))

	const cacheKey = buildCommunityIndexCacheKey({
		query,
		sort,
		limit,
		category,
		overview,
	})
	const viewerPromise = readOptionalAuthenticatedAppUser(request, env).pipe(
		Effect.flatMap(
			Effect.fnUntraced(function* (
				appUser: {
					sessionUserId: string
					userId: number
					username: string
					email: string
					emailVerified: boolean
					emailVerificationDelivery: EmailVerificationDelivery | null
					displayName: string
					roles: ('user' | 'admin')[]
					permissions: (
						| 'create:user:own'
						| 'create:user:any'
						| 'create:role:own'
						| 'create:role:any'
						| 'read:user:own'
						| 'read:user:any'
						| 'read:role:own'
						| 'read:role:any'
						| 'update:user:own'
						| 'update:user:any'
						| 'update:role:own'
						| 'update:role:any'
						| 'delete:user:own'
						| 'delete:user:any'
						| 'delete:role:own'
						| 'delete:role:any'
					)[]
					artifactOwnerIds: string[]
					mcpUser: McpUserContext
					request: RequestContext
				} | null,
			) {
				return {
					user: appUser?.mcpUser ?? null,
					installOwner: appUser
						? yield* resolveViewerInstallOwner({
								env,
								request,
								user: appUser,
								orgSlug: resource.installOrg,
							})
						: null,
				}
			}),
		),
	)
	const cached = yield* legacy('community-data.recordServerTiming', () =>
		recordServerTiming(
			'community-listings',
			() => {
				return runEdge(
					Effect.gen(function* () {
						return yield* loadWithCommunityCache(
							env,
							request,
							cacheKey,
							Effect.fnUntraced(function* () {
								if (overview) {
									const overviewResult = yield* legacy(
										'community-data.listCommunityIndexOverview',
										() =>
											listCommunityIndexOverview({
												env,
												sort,
											}),
									)
									return {
										listings: overviewResult.listings.map(
											toPublicCommunityListing,
										),
										groups: overviewResult.groups.map((group) => ({
											category: group.category,
											listings: group.listings.map(toPublicCommunityListing),
											total: group.total,
										})),
										categoryCounts: overviewResult.categoryCounts,
									}
								}
								const [rows, categoryCounts] = yield* Effect.all(
									[
										query
											? legacy('community-data.searchCommunityListings', () =>
													searchCommunityListings({
														env,
														query,
														limit,
														sort,
														category,
													}),
												)
											: legacy(
													'community-data.listCommunityListingsWithAggregates',
													() =>
														listCommunityListingsWithAggregates({
															env,
															includeDelisted: false,
															limit,
															offset: 0,
															sort,
															category,
														}),
												),
										legacy('community-data.getCommunityCategoryCounts', () =>
											getCommunityCategoryCounts({ env }),
										),
									],
									{ concurrency: 'unbounded' },
								)
								return {
									listings: rows.map(toPublicCommunityListing),
									groups: null,
									categoryCounts,
								}
							}),
						)
					}),
				)
			},
			request,
		),
	)

	const { user, installOwner } = yield* legacy(
		'community-data.recordServerTiming',
		() =>
			recordServerTiming(
				'viewer-auth',
				() => {
					return runEdge(
						Effect.gen(function* () {
							return yield* viewerPromise
						}),
					)
				},
				request,
			),
	)
	const visibleListings = overview
		? (cached.groups ?? []).flatMap((group) => group.listings)
		: cached.listings
	const listings = yield* legacy('community-data.recordServerTiming', () =>
		recordServerTiming(
			'viewer-installs',
			() => {
				return runEdge(
					Effect.gen(function* () {
						return yield* overlayViewerInstallsOnListings({
							env,
							user,
							ownerId: installOwner?.ownerId,
							listings: visibleListings,
							request,
						})
					}),
				)
			},
			request,
		),
	)
	const listingById = new Map(listings.map((listing) => [listing.id, listing]))
	return {
		ok: true,
		listings,
		groups:
			cached.groups == null
				? null
				: cached.groups.map((group) => ({
						...group,
						listings: group.listings
							.map((listing) => listingById.get(listing.id))
							.filter((listing) => listing != null),
					})),
		categoryCounts: cached.categoryCounts,
		query: query || null,
		sort,
		category,
		installOrg: installOwner?.orgSlug ?? null,
	}
})

/**
 * Featured starter packages for the onboarding page. Fails open to an empty
 * list: onboarding must render even if the community tables are unavailable.
 */
export const loadOnboardingFeaturedListings = Effect.fn(
	'community-data.loadOnboardingFeaturedListings',
)(function* (
	env: Env,
	request: Request,
): Effect.fn.Return<Array<OnboardingFeaturedListing>, unknown> {
	const cacheKey = buildCommunityFeaturedCacheKey(
		onboardingFeaturedListingLimit,
	)
	const viewerPromise = readOptionalAuthenticatedViewer(request, env)
	return yield* Effect.gen(function* () {
		const listings = yield* loadWithCommunityCache(
			env,
			request,
			cacheKey,
			Effect.fnUntraced(function* () {
				const rows = yield* legacy(
					'community-data.listFeaturedCommunityListingsWithAggregates',
					() =>
						listFeaturedCommunityListingsWithAggregates({
							env,
							limit: onboardingFeaturedListingLimit,
						}),
				)
				return rows.map(toOnboardingFeaturedListing)
			}),
		)
		const user = yield* viewerPromise
		return yield* overlayViewerInstallsOnListings({
			env,
			user,
			listings,
		})
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.error('Failed to load onboarding featured listings:', error)
				return []
			}),
		),
	)
})

/**
 * Official `@kody/*-mcp` listings paired with the Step 2 chooser. Loaded by
 * pinned listing id so they appear even when an admin has not featured them.
 * Fails open to an empty list. Connect auto-forks these helpers; do not load
 * official API packages here for live person-account invoke.
 */
export const loadOnboardingMcpChooserListings = Effect.fn(
	'community-data.loadOnboardingMcpChooserListings',
)(function* (
	env: Env,
	request: Request,
): Effect.fn.Return<Array<OnboardingFeaturedListing>, unknown> {
	const listingIds = listOnboardingFeaturedMcpListingIds()
	const viewerPromise = readOptionalAuthenticatedViewer(request, env)
	return yield* Effect.gen(function* () {
		const listings = yield* loadWithCommunityCache(
			env,
			request,
			buildCommunityOnboardingMcpPackagesCacheKey(),
			Effect.fnUntraced(function* () {
				const rows = yield* legacy(
					'community-data.getCommunityListingsByIds',
					() =>
						getCommunityListingsByIds(env.APP_DB, listingIds, {
							includeDelisted: false,
						}),
				)
				return rows.map(toOnboardingFeaturedListing)
			}),
		)
		const user = yield* viewerPromise
		return yield* overlayViewerInstallsOnListings({
			env,
			user,
			listings,
		})
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.error('Failed to load onboarding MCP chooser listings:', error)
				return []
			}),
		),
	)
})

// One SSR request loads detail data twice: once in the HTML handler for the
// loaderData embed and once in the frame renderer during streaming. Memoize
// per Request so the second call reuses the first load. Forget rejected loads
// so `runD1WithRetry` around `loadPackagePageUncached` can re-read after a
// transient D1 lock instead of replaying the cached rejection (KODY-B7).
const requestDetailDataStore = new WeakMap<
	Request,
	Map<string, Effect.Effect<CommunityDetailLoaderData | null, unknown>>
>()

export const loadCommunityDetailData = Effect.fn(
	'community-data.loadCommunityDetailData',
)(function* (
	env: Env,
	request: Request,
	listingId: string,
	installOrg: string | null = null,
) {
	let byListingId = requestDetailDataStore.get(request)
	if (!byListingId) {
		byListingId = new Map()
		requestDetailDataStore.set(request, byListingId)
	}
	const key = `${listingId}\n${installOrg ?? ''}`
	let pending = byListingId.get(key)
	if (!pending) {
		const cached = yield* Effect.cached(
			loadCommunityDetailDataUncached(env, request, listingId, installOrg),
		)
		const evictOnFailure = cached.pipe(
			Effect.tapCause(() =>
				Effect.sync(() => {
					if (byListingId.get(key) === evictOnFailure) {
						byListingId.delete(key)
					}
				}),
			),
		)
		pending = evictOnFailure
		byListingId.set(key, pending)
	}
	return yield* pending
})

/**
 * The public listing with aggregates, the Artifacts repo behind it, and the
 * package runtime pin. Cached as one unit so a warm isolate answers the
 * listing half of a page without touching D1. The owner's profile visibility
 * is deliberately not in here: it is a privacy control and stays a fresh
 * read on every request.
 */
type CommunityDetailPublicData = {
	listing: PublicCommunityListing
	sourceRepoId: string | null
	publishedCommit: string | null
}

function loadCommunityDetailPublicData(
	env: Env,
	request: Request,
	listingId: string,
): Effect.Effect<CommunityDetailPublicData | null, unknown> {
	return loadWithCommunityCache(
		env,
		request,
		buildCommunityDetailListingCacheKey(listingId),
		() =>
			legacy('community-data.recordServerTiming', () =>
				recordServerTiming(
					'listing',
					() => {
						return runEdge(
							Effect.gen(function* () {
								const row = yield* legacy(
									'community-data.getCommunityListingWithAggregates',
									() =>
										getCommunityListingWithAggregates({
											env,
											listingId,
											includeDelisted: false,
										}),
								)
								if (!row) return null
								const source = yield* legacy(
									'community-data.getEntitySourceById',
									() => getEntitySourceById(env.APP_DB, row.sourceId),
								)
								return {
									listing: toPublicCommunityListing(row),
									sourceRepoId: source?.repo_id ?? null,
									publishedCommit: source?.published_commit ?? null,
								}
							}),
						)
					},
					request,
				),
			),
	)
}

/**
 * Overlay the repo's current default-branch HEAD on the listing. HEAD is
 * best-effort: a failed lookup still renders the page with the fallback
 * branch name, and a listing without a source row is returned untouched.
 *
 * Compare HEAD to the package runtime pin, not `listing.pinnedCommit`. The
 * catalog snapshot only moves on community republish; `published_commit`
 * moves on every package publish. Mixing those made the Repo tab claim
 * HEAD was unpublished after Publish HEAD already showed no changes.
 */
const withSourceHead = Effect.fn('community-data.withSourceHead')(function* (
	env: Env,
	request: Request,
	listing: PublicCommunityListing,
	sourceRepoId: string | null,
	publishedCommit: string | null,
): Effect.fn.Return<PublicCommunityListing, unknown> {
	if (!sourceRepoId) return listing
	return yield* Effect.gen(function* () {
		const head = yield* legacy(
			'community-data.resolveCachedArtifactSourceHead',
			() =>
				resolveCachedArtifactSourceHead(env, sourceRepoId, {
					request,
				}),
		)
		const defaultBranch = head.branch?.trim() || fallbackDefaultBranchName
		const headCommit = head.commit
		const publishedPin = publishedCommit?.trim() || listing.pinnedCommit
		return {
			...listing,
			defaultBranch,
			...(headCommit && headCommit !== publishedPin
				? { headCommit, sourceAhead: true }
				: {}),
		}
	}).pipe(
		Effect.catchCause(() =>
			Effect.sync(() => {
				return { ...listing, defaultBranch: fallbackDefaultBranchName }
			}),
		),
	)
})

const loadCommunityDetailDataUncached = Effect.fn(
	'community-data.loadCommunityDetailDataUncached',
)(function* (
	env: Env,
	request: Request,
	listingId: string,
	installOrg: string | null,
): Effect.fn.Return<CommunityDetailLoaderData | null, unknown> {
	const publicData = yield* loadCommunityDetailPublicData(
		env,
		request,
		listingId,
	)
	if (!publicData) return null
	const { listing, sourceRepoId, publishedCommit } = publicData

	// HEAD lives in Artifacts, the owner row in D1, and the viewer in the
	// session cookie; none of the three reads needs another.
	const [sourceAheadListing, ownerRow, user] = yield* Effect.all(
		[
			withSourceHead(env, request, listing, sourceRepoId, publishedCommit),
			legacy('community-data.getUserSocialRowByUsername', () =>
				getUserSocialRowByUsername(env.APP_DB, listing.ownerUsername),
			),
			readOptionalAuthenticatedAppUser(request, env),
		],
		{ concurrency: 'unbounded' },
	)
	const ownerProfilePublic = ownerRow
		? ownerRow.profile_visibility === 'public'
		: yield* legacy('community-data.loadOwnerProfilePublic', () =>
				loadOwnerProfilePublic(env.APP_DB, listing.ownerUsername),
			)
	const ownerUserId = ownerRow
		? ownerIdFromStored(ownerRow.stable_user_id)
		: null
	const viewerUserId = user?.request.org.id ?? null
	const viewerIsOwner =
		viewerUserId != null && ownerUserId != null && viewerUserId === ownerUserId
	const installOwner = user
		? yield* resolveViewerInstallOwner({
				env,
				request,
				user,
				orgSlug: installOrg,
			})
		: null
	const [viewerInstalls, viewerPrivateForks] = yield* Effect.all(
		[
			loadViewerListingInstalls({
				env,
				user: user?.mcpUser ?? null,
				ownerId: installOwner?.ownerId,
				listings: [
					{
						id: listing.id,
						kodyId: listing.kodyId,
						name: listing.name,
						pinnedCommit: listing.pinnedCommit,
					},
				],
			}),
			loadViewerPrivateCommunityForks({
				env,
				listingId: listing.id,
				viewer: user?.mcpUser ?? null,
			}).pipe(
				Effect.catch((error: unknown) =>
					Effect.sync(() => {
						// A supplementary count must not take the package page down.
						console.warn(
							'community-detail-private-forks-failed',
							listing.id,
							error,
						)
						return []
					}),
				),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const viewerInstall = viewerInstalls.get(listing.id) ?? null
	// Recount public forks fresh when adding private ones: the cached count
	// can still include a fork that was just hidden, which the private query
	// now finds too.
	let viewerListing = sourceAheadListing
	if (viewerPrivateForks.length > 0) {
		yield* Effect.gen(function* () {
			const publicCounts = yield* legacy(
				'community-data.countCommunityForksByListingIds',
				() => countCommunityForksByListingIds(env.APP_DB, [listing.id]),
			)
			viewerListing = {
				...sourceAheadListing,
				forkCount: (publicCounts[listing.id] ?? 0) + viewerPrivateForks.length,
			}
		}).pipe(
			Effect.catchCause((caughtCause) =>
				Effect.sync(() => {
					const error: unknown = Cause.squash(caughtCause)

					console.warn(
						'community-detail-public-forks-failed',
						listing.id,
						error,
					)
				}),
			),
		)
	}
	const listingWithHead = viewerInstall
		? { ...viewerListing, viewerInstall }
		: viewerListing
	// listingBehind is overlaid on the package-page frame from the owner's
	// fresh AccountPackageDetail.listingNeedsRepublish (not this public cache).
	return composeCommunityDetailLoaderData({
		listing: listingWithHead,
		loggedIn: Boolean(user),
		viewerIsAdmin: user?.roles.includes('admin') ?? false,
		ownerProfilePublic,
		viewerIsOwner,
		viewerInstall,
	})
})

export function composeCommunityDetailLoaderData(input: {
	listing: PublicCommunityListing
	loggedIn: boolean
	viewerIsAdmin?: boolean
	ownerProfilePublic?: boolean
	viewerIsOwner?: boolean
	viewerInstall?: ViewerListingInstall | null
}): CommunityDetailLoaderData {
	return {
		ok: true,
		listing: input.listing,
		ownerProfilePublic: input.ownerProfilePublic ?? false,
		viewerIsOwner: input.viewerIsOwner ?? false,
		viewerCanManage: input.viewerIsOwner ?? false,
		loggedIn: input.loggedIn,
		viewerIsAdmin: input.viewerIsAdmin ?? false,
		forkPrompt: buildForkPrompt({
			name: input.listing.name,
			listingId: input.listing.id,
		}),
		viewerInstall: input.viewerInstall ?? null,
		ownerPackage: null,
		username: input.listing.ownerUsername,
		invocationUrlOrigin: '',
	}
}

/**
 * Public listing pages stay up when session parsing or user lookup fails.
 * Viewer overlays are optional; anonymous listings are the safe fallback.
 */
const readOptionalAuthenticatedAppUser = Effect.fn(
	'community-data.readOptionalAuthenticatedAppUser',
)(function* (request: Request, env: Env) {
	return yield* Effect.gen(function* () {
		return yield* readAuthenticatedAppUser(request, env)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.error(
					'Failed to resolve authenticated viewer for listings:',
					error,
				)
				return null
			}),
		),
	)
})

const readOptionalAuthenticatedViewer = Effect.fn(
	'community-data.readOptionalAuthenticatedViewer',
)(function* (request: Request, env: Env) {
	return (
		(yield* readOptionalAuthenticatedAppUser(request, env))?.mcpUser ?? null
	)
})

/**
 * The org install badges read from. A missing or forbidden `?org=` falls back
 * to the personal account so a stale link still renders the page.
 */
const resolveViewerInstallOwner = Effect.fn(
	'community-data.resolveViewerInstallOwner',
)(function* (input: Parameters<typeof resolveCommunityInstallOwner>[0]) {
	if (!input.orgSlug) return null
	return yield* Effect.gen(function* () {
		const owner = yield* resolveCommunityInstallOwner(input)
		return owner.ok ? owner : null
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('community-install-org-resolve-failed', error)
				return null
			}),
		),
	)
})

const overlayViewerInstallsOnListings = Effect.fn(
	'community-data.overlayViewerInstallsOnListings',
)(function* <T extends { id: string; kodyId: string }>(input: {
	env: Env
	user: McpUserContext | null
	ownerId?: OwnerId
	listings: Array<T>
	request?: Request
}): Effect.fn.Return<Array<T>, unknown> {
	const { user } = input
	if (user == null || input.listings.length === 0) {
		return input.listings
	}
	const viewerInstalls = yield* loadViewerListingInstalls({
		env: input.env,
		user: input.user,
		ownerId: input.ownerId,
		listings: input.listings,
		request: input.request,
	})
	if (viewerInstalls.size === 0) return input.listings
	return input.listings.map((listing) => {
		const viewerInstall = viewerInstalls.get(listing.id)
		return viewerInstall ? { ...listing, viewerInstall } : listing
	})
})

/**
 * Viewer overlay is per-request and never written into the public listing
 * cache. Failures stay empty so a fork/package lookup blip cannot take down
 * onboarding or community browse.
 */
const loadViewerListingInstalls = Effect.fn(
	'community-data.loadViewerListingInstalls',
)(function* (input: {
	env: Env
	user: McpUserContext | null
	/** Org to read installs from; omitted reads the viewer's own account. */
	ownerId?: OwnerId
	listings: Array<{
		id: string
		kodyId: string
		name?: string
		pinnedCommit?: string
	}>
	request?: Request
}): Effect.fn.Return<Map<string, ViewerListingInstall>, unknown> {
	const { user, ownerId: explicitOwnerId } = input
	if (user == null || input.listings.length === 0) {
		return new Map()
	}
	return yield* Effect.gen(function* () {
		const listingIds = input.listings.map((listing) => listing.id)
		const slugs = input.listings.map((listing) => listing.kodyId)
		const ownerId = explicitOwnerId ?? user.userId
		const [packageScope, forks, savedByKody] = yield* Effect.all(
			[
				explicitOwnerId
					? legacy('community-data.getPackageScopeByUserId', () =>
							getPackageScopeByUserId(input.env.APP_DB, explicitOwnerId),
						)
					: legacy('community-data.getMcpUserPackageScope', () =>
							getMcpUserPackageScope(input.env.APP_DB, user),
						),
				legacy('community-data.listCommunityForksByListingIdsAndUser', () =>
					listCommunityForksByListingIdsAndUser(input.env.APP_DB, {
						listingIds,
						userId: ownerId,
					}),
				),
				legacy('community-data.listSavedPackagesBySlugs', () =>
					listSavedPackagesBySlugs(input.env.APP_DB, {
						userId: ownerId,
						slugs,
					}),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const missingPackageIds = [
			...new Set(
				forks
					.map((fork) => fork.forkedPackageId)
					.filter(
						(packageId) =>
							!savedByKody.some(
								(savedPackage) => savedPackage.id === packageId,
							),
					),
			),
		]
		const savedByForkId =
			missingPackageIds.length === 0
				? []
				: yield* legacy('community-data.listSavedPackagesByIds', () =>
						listSavedPackagesByIds(input.env.APP_DB, {
							userId: ownerId,
							packageIds: missingPackageIds,
						}),
					)
		const listingPinIsAncestorByListingId = yield* legacy(
			'community-data.recordServerTiming',
			() =>
				recordServerTiming(
					'fork-ancestry',
					() => {
						return runEdge(
							Effect.gen(function* () {
								return yield* resolveViewerListingAncestry({
									env: input.env,
									listings: input.listings,
									packageScope,
									savedPackages: [...savedByKody, ...savedByForkId],
									forks,
								})
							}),
						)
					},
					input.request,
				),
		)
		const resolved = resolveViewerListingInstalls({
			listings: input.listings,
			packageScope,
			savedPackages: [...savedByKody, ...savedByForkId],
			forks,
			listingPinIsAncestorByListingId,
		})
		const listingById = new Map(
			input.listings.map((listing) => [listing.id, listing]),
		)
		const viewerInstalls = new Map<string, ViewerListingInstall>()
		for (const [listingId, install] of resolved) {
			const listing = listingById.get(listingId)
			viewerInstalls.set(
				listingId,
				toViewerListingInstall({
					...install,
					listingId,
					listingName: listing?.name,
					listingKodyId: listing?.kodyId,
				}),
			)
		}
		return viewerInstalls
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.error('Failed to load viewer listing installs:', error)
				return new Map()
			}),
		),
	)
})

const resolveViewerListingAncestry = Effect.fn(
	'community-data.resolveViewerListingAncestry',
)(function* (input: {
	env: Env
	listings: Array<{
		id: string
		kodyId: string
		name?: string
		pinnedCommit?: string
	}>
	packageScope: string
	savedPackages: Array<{
		id: string
		kodyId: string
		name: string
		sourceId: string
	}>
	forks: Array<{
		listingId: string
		targetKodyId: string
		forkedPackageId: string
		forkedSourceId: string
		createdAt: string
		originCommit?: string
	}>
}) {
	const draft = resolveViewerListingInstalls(input)
	const listingPinIsAncestorByListingId = new Map<string, boolean | null>()
	yield* Effect.forEach(
		[...draft.entries()],
		Effect.fnUntraced(function* ([listingId, install]) {
			const { originCommit, listingPinnedCommit } = install
			if (
				originCommit == null ||
				listingPinnedCommit == null ||
				originCommit === listingPinnedCommit
			) {
				return
			}
			listingPinIsAncestorByListingId.set(
				listingId,
				yield* legacy('community-data.resolveListingPinAncestry', () =>
					resolveListingPinAncestry({
						env: input.env,
						listingId,
						listingPinnedCommit,
						originCommit,
					}),
				),
			)
		}),
		{ concurrency: 'unbounded' },
	)
	return listingPinIsAncestorByListingId
})
