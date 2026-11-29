// effect-edge: Cloudflare waitUntil and account write lease callback
import * as Cause from 'effect/Cause'
import type { RuntimeBundle } from '#worker/package-runtime/runtime-bundle-types.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	durableObject,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { EnablerCredential } from '#worker/enablements/owner-cron-enablement.ts'
import {
	createdPackageResources,
	grantCreatorAccess,
} from '#worker/orgs/creator-access.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { parseTagsJson } from '@kody-internal/shared/tags-json.ts'
import * as Sentry from '@sentry/cloudflare'
import { invalidateCommunityPublicCache } from '#app/data-cache.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	deletePackageSlugRedirects,
	listPackageSlugRedirects,
	releasePackageSlugRedirect,
	retirePackageSlug,
} from '#worker/community/package-url.ts'
import {
	deleteCommunityForksForPackage,
	getCommunityListingByOwnerAndPackage,
} from '#worker/community/repo.ts'
import { unpublishCommunityListing } from '#worker/community/service.ts'
import { buildSavedPackageEmbedText } from './embed.ts'
import { buildPackageSearchProjection } from './manifest.ts'
import { getPackageNameLeaf } from './package-name.ts'
import {
	deleteSavedPackage,
	getSavedPackageById,
	insertSavedPackage,
	updateSavedPackage,
} from './repo.ts'
import {
	loadPackageManifestBySourceId,
	loadPackageSourceBySourceId,
	loadPackageSourceFromFiles,
} from './source.ts'
import type {
	AuthoredPackageJson,
	SavedPackageRecord,
	SavedPackageRow,
} from './types.ts'
import { deleteSavedPackageVector } from './vectorize.ts'
import { scheduleSavedPackageSearchIndexUpsert } from './search-index-debt.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { jobAuditActions, recordJobAudit } from '#worker/jobs/job-audit.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { packageAuditActions, recordPackageAudit } from './package-audit.ts'
import { stampFirstSavedPackage } from '#worker/identity/activation-stamps.ts'
import { scheduleKitSubscriberSync } from '#worker/kit/subscriber-sync.ts'
import { syncJobManagerAlarm } from '#worker/jobs/manager-client.ts'
import { rebuildPublishedPackageArtifacts } from '#worker/package-runtime/published-bundle-artifacts.ts'
import type { PreparedKodyGraphCache } from '#worker/package-runtime/module-graph.ts'
import {
	buildPackageSkillsIndex,
	collectPackageSkills,
} from '#worker/package-registry/package-skills.ts'
import {
	removePackageSkillsIndexEntries,
	writePackageSkillsIndex,
} from '#worker/package-registry/skills-index-cache.ts'
import { invalidateInvokeContractFreshness } from '#worker/package-invocations/invoke-contract-cache.ts'
import { refreshPackageSubscriptionTopicMap } from '#worker/package-invocations/subscription-topic-cache.ts'
import { cleanupArtifactReposForPackage } from '#worker/repo/artifact-repo-cleanup.ts'
import {
	deleteEntitySource,
	getEntitySourceByIdForUser,
} from '#worker/repo/entity-sources.ts'
import {
	assertWithinEntitlement,
	assertWithinStorageBytesEntitlement,
	estimateEntitlementStorageEntryByteDelta,
} from '#worker/entitlements/service.ts'
import {
	deleteAllPackageScopedSecrets,
	removeAllSecretApprovalsForPackage,
} from '#worker/package-config-cleanup.ts'
import { listUserStorageBucketIds } from '#worker/storage-buckets/service.ts'
import {
	buildPackageStorageId,
	isPackageOwnedStorageId,
} from '#worker/storage-ids.ts'
import { storageRunnerRpc } from '#worker/storage-runner.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { deleteCredentialMappingsForPackage } from '#worker/credentials/credential-mappings.ts'

const packageStorageClearAttempts = 3

export class PackageStorageCleanupError extends Error {
	readonly failedStorageIds: ReadonlyArray<string>

	constructor(failedStorageIds: ReadonlyArray<string>) {
		super(
			`Package storage cleanup failed for ${failedStorageIds.length} bucket(s); the package was not deleted. Retry after storage is reachable.`,
		)
		this.name = 'PackageStorageCleanupError'
		this.failedStorageIds = failedStorageIds
	}
}

function logPackageSkillsProjectionError(input: {
	action: 'refresh' | 'delete'
	packageId: string
	error: unknown
}) {
	console.error(
		JSON.stringify({
			message: 'package skills projection update failed',
			action: input.action,
			packageId: input.packageId,
		}),
	)
	Sentry.captureException(input.error, {
		tags: {
			scope: 'package-skills-projection',
			action: input.action,
		},
		extra: {
			packageId: input.packageId,
		},
	})
}

function serializeTags(tags: Array<string>) {
	return JSON.stringify(tags)
}

