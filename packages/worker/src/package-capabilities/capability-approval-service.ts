import { invalidateApprovedCommit } from './approved-commit-cache.ts'
import { releaseHeldServingCommit } from './serving-commit-advance.ts'
import {
	heldForApprovalFromSource,
	type HeldForApproval,
} from './held-for-approval.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { deferWork } from '#worker/deferred-work.ts'
import { packageAppPrewarmFailureLabel } from '#worker/package-runtime/package-app-prewarm-protocol.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	computePackageCapabilitySet,
	type PackageCapabilityDeclarations,
} from './compute-package-capability-set.ts'
import {
	casBackfillEmptyApprovalSnapshot,
	casInsertRefreshedPackageCapabilityApproval,
	findPackageCapabilityApprovalByFingerprint,
	getLatestPackageCapabilityApproval,
	getServedPackageCapabilityApproval,
	insertPackageCapabilityApproval,
	isCapabilityApprovalPinStale,
	isEmptyDependencySnapshotJson,
	prepareMarkServedPackageCapabilityApprovals,
	updatePackageCapabilityApprovalSnapshot,
	type PackageCapabilityApprovalRecord,
} from './capability-approvals-repo.ts'
import {
	buildCapabilitySet,
	capabilitySetsEqual,
	extractAllowedProfileGrants,
	type CapabilitySet,
} from './capability-set.ts'
import {
	emptyDependencySnapshot,
	serializeDependencySnapshot,
	type PackageDependencySnapshot,
} from './dependency-snapshot.ts'
import {
	getSavedPackageById,
	nextSavedPackageUpdatedAt,
	updateSavedPackage,
} from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import { invalidateInvokeContractFreshness } from '#worker/package-invocations/invoke-contract-cache.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	getPendingPackageApprovalRequest,
	resolvePackageApprovalRequest,
	type PackageApprovalRequest,
} from './approval-requests-repo.ts'
import {
	enqueueWentPublicApproval,
	getUnconfirmedSelfPublish,
	recordSelfPublishCapabilityApproval,
} from './went-public-approval.ts'
import {
	loadPackageAppProfileReview,
	PackageAppProfileGrantsMissingError,
} from '#worker/package-runtime/package-app-profile.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	diffServingCredentialNeeds,
	reviewsCredentialNeedsAtServingHold,
	type CredentialNeedChange,
} from '#worker/credentials/credential-needs-approval.ts'

export type CapabilityApprovalSummary = {
	capabilitySet: CapabilitySet
	dependencySnapshot: PackageDependencySnapshot | null
	publishedCommit: string | null
	latestApproval: PackageCapabilityApprovalRecord | null
	/** Approval row for the current fingerprint, if any (not necessarily latest). */
	matchingApproval: PackageCapabilityApprovalRecord | null
	fingerprintMatchesApproval: boolean
	isInternetVisible: boolean
	/** Declared but unreachable needs and fields; display only. */
	declarations?: PackageCapabilityDeclarations
	heldForApproval?: HeldForApproval | null
	selfPublishedStaged?: boolean
	heldCredentialChanges?: Array<CredentialNeedChange> | null
	/** The published commit a private app's access review waits on (ADR 0104). */
	appAccessReviewCommit?: string | null
}

export const heldCredentialChangesUnavailableMessage =
	'Credential need changes could not be compared. Reload the review before approving.'

export function capabilityReviewFingerprint(
	summary: CapabilityApprovalSummary,
) {
	const fingerprint = summary.capabilitySet.fingerprint
	if (summary.selfPublishedStaged && summary.heldForApproval) {
		return `${summary.heldForApproval.heldCommit}:${fingerprint}`
	}
	// A decision covers the reviewed commit, not just its capability set.
	return summary.appAccessReviewCommit
		? `${summary.appAccessReviewCommit}:${fingerprint}`
		: fingerprint
}

