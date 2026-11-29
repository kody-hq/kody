// effect-edge: Promise callback for a framework or external API
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Cause from 'effect/Cause'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as DateTime from 'effect/DateTime'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	knownUnmappableCredentials,
	loadOnePackageUnmappableCredentials,
	unmappableCredentialOwnerNotice,
} from '#worker/credentials/package-unmappable-credentials.ts'
import { loadPackageAppCapabilityAllowance } from '#worker/package-runtime/package-app-capability-allowances.ts'
import { listPackageAppCustomDomainViewsForPackage } from '#worker/package-app-custom-hostnames/service.ts'
import {
	listPackageAppCookieWarnings,
	type PackageAppCookieWarningView,
} from '#worker/package-runtime/package-app-cookie-httponly.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	buildForkListingDiffHref,
	buildListingAheadPrompt,
} from '#universal/community-listing-ahead.ts'
import { getCommunityListingHref } from '#universal/community-links.ts'
import type {
	AccountPackageDetail,
	AccountPackageListItem,
	AccountPackageForkAhead,
	AccountPackageListingAhead,
	AccountPackagesAppFilter,
	AccountPackagesLoaderData,
	AccountPackagesSort,
	AccountPackageUnpublishedCommits,
} from '#universal/loader-data.ts'
import {
	creditAttributionForPackage,
	type CreditAttributionRow,
} from '#universal/credit-attribution.ts'
import { listPackageManifestExportNames } from '#universal/package-export-selection.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { readAccountComputeOverage } from '#worker/billing/compute-overage-account.ts'
import {
	resolveUserEntitlementFromRow,
	userEntitlementColumnsSql,
	type UserEntitlementRow,
} from '#worker/entitlements/service.ts'
import { loadCreditAttributionBreakdown } from '#worker/usage/credit-attribution.ts'
import { routes } from '#universal/routes.ts'
import { readPagination } from '#worker/query-params.ts'
import { recordServerTiming } from '#worker/request-context.ts'
import {
	getCommunityForkByForkedPackageId,
	getCommunityListingByOwnerAndPackage,
} from '#worker/community/repo.ts'
import { listingNeedsRepublish } from '#worker/community/listing-needs-republish.ts'
import { readPackageManifestVersion } from '#worker/community/package-version.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { buildPublishCommitDiff } from '#app/package-publish-diff.ts'
import { loadPublicTreeFiles } from '#app/package-files-data.ts'
import { readArtifactTreeAtCommit } from '#worker/repo/artifact-file.ts'
import { listArtifactCommitsAfter } from '#worker/repo/artifact-commit-log.ts'
import { loadAnonymousVisitorExposure } from '#app/account-package-visitor-exposure.ts'
import {
	loadHeldForApproval,
	type HeldForApproval,
} from '#worker/package-capabilities/held-for-approval.ts'
import {
	getSavedPackageWithCommunityProvenanceById,
	resolveSavedPackageRefWithCommunityProvenance,
	listSavedPackageCommunityProvenanceByIds,
	searchSavedPackagesByUserId,
} from '#worker/package-registry/repo.ts'
import { applySavedPackageForkListingAncestry } from '#worker/community/fork-listing-relation.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { loadPackageSourceRowForUser } from '#worker/package-registry/source.ts'
import { loadPublishedEntityManifest } from '#worker/repo/published-source.ts'
import { resolveFreshArtifactSourceHead } from '#worker/repo/artifact-head-cache.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import type {
	SavedPackageRecord,
	SavedPackageWithCommunityProvenanceRecord,
} from '#worker/package-registry/types.ts'

import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
type AuthenticatedUser = NonNullable<
	Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>
>

const accountPackagesBasePath = '/account/packages'
const defaultPageSize = 20
const maxPageSize = 100

export function readAccountPackagesSelectedPackageId(
	requestUrl: string,
	pathPackageId?: string,
) {
	if (pathPackageId?.trim()) return pathPackageId.trim()
	const url = new URL(requestUrl, 'http://localhost')
	const detailPrefix = `${accountPackagesBasePath}/`
	if (url.pathname.startsWith(detailPrefix)) {
		const packageId = decodeURIComponent(
			url.pathname.slice(detailPrefix.length),
		)
		if (packageId) return packageId
	}
	const selected = url.searchParams.get('selected')?.trim()
	return selected ? selected : null
}