/**
 * Inventory prefix matching is UUID-gated on purpose. `packageSave` accepts
 * arbitrary non-empty package ids, so a raw prefix like `{packageId}:` can
 * collide with reserved storage namespaces (`job:`, `exec:`, …) or carry LIKE
 * metacharacters (`%`, `_`; `encodeURIComponent` can also introduce `%`). A
 * UUID cannot contain `:` or those metacharacters and cannot equal the reserved
 * namespace literals, which makes `{uuid}:…` and
 * `job:package-job:{uuid}:…` unambiguous. Non-UUID packages still clear the
 * deterministic package bucket and raw id; an orphaned facet bucket for a
 * non-UUID id stays inventoriable for account deletion.
 */
export function filterPackageOwnedStorageIdsFromInventory(input: {
	packageId: string
	storageIds: ReadonlyArray<string>
}): Array<string> {
	const matched = new Set<string>()
	for (const storageId of input.storageIds) {
		if (isPackageOwnedStorageId({ packageId: input.packageId, storageId })) {
			matched.add(storageId)
		}
	}
	return [...matched]
}

const listPackageOwnedStorageIdsFromInventory = Effect.fn(
	'service.listPackageOwnedStorageIdsFromInventory',
)(function* (input: {
	env: Env
	userId: OwnerId
	packageId: string
}): Effect.fn.Return<Array<string>, unknown> {
	const storageIds = yield* legacy('listUserStorageBucketIds', () =>
		listUserStorageBucketIds({
			env: input.env,
			userId: input.userId,
		}),
	)
	return filterPackageOwnedStorageIdsFromInventory({
		packageId: input.packageId,
		storageIds,
	})
})

export const clearPackageOwnedStorageBucket = Effect.fn(
	'service.clearPackageOwnedStorageBucket',
)(function* (input: {
	env: Env
	userId: OwnerId
	packageId: string
	storageId: string
}): Effect.fn.Return<boolean, unknown> {
	let storageCleared = false
	let lastClearError: unknown
	for (let attempt = 1; attempt <= packageStorageClearAttempts; attempt++) {
		const outcome1 = yield* Effect.gen(function* () {
			yield* durableObject(
				'service.clearPackageOwnedStorageBucket.clearStorage',
				() =>
					storageRunnerRpc({
						env: input.env,
						userId: input.userId,
						storageId: input.storageId,
					}).clearStorage(),
			).pipe(Effect.mapError(outboundCause))
			storageCleared = true
			return { kind: 'break' as const }
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)

					lastClearError = error
				}),
			),
		)
		if (outcome1?.kind === 'break') break
	}
	if (!storageCleared) {
		console.warn(
			JSON.stringify({
				message: 'package storage clear failed',
				userId: input.userId,
				packageId: input.packageId,
				storageId: input.storageId,
				attempts: packageStorageClearAttempts,
				error: getErrorMessage(lastClearError),
			}),
		)
		return false
	}
	return yield* Effect.gen(function* () {
		yield* d1('service.clearPackageOwnedStorageBucket.run', () =>
			input.env.APP_DB.prepare(
				`DELETE FROM user_storage_buckets WHERE user_id = ? AND storage_id = ?${andLiveDeletedAtSql()}`,
			)
				.bind(input.userId, input.storageId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return true
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const error = Cause.squash(cause)

				console.warn(
					JSON.stringify({
						message: 'package storage bucket unregister failed',
						userId: input.userId,
						packageId: input.packageId,
						storageId: input.storageId,
						error: getErrorMessage(error),
					}),
				)
				return false
			}),
		),
	)
})

function toSavedPackageInsertRow(input: {
	packageId: string
	userId: OwnerId
	sourceId: string
	manifest: AuthoredPackageJson
	hasSkills?: boolean
}): Omit<
	SavedPackageRow,
	'created_at' | 'updated_at' | 'locked_at' | 'is_internet_visible'
> {
	const projection = buildPackageSearchProjection(input.manifest)
	return {
		id: input.packageId,
		user_id: input.userId,
		name: projection.name,
		// Leftover column; insert/update derive the same leaf from `name`.
		kody_id: getPackageNameLeaf(projection.name),
		description: projection.description,
		tags_json: serializeTags(projection.tags),
		search_text: projection.searchText,
		source_id: input.sourceId,
		has_app: projection.hasApp ? 1 : 0,
		has_skills: input.hasSkills ? 1 : 0,
		hidden: 0,
		is_private: 1,
	}
}

