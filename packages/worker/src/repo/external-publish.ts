import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import * as Sentry from '@sentry/cloudflare'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { refreshCommunityIconForPackagePublish } from '#worker/community/community-icon.ts'
import { syncActiveCommunityListingToPublishedCommit } from '#worker/community/sync-active-community-listing.ts'
import { notifyFollowsOfPublishedPackage } from '#worker/follow/notify.ts'
import {
	createPackagePublishLockedError,
	loadLockedSavedPackage,
} from '#worker/package-registry/package-publish-lock.ts'
import {
	packageAppProfileIsCurrent,
	recordPackageAppPublisher,
	recordPackageAppPublisherUnknown,
	resolvePackageAppPublishingPerson,
} from '#worker/package-runtime/package-app-authority.ts'
import { PackageAppProfileGrantsMissingError } from '#worker/package-runtime/package-app-profile.ts'
import {
	deletePublishedSourceSnapshot,
	hasPublishedRuntimeArtifacts,
	publishedPublishChecksAreCurrent,
	writePublishedPublishChecksVersion,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { assertProfileCanPublishImports } from '#worker/profiles/publish-imports.ts'
import { refreshIdentityIconForSource } from '#worker/repo/identity-icon.ts'
import { runAuthoringPublishChecks } from './authoring-publish-checks.ts'
import {
	getEntitySourceById,
	revertEntitySourcePublishedCommitTo,
	updateEntitySource,
} from './entity-sources.ts'
import type { RepoCheckStep } from './isolated-runner-limit-message.ts'
import { omitKodyIgnoredFiles } from './kodyignore.ts'
import type { PublishPhaseTimings } from './publish-phase-timing.ts'
import {
	createInlinePublishHeavyWork,
	type PublishHeavyWork,
} from './publish-work.ts'
import { repoRelativeSourceFiles } from './published-source-files.ts'
import { assertPackageSourceOverwriteAllowed } from './source-safety-policy.ts'
import type { EntitySourceRow, RepoExternalPublishResult } from './types.ts'

export type RepoPublishWorkspace = {
	readFile(path: string): Promise<string | null>
	stat?(path: string): Promise<{ size: number } | null>
	glob(pattern: string): Promise<Array<{ path: string; type: string }>>
}

export type FinalizePublishedSourceInput = {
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
	allowLockedPublish?: boolean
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

export const finalizePublishedEntitySource = Effect.fn(
	'repo.finalizePublishedEntitySource',
)(function* (input: FinalizePublishedSourceInput) {
	const work = yield* resolveFinalizeWork(input)
	const resuming = input.resumeInterruptedFinalize === true
	if (
		input.source.entity_kind === 'package' &&
		input.allowLockedPublish !== true &&
		!resuming
	) {
		const lockedPackage = yield* legacy(
			'package-registry.loadLockedSavedPackage',
			() =>
				loadLockedSavedPackage({
					db: input.env.APP_DB,
					userId: input.source.user_id,
					packageId: input.source.entity_id,
				}),
		)
		if (lockedPackage) {
			return yield* Effect.fail(
				createPackagePublishLockedError({
					savedPackage: lockedPackage,
					pendingCommit: input.publishedCommit,
					currentPublishedCommit: input.source.published_commit,
				}),
			)
		}
	}
	const previousPublishedCommit = input.source.published_commit
	let wrotePublishedSnapshot = false
	// Persist the published source snapshot *before* flipping
	// `published_commit`. Advertising the new tip while KV still lacks the
	// matching snapshot leaves a window where imports and packageGet fail
	// with "Published snapshot … was not found" (platform feedback /
	// promote race). The snapshot key is keyed by commit, so it does not
	// require the D1 pointer to move first. Previous tip keeps serving until
	// this write succeeds and D1 advances.
	if (hasPublishedRuntimeArtifacts(input.env)) {
		const { written } = yield* legacy('repo.publishWork.writeSnapshot', () =>
			work.writeSnapshot({
				source: input.source,
				publishedCommit: input.publishedCommit,
			}),
		)
		wrotePublishedSnapshot = written
	}
	// Before the new code serves.
	// A resumed finalize keeps the publisher the interrupted attempt recorded
	// before its pointer moved.
	if (
		(!resuming || input.refreshAppProfile === true) &&
		input.source.entity_kind === 'package' &&
		input.actorUserId
	) {
		const actorUserId = input.actorUserId
		// A durable publish acts as the owning org: the profile is derived from
		// the person behind it, the same one recorded as publisher below.
		const publisherId = yield* legacy(
			'package-runtime.resolvePackageAppPublishingPerson',
			() =>
				resolvePackageAppPublishingPerson({
					db: input.env.APP_DB,
					scope: {
						orgId: input.source.user_id,
						packageId: input.source.entity_id,
					},
					personId: actorUserId,
					commit: input.publishedCommit,
				}),
		)
		const profile = publisherId
			? yield* legacy('repo.publishWork.reconcilePackageAppProfile', () =>
					work.reconcilePackageAppProfile({
						source: input.source,
						publishedCommit: input.publishedCommit,
						publisherId,
						baseUrl: input.baseUrl ?? input.source.source_root,
					}),
				)
			: null
		if (profile?.status === 'missing') {
			return yield* Effect.fail(
				new PackageAppProfileGrantsMissingError({
					missing: profile.missing,
				}),
			)
		}
		// Record the person the profile was built for, even if someone else
		// asked for this commit meanwhile.
		const scope = {
			orgId: input.source.user_id,
			packageId: input.source.entity_id,
		}
		if (publisherId) {
			yield* legacy('package-runtime.recordPackageAppPublisher', () =>
				recordPackageAppPublisher({
					db: input.env.APP_DB,
					scope,
					personId: publisherId,
				}),
			)
		} else {
			yield* legacy('package-runtime.recordPackageAppPublisherUnknown', () =>
				recordPackageAppPublisherUnknown({ db: input.env.APP_DB, scope }),
			)
		}
	} else if (
		!resuming &&
		input.source.entity_kind === 'package' &&
		input.publisherUnknown
	) {
		yield* legacy('package-runtime.recordPackageAppPublisherUnknown', () =>
			recordPackageAppPublisherUnknown({
				db: input.env.APP_DB,
				scope: {
					orgId: input.source.user_id,
					packageId: input.source.entity_id,
				},
			}),
		)
	}
	yield* updateEntitySource(input.env.APP_DB, {
		id: input.source.id,
		userId: input.source.user_id,
		publishedCommit: input.publishedCommit,
		manifestPath: input.source.manifest_path,
		sourceRoot: input.source.source_root,
		externalCheckUntil: null,
	}).pipe(
		Effect.catch((pointerError) =>
			Effect.gen(function* () {
				// Orphan KV for a never-advertised tip is harmless but cheap to
				// clean when the commit moved. Same-commit rewrites keep the live
				// key. Re-read D1 first: a concurrent finalize of the same tip may
				// have already advertised it, and deleting the shared commit-scoped
				// key would wipe that winner's snapshot.
				if (
					wrotePublishedSnapshot &&
					previousPublishedCommit !== input.publishedCommit
				) {
					yield* Effect.gen(function* () {
						const live = yield* getEntitySourceById(
							input.env.APP_DB,
							input.source.id,
						)
						if (live?.published_commit !== input.publishedCommit) {
							yield* legacy(
								'package-runtime.deletePublishedSourceSnapshot',
								() =>
									deletePublishedSourceSnapshot({
										env: input.env,
										sourceId: input.source.id,
										publishedCommit: input.publishedCommit,
									}),
							)
						}
					}).pipe(
						Effect.catch((cleanupError) => {
							Sentry.captureException(cleanupError, {
								tags: {
									scope:
										'repo.publishFromExternalRef.cleanup-after-pointer-failure',
								},
								extra: {
									sourceId: input.source.id,
									previousPublishedCommit,
									attemptedPublishedCommit: input.publishedCommit,
								},
							})
							return Effect.void
						}),
					)
				}
				return yield* Effect.fail(pointerError)
			}),
		),
	)
	yield* refreshIdentityIconForSource({
		env: input.env,
		source: {
			...input.source,
			published_commit: input.publishedCommit,
		},
		iconCommit: input.publishedCommit,
		indexLiveHead: input.source.entity_kind === 'repo',
	}).pipe(
		Effect.catch((error) => {
			console.error(
				'identity-icon-publish-refresh-failed',
				input.source.entity_id,
				error,
			)
			return Effect.void
		}),
	)
	if (input.source.entity_kind !== 'package') return
	// `published_commit` is already live here. Every later step (credential
	// stamp, projection + job attribution) must be redone by a same-commit
	// retry when this isolate dies mid-way (Durable Object reset or CPU limit),
	// so the checker version that marks the commit "done" is sealed last.
	let stamped = false
	if (wrotePublishedSnapshot) {
		yield* legacy('repo.publishWork.storeCredentialNeeds', () =>
			work.storeCredentialNeeds({
				source: input.source,
				publishedCommit: input.publishedCommit,
			}),
		)
		const stampResult = yield* legacy(
			'repo.publishWork.storeCredentialStamp',
			() =>
				work.storeCredentialStamp({
					source: input.source,
					publishedCommit: input.publishedCommit,
				}),
		)
		stamped = stampResult.stamped
	}
	yield* legacy('repo.publishWork.refreshProjection', () =>
		work.refreshProjection({
			source: input.source,
			baseUrl: input.baseUrl ?? input.source.source_root,
			rebuildArtifacts: input.rebuildPackageArtifacts ?? true,
			firstPublish: !previousPublishedCommit,
			creatorUserId: input.actorUserId ?? null,
			creatorProfileId: input.actorProfileId ?? null,
			// A same-commit finalize (a retry or a clean no-op sync) is not a
			// new publish, so it writes no audit row.
			writeAudit: previousPublishedCommit !== input.publishedCommit,
			auditUserId: input.actorUserId ?? null,
		}),
	).pipe(
		Effect.catch((projectionError) =>
			Effect.gen(function* () {
				yield* revertEntitySourcePublishedCommitTo(input.env.APP_DB, {
					id: input.source.id,
					userId: input.source.user_id,
					failedCommit: input.publishedCommit,
					previousCommit: previousPublishedCommit,
					manifestPath: input.source.manifest_path,
					sourceRoot: input.source.source_root,
					externalCheckUntil: input.source.external_check_until,
				}).pipe(
					// A commit-keyed orphan is harmless; another finalize may advertise it.
					Effect.catch((revertError) => {
						Sentry.captureException(revertError, {
							tags: {
								scope:
									'repo.publishFromExternalRef.revert-after-projection-failure',
							},
							extra: {
								sourceId: input.source.id,
								previousPublishedCommit,
								attemptedPublishedCommit: input.publishedCommit,
							},
						})
						return Effect.void
					}),
				)
				return yield* Effect.fail(projectionError)
			}),
		),
	)
	const listingBaseUrl = input.baseUrl ?? input.source.source_root
	// Best-effort: an active community listing must follow the runtime pin.
	// Failures must not unwind an otherwise successful publish — the scheduled
	// listing-behind backfill retries stuck rows.
	const listingSynced = yield* legacy(
		'community.syncActiveCommunityListingToPublishedCommit',
		() =>
			syncActiveCommunityListingToPublishedCommit({
				env: input.env,
				baseUrl: listingBaseUrl,
				ownerUserId: input.source.user_id,
				packageId: input.source.entity_id,
				publishedCommit: input.publishedCommit,
				actorUserId: input.actorUserId,
			}),
	).pipe(
		Effect.map((syncResult) => syncResult === 'synced'),
		Effect.catch((error) => {
			console.error(
				'community-listing-publish-sync-failed',
				input.source.entity_id,
				error,
			)
			return Effect.succeed(false)
		}),
	)
	// A synced listing republish already notified follows (and the fork
	// alias) from publishCommunityListing. Otherwise the published commit
	// itself is the version move.
	if (previousPublishedCommit !== input.publishedCommit && !listingSynced) {
		const publishedAt = DateTime.formatIso(yield* DateTime.now)
		yield* legacy('follow.notifyFollowsOfPublishedPackage', () =>
			notifyFollowsOfPublishedPackage({
				env: input.env,
				ownerId: input.source.user_id,
				packageId: input.source.entity_id,
				previousCommit: previousPublishedCommit,
				publishedCommit: input.publishedCommit,
				publishedAt,
			}),
		)
	}
	// Best-effort: an active community listing derives its public icon from
	// the package's published commit, so superseded cached icon revisions are
	// dropped and the public listing cache is invalidated. Failures must not
	// unwind an otherwise successful publish.
	yield* legacy('community.refreshCommunityIconForPackagePublish', () =>
		refreshCommunityIconForPackagePublish({
			env: input.env,
			userId: input.source.user_id,
			packageId: input.source.entity_id,
			publishedCommit: input.publishedCommit,
		}),
	).pipe(
		Effect.catch((error) => {
			console.error(
				'community-icon-publish-refresh-failed',
				input.source.entity_id,
				error,
			)
			return Effect.void
		}),
	)
	// Only a stamped commit is sealed, so a failed stamp store cannot leave a
	// "current" version over a missing stamp.
	if (stamped) {
		yield* legacy('package-runtime.writePublishedPublishChecksVersion', () =>
			writePublishedPublishChecksVersion({
				env: input.env,
				sourceId: input.source.id,
				publishedCommit: input.publishedCommit,
			}),
		)
	}
})

function resolveFinalizeWork(
	input: FinalizePublishedSourceInput,
): Effect.Effect<PublishHeavyWork, Error> {
	if (input.work) return Effect.succeed(input.work)
	if (!input.files) {
		return Effect.fail(
			new Error('finalizePublishedEntitySource needs files or work.'),
		)
	}
	return Effect.succeed(
		createInlinePublishHeavyWork({
			env: input.env,
			publishedFiles: input.files,
			publishedFilesSourceRoot: input.source.source_root,
		}),
	)
}

/** The publisher runs the app by default (ADR 0068 amendment 2026-10-24). */

export const publishFromExternalRef = Effect.fn('repo.publishFromExternalRef')(
	function* (input: {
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
		allowLockedPublish?: boolean
		/** The owner approved this commit's credential needs (or a platform rewrite). */
		credentialNeedsApproved?: boolean
		requestedByUserId?: string | null
		/** The publishing request; a profile-bound one must reach every import. */
		publisherRequest?: RequestContext | null
		phaseTimings?: PublishPhaseTimings
		/** Records each check step so a resource reset can name it. */
		onCheckStep?: (step: RepoCheckStep) => Effect.Effect<void, unknown>
		deferBundleCheckToRebuild?: boolean
		/** Verified build whose typecheck ran before the upload. */
		uploadedBuildId?: string
		/**
		 * Finish the live tip's finalize even when it is sealed (admin repair of a
		 * publish whose earlier attempt sealed without job attribution).
		 */
		resumeFinalize?: boolean
	}): Effect.fn.Return<RepoExternalPublishResult, unknown> {
		const releaseCloneGitObjects = () =>
			input.releaseCloneGitObjects
				? legacy('repo.externalPublish.releaseCloneGitObjects', () =>
						Promise.resolve(input.releaseCloneGitObjects?.()),
					)
				: Effect.void

		const source = yield* getEntitySourceById(input.env.APP_DB, input.sourceId)
		if (!source || source.user_id !== input.userId) {
			return yield* Effect.fail(
				new Error('Repo source was not found for this user.'),
			)
		}
		if (source.entity_kind === 'repo') {
			return yield* Effect.fail(
				new Error(
					'Plain repos are live-at-HEAD and do not use external publish reconciliation.',
				),
			)
		}
		const sameCommitRepublish = source.published_commit === input.newCommit
		// Publishing the live commit again is how an app gets a profile for its
		// publisher (one published before the flag, or a different publisher).
		const appProfileStale =
			sameCommitRepublish &&
			source.entity_kind === 'package' &&
			!(yield* legacy('package-runtime.packageAppProfileIsCurrent', () =>
				packageAppProfileIsCurrent({
					db: input.env.APP_DB,
					scope: { orgId: source.user_id, packageId: source.entity_id },
					personId: input.requestedByUserId ?? null,
					commit: input.newCommit,
				}),
			))
		if (sameCommitRepublish && input.resumeFinalize !== true) {
			const checksCurrent = yield* legacy(
				'package-runtime.publishedPublishChecksAreCurrent',
				() =>
					publishedPublishChecksAreCurrent({
						env: input.env,
						sourceId: source.id,
						publishedCommit: input.newCommit,
					}),
			)
			if (checksCurrent && !appProfileStale) {
				yield* releaseCloneGitObjects()
				return {
					status: 'already_published',
					published_commit: source.published_commit,
				}
			}
			// Tip matches HEAD but the commit was sealed under an older checker, or
			// never sealed because an earlier finalize died after moving the
			// pointer. Re-run checks and finish the finalize for the live tip.
		}
		if (source.published_commit && !sameCommitRepublish) {
			const previousCommit = source.published_commit
			const isFastForward = yield* legacy(
				'repo.externalPublish.isFastForward',
				() => input.isFastForward({ previousCommit }),
			)
			if (!isFastForward && !input.allowForce) {
				yield* releaseCloneGitObjects()
				return {
					status: 'not_fast_forward',
					previous_commit: source.published_commit,
					published_commit: input.newCommit,
					message:
						'The external Artifacts HEAD is not a descendant of the current published commit. Retry only after satisfying the package source safety gate and setting allow_force with explicit destructive overwrite confirmation.',
				}
			}
			if (!isFastForward) {
				yield* legacy('repo.assertPackageSourceOverwriteAllowed', () =>
					assertPackageSourceOverwriteAllowed({
						env: input.env,
						userId: input.userId,
						source,
						operation: 'packagePublishExternalPush force publish',
						confirmed: input.destructiveOverwriteConfirmed,
					}),
				)
			}
		}
		yield* releaseCloneGitObjects()
		const lockedPackage =
			source.entity_kind === 'package' && input.allowLockedPublish !== true
				? yield* legacy('package-registry.loadLockedSavedPackage', () =>
						loadLockedSavedPackage({
							db: input.env.APP_DB,
							userId: input.userId,
							packageId: source.entity_id,
						}),
					)
				: null
		// Locked publishes return after checks and never rebuild, so they must
		// still pay for full callable/importable esbuild. Defer only when rebuild
		// will run (unlocked, or allowLockedPublish).
		const deferBundleCheckToRebuild =
			input.deferBundleCheckToRebuild === true && lockedPackage == null
		// Checks run before the locked answer and before any approval request, so
		// no approval link is ever issued for a commit that cannot publish.
		const checks = input.work
			? yield* legacy('repo.publishWork.runChecks', () =>
					input.work!.runChecks({
						mode: 'authoring',
						manifestPath: source.manifest_path,
						sourceRoot: source.source_root || '/',
						baseUrl: input.baseUrl,
						sourceId: source.id,
						...(input.expectedPackageScope !== undefined
							? { expectedPackageScope: input.expectedPackageScope }
							: {}),
						...(deferBundleCheckToRebuild
							? { deferBundleCheckToRebuild: true }
							: {}),
						...(input.uploadedBuildId ? { typecheckRanOffWorker: true } : {}),
					}),
				)
			: yield* runAuthoringPublishChecks({
					workspace: yield* requireInlineWorkspace(input.workspace),
					manifestPath: input.manifestPath ?? source.manifest_path,
					sourceRoot: input.sourceRoot ?? source.source_root,
					env: input.env,
					baseUrl: input.baseUrl,
					userId: input.userId,
					sourceId: source.id,
					expectedPackageScope: input.expectedPackageScope,
					phaseTimings: input.phaseTimings,
					...(input.onCheckStep ? { onStep: input.onCheckStep } : {}),
					...(deferBundleCheckToRebuild
						? { deferBundleCheckToRebuild: true }
						: {}),
					...(input.uploadedBuildId ? { typecheckRanOffWorker: true } : {}),
				})
		if (input.work && input.phaseTimings && 'phaseTimings' in checks) {
			Object.assign(input.phaseTimings, checks.phaseTimings)
		}
		if (input.onCheckStep) {
			yield* input.onCheckStep('finalize')
		}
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
			return yield* Effect.fail(
				new Error('Publish checks passed without a parsed package.json.'),
			)
		}
		yield* legacy('profiles.assertProfileCanPublishImports', () =>
			assertProfileCanPublishImports({
				env: input.env,
				request: input.publisherRequest,
				ownerUserId: input.userId,
				packageName: checkedManifest.name,
				dependencies: checkedManifest.kody?.dependencies,
			}),
		)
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
		const { secretMountCompat, allowedPackagesPublishNotice } = yield* legacy(
			'repo.publishWork.loadNotices',
			() =>
				work.loadNotices({
					source,
					nextCommit: input.newCommit,
					baseUrl: input.baseUrl ?? getAppBaseUrl({ env: input.env }),
					...(checks.manifest?.kody?.credentials
						? { slots: checks.manifest.kody.credentials }
						: {}),
				}),
		)
		const publishNotices = {
			...(secretMountCompat ? { secret_mount_compat: secretMountCompat } : {}),
			...(allowedPackagesPublishNotice
				? { allowed_packages_publish_notice: allowedPackagesPublishNotice }
				: {}),
		}
		if (sameCommitRepublish) {
			// Same tip: the pointer already serves this commit, so skip lock and
			// approval, and finish whatever an interrupted finalize left undone
			// (credential stamp, projection + job attribution, then the seal).
			// Follower notify and the publish audit only fire when the tip moves.
			if (
				source.entity_kind === 'package' &&
				hasPublishedRuntimeArtifacts(input.env)
			) {
				yield* finalizePublishedEntitySource({
					env: input.env,
					source,
					publishedCommit: input.newCommit,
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
					message:
						'HEAD was already the published commit, but its publish never finished (an earlier attempt was interrupted, or it was checked by an older checker). Checks passed and the publish was finished for this commit: credential stamp, package projection, and jobs were refreshed.',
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
			const error = createPackagePublishLockedError({
				savedPackage: lockedPackage,
				pendingCommit: input.newCommit,
				currentPublishedCommit: source.published_commit,
			})
			return {
				status: 'locked',
				previous_commit: source.published_commit,
				pending_commit: input.newCommit,
				message: error.message,
				packageId: lockedPackage.id,
				packageName: lockedPackage.name,
				...publishNotices,
			}
		}
		const approval =
			input.credentialNeedsApproved === true
				? null
				: yield* legacy('repo.publishWork.requireApproval', () =>
						work.requireApproval({
							source,
							pendingCommit: input.newCommit,
							requestedByUserId: input.requestedByUserId,
							pausedExternalPublish: {
								allowForce: input.allowForce === true,
								destructiveOverwriteConfirmed:
									input.destructiveOverwriteConfirmed === true,
								...(input.uploadedBuildId
									? { uploadedBuildId: input.uploadedBuildId }
									: {}),
							},
						}),
					)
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
		yield* finalizePublishedEntitySource({
			env: input.env,
			source,
			publishedCommit: input.newCommit,
			work,
			baseUrl: input.baseUrl,
			rebuildPackageArtifacts: input.rebuildPackageArtifacts,
			allowLockedPublish: input.allowLockedPublish,
			actorUserId: input.requestedByUserId ?? undefined,
			actorProfileId: input.publisherRequest?.credential.profileId ?? null,
			publisherUnknown: !input.requestedByUserId,
		})
		return {
			status: 'published',
			previous_commit: source.published_commit,
			published_commit: input.newCommit,
			manifest: checkedManifest,
			checks: checks.results,
			...publishNotices,
		}
	},
)

function requireInlineWorkspace(
	workspace: RepoPublishWorkspace | undefined,
): Effect.Effect<RepoPublishWorkspace, Error> {
	if (!workspace) {
		return Effect.fail(
			new Error('publishFromExternalRef needs a workspace or work.'),
		)
	}
	return Effect.succeed(workspace)
}