function readAppFilter(url: URL): AccountPackagesAppFilter {
	const raw = url.searchParams.get('app')?.trim()
	return raw === 'with' || raw === 'without' ? raw : 'all'
}

function readSort(url: URL): AccountPackagesSort {
	const raw = url.searchParams.get('sort')?.trim()
	return raw === 'created' || raw === 'name' ? raw : 'updated'
}

function appFilterToHasApp(appFilter: AccountPackagesAppFilter) {
	switch (appFilter) {
		case 'all':
			return null
		case 'with':
			return true
		case 'without':
			return false
		default:
			appFilter satisfies never
			return null
	}
}

function toListingAhead(
	record: SavedPackageWithCommunityProvenanceRecord,
): AccountPackageListingAhead | null {
	if (
		!record.listingAhead ||
		record.sourceListingId == null ||
		record.listingName == null ||
		record.originCommit == null ||
		record.listingPinnedCommit == null
	) {
		return null
	}
	return {
		listingId: record.sourceListingId,
		listingName: record.listingName,
		listingHref: getCommunityListingHref({
			listingId: record.sourceListingId,
			listingName: record.listingName,
			kodyId: record.listingKodyId,
		}),
		originCommit: record.originCommit,
		listingPinnedCommit: record.listingPinnedCommit,
		listingPublishedAt: record.listingPublishedAt,
		prompt: buildListingAheadPrompt({
			listingName: record.listingName,
			listingId: record.sourceListingId,
			listingKodyId: record.listingKodyId,
			packageName: record.name,
			packageId: record.id,
			sourceId: record.sourceId,
			originCommit: record.originCommit,
			listingPinnedCommit: record.listingPinnedCommit,
		}),
		diffHref: buildForkListingDiffHref({
			listingId: record.sourceListingId,
			listingName: record.listingName,
			listingKodyId: record.listingKodyId,
			listingPinnedCommit: record.listingPinnedCommit,
		}),
	}
}

function toForkAhead(
	record: SavedPackageWithCommunityProvenanceRecord,
): AccountPackageForkAhead | null {
	if (
		record.forkListingRelation !== 'ahead' ||
		record.sourceListingId == null ||
		record.listingName == null ||
		record.listingPinnedCommit == null
	) {
		return null
	}
	return {
		listingId: record.sourceListingId,
		listingName: record.listingName,
		listingHref: getCommunityListingHref({
			listingId: record.sourceListingId,
			listingName: record.listingName,
			kodyId: record.listingKodyId,
		}),
		diffHref: buildForkListingDiffHref({
			listingId: record.sourceListingId,
			listingName: record.listingName,
			listingKodyId: record.listingKodyId,
			listingPinnedCommit: record.listingPinnedCommit,
		}),
	}
}

function toListItem(
	record: SavedPackageRecord,
	listingAhead: AccountPackageListingAhead | null = null,
	forkAhead: AccountPackageForkAhead | null = null,
): AccountPackageListItem {
	return {
		id: record.id,
		name: record.name,
		kodyId: record.kodyId,
		description: record.description,
		tags: record.tags,
		hasApp: record.hasApp,
		sourceId: record.sourceId,
		lockedAt: record.lockedAt,
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
		hidden: record.hidden,
		isPrivate: record.isPrivate,
		isInternetVisible: record.isInternetVisible,
		hasCommunityListing: false,
		listingNeedsRepublish: false,
		listingAhead,
		forkAhead,
	}
}