export async function loadCapabilityApprovalSummary(input: {
	env: Env
	ownerUserId: OwnerId
	savedPackage: SavedPackageRecord
	requestUrl: string
}): Promise<CapabilityApprovalSummary> {
	const source = await getEntitySourceById(
		input.env.APP_DB,
		input.savedPackage.sourceId,
	)
	const publishedCommit =
		source?.user_id === input.ownerUserId
			? (source.published_commit ?? null)
			: null

	const latestApproval = await getLatestPackageCapabilityApproval(
		input.env.APP_DB,
		{
			packageId: input.savedPackage.id,
			ownerUserId: input.ownerUserId,
		},
	)

	// Unpublished packages cannot load a published manifest. Return an empty
	// placeholder so the approval page / toggle can show "publish first"
	// instead of throwing.
	if (!publishedCommit) {
		const capabilitySet = await buildCapabilitySet([])
		return {
			capabilitySet,
			dependencySnapshot: null,
			publishedCommit: null,
			latestApproval,
			matchingApproval: null,
			fingerprintMatchesApproval: false,
			isInternetVisible: input.savedPackage.isInternetVisible,
		}
	}

	const computed = await computePackageCapabilitySet({
		env: input.env,
		ownerUserId: input.ownerUserId,
		packageId: input.savedPackage.id,
		packageKodyId: input.savedPackage.kodyId,
		sourceId: input.savedPackage.sourceId,
		requestUrl: input.requestUrl,
		publishedCommit,
	})

	const matchingApproval = await findPackageCapabilityApprovalByFingerprint(
		input.env.APP_DB,
		{
			packageId: input.savedPackage.id,
			ownerUserId: input.ownerUserId,
			fingerprint: computed.capabilitySet.fingerprint,
		},
	)
	const heldForApproval = input.savedPackage.isInternetVisible
		? heldForApprovalFromSource(source)
		: null
	const selfPublishedStaged = Boolean(
		source &&
		source.serving_commit !== publishedCommit &&
		(await reviewsCredentialNeedsAtServingHold({ ...input, source })),
	)
	const appAccessReview = input.savedPackage.isInternetVisible
		? null
		: await loadPackageAppProfileReview({
				db: input.env.APP_DB,
				orgId: input.ownerUserId,
				packageId: input.savedPackage.id,
			})

	return {
		capabilitySet: computed.capabilitySet,
		dependencySnapshot: computed.dependencySnapshot,
		publishedCommit,
		latestApproval,
		matchingApproval,
		fingerprintMatchesApproval: matchingApproval != null,
		isInternetVisible: input.savedPackage.isInternetVisible,
		declarations: computed.declarations,
		heldForApproval,
		selfPublishedStaged,
		appAccessReviewCommit:
			appAccessReview?.commit === publishedCommit ? publishedCommit : null,
		heldCredentialChanges:
			source && selfPublishedStaged && heldForApproval
				? await diffServingCredentialNeeds({ env: input.env, source }).catch(
						(error: unknown) => {
							reportHandledError('compare-held-credential-needs', error)
							return null
						},
					)
				: undefined,
	}
}

