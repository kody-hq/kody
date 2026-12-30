import {
	type PublisherAssets,
	matchesAssetDeclaration,
	verifyPublicPublisherAssets,
	readAssetManifest,
} from '#worker/publish-offload/asset-upload.ts'
import {
	getPackageAppAssetsDeclaration,
	credentialSupplierAliasPublishNotice,
} from '#worker/package-registry/manifest.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	checkLegacyPlaceholderPublish,
	legacyPlaceholderPublishNotice,
} from '#worker/credentials/legacy-placeholder-publish-gate.ts'
import { ApiError } from '#worker/open-api/errors.ts'
import { assertProfileCanPublishImports } from '#worker/profiles/publish-imports.ts'
import { PackageAppProfileGrantsMissingError } from '#worker/package-runtime/package-app-profile.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RepoCheckStep } from './isolated-runner-limit-message.ts'
import * as Sentry from '@sentry/cloudflare'
import { omitKodyIgnoredFiles } from './kodyignore.ts'
import { refreshCommunityIconForPackagePublish } from '#worker/community/community-icon.ts'
import { syncActiveCommunityListingToPublishedCommit } from '#worker/community/sync-active-community-listing.ts'
import { notifyFollowsOfPublishedPackage } from '#worker/follow/notify.ts'
import { refreshIdentityIconForSource } from '#worker/repo/identity-icon.ts'
import {
	createPackagePublishLockedError,
	loadLockedSavedPackage,
} from '#worker/package-registry/package-publish-lock.ts'
import {
	hasPublishedRuntimeArtifacts,
	loadPublishedSourceSnapshot,
	publishedPublishChecksAreCurrent,
	writePublishedPublishChecksVersion,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { repoRelativeSourceFiles } from './published-source-files.ts'
import { loadPublishedEntityManifest } from './published-source.ts'
import { toPinnedSourceView } from './serving-commit.ts'
import { buildOidcWebhookPublishNotice } from '#worker/package-registry/oidc-webhook-publish.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	claimEntitySourcePublishAttempt,
	getEntitySourceById,
	moveEntitySourcePublishedCommit,
	readEntitySourceById,
	revertEntitySourcePublishedCommitTo,
} from './entity-sources.ts'
import { PublishSupersededError } from './publish-superseded-error.ts'
import { pruneCredentialMappingsAfterPublish } from './prune-published-credential-mappings.ts'
import { runAuthoringPublishChecks } from './authoring-publish-checks.ts'
import type { PublishPhaseTimings } from './publish-phase-timing.ts'
import type { EntitySourceRow, RepoExternalPublishResult } from './types.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	recordPackageAppPublisher,
	recordPackageAppPublisherUnknown,
	resolvePackageAppPublishingPerson,
} from '#worker/package-runtime/package-app-authority.ts'
import { assertPackageSourceOverwriteAllowed } from './source-safety-policy.ts'
import {
	describeKodyAuthoredCommit,
	describeMergeBeforePush,
	getKodyAuthoredPublishedCommit,
} from '#worker/package-codemods/kody-commit.ts'
import {
	createInlinePublishHeavyWork,
	type PublishHeavyWork,
} from './publish-work.ts'

export type RepoPublishWorkspace = {
	readFile(path: string): Promise<string | null>
	stat?(path: string): Promise<{ size: number } | null>
	glob(pattern: string): Promise<Array<{ path: string; type: string }>>
}

export type FinalizePublishedSourceInput = {
	assetsDigest?: string
	env: Env
	source: EntitySourceRow
	publishedCommit: string
	/** The published file set. Required unless `work` carries it. */
	files?: Record<string, string>
	/**
	 * Runs the heavy steps (snapshot write, credential needs and stamp,
	 * projection). Durable Object callers pass isolate-backed work so those
	 * steps never run on the coordinating Durable Object.
	 */
	work?: PublishHeavyWork
	baseUrl?: string
	rebuildPackageArtifacts?: boolean
	protectedMainMerge?: boolean
	restoringLiveTree?: boolean
	/** Actor who requested the publish; forwarded to listing auto-follow ban checks. */
	actorUserId?: string
	/** The profile the publisher ran as; it also gets a creator grant. */
	actorProfileId?: string | null
	/**
	 * A person published but no one knows who (an Artifacts push picked up by
	 * reconcile). Package apps stop running as the previous publisher.
	 */
	publisherUnknown?: boolean
	/**
	 * Finish an earlier finalize of the already-live `published_commit` that
	 * was interrupted after the pointer moved. The tip is already serving, so
	 * the lock and publisher record are left as that earlier attempt set them.
	 */
	resumeInterruptedFinalize?: boolean
	/**
	 * Reconcile the app's profile and record its publisher even when resuming:
	 * a same-commit republish whose app has no ready profile for its publisher.
	 */
	refreshAppProfile?: boolean
}