export const refreshSavedPackageProjection = Effect.fn(
	'service.refreshSavedPackageProjection',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: OwnerId
	actorUserId?: PersonId
	/** The publishing person's credential; their package jobs stay within it. */
	actorCredential?: EnablerCredential | null
	userEmail?: string | null
	packageId: string
	sourceId: string
	rebuildArtifacts?: boolean
	/**
	 * When the caller already holds the published file set (one-click install
	 * just forked these into the source), skip the KV/Artifacts reload.
	 */
	sourceFiles?: Record<string, string>
	waitUntil?: (promise: Promise<unknown>) => void
	/** Records `package.published`. Codemod refreshes pass null. */
	audit: OrgAuditWriter | null
	/**
	 * Whether this publish creates the package. Callers that insert the saved
	 * package row before refreshing must pass it, since the row then exists.
	 */
	firstPublish?: boolean
	/**
	 * Who created the package. A first publish grants them access to it
	 * (members with only `package:create` hold nothing on it otherwise).
	 */
	creatorUserId?: string | null
	/** The profile the creator acted as; it also gets a creator grant. */
	creatorProfileId?: string | null
}) {
	// Filled inside the write lease, audited after it commits.
	const pending: {
		published: { name: string; first: boolean; fields: Array<string> } | null
		loaded: {
			source: EntitySourceRow
			files: Record<string, string> | null
		} | null
	} = { published: null, loaded: null }
	// Audit in finally: a later step in the lease can throw after the row
	// committed, and a retry would then not see this publish as new.
	return yield* Effect.gen(function* () {
		return yield* legacy('withAccountWriteLease', () =>
			withAccountWriteLease({
				db: input.env.APP_DB,
				stableUserId: input.userId,
				env: input.env,
				write() {
					return runEdge(
						Effect.gen(function* () {
							const shouldRebuildArtifacts = input.rebuildArtifacts ?? true
							const loaded = input.sourceFiles
								? yield* loadPackageSourceFromFiles({
										env: input.env,
										userId: input.userId,
										sourceId: input.sourceId,
										files: input.sourceFiles,
									})
								: shouldRebuildArtifacts
									? yield* loadPackageSourceBySourceId({
											env: input.env,
											baseUrl: input.baseUrl,
											userId: input.userId,
											sourceId: input.sourceId,
										})
									: yield* loadPackageManifestBySourceId({
											env: input.env,
											baseUrl: input.baseUrl,
											userId: input.userId,
											sourceId: input.sourceId,
										})
							const existing = yield* getSavedPackageById(input.env.APP_DB, {
								userId: input.userId,
								packageId: input.packageId,
							})
							const loadedFilesForSkills: Record<string, string> | null =
								input.sourceFiles ??
								('files' in loaded
									? (loaded.files as Record<string, string>)
									: null)
							const collectedSkills = loadedFilesForSkills
								? yield* collectPackageSkills({
										files: loadedFilesForSkills,
										// Scoped package.json name (`@owner/slug`), not the leaf kody.id.
										kodyId: loaded.manifest.name,
									})
								: null
							const hasSkills =
								collectedSkills !== null
									? collectedSkills.length > 0
									: (existing?.hasSkills ?? false)
							const row = toSavedPackageInsertRow({
								packageId: input.packageId,
								userId: input.userId,
								sourceId: input.sourceId,
								manifest: loaded.manifest,
								hasSkills,
							})
							yield* legacy('assertWithinStorageBytesEntitlement', () =>
								assertWithinStorageBytesEntitlement({
									db: input.env.APP_DB,
									env: input.env,
									userId: input.userId,
									email: input.userEmail,
									requested: estimateEntitlementStorageEntryByteDelta({
										next: {
											key: row.id,
											value: {
												name: row.name,
												kodyId: row.kody_id,
												description: row.description,
												tagsJson: row.tags_json,
												searchText: row.search_text,
												sourceId: row.source_id,
											},
										},
										existing: existing
											? {
													key: existing.id,
													value: {
														name: existing.name,
														kodyId: existing.kodyId,
														description: existing.description,
														tagsJson: JSON.stringify(existing.tags),
														searchText: existing.searchText,
														sourceId: existing.sourceId,
													},
												}
											: null,
									}),
								}),
							)
							// Team packages are owned by the org (`userId`); the acting person
							// gets the first-package stamp and Kit "activated" tag. Actor-free
							// projection refreshes (publish, codemod) must not stamp anyone.
							const activationUserId = input.actorUserId ?? input.userId
							if (existing) {
								yield* updateSavedPackage(input.env.APP_DB, {
									userId: input.userId,
									packageId: input.packageId,
									name: row.name,
									description: row.description,
									tagsJson: row.tags_json,
									searchText: row.search_text,
									sourceId: row.source_id,
									hasApp: row.has_app === 1,
									hasSkills: row.has_skills === 1,
									audit: null,
								})
								// The name leaf is the second half of the package's canonical URL,
								// so renaming the package moves that URL. Retire the old slug here
								// rather than in the community layer: the slug belongs to the
								// package whether or not it is published.
								yield* legacy('retirePackageSlug', () =>
									retirePackageSlug({
										db: input.env.APP_DB,
										userId: input.userId,
										packageId: input.packageId,
										oldSlug: getPackageNameLeaf(existing.name),
										newSlug: getPackageNameLeaf(row.name),
									}),
								)
								// A member's first save can be an update to an existing team
								// package. Personal saves already stamped on insert; this only
								// claims when an actor is present and still unstamped.
								const actorUserId = input.actorUserId
								if (actorUserId) {
									const stamped = yield* legacy('stampFirstSavedPackage', () =>
										stampFirstSavedPackage(
											input.env.APP_DB,
											{ stableUserId: actorUserId },
											input.env,
										),
									)
									if (stamped) {
										scheduleKitSubscriberSync({
											env: input.env,
											stableUserId: input.actorUserId,
										})
									}
								}
							} else {
								yield* legacy('assertWithinEntitlement', () =>
									assertWithinEntitlement({
										db: input.env.APP_DB,
										userId: input.userId,
										email: input.userEmail,
										resource: 'saved_packages',
									}),
								)
								const stamped = yield* insertSavedPackage(
									input.env.APP_DB,
									row,
									input.env,
									{ actorUserId: input.actorUserId },
								)
								if (stamped) {
									scheduleKitSubscriberSync({
										env: input.env,
										stableUserId: activationUserId,
										...(activationUserId === input.userId
											? { email: input.userEmail }
											: {}),
									})
								}
								// A brand new package claims its slug outright, so an earlier
								// package's retirement row must not keep forwarding it elsewhere.
								yield* legacy('releasePackageSlugRedirect', () =>
									releasePackageSlugRedirect({
										db: input.env.APP_DB,
										userId: input.userId,
										slug: getPackageNameLeaf(row.name),
									}),
								)
							}
							const refreshedAt = new Date(
								yield* Clock.currentTimeMillis,
							).toISOString()
							pending.loaded = {
								source: loaded.source,
								files: loadedFilesForSkills,
							}
							pending.published = {
								name: row.name,
								first: input.firstPublish ?? existing == null,
								fields: existing
									? [
											...(existing.name === row.name ? [] : ['name']),
											...(existing.description === row.description
												? []
												: ['description']),
										]
									: [],
							}
							const savedPackage = {
								id: input.packageId,
								userId: input.userId,
								name: row.name,
								kodyId: row.kody_id,
								description: row.description,
								tags: parseTagsJson(row.tags_json),
								searchText: row.search_text ?? null,
								sourceId: row.source_id,
								hasApp: row.has_app === 1,
								hasSkills: row.has_skills === 1,
								// Preserve visibility across projection refresh / re-save.
								hidden: existing?.hidden ?? false,
								// Visibility is a repo setting, not a manifest field.
								isPrivate: existing?.isPrivate ?? true,
								isInternetVisible: existing?.isInternetVisible ?? false,
								// Website lock is not a projection field; keep the stored timestamp.
								lockedAt: existing?.lockedAt ?? null,
								createdAt: existing?.createdAt ?? refreshedAt,
								updatedAt: refreshedAt,
							} satisfies SavedPackageRecord
							const loadedFiles: Record<string, string> | null =
								shouldRebuildArtifacts
									? (input.sourceFiles ??
										('files' in loaded
											? (loaded.files as Record<string, string>)
											: null))
									: null
							if (loadedFiles) {
								// Artifacts stay on the hot path: invoke needs them immediately
								// and there is no safe cold-build substitute for a fresh publish.
								const prepareCache: PreparedKodyGraphCache = new Map()
								yield* legacy('rebuildPublishedPackageArtifacts', () =>
									rebuildPublishedPackageArtifacts({
										env: input.env,
										userId: input.userId,
										source: loaded.source,
										savedPackage,
										manifest: loaded.manifest,
										actor: {
											userId: input.actorUserId,
											credential: input.actorCredential ?? null,
										},
										buildAppBundle: ({ entryPoint }) =>
											runEdge(
												Effect.gen(function* () {
													const { buildKodyAppBundle } = yield* outbound(
														'service.buildAppBundle.import.module-graph',
														() =>
															import('#worker/package-runtime/module-graph.ts'),
														{ timeout: '30 seconds' },
													).pipe(Effect.mapError(outboundCause))
													// cacheKey is null, which selects the builder's direct path.
													return yield* legacy(
														'buildKodyAppBundle',
														() =>
															buildKodyAppBundle({
																env: input.env,
																baseUrl: input.baseUrl,
																userId: input.userId,
																sourceFiles: loadedFiles,
																entryPoint,
																rootPackageId: savedPackage.id,
																cacheKey: null,
																prepareCache,
															}) as Promise<RuntimeBundle>,
													)
												}),
											),
										buildAppClientBundle: ({ entryPoint }) =>
											runEdge(
												Effect.gen(function* () {
													const { buildKodyAppClientBundle } = yield* outbound(
														'service.buildAppClientBundle.import.module-graph',
														() =>
															import('#worker/package-runtime/module-graph.ts'),
														{ timeout: '30 seconds' },
													).pipe(Effect.mapError(outboundCause))
													return yield* legacy('buildKodyAppClientBundle', () =>
														buildKodyAppClientBundle({
															env: input.env,
															sourceFiles: loadedFiles,
															entryPoint,
														}),
													)
												}),
											),
										buildModuleBundle: ({ entryPoint }) =>
											runEdge(
												Effect.gen(function* () {
													const { buildKodyModuleBundle } = yield* outbound(
														'service.buildModuleBundle.import.module-graph',
														() =>
															import('#worker/package-runtime/module-graph.ts'),
														{ timeout: '30 seconds' },
													).pipe(Effect.mapError(outboundCause))
													return yield* legacy('buildKodyModuleBundle', () =>
														buildKodyModuleBundle({
															env: input.env,
															baseUrl: input.baseUrl,
															userId: input.userId,
															sourceFiles: loadedFiles,
															entryPoint,
															rootPackageId: savedPackage.id,
															prepareCache,
														}),
													)
												}),
											),
										buildImportableModuleBundle: ({ entryPoint }) =>
											runEdge(
												Effect.gen(function* () {
													const { buildKodyImportableModuleBundle } =
														yield* outbound(
															'service.buildImportableModuleBundle.import.module-graph',
															() =>
																import('#worker/package-runtime/module-graph.ts'),
															{ timeout: '30 seconds' },
														).pipe(Effect.mapError(outboundCause))
													return yield* legacy(
														'buildKodyImportableModuleBundle',
														() =>
															buildKodyImportableModuleBundle({
																env: input.env,
																baseUrl: input.baseUrl,
																userId: input.userId,
																sourceFiles: loadedFiles,
																entryPoint,
																rootPackageId: savedPackage.id,
																prepareCache,
															}),
													)
												}),
											),
									}),
								)
								// A complete build that asks for wider capabilities is held, and
								// holding it already settled the projection to the commit
								// everyone still runs (`advanceServingCommit`).
								const built = yield* legacy('getEntitySourceByIdForUser', () =>
									getEntitySourceByIdForUser(input.env.APP_DB, {
										id: input.sourceId,
										userId: input.userId,
									}),
								)
								const builtCommit = loaded.source?.published_commit
								if (builtCommit && built?.held_commit === builtCommit) {
									return {
										record: savedPackage,
										manifest: loaded.manifest,
										files: loadedFiles,
									}
								}
							}
							// Vector upsert is searchable but not needed for the publish
							// response. Defer via waitUntil with durable debt + Sentry so a
							// failure cannot leave search silently stale.
							yield* scheduleSavedPackageSearchIndexUpsert({
								env: input.env,
								packageId: input.packageId,
								userId: input.userId,
								embedText: buildSavedPackageEmbedText(loaded.manifest),
								waitUntil: input.waitUntil,
							})
							const skillsIndexTask = (() =>
								Effect.gen(function* () {
									if (collectedSkills === null) return
									const publishedCommit = loaded.source?.published_commit
									if (!publishedCommit) return
									yield* writePackageSkillsIndex({
										env: input.env,
										userId: input.userId,
										index: {
											...buildPackageSkillsIndex({
												packageId: input.packageId,
												// Scoped package.json name (`@owner/slug`) for skill:// URIs.
												kodyId: savedPackage.name,
												publishedCommit,
												skills: collectedSkills,
											}),
											...(input.audit?.actorUsername
												? { publishedBy: input.audit.actorUsername }
												: {}),
											publishedAt: refreshedAt,
										},
									})
								}))().pipe(
								Effect.catchCause((cause) =>
									((error: unknown) =>
										Effect.sync(() => {
											logPackageSkillsProjectionError({
												action: 'refresh',
												packageId: input.packageId,
												error,
											})
										}))(Cause.squash(cause)),
								),
							)
							if (input.waitUntil) {
								input.waitUntil(runEdge(skillsIndexTask))
							} else {
								yield* skillsIndexTask
							}
							// Jobs follow the serving commit: a publish switches them when its
							// build starts serving (`advanceServingCommit`), never before.
							const { updatePackageServing } = yield* outbound(
								'service.write.import.package-serving-update',
								() => import('#worker/repo/package-serving-update.ts'),
								{ timeout: '30 seconds' },
							).pipe(Effect.mapError(outboundCause))
							yield* legacy('updatePackageServing', () =>
								updatePackageServing(input.env, {
									kind: 'refresh-jobs',
									userId: input.userId,
									baseUrl: input.baseUrl,
									packageId: input.packageId,
									sourceId: input.sourceId,
									actor: {
										userId: input.actorUserId,
										credential: input.actorCredential ?? null,
									},
								}),
							)
							// Same-isolate invoke paths must observe this refresh immediately;
							// other isolates converge within the freshness-cache TTL.
							const retiredPackageAppSlugs = yield* legacy(
								'listPackageSlugRedirects',
								() =>
									listPackageSlugRedirects({
										db: input.env.APP_DB,
										userId: input.userId,
										packageId: input.packageId,
									}),
							)
							invalidateInvokeContractFreshness({
								userId: input.userId,
								packageIdOrKodyIds: [
									input.packageId,
									row.kody_id,
									`kody:${savedPackage.name}`,
									...(existing && existing.kodyId !== row.kody_id
										? [existing.kodyId]
										: []),
									...(existing && existing.name !== savedPackage.name
										? [`kody:${existing.name}`]
										: []),
								],
								// Package-app slug cache is keyed by name leaf, not package id /
								// kody:@ refs. Include every retired redirect leaf (multi-hop
								// renames) so a warm isolate cannot keep serving an older path
								// after an intermediate slug is reclaimed.
								packageAppSlugs: [
									getPackageNameLeaf(savedPackage.name),
									...(existing ? [getPackageNameLeaf(existing.name)] : []),
									...retiredPackageAppSlugs,
								],
								sourceId: input.sourceId,
							})
							// Prefer a normalized source of truth (manifests) plus this KV cache of
							// computed topic→package ids. Delete-then-recompute so a failed rewrite
							// cannot leave wakes matching a pre-publish map (no TTL).
							yield* Effect.gen(function* () {
								yield* legacy('refreshPackageSubscriptionTopicMap', () =>
									refreshPackageSubscriptionTopicMap({
										env: input.env,
										baseUrl: input.baseUrl,
										userId: input.userId,
									}),
								)
							}).pipe(
								Effect.catchCause((cause) =>
									Effect.sync(() => {
										const error = Cause.squash(cause)

										console.warn(
											'package-subscription-topic-map-refresh-failed',
											{
												userId: input.userId,
												packageId: input.packageId,
												action: 'publish',
												error,
											},
										)
									}),
								),
							)
							return {
								record: savedPackage,
								manifest: loaded.manifest,
								...(loadedFiles ? { files: loadedFiles } : {}),
							}
						}),
					)
				},
			}),
		)
	}).pipe(
		Effect.onExit(() =>
			Effect.gen(function* () {
				const { published } = pending
				if (published) {
					yield* recordPackageAudit(input.audit, {
						orgId: input.userId,
						packageId: input.packageId,
						name: published.name,
						action: packageAuditActions.published,
						details: {
							firstPublish: published.first,
							fields: published.fields,
						},
					})
					if (published.first) {
						// The publish is stored; a missed grant is repaired by
						// adminCreatorAccessBackfill, so it must not fail the publish.
						yield* legacy('grantCreatorAccess', () =>
							grantCreatorAccess({
								env: input.env,
								orgId: input.userId,
								creatorUserId: input.creatorUserId,
								creatorProfileId: input.creatorProfileId ?? null,
								audit: input.audit,
								resources: createdPackageResources(input.packageId),
							}),
						).pipe(
							Effect.catchCause((cause) =>
								((error: unknown) =>
									Effect.sync(() => {
										Sentry.captureException(error, {
											tags: { context: 'package-creator-grant' },
										})
									}))(Cause.squash(cause)),
							),
						)
						const { creatorUserId } = input
						const { loaded } = pending
						if (creatorUserId && loaded) {
							const { reconcileFirstPublishedPackageAppProfile } =
								yield* outbound(
									'service.refreshSavedPackageProjection.import.package-app-profile-publish',
									() =>
										import('#worker/package-runtime/package-app-profile-publish.ts'),
									{ timeout: '30 seconds' },
								).pipe(Effect.mapError(outboundCause))
							const files =
								loaded.files ??
								(yield* loadPackageSourceBySourceId({
									env: input.env,
									baseUrl: input.baseUrl,
									userId: input.userId,
									sourceId: input.sourceId,
								})).files
							yield* legacy('reconcileFirstPublishedPackageAppProfile', () =>
								reconcileFirstPublishedPackageAppProfile({
									env: input.env,
									baseUrl: input.baseUrl,
									source: loaded.source,
									files,
									creatorUserId,
								}),
							)
						}
					}
				}
			}),
		),
	)
})