const loadPackageExportsAndPublishedVersion = Effect.fn(
	'account-packages-data.loadPackageExportsAndPublishedVersion',
)(function* (input: {
	env: Env
	requestUrl: string
	userId: string
	sourceId: string
}): Effect.fn.Return<
	{
		exports: Array<string> | null
		publishedVersion: string | null
	},
	unknown
> {
	void input.requestUrl
	return yield* Effect.gen(function* () {
		const source = yield* legacy(
			'account-packages-data.loadPackageSourceRowForUser',
			() =>
				loadPackageSourceRowForUser({
					env: input.env,
					userId: input.userId,
					sourceId: input.sourceId,
				}),
		)
		const published = yield* legacy(
			'account-packages-data.loadPublishedEntityManifest',
			() =>
				loadPublishedEntityManifest({
					env: input.env,
					userId: input.userId,
					sourceId: input.sourceId,
					source,
				}),
		)
		const manifest = parseAuthoredPackageJson({
			content: published.content,
			manifestPath: source.manifest_path,
			mode: 'published',
		})
		return {
			exports: listPackageManifestExportNames(manifest.exports),
			publishedVersion: readPackageManifestVersion(published.content),
		}
	}).pipe(
		Effect.catchCause(() =>
			Effect.sync(() => {
				return { exports: null, publishedVersion: null }
			}),
		),
	)
})

const resolveOwnerPendingCommit = Effect.fn(
	'account-packages-data.resolveOwnerPendingCommit',
)(function* (input: {
	env: Env
	userId: string
	source: Awaited<ReturnType<typeof getEntitySourceById>>
}): Effect.fn.Return<{ commit: string | null; known: boolean }, unknown> {
	const { source } = input
	if (!source || source.user_id !== input.userId) {
		return { commit: null, known: true }
	}
	if (!source.repo_id) return { commit: null, known: true }
	return yield* Effect.gen(function* () {
		const head = yield* legacy(
			'account-packages-data.resolveFreshArtifactSourceHead',
			() => resolveFreshArtifactSourceHead(input.env, source.repo_id),
		)
		return { commit: head.commit, known: true }
	}).pipe(
		Effect.catchCause(() =>
			Effect.sync(() => {
				return { commit: null, known: false }
			}),
		),
	)
})

const toDetail = Effect.fn('account-packages-data.toDetail')(function* (input: {
	env: Env
	requestUrl: string
	userId: string
	username?: string
	record: SavedPackageWithCommunityProvenanceRecord
	hasCommunityListing: boolean
	listingNeedsRepublish: boolean
	ownerIsPersonal: boolean
}): Effect.fn.Return<AccountPackageDetail, unknown> {
	const [packageMetadata, sourceAndPending, communityFork, creditAttribution] =
		yield* Effect.all(
			[
				loadPackageExportsAndPublishedVersion({
					env: input.env,
					requestUrl: input.requestUrl,
					userId: input.userId,
					sourceId: input.record.sourceId,
				}),
				legacy('account-packages-data.getEntitySourceById', () =>
					getEntitySourceById(input.env.APP_DB, input.record.sourceId),
				).pipe(
					Effect.flatMap(
						Effect.fnUntraced(function* (source: EntitySourceRow | null) {
							const ownedSource =
								source?.user_id === input.userId ? source : null
							const pending = yield* resolveOwnerPendingCommit({
								env: input.env,
								userId: input.userId,
								source: ownedSource,
							})
							return {
								ownedSource,
								pendingCommit: pending.commit,
								pendingCommitKnown: pending.known,
							}
						}),
					),
				),
				input.record.sourceListingId == null
					? Effect.succeed(null)
					: legacy(
							'account-packages-data.getCommunityForkByForkedPackageId',
							() =>
								getCommunityForkByForkedPackageId(input.env.APP_DB, {
									forkerUserId: input.userId,
									forkedPackageId: input.record.id,
								}),
						),
				loadPackageCreditAttributionRow({
					env: input.env,
					stableUserId: input.userId,
					username: input.username ?? '',
					packageId: input.record.id,
				}),
			],
			{ concurrency: 'unbounded' },
		)
	const publishedCommit = sourceAndPending.ownedSource?.published_commit ?? null
	const pendingCommit = sourceAndPending.pendingCommit
	const [unpublishedChangeCount, unpublishedCommits] = yield* Effect.all(
		[
			countUnpublishedPackageChanges({
				env: input.env,
				requestUrl: input.requestUrl,
				sourceId: input.record.sourceId,
				sourceRepoId: sourceAndPending.ownedSource?.repo_id ?? null,
				publishedCommit,
				pendingCommit,
				pendingCommitKnown: sourceAndPending.pendingCommitKnown,
			}),
			input.username
				? loadUnpublishedPackageCommits({
						env: input.env,
						sourceRepoId: sourceAndPending.ownedSource?.repo_id ?? null,
						publishedCommit,
						pendingCommit,
						pendingCommitKnown: sourceAndPending.pendingCommitKnown,
					})
				: Effect.succeed(null),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		...toListItem(
			input.record,
			toListingAhead(input.record),
			toForkAhead(input.record),
		),
		hasCommunityListing: input.hasCommunityListing,
		listingNeedsRepublish: input.listingNeedsRepublish,
		publishedVersion: packageMetadata.publishedVersion,
		unpublishedChangeCount,
		ownerIsPersonal: input.ownerIsPersonal,
		searchText: input.record.searchText,
		exports: packageMetadata.exports,
		publishedCommit,
		pendingCommit,
		pendingCommitKnown: sourceAndPending.pendingCommitKnown,
		communityFork: communityFork
			? {
					listingName: input.record.listingName,
					adoptedAt: communityFork.adoptedAt,
					adoptionNote: communityFork.adoptionNote,
				}
			: null,
		creditAttribution,
		...(unpublishedCommits ? { unpublishedCommits } : {}),
	}
})

const unpublishedCommitPickerLimit = 20

const loadUnpublishedPackageCommits = Effect.fn(
	'account-packages-data.loadUnpublishedPackageCommits',
)(function* (input: {
	env: Env
	sourceRepoId: string | null
	publishedCommit: string | null
	pendingCommit: string | null
	pendingCommitKnown: boolean
}): Effect.fn.Return<AccountPackageUnpublishedCommits | null, unknown> {
	const { pendingCommit, sourceRepoId } = input
	if (
		!input.pendingCommitKnown ||
		!pendingCommit ||
		!sourceRepoId ||
		pendingCommit === input.publishedCommit
	) {
		return null
	}
	return yield* Effect.gen(function* () {
		return yield* legacy('account-packages-data.listArtifactCommitsAfter', () =>
			listArtifactCommitsAfter({
				env: input.env,
				repoId: sourceRepoId,
				head: pendingCommit,
				after: input.publishedCommit,
				limit: unpublishedCommitPickerLimit,
			}),
		)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('package-unpublished-commits-load-failed', error)
				return null
			}),
		),
	)
})