export { PublishSupersededError } from './publish-superseded-error.ts'

export async function finalizePublishedEntitySource(
	input: FinalizePublishedSourceInput,
) {
	const work = resolveFinalizeWork(input)
	const resuming = input.resumeInterruptedFinalize === true
	if (
		input.source.entity_kind === 'package' &&
		input.protectedMainMerge !== true &&
		input.restoringLiveTree !== true &&
		!resuming
	) {
		const lockedPackage = await loadLockedSavedPackage({
			db: input.env.APP_DB,
			userId: input.source.user_id,
			packageId: input.source.entity_id,
		})
		if (lockedPackage) {
			throw createPackagePublishLockedError({
				savedPackage: lockedPackage,
				pendingCommit: input.publishedCommit,
				currentPublishedCommit: input.source.published_commit,
			})
		}
	}
	const attempt = await claimEntitySourcePublishAttempt(input.env.APP_DB, {
		id: input.source.id,
		userId: input.source.user_id,
	})
	if (attempt === null) throw new PublishSupersededError()
	const previousPublishedCommit = input.source.published_commit
	if (input.source.entity_kind === 'package') {
		await work.storeCredentialNeeds({
			source: input.source,
			publishedCommit: input.publishedCommit,
		})
	}
	let wrotePublishedSnapshot = false
	// Persist the published source snapshot *before* flipping
	// `published_commit`. Advertising the new tip while KV still lacks the
	// matching snapshot leaves a window where imports and packageGet fail
	// with "Published snapshot … was not found" (platform feedback /
	// promote race). The snapshot key is keyed by commit, so it does not
	// require the D1 pointer to move first. Previous tip keeps serving until
	// this write succeeds and D1 advances.
	if (hasPublishedRuntimeArtifacts(input.env)) {
		const { written } = await work.writeSnapshot({
			source: input.source,
			publishedCommit: input.publishedCommit,
		})
		wrotePublishedSnapshot = written
	}
	const stamped =
		wrotePublishedSnapshot && input.source.entity_kind === 'package'
			? (
					await work.storeCredentialStamp({
						source: input.source,
						publishedCommit: input.publishedCommit,
					})
				).stamped
			: false
	await preparePublishedAppPublisher(input, work, attempt)
	// The key belongs to the commit. Even when D1 throws and the old tip is
	// still live, another attempt can already have staged the same snapshot.
	// Leave it for retention or source deletion.
	const moved = await moveEntitySourcePublishedCommit(input.env.APP_DB, {
		id: input.source.id,
		userId: input.source.user_id,
		attempt,
		expectedCommit: input.source.published_commit,
		assetsDigest: input.assetsDigest,
		publishedCommit: input.publishedCommit,
		manifestPath: input.source.manifest_path,
		sourceRoot: input.source.source_root,
	})
	if (!moved) throw new PublishSupersededError()
	// `published_commit` is already live here. Every later step (projection
	// + job attribution) must be redone by a same-commit
	// retry when this isolate dies mid-way (Durable Object reset or CPU limit),
	// so the checker version that marks the commit "done" is sealed last.
	let servingBeforeProjection = input.source
	try {
		if (input.source.entity_kind === 'package') {
			servingBeforeProjection =
				(await readEntitySourceById(input.env.APP_DB, input.source.id)) ??
				input.source
		}
		try {
			await refreshIdentityIconForSource({
				env: input.env,
				source: {
					...input.source,
					published_commit: input.publishedCommit,
				},
				iconCommit: input.publishedCommit,
				indexLiveHead: input.source.entity_kind === 'repo',
			})
		} catch (error) {
			console.error(
				'identity-icon-publish-refresh-failed',
				input.source.entity_id,
				error,
			)
		}
		if (input.source.entity_kind !== 'package') return
		await work.refreshProjection({
			source: input.source,
			baseUrl: input.baseUrl ?? getAppBaseUrl({ env: input.env }),
			rebuildArtifacts: input.rebuildPackageArtifacts ?? true,
			firstPublish: !previousPublishedCommit,
			creatorUserId: input.actorUserId ?? null,
			creatorProfileId: input.actorProfileId ?? null,
			// A same-commit finalize (a retry or a clean no-op sync) is not a
			// new publish, so it writes no audit row.
			writeAudit: previousPublishedCommit !== input.publishedCommit,
			auditUserId: input.actorUserId ?? null,
		})
	} catch (projectionError) {
		try {
			await revertEntitySourcePublishedCommitTo(input.env.APP_DB, {
				id: input.source.id,
				userId: input.source.user_id,
				attempt,
				previousCommit: previousPublishedCommit,
				previousAssetsDigest: input.source.pending_assets_digest,
				previousServedAssetsDigest:
					servingBeforeProjection.assets_manifest_digest ?? null,
				previousServingCommit: servingBeforeProjection.serving_commit ?? null,
				previousHeldCommit: servingBeforeProjection.held_commit ?? null,
				manifestPath: input.source.manifest_path,
				sourceRoot: input.source.source_root,
				externalCheckUntil: input.source.external_check_until,
			})
			// A commit-keyed orphan is harmless; another finalize may advertise it.
		} catch (revertError) {
			Sentry.captureException(revertError, {
				tags: {
					scope: 'repo.publishFromExternalRef.revert-after-projection-failure',
				},
				extra: {
					sourceId: input.source.id,
					previousPublishedCommit,
					attemptedPublishedCommit: input.publishedCommit,
				},
			})
		}
		throw projectionError
	}
	if (wrotePublishedSnapshot) {
		await pruneCredentialMappingsAfterPublish({
			env: input.env,
			source: input.source,
			publishedCommit: input.publishedCommit,
			actorUserId: input.actorUserId,
		})
	}
	const listingBaseUrl = input.baseUrl ?? getAppBaseUrl({ env: input.env })
	// Best-effort: an active community listing must follow the runtime pin.
	// Failures must not unwind an otherwise successful publish — the scheduled
	// listing-behind backfill retries stuck rows.
	let listingSynced = false
	try {
		const syncResult = await syncActiveCommunityListingToPublishedCommit({
			env: input.env,
			baseUrl: listingBaseUrl,
			ownerUserId: input.source.user_id,
			packageId: input.source.entity_id,
			publishedCommit: input.publishedCommit,
			actorUserId: input.actorUserId,
		})
		listingSynced = syncResult === 'synced'
	} catch (error) {
		console.error(
			'community-listing-publish-sync-failed',
			input.source.entity_id,
			error,
		)
	}
	// A synced listing republish already notified follows (and the fork
	// alias) from publishCommunityListing. Otherwise the published commit
	// itself is the version move.
	if (previousPublishedCommit !== input.publishedCommit && !listingSynced) {
		await notifyFollowsOfPublishedPackage({
			env: input.env,
			ownerId: input.source.user_id,
			packageId: input.source.entity_id,
			previousCommit: previousPublishedCommit,
			publishedCommit: input.publishedCommit,
			publishedAt: new Date().toISOString(),
		})
	}
	// Best-effort: an active community listing derives its public icon from
	// the package's published commit, so superseded cached icon revisions are
	// dropped and the public listing cache is invalidated. Failures must not
	// unwind an otherwise successful publish.
	try {
		await refreshCommunityIconForPackagePublish({
			env: input.env,
			userId: input.source.user_id,
			packageId: input.source.entity_id,
			publishedCommit: input.publishedCommit,
		})
	} catch (error) {
		console.error(
			'community-icon-publish-refresh-failed',
			input.source.entity_id,
			error,
		)
	}
	// Only a stamped commit is sealed, so a failed stamp store cannot leave a
	// "current" version over a missing stamp.
	if (stamped) {
		await writePublishedPublishChecksVersion({
			env: input.env,
			sourceId: input.source.id,
			publishedCommit: input.publishedCommit,
			publishedAttempt: attempt,
		})
	}
}