export async function approvePackageCapabilitySet(input: {
	env: Env
	ownerUserId: OwnerId
	actorUserId: string
	savedPackage: SavedPackageRecord
	requestUrl: string
	/** Fingerprint the owner reviewed; must match the live set. */
	expectedFingerprint: string
	/**
	 * False when the caller approves an existing `went_public` request itself,
	 * so a request turned off meanwhile is not enqueued again.
	 */
	enqueueWentPublic?: boolean
	/**
	 * Owner Approve UI (package page and approval bundles). Always insert a new
	 * pin row for the live fingerprint + commit so a prior pin for the same
	 * fingerprint cannot no-op and leave a stale capability_set_json. Republish
	 * accept keeps the default false so identical pins stay quiet.
	 */
	recordPin?: boolean
}): Promise<{
	approval: PackageCapabilityApprovalRecord
	capabilitySet: CapabilitySet
	/** Pending `went_public` request when this approve is the path to going public. */
	wentPublicRequest: PackageApprovalRequest | null
}> {
	const summary = await loadCapabilityApprovalSummary({
		env: input.env,
		ownerUserId: input.ownerUserId,
		savedPackage: input.savedPackage,
		requestUrl: input.requestUrl,
	})
	if (!summary.publishedCommit) {
		throw new CapabilityApprovalError(
			'Publish the package before approving internet-visible capabilities.',
		)
	}
	const expected = input.expectedFingerprint.trim()
	if (!expected) {
		throw new CapabilityApprovalError(
			'Reload the approval page and approve the current capability summary.',
		)
	}
	if (summary.selfPublishedStaged && !summary.heldForApproval) {
		throw new CapabilityApprovalError(
			'The newer version is still being prepared. Reload the approval page once it is ready to review.',
		)
	}
	if (summary.heldCredentialChanges === null) {
		throw new CapabilityApprovalError(heldCredentialChangesUnavailableMessage)
	}
	if (expected !== capabilityReviewFingerprint(summary)) {
		throw new CapabilityApprovalError(
			'The capability set changed since you loaded this page. Reload, review the updated summary, and approve again.',
		)
	}
	const selfPublish = input.recordPin
		? await getUnconfirmedSelfPublish(input)
		: null

	// Keyed on recorded grant needs for the published commit, not on the
	// serving release, so a held release that adds an app is covered too.
	// Restrict recorded grants to the current app-entry import graph so
	// commits published before this fix cannot apply stale over-grants.
	const { applyApprovedPackageAppProfileGrants } =
		await import('#worker/package-runtime/package-app-profile-publish.ts')
	const allowedGrants = extractAllowedProfileGrants(summary.capabilitySet)
	const applied = await applyApprovedPackageAppProfileGrants({
		env: input.env,
		orgId: input.ownerUserId,
		packageId: input.savedPackage.id,
		commit: summary.publishedCommit,
		approvedByUserId: input.actorUserId,
		allowedGrants,
	})
	if (applied.status === 'missing') {
		throw new CapabilityApprovalError(
			new PackageAppProfileGrantsMissingError({ missing: applied.missing })
				.message,
		)
	}
	if (applied.status === 'unavailable') {
		throw new CapabilityApprovalError(
			"This app's publisher can no longer act for it, so its access cannot be approved. Publish it again as the person the app should act as, then approve.",
		)
	}

	const existing = await findPackageCapabilityApprovalByFingerprint(
		input.env.APP_DB,
		{
			packageId: input.savedPackage.id,
			ownerUserId: input.ownerUserId,
			fingerprint: summary.capabilitySet.fingerprint,
			publishedCommit: summary.publishedCommit,
		},
	)
	const now = new Date().toISOString()
	const dependencySnapshotJson = serializeDependencySnapshot({
		...(summary.dependencySnapshot ??
			emptyDependencySnapshot({
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				sourceId: input.savedPackage.sourceId,
				publishedCommit: summary.publishedCommit,
			})),
		reviewDeclarations: summary.declarations,
	})
	const capabilitySetJson = JSON.stringify(summary.capabilitySet.entries)
	let approval = existing
	const existingSnapshotEmpty =
		existing != null &&
		isEmptyDependencySnapshotJson(existing.dependencySnapshotJson)
	const existingSnapshotDrifted =
		existing != null &&
		!existingSnapshotEmpty &&
		existing.dependencySnapshotJson !== dependencySnapshotJson
	if (existing && existingSnapshotEmpty && !input.recordPin) {
		// PR1 rows stored "{}". Backfill the real pin on re-approve so
		// internet-visible serving can read a lockfile.
		approval =
			(await updatePackageCapabilityApprovalSnapshot(input.env.APP_DB, {
				id: existing.id,
				dependencySnapshotJson,
				capabilitySetJson,
				approvedByUserId: input.actorUserId,
				approvedAt: now,
			})) ?? existing
	} else if (
		!existing ||
		existingSnapshotDrifted ||
		input.recordPin === true ||
		(existing != null && existing.capabilitySetJson !== capabilitySetJson)
	) {
		// Same capability fingerprint can still pin a newer dependency tree
		// (decision 4: fingerprint drives re-prompt; the lockfile still moves).
		// Owner Approve always inserts so a matching fingerprint cannot no-op
		// past a stale capability_set_json (visitor-flag pin bug).
		approval = await insertPackageCapabilityApproval(input.env.APP_DB, {
			id: crypto.randomUUID(),
			package_id: input.savedPackage.id,
			owner_user_id: input.ownerUserId,
			published_commit: summary.publishedCommit,
			fingerprint: summary.capabilitySet.fingerprint,
			capability_set_json: capabilitySetJson,
			dependency_snapshot_json: dependencySnapshotJson,
			approved_by_user_id: input.actorUserId,
			approved_at: now,
		})
	}

	if (!approval) {
		throw new CapabilityApprovalError('Could not record capability approval.')
	}
	const selfPublishFingerprint = selfPublish?.details['fingerprint']
	const reviewedChange =
		summary.heldForApproval != null ||
		(typeof selfPublishFingerprint === 'string' &&
			selfPublishFingerprint !== approval.fingerprint)
	if (selfPublish && reviewedChange) {
		await recordSelfPublishCapabilityApproval(
			input.env,
			selfPublish,
			approval.id,
		)
	}
	invalidateApprovedCommit(input.savedPackage.id)
	// Approving a held republish moves everyone to it now.
	const released = await releaseHeldServingCommit({
		env: input.env,
		sourceId: input.savedPackage.sourceId,
		userId: input.ownerUserId,
		actorUserId: input.actorUserId,
		expectedCommit: summary.publishedCommit,
		reviewedFingerprint: summary.capabilitySet.fingerprint,
	})
	if (summary.heldForApproval && !released) {
		throw new CapabilityApprovalError(
			'The held version could not be released. Reload and review the current version before approving.',
		)
	}
	if (
		!released &&
		input.savedPackage.hasApp &&
		input.savedPackage.isInternetVisible
	) {
		void deferWork(packageAppPrewarmFailureLabel, async () => {
			const { prewarmPublishedPackageApp } =
				await import('#worker/package-runtime/package-app-prewarm.ts')
			await prewarmPublishedPackageApp({
				env: input.env,
				userId: input.ownerUserId,
				packageId: input.savedPackage.id,
				sourceId: input.savedPackage.sourceId,
				commit: approval.publishedCommit,
			})
		})
	}

	// Going public pauses on the shared approval queue (`went_public`). The
	// owner Approves that request to flip internet-visible. Re-approving an
	// already-public package does not enqueue a go-public request.
	let wentPublicRequest: PackageApprovalRequest | null = null
	if (
		!input.savedPackage.isInternetVisible &&
		input.enqueueWentPublic !== false
	) {
		wentPublicRequest = await enqueueWentPublicApproval({
			env: input.env,
			ownerUserId: input.ownerUserId,
			savedPackage: input.savedPackage,
			publishedCommit: summary.publishedCommit,
			fingerprint: summary.capabilitySet.fingerprint,
			requestedByUserId: input.actorUserId,
		})
	}

	return {
		approval,
		capabilitySet: summary.capabilitySet,
		wentPublicRequest,
	}
}