const countUnpublishedPackageChanges = Effect.fn(
	'account-packages-data.countUnpublishedPackageChanges',
)(function* (input: {
	env: Env
	requestUrl: string
	sourceId: string
	sourceRepoId: string | null
	publishedCommit: string | null
	pendingCommit: string | null
	pendingCommitKnown: boolean
}): Effect.fn.Return<number | null, unknown> {
	if (!input.pendingCommitKnown) return null
	if (!input.pendingCommit) return null
	if (
		input.publishedCommit != null &&
		input.pendingCommit === input.publishedCommit
	) {
		return null
	}
	return yield* Effect.gen(function* () {
		const [publishedFiles, pendingFiles] = yield* Effect.all(
			[
				loadPublishCompareTreeForCount({
					env: input.env,
					requestUrl: input.requestUrl,
					sourceId: input.sourceId,
					sourceRepoId: input.sourceRepoId,
					commit: input.publishedCommit,
				}),
				loadPublishCompareTreeForCount({
					env: input.env,
					requestUrl: input.requestUrl,
					sourceId: input.sourceId,
					sourceRepoId: input.sourceRepoId,
					commit: input.pendingCommit,
				}),
			],
			{ concurrency: 'unbounded' },
		)
		if (!publishedFiles.resolved || !pendingFiles.resolved) return null
		const diff = yield* legacy(
			'account-packages-data.buildPublishCommitDiff',
			() => buildPublishCommitDiff(publishedFiles.files, pendingFiles.files),
		)
		return diff.files.length + diff.omittedCount
	}).pipe(Effect.catchCause(() => Effect.succeed(null)))
})