async function preparePublishedAppPublisher(
	input: FinalizePublishedSourceInput,
	work: PublishHeavyWork,
	attempt: number,
) {
	const resuming = input.resumeInterruptedFinalize === true
	// Before the new code serves.
	// A resumed finalize keeps the publisher the interrupted attempt recorded
	// before its pointer moved.
	if (
		(!resuming || input.refreshAppProfile === true) &&
		input.source.entity_kind === 'package' &&
		input.actorUserId
	) {
		// A durable publish acts as the owning org: the profile is derived from
		// the person behind it, the same one recorded as publisher below.
		const publisherId = await resolvePackageAppPublishingPerson({
			db: input.env.APP_DB,
			scope: { orgId: input.source.user_id, packageId: input.source.entity_id },
			personId: input.actorUserId,
			commit: input.publishedCommit,
		})
		const profile = publisherId
			? await work.reconcilePackageAppProfile({
					source: input.source,
					publishedCommit: input.publishedCommit,
					publisherId,
					baseUrl: input.baseUrl ?? getAppBaseUrl({ env: input.env }),
				})
			: null
		if (profile?.status === 'missing') {
			throw new PackageAppProfileGrantsMissingError({
				missing: profile.missing,
			})
		}
		// Record the person the profile was built for, even if someone else
		// asked for this commit meanwhile.
		const scope = {
			orgId: input.source.user_id,
			packageId: input.source.entity_id,
		}
		if (publisherId) {
			const recorded = await recordPackageAppPublisher({
				db: input.env.APP_DB,
				scope,
				personId: publisherId,
				attempt: { sourceId: input.source.id, attempt },
			})
			if (!recorded) throw new PublishSupersededError()
		} else {
			const recorded = await recordPackageAppPublisherUnknown({
				db: input.env.APP_DB,
				scope,
				attempt: { sourceId: input.source.id, attempt },
			})
			if (!recorded) throw new PublishSupersededError()
		}
	} else if (
		!resuming &&
		input.source.entity_kind === 'package' &&
		input.publisherUnknown
	) {
		const recorded = await recordPackageAppPublisherUnknown({
			db: input.env.APP_DB,
			scope: { orgId: input.source.user_id, packageId: input.source.entity_id },
			attempt: { sourceId: input.source.id, attempt },
		})
		if (!recorded) throw new PublishSupersededError()
	}
}