export const deleteSavedPackageProjection = Effect.fn(
	'service.deleteSavedPackageProjection',
)(function* (input: {
	env: Env
	userId: OwnerId
	packageId: string
	actorUserId?: string
	/** Records `package.deleted` and `job.deleted` for its jobs. */
	audit: OrgAuditWriter | null
}) {
	// Filled inside the write lease, audited after it commits.
	const removed: {
		package: { name: string } | null
		jobs: Array<{ id: string; name: string }>
	} = { package: null, jobs: [] }
	// Audit in finally: cleanup after the delete commits can throw, and a
	// retry would then find no package to audit.
	return yield* Effect.gen(function* () {
		return yield* legacy('withAccountWriteLease', () =>
			withAccountWriteLease({
				db: input.env.APP_DB,
				stableUserId: input.userId,
				env: input.env,
				write() {
					return runEdge(
						Effect.gen(function* () {
							const savedPackage = yield* getSavedPackageById(
								input.env.APP_DB,
								{
									userId: input.userId,
									packageId: input.packageId,
								},
							)
							const packageOwnedStorageIds = new Set<string>([
								buildPackageStorageId(input.packageId),
								input.packageId,
							])
							let packageJobRows: Array<{
								id: string
								name: string
								storage_id?: string | null
							}> = []
							if (savedPackage) {
								const jobs = jobsData(input.env)
								const existingRows = yield* legacy('listJobsForUser', () =>
									jobs.listJobsForUser({
										userId: input.userId,
									}),
								)
								packageJobRows = existingRows.filter(
									(row) => row.source_id === savedPackage.sourceId,
								)
								for (const row of packageJobRows) {
									if (row.storage_id) {
										packageOwnedStorageIds.add(row.storage_id)
									}
								}
							}
							yield* Effect.gen(function* () {
								const inventoryIds =
									yield* listPackageOwnedStorageIdsFromInventory({
										env: input.env,
										userId: input.userId,
										packageId: input.packageId,
									})
								for (const storageId of inventoryIds) {
									packageOwnedStorageIds.add(storageId)
								}
							}).pipe(
								Effect.catchCause((cause) =>
									Effect.gen(function* () {
										const error = Cause.squash(cause)

										console.warn(
											JSON.stringify({
												message: 'package storage inventory lookup failed',
												userId: input.userId,
												packageId: input.packageId,
												error: getErrorMessage(error),
											}),
										)
										// Fail closed: an incomplete inventory must not let delete proceed
										// while inventory-only buckets stay uncleared.
										return yield* Effect.fail(
											new PackageStorageCleanupError([
												`storage-inventory:${input.packageId}`,
											]),
										)
									}),
								),
							)
							// Clear owned buckets before irreversible source/job/listing work so a
							// failed clear leaves a still-usable package (and package:<id> ACL).
							const failedStorageIds: Array<string> = []
							for (const storageId of packageOwnedStorageIds) {
								const cleared = yield* clearPackageOwnedStorageBucket({
									env: input.env,
									userId: input.userId,
									packageId: input.packageId,
									storageId,
								})
								if (!cleared) failedStorageIds.push(storageId)
							}
							if (failedStorageIds.length > 0) {
								return yield* Effect.fail(
									new PackageStorageCleanupError(failedStorageIds),
								)
							}
							if (savedPackage) {
								const listing = yield* legacy(
									'getCommunityListingByOwnerAndPackage',
									() =>
										getCommunityListingByOwnerAndPackage(input.env.APP_DB, {
											ownerUserId: input.userId,
											packageId: input.packageId,
										}),
								)
								if (listing?.status === 'active') {
									yield* legacy('unpublishCommunityListing', () =>
										unpublishCommunityListing({
											env: input.env,
											userId: input.userId,
											actorUserId: input.actorUserId ?? input.userId,
											listingId: listing.id,
										}),
									)
								}
							}
							// Drop fork metadata before later cleanup so a later failure cannot
							// leave "Fork outdated" on community listings after the package is
							// gone. D1 triggers on saved_packages / entity_sources are the
							// cascade backstop if a future path skips this call.
							const deletedForks = yield* legacy(
								'deleteCommunityForksForPackage',
								() =>
									deleteCommunityForksForPackage(input.env.APP_DB, {
										userId: input.userId,
										packageId: input.packageId,
										sourceId: savedPackage?.sourceId,
									}),
							)
							if (deletedForks > 0) {
								invalidateCommunityPublicCache()
							}
							if (savedPackage) {
								yield* legacy('cleanupArtifactReposForPackage', () =>
									cleanupArtifactReposForPackage({
										env: input.env,
										userId: input.userId,
										sourceId: savedPackage.sourceId,
									}),
								).pipe(
									Effect.catchCause((cause) =>
										((error) =>
											Effect.sync(() => {
												console.warn(
													JSON.stringify({
														message: 'package artifact repo cleanup failed',
														userId: input.userId,
														packageId: input.packageId,
														sourceId: savedPackage.sourceId,
														error: getErrorMessage(error),
													}),
												)
											}))(Cause.squash(cause)),
									),
								)
								yield* legacy('deleteEntitySource', () =>
									deleteEntitySource(input.env, {
										id: savedPackage.sourceId,
										userId: input.userId,
									}),
								).pipe(
									Effect.catchCause((cause) =>
										((error) =>
											Effect.sync(() => {
												console.warn(
													JSON.stringify({
														message: 'package entity source cleanup failed',
														userId: input.userId,
														packageId: input.packageId,
														sourceId: savedPackage.sourceId,
														error: getErrorMessage(error),
													}),
												)
											}))(Cause.squash(cause)),
									),
								)
								const jobs = jobsData(input.env)
								for (const row of packageJobRows) {
									yield* legacy('deleteJob', () =>
										jobs.deleteJob({ userId: input.userId, jobId: row.id }),
									)
									// Captured per job: a later failure must not lose these.
									removed.jobs.push({ id: row.id, name: row.name })
								}
							}
							const packageJobsRemoved = packageJobRows.length > 0
							yield* legacy('deleteAllPackageScopedSecrets', () =>
								deleteAllPackageScopedSecrets({
									env: input.env,
									userId: input.userId,
									packageId: input.packageId,
								}),
							)
							yield* legacy('removeAllSecretApprovalsForPackage', () =>
								removeAllSecretApprovalsForPackage({
									env: input.env,
									userId: input.userId,
									packageId: input.packageId,
								}),
							)
							const deleted = yield* deleteSavedPackage(input.env.APP_DB, {
								userId: input.userId,
								packageId: input.packageId,
							})
							if (deleted && savedPackage) {
								const prefix = `${input.packageId}:`
								yield* d1('service.write.run', () =>
									input.env.APP_DB.prepare(
										`DELETE FROM package_app_rate_limits
						 WHERE bucket_key >= ? AND bucket_key < ?`,
									)
										.bind(prefix, `${input.packageId};`)
										.run(),
								).pipe(Effect.mapError(outboundCause))
								removed.package = { name: savedPackage.name }
							}
							yield* legacy('deleteCredentialMappingsForPackage', () =>
								deleteCredentialMappingsForPackage({
									db: input.env.APP_DB,
									orgId: input.userId,
									packageId: input.packageId,
								}),
							)
							// Capture retired leaves before deleting redirect rows so the
							// package-app slug cache can be cleared for every path that still
							// pointed here (not only the current name leaf).
							const retiredPackageAppSlugs = savedPackage
								? yield* legacy('listPackageSlugRedirects', () =>
										listPackageSlugRedirects({
											db: input.env.APP_DB,
											userId: input.userId,
											packageId: input.packageId,
										}),
									)
								: []
							// Retired slugs only mean something while the package they point at
							// exists; leaving them behind would hand a later package another
							// package's redirect history.
							yield* legacy('deletePackageSlugRedirects', () =>
								deletePackageSlugRedirects({
									db: input.env.APP_DB,
									userId: input.userId,
									packageId: input.packageId,
								}),
							)
							yield* Effect.gen(function* () {
								yield* removePackageSkillsIndexEntries({
									env: input.env,
									userId: input.userId,
									packageId: input.packageId,
								})
							}).pipe(
								Effect.catchCause((cause) =>
									Effect.sync(() => {
										const error = Cause.squash(cause)

										logPackageSkillsProjectionError({
											action: 'delete',
											packageId: input.packageId,
											error,
										})
									}),
								),
							)
							yield* deleteSavedPackageVector(input.env, input.packageId)
							invalidateInvokeContractFreshness({
								userId: input.userId,
								packageIdOrKodyIds: [
									input.packageId,
									...(savedPackage
										? [savedPackage.kodyId, `kody:${savedPackage.name}`]
										: []),
								],
								packageAppSlugs: [
									...(savedPackage
										? [getPackageNameLeaf(savedPackage.name)]
										: []),
									...retiredPackageAppSlugs,
								],
								sourceId: savedPackage?.sourceId ?? null,
							})
							yield* Effect.gen(function* () {
								yield* legacy('refreshPackageSubscriptionTopicMap', () =>
									refreshPackageSubscriptionTopicMap({
										env: input.env,
										baseUrl: getAppBaseUrl({ env: input.env }),
										userId: input.userId,
									}),
								)
							}).pipe(
								Effect.catchCause((cause) =>
									Effect.sync(() => {
										const error = Cause.squash(cause)

										console.warn(
											'package-subscription-topic-map-refresh-failed',
											{
												userId: input.userId,
												packageId: input.packageId,
												action: 'unpublish',
												error,
											},
										)
									}),
								),
							)
							if (packageJobsRemoved) {
								yield* legacy('syncJobManagerAlarm', () =>
									syncJobManagerAlarm({
										env: input.env,
										userId: input.userId,
									}),
								)
							}
						}),
					)
				},
			}),
		)
	}).pipe(
		Effect.onExit(() =>
			Effect.gen(function* () {
				if (removed.package) {
					yield* recordPackageAudit(input.audit, {
						orgId: input.userId,
						packageId: input.packageId,
						name: removed.package.name,
						action: packageAuditActions.deleted,
					})
				}
				for (const job of removed.jobs) {
					yield* legacy('recordJobAudit', () =>
						recordJobAudit(input.audit, {
							orgId: input.userId,
							jobId: job.id,
							name: job.name,
							action: jobAuditActions.deleted,
						}),
					)
				}
			}),
		),
	)
})