export async function clearInternetVisible(input: {
	env: Env
	ownerUserId: OwnerId | string
	packageId: string
	/** Who turned internet-visible off; supersedes a pending went_public. */
	actorUserId?: string | null
}): Promise<boolean> {
	// Supersede first so a concurrent Approve cannot claim the pending row
	// after we decide to turn public serving off.
	const pending = await getPendingPackageApprovalRequest(input.env.APP_DB, {
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
		reason: 'went_public',
	})
	if (pending) {
		await resolvePackageApprovalRequest(input.env.APP_DB, {
			id: pending.id,
			status: 'superseded',
			resolvedByUserId: input.actorUserId ?? null,
		})
	}
	const live = await getSavedPackageById(input.env.APP_DB, {
		userId: input.ownerUserId,
		packageId: input.packageId,
	})
	if (!live) {
		return pending != null
	}
	// Always advance updated_at past the live stamp so a concurrent approve
	// that claimed the row then CAS-enables on the old stamp fails closed.
	const changed = await updateSavedPackage(input.env.APP_DB, {
		userId: input.ownerUserId,
		packageId: input.packageId,
		isInternetVisible: false,
		updatedAt: nextSavedPackageUpdatedAt(live.updatedAt),
		audit: optionalOrgAuditWriter(input.env, {
			userId: input.actorUserId ?? null,
		}),
		onCommitted: () => {
			invalidateApprovedCommit(live.id)
			invalidateInvokeContractFreshness({
				userId: live.userId,
				packageIdOrKodyIds: [live.id],
				packageAppSlugs: [getPackageNameLeaf(live.name)],
				sourceId: live.sourceId,
			})
		},
	})
	// Only internet-visible apps hold a republish for approval.
	if (changed) {
		await releaseHeldServingCommit({
			env: input.env,
			sourceId: live.sourceId,
			userId: live.userId,
			actorUserId: input.actorUserId,
		})
	}
	// Package missing → false. Already-off with a superseded pending → true so
	// MCP/settings can cancel a went_public without requiring the flag on.
	return changed || pending != null
}