function resolveFinalizeWork(input: FinalizePublishedSourceInput) {
	if (input.work) return input.work
	if (!input.files) {
		throw new Error('finalizePublishedEntitySource needs files or work.')
	}
	return createInlinePublishHeavyWork({
		env: input.env,
		publishedFiles: input.files,
		publishedFilesSourceRoot: input.source.source_root,
	})
}

/** Check and publish an externally pushed commit, or refresh the current tip. */
export async function publishFromExternalRef(input: {
	env: Env
	sourceId: string
	userId: OwnerId
	newCommit: string
	isFastForward(input: { previousCommit: string }): Promise<boolean>
	/**
	 * Drop ephemeral clone `.git` objects after ancestry is settled and before
	 * checks, so pack + inflated objects do not stack on the check/staging heap.
	 */
	releaseCloneGitObjects?: () => void | Promise<void>
	allowForce?: boolean
	destructiveOverwriteConfirmed?: boolean
	/** Inline checks only; ignored when `work` is set. */
	workspace?: RepoPublishWorkspace
	files?: Record<string, string>
	/**
	 * Heavy steps over the staged clone tree. When set, checks, notices,
	 * approval, and finalize all run through it (throwaway isolates for
	 * Durable Object callers) and `workspace` / `files` are not read.
	 */
	work?: PublishHeavyWork
	baseUrl: string
	manifestPath?: string
	sourceRoot?: string
	runId?: string
	rebuildPackageArtifacts?: boolean
	expectedPackageScope?: string
	protectedMainMerge?: boolean
	restoringLiveTree?: boolean
	/** The owner approved this commit's credential needs (or a platform rewrite). */
	credentialNeedsApproved?: boolean
	expectedPublishedCommit?: string | null
	refuseCredentialNeedsApproval?: boolean
	requirePackageDocs?: boolean

	enforceAppCapabilities?: boolean
	/** Run after checks and credential approval, before publishing the commit. */
	beforeFinalize?: () => Promise<void>
	requestedByUserId?: string | null
	/** The publishing request; a profile-bound one must reach every import. */
	publisherRequest?: RequestContext | null
	phaseTimings?: PublishPhaseTimings
	/** Records each check step so a resource reset can name it. */
	onCheckStep?: (step: RepoCheckStep) => Promise<void>
	onChecksStatus?: (status: 'running' | 'passed' | 'failed') => Promise<void>
	deferBundleCheckToRebuild?: boolean
	reconciledPush?: boolean
	assetsDigest?: string
	publisherAssets?: PublisherAssets
	/** Verified build whose typecheck ran before the upload. */
	uploadedBuildId?: string
	/**
	 * Finish the live tip's finalize even when it is sealed (admin repair of a
	 * publish whose earlier attempt sealed without job attribution).
	 */
	resumeFinalize?: boolean
}): Promise<RepoExternalPublishResult> {
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.user_id !== input.userId) {
		throw new McpCallerError('Repo source was not found for this user.')
	}
	if (
		input.expectedPublishedCommit !== undefined &&
		source.published_commit !== input.expectedPublishedCommit &&
		source.published_commit !== input.newCommit
	) {
		throw new McpCallerError(
			'The published version changed since this publish was paused. Publish again to request approval.',
		)
	}
	if (source.entity_kind === 'repo') {
		throw new Error(
			'Plain repos are live-at-HEAD and do not use external publish reconciliation.',
		)
	}
	const sameCommitRepublish = source.published_commit === input.newCommit
	// A Git-only push did not verify that a new tree works with a previously
	// served asset inventory. Only resume assets staged for that exact commit.
	const cannotReuseServingAssets =
		input.reconciledPush &&
		!input.assetsDigest &&
		Boolean(source.assets_manifest_digest) &&
		source.serving_commit !== input.newCommit &&
		!(sameCommitRepublish && source.pending_assets_digest != null)
	// When checking in-tree assets, clear the old digest on promotion.
	let assetsDigest = cannotReuseServingAssets
		? ''
		: (input.assetsDigest ??
			(sameCommitRepublish ? source.pending_assets_digest : undefined) ??
			source.assets_manifest_digest)
	const external = assetsDigest
		? await readAssetManifest(
				input.env.REPO_SESSION_BLOBS,
				source.entity_id,
				assetsDigest,
			)
		: null
	// Publishing the live commit again reconciles an app's profile with what
	// it needs now: a new publisher, or a credential saved since its publish.
	// A saved app and a publishing person are enough to request reconciliation.
	const appProfileStale =
		sameCommitRepublish &&
		source.entity_kind === 'package' &&
		Boolean(input.requestedByUserId) &&
		(
			await getSavedPackageById(input.env.APP_DB, {
				userId: source.user_id,
				packageId: source.entity_id,
			})
		)?.hasApp === true
	if (
		!external &&
		!cannotReuseServingAssets &&
		sameCommitRepublish &&
		input.resumeFinalize !== true
	) {
		const checksCurrent = await publishedPublishChecksAreCurrent({
			env: input.env,
			sourceId: source.id,
			publishedCommit: input.newCommit,
			publishedAttempt: source.published_attempt ?? 0,
		})
		if (checksCurrent && !appProfileStale) {
			const published =
				source.entity_kind === 'package'
					? await loadPublishedEntityManifest({
							env: input.env,
							userId: input.userId,
							sourceId: source.id,
							source,
						}).catch((error: unknown) => {
							reportHandledError('load-external-publish-retry-notices', error)
							return null
						})
					: null
			const oidcNotice =
				published && buildOidcWebhookPublishNotice(published.manifest)
			const supplierAliasNotice =
				published && credentialSupplierAliasPublishNotice(published.manifest)
			let legacyNotice: string | null = null
			if (source.entity_kind === 'package' && input.work) {
				const notices = await input.work.loadNotices({
					source,
					nextCommit: input.newCommit,
					baseUrl: input.baseUrl ?? getAppBaseUrl({ env: input.env }),
				})
				legacyNotice = legacyPlaceholderPublishNotice(
					notices.legacyPlaceholderPublish ?? null,
				)
			} else if (source.entity_kind === 'package') {
				const snapshot = await loadPublishedSourceSnapshot({
					env: input.env,
					userId: input.userId,
					source: toPinnedSourceView(source, input.newCommit),
				}).catch((error: unknown) => {
					reportHandledError(
						'load-external-publish-retry-legacy-snapshot',
						error,
					)
					return null
				})
				legacyNotice = legacyPlaceholderPublishNotice(
					await checkLegacyPlaceholderPublish({
						env: input.env,
						source,
						files:
							snapshot && !snapshot.recoveredFromArtifacts
								? snapshot.files
								: {},
						nextCommit: input.newCommit,
					}),
				)
			}
			await input.beforeFinalize?.()
			await input.releaseCloneGitObjects?.()
			return {
				status: 'already_published',
				published_commit: source.published_commit,
				...(legacyNotice
					? { legacy_placeholder_publish_notice: legacyNotice }
					: {}),
				...(oidcNotice ? { oidc_webhook_publish_notice: oidcNotice } : {}),
				...(supplierAliasNotice
					? { credential_supplier_alias_notice: supplierAliasNotice }
					: {}),
			}
		}
		// Tip matches HEAD but the commit was sealed under an older checker, or
		// never sealed because an earlier finalize died after moving the
		// pointer. Re-run checks and finish the finalize for the live tip.
	}
	if (source.published_commit && !sameCommitRepublish) {
		const isFastForward = await input.isFastForward({
			previousCommit: source.published_commit,
		})
		if (!isFastForward && !input.allowForce) {
			await input.releaseCloneGitObjects?.()
			const kodyCommit =
				source.entity_kind === 'package'
					? await getKodyAuthoredPublishedCommit(input.env.APP_DB, {
							userId: source.user_id,
							packageId: source.entity_id,
							publishedCommit: source.published_commit,
						})
					: null
			return {
				status: 'not_fast_forward',
				previous_commit: source.published_commit,
				published_commit: input.newCommit,
				message: [
					`The external Artifacts HEAD is not a descendant of the current published commit ${source.published_commit}.`,
					kodyCommit
						? describeKodyAuthoredCommit(kodyCommit)
						: describeMergeBeforePush(source.published_commit),
					'Replacing it instead needs the package source safety gate and allow_force with explicit destructive overwrite confirmation.',
				].join(' '),
			}
		}
		if (!isFastForward) {
			await assertPackageSourceOverwriteAllowed({
				env: input.env,
				userId: input.userId,
				source,
				operation: 'packagePublishExternalPush force publish',
				confirmed: input.destructiveOverwriteConfirmed,
			})
		}
	}
	await input.releaseCloneGitObjects?.()
	const lockedPackage =
		source.entity_kind === 'package' && input.protectedMainMerge !== true
			? await loadLockedSavedPackage({
					db: input.env.APP_DB,
					userId: input.userId,
					packageId: source.entity_id,
				})
			: null
	// Locked publishes return after checks and never rebuild, so they must
	// still pay for full callable/importable esbuild. Defer only when rebuild
	// will run (unlocked, or protectedMainMerge).
	const deferBundleCheckToRebuild =
		input.deferBundleCheckToRebuild === true && lockedPackage == null
	// Checks run before the locked answer and before any approval request, so
	// no approval link is ever issued for a commit that cannot publish.
	await input.onChecksStatus?.('running')
	const checks = input.work
		? await input.work.runChecks({
				mode: 'authoring',
				manifestPath: source.manifest_path,
				sourceRoot: source.source_root || '/',
				baseUrl: input.baseUrl,
				sourceId: source.id,
				...(input.expectedPackageScope !== undefined
					? { expectedPackageScope: input.expectedPackageScope }
					: {}),
				...(input.requirePackageDocs === false
					? { requirePackageDocs: false }
					: {}),
				enforceAppCapabilities: input.enforceAppCapabilities,
				...(deferBundleCheckToRebuild
					? { deferBundleCheckToRebuild: true }
					: {}),
				externalAssetDirectory: external?.directory,
				...(input.uploadedBuildId ? { typecheckRanOffWorker: true } : {}),
			})
		: await runAuthoringPublishChecks({
				workspace: requireInlineWorkspace(input.workspace),
				manifestPath: input.manifestPath ?? source.manifest_path,
				sourceRoot: input.sourceRoot ?? source.source_root,
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				sourceId: source.id,
				expectedPackageScope: input.expectedPackageScope,
				requirePackageDocs: input.requirePackageDocs,

				enforceAppCapabilities: input.enforceAppCapabilities,
				phaseTimings: input.phaseTimings,
				...(input.onCheckStep ? { onStep: input.onCheckStep } : {}),
				...(deferBundleCheckToRebuild
					? { deferBundleCheckToRebuild: true }
					: {}),
				externalAssetDirectory: external?.directory,
				...(input.uploadedBuildId ? { typecheckRanOffWorker: true } : {}),
			})
	if (input.work && input.phaseTimings && 'phaseTimings' in checks) {
		Object.assign(input.phaseTimings, checks.phaseTimings)
	}
	await input.onChecksStatus?.(checks.ok ? 'passed' : 'failed')
	await input.onCheckStep?.('finalize')
	const runId = input.runId ?? crypto.randomUUID()
	if (!checks.ok) {
		return {
			status: 'checks_failed',
			failed_checks: checks.results.filter((check) => !check.ok),
			manifest: checks.manifest,
			run_id: runId,
		}
	}
	const checkedManifest = checks.manifest
	if (!checkedManifest) {
		throw new Error('Publish checks passed without a parsed package.json.')
	}
	const declaration = getPackageAppAssetsDeclaration(checkedManifest)
	if (external && !declaration && !input.assetsDigest) {
		// An empty pending value explicitly clears the live digest on promotion.
		assetsDigest = ''
	} else if (external) {
		if (!matchesAssetDeclaration(external, declaration))
			throw new McpCallerError(
				'The asset directory or immutable prefixes changed. Run kody package publish with the current generated output.',
			)
		const app = await getSavedPackageById(input.env.APP_DB, {
			userId: source.user_id,
			packageId: source.entity_id,
		})
		if (!app) throw new McpCallerError('Asset package not found.')
		// A private upload may later serve publicly. Record its CLI proof now,
		// but require a public release history before restoring it publicly.
		const publisherVerified = await verifyPublicPublisherAssets(
			input.env.REPO_SESSION_BLOBS,
			source,
			assetsDigest,
			input.publisherAssets,
		)
		if (
			app.isInternetVisible &&
			!publisherVerified &&
			assetsDigest !== source.assets_manifest_digest
		) {
			const actor = input.publisherRequest?.actor
			const { buildProvidersEnabled } =
				await import('#worker/publish-offload/flag.ts')
			if (
				!actor ||
				!(await buildProvidersEnabled(
					input.env.APP_DB,
					actor.userId,
					source.user_id,
				))
			)
				throw new McpCallerError(
					'Public asset uploads require build-providers.',
				)
		}
	}
	await assertProfileCanPublishImports({
		env: input.env,
		request: input.publisherRequest,
		ownerUserId: input.userId,
		packageName: checkedManifest.name,
		dependencies: checkedManifest.kody?.dependencies,
	})
	// input.files (clone collectFiles) is keyed relative to the repo, while
	// input.sourceRoot is workspace-prefixed, so scope clone maps by the stored
	// repo-relative root. checks.sourceFiles is package-relative, so re-key it
	// from the repo root: every published file set has one key shape.
	const work =
		input.work ??
		createInlinePublishHeavyWork({
			env: input.env,
			userId: input.userId,
			publishedFiles: input.files
				? omitKodyIgnoredFiles(input.files, source.source_root)
				: repoRelativeSourceFiles({
						source,
						files: 'sourceFiles' in checks ? checks.sourceFiles : {},
					}),
			publishedFilesSourceRoot: source.source_root,
		})
	const {
		secretMountCompat,
		allowedPackagesPublishNotice,
		allowedPackagesPublishNoticeEvaluated,
		legacyPlaceholderPublish,
	} = await work.loadNotices({
		source,
		nextCommit: input.newCommit,
		baseUrl: input.baseUrl ?? getAppBaseUrl({ env: input.env }),
		...(checks.manifest?.kody?.credentials
			? { slots: checks.manifest.kody.credentials }
			: {}),
	})
	const legacyNotice = legacyPlaceholderPublishNotice(
		legacyPlaceholderPublish ?? null,
	)
	const oidcNotice = buildOidcWebhookPublishNotice(checkedManifest)
	const supplierAliasNotice =
		credentialSupplierAliasPublishNotice(checkedManifest)
	const publishNotices = {
		...(legacyNotice
			? { legacy_placeholder_publish_notice: legacyNotice }
			: {}),
		...(oidcNotice ? { oidc_webhook_publish_notice: oidcNotice } : {}),
		...(supplierAliasNotice
			? { credential_supplier_alias_notice: supplierAliasNotice }
			: {}),
		...(secretMountCompat ? { secret_mount_compat: secretMountCompat } : {}),
		...(allowedPackagesPublishNoticeEvaluated || allowedPackagesPublishNotice
			? { allowed_packages_publish_notice: allowedPackagesPublishNotice }
			: {}),
	}
	if (
		sameCommitRepublish &&
		source.serving_commit === input.newCommit &&
		!source.held_commit &&
		assetsDigest &&
		assetsDigest !== source.assets_manifest_digest
	) {
		if (lockedPackage)
			throw createPackagePublishLockedError({
				savedPackage: lockedPackage,
				pendingCommit: input.newCommit,
				currentPublishedCommit: source.published_commit,
			})
		await input.beforeFinalize?.()
		const attempt = await claimEntitySourcePublishAttempt(input.env.APP_DB, {
			id: source.id,
			userId: source.user_id,
		})
		if (attempt === null) throw new PublishSupersededError()
		await preparePublishedAppPublisher(
			{
				env: input.env,
				source,
				publishedCommit: input.newCommit,
				actorUserId: input.requestedByUserId ?? undefined,
				baseUrl: input.baseUrl,
				work,
			},
			work,
			attempt,
		)
		const promoted =
			await input.env.APP_DB.prepare(`UPDATE entity_sources SET assets_manifest_digest=?, pending_assets_digest=NULL,published_attempt=?,updated_at=?
 WHERE id=? AND user_id=? AND published_commit=? AND serving_commit=published_commit AND held_commit IS NULL AND assets_manifest_digest IS ? AND deleted_at IS NULL AND published_attempt=? AND publish_attempt_seq=?`)
				.bind(
					assetsDigest,
					attempt,
					new Date().toISOString(),
					source.id,
					source.user_id,
					input.newCommit,
					source.assets_manifest_digest ?? null,
					source.published_attempt ?? 0,
					attempt,
				)
				.run()
		if (!promoted.meta.changes) throw new PublishSupersededError()
		return {
			status: 'already_published',
			assets_promoted: true,
			published_commit: input.newCommit,
			...publishNotices,
		}
	}
	if (sameCommitRepublish) {
		// Same tip: the pointer already serves this commit, so skip lock and
		// approval. Refresh the app profile or finish an interrupted finalize
		// (credential stamp, projection + job attribution, then the seal).
		// Follower notify and the publish audit only fire when the tip moves.
		if (
			source.entity_kind === 'package' &&
			hasPublishedRuntimeArtifacts(input.env)
		) {
			await input.beforeFinalize?.()
			await finalizePublishedEntitySource({
				env: input.env,
				source,
				publishedCommit: input.newCommit,
				assetsDigest: assetsDigest ?? undefined,
				work,
				baseUrl: input.baseUrl,
				rebuildPackageArtifacts: input.rebuildPackageArtifacts,
				actorUserId: input.requestedByUserId ?? undefined,
				actorProfileId: input.publisherRequest?.credential.profileId ?? null,
				resumeInterruptedFinalize: true,
				refreshAppProfile: appProfileStale,
			})
			return {
				status: 'already_published',
				published_commit: source.published_commit,
				checks_rerun: true,
				message: appProfileStale
					? "HEAD was already the published commit. Checks passed, the publish was finished again for this commit, and the app's profile was reconciled with what it needs now (such as a credential saved since the last publish)."
					: 'HEAD was already the published commit, but its publish never finished (an earlier attempt was interrupted, or it was checked by an older checker). Checks passed and the publish was finished for this commit: credential stamp, package projection, and jobs were refreshed.',
				...publishNotices,
			}
		}
		return {
			status: 'already_published',
			published_commit: source.published_commit,
			checks_rerun: true,
			message:
				'HEAD was already the published commit; publish checks were re-run because the stored check/stamp used an older checker (or a prior attempt never sealed a success). Checks passed.',
			...publishNotices,
		}
	}
	if (lockedPackage) {
		return {
			status: 'protected',
			previous_commit: source.published_commit,
			pending_commit: input.newCommit,
			message:
				'This package is protected. Push a branch, then open a merge request in Kody.',
			packageId: lockedPackage.id,
			packageName: lockedPackage.name,
			...publishNotices,
		}
	}
	if (
		input.refuseCredentialNeedsApproval &&
		(await work.checkApproval({ source, pendingCommit: input.newCommit }))
	)
		throw new ApiError({
			status: 409,
			code: 'conflict',
			message:
				'This preview needs credential approval. Use the normal publish workflow to review and approve its credential needs.',
		})
	const approval =
		input.credentialNeedsApproved === true ||
		input.refuseCredentialNeedsApproval
			? null
			: await work.requireApproval({
					source,
					pendingCommit: input.newCommit,
					requestedByUserId: input.requestedByUserId,
					pausedExternalPublish: {
						...(input.assetsDigest &&
						(input.publisherAssets || !input.uploadedBuildId)
							? { assetsDigest: input.assetsDigest }
							: {}),
						...(input.publisherAssets?.kind === 'cli' &&
						input.publisherAssets.digest === input.assetsDigest
							? { assetsBuildId: input.publisherAssets.buildId }
							: {}),
						allowForce: input.allowForce === true,
						destructiveOverwriteConfirmed:
							input.destructiveOverwriteConfirmed === true,
						...(input.reconciledPush ? { reconciledPush: true } : {}),
						...(input.uploadedBuildId
							? { uploadedBuildId: input.uploadedBuildId }
							: {}),
					},
				})
	if (approval) {
		return {
			status: 'approval_required',
			previous_commit: source.published_commit,
			pending_commit: input.newCommit,
			message: approval.message,
			approval,
			...publishNotices,
		}
	}
	await input.beforeFinalize?.()
	await finalizePublishedEntitySource({
		env: input.env,
		source,
		publishedCommit: input.newCommit,
		assetsDigest: assetsDigest ?? undefined,
		work,
		baseUrl: input.baseUrl,
		rebuildPackageArtifacts: input.rebuildPackageArtifacts,
		protectedMainMerge: input.protectedMainMerge,
		restoringLiveTree: input.restoringLiveTree,
		actorUserId: input.requestedByUserId ?? undefined,
		actorProfileId: input.publisherRequest?.credential.profileId ?? null,
		publisherUnknown: input.requestedByUserId === null,
	})
	return {
		status: 'published',
		previous_commit: source.published_commit,
		published_commit: input.newCommit,
		manifest: checkedManifest,
		checks: checks.results,
		...publishNotices,
	}
}

function requireInlineWorkspace(workspace: RepoPublishWorkspace | undefined) {
	if (!workspace) {
		throw new Error('publishFromExternalRef needs a workspace or work.')
	}
	return workspace
}