const loadPublishCompareTreeForCount = Effect.fn(
	'account-packages-data.loadPublishCompareTreeForCount',
)(function* (input: {
	env: Env
	requestUrl: string
	sourceId: string
	sourceRepoId: string | null
	commit: string | null
}): Effect.fn.Return<
	{ files: Record<string, string>; resolved: boolean },
	unknown
> {
	const { commit, sourceRepoId } = input
	if (!commit) return { files: {}, resolved: false }
	const publicTree = yield* legacy(
		'account-packages-data.loadPublicTreeFiles',
		() =>
			loadPublicTreeFiles({
				env: input.env,
				request: new Request(input.requestUrl),
				sourceId: input.sourceId,
				sourceRepoId: input.sourceRepoId,
				commit,
				pinnedCommit: commit,
			}),
	)
	if (Object.keys(publicTree.files).length > 0) {
		return { files: publicTree.files, resolved: true }
	}
	if (!sourceRepoId) return { files: {}, resolved: false }
	return yield* Effect.gen(function* () {
		const files = yield* legacy(
			'account-packages-data.readArtifactTreeAtCommit',
			() =>
				readArtifactTreeAtCommit({
					env: input.env,
					repoId: sourceRepoId,
					commit,
				}),
		)
		if (files == null) return { files: {}, resolved: false }
		return { files, resolved: true }
	}).pipe(
		Effect.catchCause(() =>
			Effect.sync(() => {
				return { files: {}, resolved: false }
			}),
		),
	)
})