/**
 * Refresh a stale capability approval pin for a commit whose capability
 * fingerprint is already approved (empty snapshot, drifted lockfile or
 * serialized capability entries, or a missing commit-scoped pin when the
 * served approval already has the same fingerprint). Never widens capabilities
 * and never requires the owner to re-approve.
 * Permanent: dependency lockfiles and serialized capability metadata can drift
 * independently of the approved capability fingerprint.
 */
export async function refreshStaleCapabilityApprovalPin(input: {
	env: Env
	ownerUserId: OwnerId
	packageId: string
	sourceId: string
	publishedCommit: string
	requestUrl: string
}): Promise<{
	refreshed: boolean
	approval: PackageCapabilityApprovalRecord | null
}> {
	const db = input.env.APP_DB
	const savedPackage = await getSavedPackageById(db, {
		userId: input.ownerUserId,
		packageId: input.packageId,
	})
	if (!savedPackage?.hasApp || !savedPackage.isInternetVisible) {
		return { refreshed: false, approval: null }
	}
	const computed = await computePackageCapabilitySet({
		env: input.env,
		ownerUserId: input.ownerUserId,
		packageId: savedPackage.id,
		packageKodyId: savedPackage.kodyId,
		sourceId: input.sourceId,
		requestUrl: input.requestUrl,
		publishedCommit: input.publishedCommit,
	})
	const expectedCapabilitySetJson = JSON.stringify(
		computed.capabilitySet.entries,
	)
	const expectedDependencySnapshotJson = serializeDependencySnapshot({
		...computed.dependencySnapshot,
		reviewDeclarations: computed.declarations,
	})
	const latest = await getLatestPackageCapabilityApproval(db, {
		packageId: savedPackage.id,
		ownerUserId: input.ownerUserId,
		publishedCommit: input.publishedCommit,
	})
	const now = new Date().toISOString()

	if (latest && latest.fingerprint === computed.capabilitySet.fingerprint) {
		if (
			!isCapabilityApprovalPinStale(latest, {
				capabilitySetJson: expectedCapabilitySetJson,
				dependencySnapshotJson: expectedDependencySnapshotJson,
			})
		) {
			return { refreshed: false, approval: latest }
		}
		if (isEmptyDependencySnapshotJson(latest.dependencySnapshotJson)) {
			const updated = await casBackfillEmptyApprovalSnapshot(db, {
				id: latest.id,
				packageId: savedPackage.id,
				ownerUserId: input.ownerUserId,
				publishedCommit: input.publishedCommit,
				dependencySnapshotJson: expectedDependencySnapshotJson,
				capabilitySetJson: expectedCapabilitySetJson,
			})
			if (!updated) {
				return {
					refreshed: false,
					approval: await getLatestPackageCapabilityApproval(db, {
						packageId: savedPackage.id,
						ownerUserId: input.ownerUserId,
						publishedCommit: input.publishedCommit,
					}),
				}
			}
			await prepareMarkServedPackageCapabilityApprovals(db, {
				sourceId: input.sourceId,
				userId: input.ownerUserId,
				commit: input.publishedCommit,
			}).run()
			invalidateApprovedCommit(savedPackage.id)
			return {
				refreshed: true,
				approval: await getLatestPackageCapabilityApproval(db, {
					packageId: savedPackage.id,
					ownerUserId: input.ownerUserId,
					publishedCommit: input.publishedCommit,
				}),
			}
		}
		const inserted = await casInsertRefreshedPackageCapabilityApproval(
			db,
			{
				id: crypto.randomUUID(),
				package_id: savedPackage.id,
				owner_user_id: input.ownerUserId,
				source_id: input.sourceId,
				published_commit: input.publishedCommit,
				fingerprint: computed.capabilitySet.fingerprint,
				capability_set_json: expectedCapabilitySetJson,
				dependency_snapshot_json: expectedDependencySnapshotJson,
				approved_by_user_id: latest.approvedByUserId,
				approved_at: now,
			},
			latest.id,
		)
		if (!inserted) {
			return {
				refreshed: false,
				approval: await getLatestPackageCapabilityApproval(db, {
					packageId: savedPackage.id,
					ownerUserId: input.ownerUserId,
					publishedCommit: input.publishedCommit,
				}),
			}
		}
		invalidateApprovedCommit(savedPackage.id)
		return {
			refreshed: true,
			approval: await getLatestPackageCapabilityApproval(db, {
				packageId: savedPackage.id,
				ownerUserId: input.ownerUserId,
				publishedCommit: input.publishedCommit,
			}),
		}
	}

	if (!latest) {
		const source = await getEntitySourceById(db, input.sourceId)
		if (
			!source ||
			source.user_id !== input.ownerUserId ||
			source.serving_commit !== input.publishedCommit
		) {
			return { refreshed: false, approval: null }
		}
		const served = await getServedPackageCapabilityApproval(db, {
			packageId: savedPackage.id,
			ownerUserId: input.ownerUserId,
			sourceId: input.sourceId,
		})
		if (served && served.fingerprint === computed.capabilitySet.fingerprint) {
			try {
				const { applyApprovedPackageAppProfileGrants } =
					await import('#worker/package-runtime/package-app-profile-publish.ts')
				const grantResult = await applyApprovedPackageAppProfileGrants({
					env: input.env,
					orgId: input.ownerUserId,
					packageId: savedPackage.id,
					commit: input.publishedCommit,
					approvedByUserId: served.approvedByUserId,
					allowedGrants: extractAllowedProfileGrants(computed.capabilitySet),
				})
				if (grantResult.status === 'unavailable') {
					return { refreshed: false, approval: null }
				}
			} catch (error) {
				reportHandledError('stale-pin-refresh-profile-grants-failed', error)
				return { refreshed: false, approval: null }
			}
			const inserted = await casInsertRefreshedPackageCapabilityApproval(
				db,
				{
					id: crypto.randomUUID(),
					package_id: savedPackage.id,
					owner_user_id: input.ownerUserId,
					source_id: input.sourceId,
					published_commit: input.publishedCommit,
					fingerprint: computed.capabilitySet.fingerprint,
					capability_set_json: expectedCapabilitySetJson,
					dependency_snapshot_json: expectedDependencySnapshotJson,
					approved_by_user_id: served.approvedByUserId,
					approved_at: now,
				},
				null,
			)
			if (!inserted) {
				return {
					refreshed: false,
					approval: await getLatestPackageCapabilityApproval(db, {
						packageId: savedPackage.id,
						ownerUserId: input.ownerUserId,
						publishedCommit: input.publishedCommit,
					}),
				}
			}
			invalidateApprovedCommit(savedPackage.id)
			return {
				refreshed: true,
				approval: await getLatestPackageCapabilityApproval(db, {
					packageId: savedPackage.id,
					ownerUserId: input.ownerUserId,
					publishedCommit: input.publishedCommit,
				}),
			}
		}
	}

	return { refreshed: false, approval: latest }
}

export function approvalMatchesCurrentSet(input: {
	currentFingerprint: string
	approval: PackageCapabilityApprovalRecord | null
}) {
	if (!input.approval) return false
	return capabilitySetsEqual(
		input.currentFingerprint,
		input.approval.fingerprint,
	)
}

export class CapabilityApprovalError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'CapabilityApprovalError'
	}
}