const loadPackageCreditAttributionRow = Effect.fn(
	'account-packages-data.loadPackageCreditAttributionRow',
)(function* (input: {
	env: Env
	stableUserId: string
	username: string
	packageId: string
}): Effect.fn.Return<CreditAttributionRow | null, unknown> {
	if (!input.username.trim()) return null
	if (typeof input.env.APP_DB?.prepare !== 'function') return null
	return yield* Effect.gen(function* () {
		const userRow = yield* d1('account-packages-data.first', () =>
			input.env.APP_DB.prepare(
				`SELECT ${userEntitlementColumnsSql('o')}
			 FROM orgs o
			 WHERE o.id = ?${andLiveDeletedAtSql('o')}`,
			)
				.bind(input.stableUserId)
				.first<UserEntitlementRow>(),
		).pipe(Effect.mapError(outboundCause))
		if (!userRow) return null
		const now = yield* DateTime.nowAsDate
		const entitlement = yield* legacy(
			'account-packages-data.resolveUserEntitlementFromRow',
			() =>
				resolveUserEntitlementFromRow({
					db: input.env.APP_DB,
					stableUserId: input.stableUserId,
					row: userRow,
					now,
				}),
		)
		const computeOverage = yield* legacy(
			'account-packages-data.readAccountComputeOverage',
			() =>
				readAccountComputeOverage({
					db: input.env.APP_DB,
					stableUserId: input.stableUserId,
					plan: entitlement.plan,
					ladder: entitlement.ladder,
					creditWallet: entitlement.creditWallet,
					limitOverrides: entitlement.limitOverrides,
					now,
				}),
		)
		const breakdown = yield* legacy(
			'account-packages-data.loadCreditAttributionBreakdown',
			() =>
				loadCreditAttributionBreakdown({
					db: input.env.APP_DB,
					stableUserId: input.stableUserId,
					username: input.username,
					computeOverage,
					now,
				}),
		)
		const attribution = creditAttributionForPackage(breakdown, input.packageId)
		if (!attribution) return null
		if (
			attribution.name === input.packageId ||
			attribution.name === attribution.packageId
		) {
			const saved = yield* d1('account-packages-data.first', () =>
				input.env.APP_DB.prepare(
					`SELECT kody_id, name FROM saved_packages WHERE id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
				)
					.bind(input.packageId, input.stableUserId)
					.first<{ kody_id: string; name: string }>(),
			).pipe(Effect.mapError(outboundCause))
			if (saved) {
				attribution.name = saved.name?.trim() || saved.kody_id
				attribution.href = routes.communityPackage.href({
					username: input.username,
					kodyId: saved.kody_id,
				})
			}
		}
		return attribution
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('package-credit-attribution-load-failed', error)
				return null
			}),
		),
	)
})

const loadActiveCommunityListingState = Effect.fn(
	'account-packages-data.loadActiveCommunityListingState',
)(function* (input: {
	db: D1Database
	userId: string
	packageId: string
	publishedCommit: string | null | undefined
}) {
	const listing = yield* legacy(
		'account-packages-data.getCommunityListingByOwnerAndPackage',
		() =>
			getCommunityListingByOwnerAndPackage(input.db, {
				ownerUserId: input.userId,
				packageId: input.packageId,
			}),
	)
	const hasCommunityListing = listing?.status === 'active'
	return {
		hasCommunityListing,
		listingNeedsRepublish:
			hasCommunityListing &&
			listingNeedsRepublish({
				listingPinnedCommit: listing?.pinnedCommit,
				sourcePublishedCommit: input.publishedCommit,
			}),
	}
})

export const loadAccountPackageDetail = Effect.fn(
	'account-packages-data.loadAccountPackageDetail',
)(function* (input: {
	env: Env
	requestUrl: string
	userId: string
	/**
	 * Owner username. Set it to load the package's credit attribution, which is
	 * the owner's billing data, so only for viewers who can manage the package.
	 */
	creditAttributionUsername?: string
	packageId?: string
	kodyId?: string
}): Effect.fn.Return<AccountPackageDetail | null, unknown> {
	const { kodyId, packageId } = input
	const record = kodyId
		? yield* legacy(
				'account-packages-data.resolveSavedPackageRefWithCommunityProvenance',
				() =>
					resolveSavedPackageRefWithCommunityProvenance(input.env.APP_DB, {
						userId: input.userId,
						ref: kodyId,
						match: 'slug',
					}),
			)
		: packageId
			? yield* legacy(
					'account-packages-data.getSavedPackageWithCommunityProvenanceById',
					() =>
						getSavedPackageWithCommunityProvenanceById(input.env.APP_DB, {
							userId: input.userId,
							packageId,
						}),
				)
			: null
	if (!record) return null
	const [enriched] = yield* legacy(
		'account-packages-data.applySavedPackageForkListingAncestry',
		() =>
			applySavedPackageForkListingAncestry({
				env: input.env,
				records: [record],
			}),
	)
	if (!enriched) return null
	return yield* legacy('account-packages-data.recordServerTiming', () =>
		recordServerTiming('owner-package', () => {
			return runEdge(
				Effect.gen(function* () {
					return yield* toDetailWithListingState({
						env: input.env,
						requestUrl: input.requestUrl,
						userId: input.userId,
						username: input.creditAttributionUsername,
						record: enriched,
					})
				}),
			)
		}),
	)
})

/**
 * The listing lookup and the detail reads (manifest, source row) are
 * independent D1/KV round trips; run them together.
 */
const toDetailWithListingState = Effect.fn(
	'account-packages-data.toDetailWithListingState',
)(function* (input: {
	env: Env
	requestUrl: string
	userId: string
	username?: string
	record: SavedPackageWithCommunityProvenanceRecord
}): Effect.fn.Return<AccountPackageDetail, unknown> {
	const [
		ownerIsPersonal,
		detailBase,
		customDomains,
		cookieWarnings,
		unmappableCredentials,
	] = yield* Effect.all(
		[
			resolveOwnerIsPersonal(input.env.APP_DB, input.userId),
			toDetail({
				env: input.env,
				requestUrl: input.requestUrl,
				userId: input.userId,
				username: input.username,
				record: input.record,
				hasCommunityListing: false,
				listingNeedsRepublish: false,
				ownerIsPersonal: true,
			}),
			input.username
				? loadPackageCustomDomains(input.env, input.record.id)
				: Effect.succeed(undefined),
			loadPackageCookieWarningsForOwner({
				env: input.env,
				packageId: input.record.id,
				ownerUsername: input.username,
			}),
			input.username
				? legacy(
						'account-packages-data.loadOnePackageUnmappableCredentials',
						() =>
							loadOnePackageUnmappableCredentials({
								env: input.env,
								orgId: input.userId,
								packageId: input.record.id,
							}),
					).pipe(Effect.map(knownUnmappableCredentials))
				: Effect.succeed([]),
		],
		{ concurrency: 'unbounded' },
	)
	const [
		listingState,
		capabilityAllowance,
		anonymousVisitorExposure,
		heldForApproval,
	] = yield* Effect.all(
		[
			loadActiveCommunityListingState({
				db: input.env.APP_DB,
				userId: input.userId,
				packageId: input.record.id,
				publishedCommit: detailBase.publishedCommit,
			}),
			input.username
				? loadPackageCapabilityAllowanceForOwner({
						env: input.env,
						packageId: input.record.id,
						publishedCommit: detailBase.publishedCommit,
					})
				: Effect.succeed(undefined),
			input.username &&
			input.record.hasApp &&
			!input.record.isInternetVisible &&
			detailBase.publishedCommit
				? loadAnonymousVisitorExposure({
						env: input.env,
						requestUrl: input.requestUrl,
						record: input.record,
					})
				: Effect.succeed(undefined),
			input.username && input.record.hasApp && input.record.isInternetVisible
				? loadHeldForApprovalForOwner({
						env: input.env,
						packageId: input.record.id,
						ownerUserId: input.userId,
					})
				: Effect.succeed(null),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		...detailBase,
		...(anonymousVisitorExposure ? { anonymousVisitorExposure } : {}),
		...(heldForApproval ? { heldForApproval } : {}),
		...listingState,
		ownerIsPersonal,
		...(capabilityAllowance?.length ? { capabilityAllowance } : {}),
		...(customDomains?.length ? { customDomains } : {}),
		...(cookieWarnings?.length ? { cookieWarnings } : {}),
		...(unmappableCredentials.length > 0
			? {
					unmappableCredentialsNotice: unmappableCredentialOwnerNotice({
						packageLabel: 'This package',
						credentials: unmappableCredentials,
					}),
				}
			: {}),
	}
})

const loadHeldForApprovalForOwner = Effect.fn(
	'account-packages-data.loadHeldForApprovalForOwner',
)(function* (input: {
	env: Env
	packageId: string
	ownerUserId: string
}): Effect.fn.Return<HeldForApproval | null, unknown> {
	return yield* Effect.gen(function* () {
		return yield* legacy('account-packages-data.loadHeldForApproval', () =>
			loadHeldForApproval(input),
		)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('held-for-approval-load-failed', error)
				return null
			}),
		),
	)
})

export const loadPackageCapabilityAllowanceForOwner = Effect.fn(
	'account-packages-data.loadPackageCapabilityAllowanceForOwner',
)(function* (input: {
	env: Env
	packageId: string
	publishedCommit: string | null
}): Effect.fn.Return<Array<string> | undefined, unknown> {
	if (typeof input.env.APP_DB?.prepare !== 'function') return undefined
	return yield* Effect.gen(function* () {
		return yield* legacy(
			'account-packages-data.loadPackageAppCapabilityAllowance',
			() =>
				loadPackageAppCapabilityAllowance(input.env.APP_DB, {
					packageId: input.packageId,
					publishedCommit: input.publishedCommit,
				}),
		)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				if (!/no such table/i.test(String(error))) {
					console.warn('package-capability-allowance-load-failed', error)
				}
				return undefined
			}),
		),
	)
})

export const loadPackageCookieWarningsForOwner = Effect.fn(
	'account-packages-data.loadPackageCookieWarningsForOwner',
)(function* (input: {
	env: Env
	packageId: string
	ownerUsername?: string
	now?: number
}): Effect.fn.Return<Array<PackageAppCookieWarningView> | undefined, unknown> {
	if (!input.ownerUsername || typeof input.env.APP_DB?.prepare !== 'function') {
		return undefined
	}
	return yield* Effect.gen(function* () {
		return yield* legacy(
			'account-packages-data.listPackageAppCookieWarnings',
			() =>
				listPackageAppCookieWarnings({
					db: input.env.APP_DB,
					packageId: input.packageId,
					now: input.now,
				}),
		)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				if (!/no such table/i.test(String(error))) {
					console.warn('package-cookie-warnings-load-failed', error)
				}
				return undefined
			}),
		),
	)
})

const loadPackageCustomDomains = Effect.fn(
	'account-packages-data.loadPackageCustomDomains',
)(function* (env: Env, packageId: string) {
	if (typeof env.APP_DB?.prepare !== 'function') return undefined
	return yield* Effect.gen(function* () {
		return yield* legacy(
			'account-packages-data.listPackageAppCustomDomainViewsForPackage',
			() => listPackageAppCustomDomainViewsForPackage({ env, packageId }),
		)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				// Fixture databases without the custom-hostnames table read as none.
				if (!/no such table/i.test(String(error))) {
					console.warn('package-custom-domains-load-failed', error)
				}
				return undefined
			}),
		),
	)
})

const resolveOwnerIsPersonal = Effect.fn(
	'account-packages-data.resolveOwnerIsPersonal',
)(function* (db: D1Database, userId: string) {
	if (typeof db?.prepare !== 'function') return true
	return yield* Effect.gen(function* () {
		return yield* legacy('account-packages-data.isPersonalOrg', () =>
			isPersonalOrg(db, userId),
		)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('package-owner-is-personal-lookup-failed', error)
				return true
			}),
		),
	)
})

export const loadAccountPackagesData = Effect.fn(
	'account-packages-data.loadAccountPackagesData',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedUser
	pathPackageId?: string
	/** When the selected package lives in another org (e.g. team), load it there. */
	selectedPackageOwnerUserId?: OwnerId
	selectedPackageOwnerUsername?: string
}): Effect.fn.Return<AccountPackagesLoaderData, unknown> {
	const userId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const selectedOwnerUserId = input.selectedPackageOwnerUserId ?? userId
	const selectedOwnerUsername =
		input.selectedPackageOwnerUsername ?? input.user.username
	const url = new URL(input.request.url, 'http://localhost')
	const { page, pageSize, offset } = readPagination(url, {
		defaultPageSize,
		maxPageSize,
	})
	const query = url.searchParams.get('q')?.trim() ?? ''
	const appFilter = readAppFilter(url)
	const sort = readSort(url)
	const selectedPackageId = readAccountPackagesSelectedPackageId(
		input.request.url,
		input.pathPackageId,
	)

	const [{ items, total }, selectedRecord] = yield* Effect.all(
		[
			legacy('account-packages-data.searchSavedPackagesByUserId', () =>
				searchSavedPackagesByUserId(input.env.APP_DB, {
					userId,
					query,
					hasApp: appFilterToHasApp(appFilter),
					sort,
					limit: pageSize,
					offset,
				}),
			),
			selectedPackageId
				? legacy(
						'account-packages-data.getSavedPackageWithCommunityProvenanceById',
						() =>
							getSavedPackageWithCommunityProvenanceById(input.env.APP_DB, {
								userId: selectedOwnerUserId,
								packageId: selectedPackageId,
							}),
					)
				: Effect.succeed(null),
		],
		{ concurrency: 'unbounded' },
	)
	const [provenanceRecords, selectedPackage] = yield* Effect.all(
		[
			legacy(
				'account-packages-data.listSavedPackageCommunityProvenanceByIds',
				() =>
					listSavedPackageCommunityProvenanceByIds(input.env.APP_DB, {
						userId,
						packageIds: items.map((item) => item.id),
					}),
			).pipe(
				Effect.flatMap((records) =>
					legacy(
						'account-packages-data.applySavedPackageForkListingAncestry',
						() =>
							applySavedPackageForkListingAncestry({ env: input.env, records }),
					),
				),
			),
			selectedRecord
				? legacy(
						'account-packages-data.applySavedPackageForkListingAncestry',
						() =>
							applySavedPackageForkListingAncestry({
								env: input.env,
								records: [selectedRecord],
							}),
					).pipe(
						Effect.flatMap(([enrichedSelected]) =>
							enrichedSelected
								? toDetailWithListingState({
										env: input.env,
										requestUrl: input.request.url,
										userId: selectedOwnerUserId,
										username: selectedOwnerUsername,
										record: enrichedSelected,
									})
								: Effect.succeed(null),
						),
					)
				: Effect.succeed(null),
		],
		{ concurrency: 'unbounded' },
	)
	const provenanceById = new Map(
		provenanceRecords.map((record) => [record.id, record]),
	)

	return {
		ok: true,
		email: input.user.email,
		username: input.user.username,
		invocationUrlOrigin: getAppBaseUrl({
			env: input.env,
			requestUrl: input.request.url,
		}),
		packages: items.map((item) => {
			const provenance = provenanceById.get(item.id)
			return toListItem(
				item,
				provenance ? toListingAhead(provenance) : null,
				provenance ? toForkAhead(provenance) : null,
			)
		}),
		selectedPackage,
		page,
		pageSize,
		total,
		query,
		appFilter,
		sort,
	}
})
