import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	describeCredentialNeedChange,
	describeCredentialNeedForReview,
	isPausedSessionMovedError,
	readCredentialNeedChanges,
	readPausedExternalPublish,
	readPausedSessionPublish,
} from '#worker/credentials/credential-needs-approval.ts'
import {
	getPackageApprovalRequest,
	listPendingPackageApprovalRequests,
	resolvePackageApprovalRequest,
	type PackageApprovalReason,
} from '#worker/package-capabilities/approval-requests-repo.ts'
import {
	findPackageCapabilityApprovalByFingerprint,
	getServedPackageCapabilityApproval,
} from '#worker/package-capabilities/capability-approvals-repo.ts'
import {
	approvePackageCapabilitySet,
	CapabilityApprovalError,
	capabilityReviewFingerprint,
	loadCapabilityApprovalSummary,
} from '#worker/package-capabilities/capability-approval-service.ts'
import { sameDependencySnapshotPin } from '#worker/package-capabilities/dependency-snapshot.ts'
import { capabilitySetWithinApproval } from '#worker/package-capabilities/serving-commit-advance.ts'
import {
	getPublicSelfPublish,
	readWentPublicSummary,
} from '#worker/package-capabilities/went-public-approval.ts'
import {
	getSavedPackageById,
	updateSavedPackage,
} from '#worker/package-registry/repo.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { isPublishComputeLimitMessage } from '#worker/repo/isolated-runner-limit-message.ts'
import { isArtifactsHeadChangedBeforePublishMessage } from '#worker/repo/publish-concurrency-caller-error.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import { getRepoSessionById } from '#worker/repo/repo-sessions.ts'
import type {
	RepoExternalPublishResult,
	RepoSessionPublishResult,
} from '#worker/repo/types.ts'
import type { AccountPackagePendingApproval } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import {
	loadOrgSlug,
	loadOrgUsernameFallback,
} from '#worker/orgs/owner-emails.ts'
import { isUserCodeError } from '#worker/user-code-error.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

function reasonLabel(reason: PackageApprovalReason) {
	switch (reason) {
		case 'credential_needs_changed':
			return 'Credential needs changed'
		case 'went_public':
			return 'Went public'
		default: {
			const exhaustive: never = reason
			throw new Error(`Unknown approval reason: ${String(exhaustive)}`)
		}
	}
}

function approveAction(reason: PackageApprovalReason) {
	switch (reason) {
		case 'credential_needs_changed':
			return 'approve-credential-needs' as const
		case 'went_public':
			return 'approve-went-public' as const
		default: {
			const exhaustive: never = reason
			throw new Error(`Unknown approval reason: ${String(exhaustive)}`)
		}
	}
}

function pendingChanges(
	reason: PackageApprovalReason,
	details: Record<string, unknown>,
): Array<string> {
	switch (reason) {
		case 'credential_needs_changed':
			return readCredentialNeedChanges(details).map(
				describeCredentialNeedChange,
			)
		case 'went_public':
			return [readWentPublicSummary(details)]
		default: {
			const exhaustive: never = reason
			throw new Error(`Unknown approval reason: ${String(exhaustive)}`)
		}
	}
}

/**
 * Pending requests the approval page shows.
 *
 * Keep a request when its base is still the published commit (normal pause),
 * or when its pending commit is already published (publish landed but the
 * post-publish capability pin still needs a retry). A later publish that
 * matches neither base nor pending replaces the pause, so those rows stay out.
 */
export async function loadPendingPackageApprovals(input: {
	env: Env
	ownerUserId: string
	packageId: string
	publishedCommit: string | null
}): Promise<Array<AccountPackagePendingApproval>> {
	const pending = await listPendingPackageApprovalRequests(input.env.APP_DB, {
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
	})
	return pending
		.filter(
			(request) =>
				request.baseCommit === input.publishedCommit ||
				request.pendingCommit === input.publishedCommit,
		)
		.map((request) => ({
			id: request.id,
			reason: request.reason,
			reasonLabel: reasonLabel(request.reason),
			pendingCommit: request.pendingCommit,
			createdAt: request.createdAt,
			changes: pendingChanges(request.reason, request.details),
			...(request.reason === 'credential_needs_changed'
				? {
						credentialChanges: readCredentialNeedChanges(request.details).map(
							(change) => ({
								key: change.key,
								change: change.change,
								from: change.from,
								afterProviderPackage: change.after.package,
								after: describeCredentialNeedForReview(
									change.after,
									change.key,
								),
								...(change.change === 'changed'
									? {
											beforeProviderPackage: change.before.package,
											before: describeCredentialNeedForReview(
												change.before,
												change.key,
											),
										}
									: {}),
							}),
						),
					}
				: {}),
			approveAction: approveAction(request.reason),
		}))
}

export type ApproveCredentialNeedsResult =
	| { ok: true }
	| { ok: false; status: 400 | 404 | 409; error: string }

/**
 * After a needs-change publish lands on an internet-visible package, pin the
 * live capability set. Need reshapes still change the fingerprint; without
 * this pin the new commit stays refused for anonymous visitors until a
 * second Approve.
 */
async function pinInternetVisibleCapabilitiesAfterNeedsPublish(input: {
	env: Env
	request: Request
	savedPackage: SavedPackageRecord
	ownerUserId: string
	actorUserId: string
	pendingCommit: string
}): Promise<ApproveCredentialNeedsResult | null> {
	if (!input.savedPackage.isInternetVisible) return null
	const live =
		(await getSavedPackageById(input.env.APP_DB, {
			userId: input.ownerUserId,
			packageId: input.savedPackage.id,
		})) ?? input.savedPackage
	if (!live.isInternetVisible) return null
	try {
		const summary = await loadCapabilityApprovalSummary({
			env: input.env,
			ownerUserId: input.ownerUserId as OwnerId,
			savedPackage: live,
			requestUrl: input.request.url,
		})
		if (!summary.publishedCommit) return null
		if (await getPublicSelfPublish({ env: input.env, savedPackage: live })) {
			if (summary.publishedCommit !== input.pendingCommit) {
				return {
					ok: false,
					status: 409,
					error:
						'The published version changed. Review the current version before approving.',
				}
			}
			const served = await getServedPackageCapabilityApproval(
				input.env.APP_DB,
				{
					packageId: live.id,
					ownerUserId: live.userId,
					sourceId: live.sourceId,
				},
			)
			if (
				!served ||
				!capabilitySetWithinApproval(summary.capabilitySet, served)
			) {
				if (summary.heldForApproval) return null
				return {
					ok: false,
					status: 409,
					error:
						'Review the current capability set before approving its access.',
				}
			}
		}
		await approvePackageCapabilitySet({
			env: input.env,
			ownerUserId: input.ownerUserId as OwnerId,
			actorUserId: input.actorUserId,
			savedPackage: live,
			requestUrl: input.request.url,
			expectedFingerprint: capabilityReviewFingerprint(summary),
			enqueueWentPublic: false,
			recordPin: true,
			reviewedCredentialNeedsCommit: input.pendingCommit,
		})
		return null
	} catch (error) {
		if (error instanceof CapabilityApprovalError) {
			return { ok: false, status: 409, error: error.message }
		}
		throw error
	}
}

/**
 * Publishes a paused commit whose credential needs changed. The click
 * (`package:publish`) is the owner's approval of that exact commit, so it also
 * counts as the locked-publish approval (`package:write`); checks and the
 * fast-forward rules still apply. On an internet-visible package it also pins
 * the live capability set so anonymous serving is not left waiting on a second
 * Approve after a visitor-flag (or other fingerprint) change.
 */
export async function approveCredentialNeedsRequest(input: {
	env: Env
	request: Request
	savedPackage: SavedPackageRecord
	ownerUserId: string
	actorUserId: string
	requestId: string
}): Promise<ApproveCredentialNeedsResult> {
	const approval = await getPackageApprovalRequest(input.env.APP_DB, {
		id: input.requestId,
		packageId: input.savedPackage.id,
		ownerUserId: input.ownerUserId,
	})
	if (!approval || approval.reason !== 'credential_needs_changed') {
		return { ok: false, status: 404, error: 'Approval request not found.' }
	}
	// A repeat click (often after the page timed out while this approval was
	// still finishing) must not report a failure for work that landed.
	if (approval.status === 'approved') return { ok: true }
	if (approval.status !== 'pending') {
		return {
			ok: false,
			status: 409,
			error: 'This request was already resolved. Reload the page.',
		}
	}
	const source = await getEntitySourceById(
		input.env.APP_DB,
		input.savedPackage.sourceId,
	)
	if (!source || source.user_id !== input.ownerUserId) {
		return { ok: false, status: 404, error: 'Package source not found.' }
	}
	const supersede = async () => {
		await resolvePackageApprovalRequest(input.env.APP_DB, {
			id: approval.id,
			status: 'superseded',
			resolvedByUserId: input.actorUserId,
		})
		return {
			ok: false as const,
			status: 409 as const,
			error:
				'The published version changed since this publish was paused. Publish again to request approval.',
		}
	}
	const approved = async () => {
		await resolvePackageApprovalRequest(input.env.APP_DB, {
			id: approval.id,
			status: 'approved',
			resolvedByUserId: input.actorUserId,
		})
		return { ok: true as const }
	}
	const pinApprovedCapabilities = () =>
		pinInternetVisibleCapabilitiesAfterNeedsPublish({
			...input,
			pendingCommit: approval.pendingCommit,
		})
	const { uploadedBuildId, ...overwriteOptions } = readPausedExternalPublish(
		approval.details,
	)
	const commitRecorded = source.published_commit === approval.pendingCommit
	const artifactsReady =
		source.serving_commit === approval.pendingCommit ||
		source.held_commit === approval.pendingCommit
	// The source pointer can move before an uploaded build is finalized.
	if (commitRecorded && (!uploadedBuildId || artifactsReady)) {
		const pinFailed = await pinApprovedCapabilities()
		if (pinFailed) return pinFailed
		return await approved()
	}
	if (!commitRecorded && source.published_commit !== approval.baseCommit) {
		return await supersede()
	}
	const sessionGone = async () => {
		await resolvePackageApprovalRequest(input.env.APP_DB, {
			id: approval.id,
			status: 'superseded',
			resolvedByUserId: input.actorUserId,
		})
		return {
			ok: false as const,
			status: 409 as const,
			error:
				'This paused publish is no longer available. Publish again to request approval.',
		}
	}
	const pausedSession = readPausedSessionPublish(approval.details)
	if (pausedSession) {
		const sessionRow = await getRepoSessionById(input.env, {
			userId: ownerIdFromStored(input.ownerUserId),
			sessionId: pausedSession.sessionId,
		})
		if (!sessionRow) return await sessionGone()
		let sessionResult: RepoSessionPublishResult
		try {
			sessionResult = await withDeadline(
				{
					label: 'repo_session.publish_session',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() =>
					repoSessionRpc(input.env, pausedSession.sessionId).publishSession({
						sessionId: pausedSession.sessionId,
						userId: input.ownerUserId,
						force: pausedSession.force,
						destructiveOverwriteConfirmed:
							pausedSession.destructiveOverwriteConfirmed,
						privateVisibilityChangeConfirmed:
							pausedSession.privateVisibilityChangeConfirmed,
						...(pausedSession.expectedPackageScope !== undefined
							? { expectedPackageScope: pausedSession.expectedPackageScope }
							: {}),
						credentialNeedsApproved: true,
						expectedHeadCommit: approval.pendingCommit,
						// The app runs as whoever pushed, not as the approver.
						requestedByUserId: approval.requestedByUserId ?? null,
						rebuildPackageArtifacts: true,
					}),
			)
		} catch (error) {
			// Other failures may be transient, so the request stays pending.
			if (isPausedSessionMovedError(error)) return await sessionGone()
			throw error
		}
		switch (sessionResult.status) {
			case 'ok': {
				const pinFailed = await pinApprovedCapabilities()
				if (pinFailed) return pinFailed
				return await approved()
			}
			case 'base_moved':
			case 'checks_outdated':
				return await supersede()
			case 'merge_request_ready':
				const mergeRequestsUsername =
					(await loadOrgSlug(input.env.APP_DB, input.ownerUserId)) ??
					(await loadOrgUsernameFallback(
						input.env.APP_DB,
						input.ownerUserId,
					)) ??
					'packages'
				const mergeRequestsUrl = new URL(
					routes.communityPackageMergeRequests.href({
						username: mergeRequestsUsername,
						kodyId: input.savedPackage.kodyId,
					}),
					getAppBaseUrl({
						env: input.env,
						requestUrl: input.request.url,
					}),
				).toString()
				return {
					ok: false as const,
					status: 409 as const,
					error: `This package is protected. Push changes to a branch and open a merge request: ${mergeRequestsUrl}`,
				}
			case 'approval_required':
				return { ok: false, status: 409, error: sessionResult.message }
			default: {
				const exhaustive: never = sessionResult
				throw new Error(`Unknown publish status: ${String(exhaustive)}`)
			}
		}
	}
	const sessionId = `approve-credential-needs-${input.savedPackage.id}`
	const baseUrl = getAppBaseUrl({
		env: input.env,
		requestUrl: input.request.url,
	})
	let result: RepoExternalPublishResult
	try {
		result = await withDeadline(
			{
				label: 'repo_session.publish_from_external_ref',
				timeoutMs: outboundTimeoutMs.durableObjectLongWork,
			},
			() =>
				repoSessionRpc(input.env, sessionId).publishFromExternalRef({
					sessionId,
					sourceId: source.id,
					userId: input.ownerUserId,
					newCommit: approval.pendingCommit,
					// A newer push replaces this request; never publish an older commit
					// over it.
					expectedHead: approval.pendingCommit,
					...overwriteOptions,
					credentialNeedsApproved: true,
					// The app runs as whoever pushed, not as the approver.
					requestedByUserId: approval.requestedByUserId,
					baseUrl,
					rebuildPackageArtifacts: !uploadedBuildId,
					...(uploadedBuildId ? { uploadedBuildId } : {}),
					deferBundleCheckToRebuild: true,
				}),
		)
	} catch (error) {
		if (isArtifactsHeadChangedBeforePublishMessage(getErrorMessage(error))) {
			return await supersede()
		}
		if (
			uploadedBuildId &&
			isPublishComputeLimitMessage(getErrorMessage(error))
		) {
			return { ok: false, status: 400, error: getErrorMessage(error) }
		}
		throw error
	}
	switch (result.status) {
		case 'published':
		case 'already_published': {
			if (uploadedBuildId) {
				const { rebuildPublishedPackageArtifactsViaRepoSession } =
					await import('#mcp/capabilities/repo/package-artifact-rebuild.ts')
				const userId = ownerIdFromStored(input.ownerUserId)
				try {
					await rebuildPublishedPackageArtifactsViaRepoSession({
						env: input.env,
						rpcSessionId: sessionId,
						sourceId: source.id,
						userId,
						publishedCommit: approval.pendingCommit,
						baseUrl,
						uploadedBuild: { buildId: uploadedBuildId },
					})
				} catch (error) {
					const message = getErrorMessage(error)
					if (!isPublishComputeLimitMessage(message) && !isUserCodeError(error))
						throw error
					const { settleFailedPublishRebuild } =
						await import('#mcp/capabilities/repo/settle-failed-publish-rebuild.ts')
					await settleFailedPublishRebuild({
						env: input.env,
						baseUrl,
						ownerUserId: userId,
						packageId: input.savedPackage.id,
						sourceId: source.id,
						failedCommit: approval.pendingCommit,
						sentryScope:
							'package-approval.restore-after-upload-finalize-failure',
					})
					return { ok: false, status: 400, error: message }
				}
			}
			const pinFailed = await pinApprovedCapabilities()
			if (pinFailed) return pinFailed
			return await approved()
		}
		case 'not_fast_forward':
			return await supersede()
		case 'checks_failed':
			return {
				ok: false,
				status: 400,
				error:
					'Publish checks failed for this commit. Fix the package and publish again.',
			}
		case 'protected':
		case 'approval_required':
			return { ok: false, status: 409, error: result.message }
		default: {
			const exhaustive: never = result
			throw new Error(`Unknown publish status: ${String(exhaustive)}`)
		}
	}
}

export type ApproveWentPublicResult =
	| { ok: true }
	| { ok: false; status: 400 | 404 | 409; error: string }

/**
 * Flips internet-visible on for a pending `went_public` request. Capability
 * approval must still match the live set; the storage-change re-prompt stays
 * on the fingerprint path.
 */
export async function approveWentPublicRequest(input: {
	env: Env
	request: Request
	savedPackage: SavedPackageRecord
	ownerUserId: string
	actorUserId: string
	requestId: string
}): Promise<ApproveWentPublicResult> {
	const approval = await getPackageApprovalRequest(input.env.APP_DB, {
		id: input.requestId,
		packageId: input.savedPackage.id,
		ownerUserId: input.ownerUserId,
	})
	if (!approval || approval.reason !== 'went_public') {
		return { ok: false, status: 404, error: 'Approval request not found.' }
	}
	if (approval.status === 'approved') return { ok: true }
	if (approval.status !== 'pending') {
		return {
			ok: false,
			status: 409,
			error: 'This request was already resolved. Reload the page.',
		}
	}
	const source = await getEntitySourceById(
		input.env.APP_DB,
		input.savedPackage.sourceId,
	)
	if (!source || source.user_id !== input.ownerUserId) {
		return { ok: false, status: 404, error: 'Package source not found.' }
	}
	if (source.published_commit !== approval.baseCommit) {
		await resolvePackageApprovalRequest(input.env.APP_DB, {
			id: approval.id,
			status: 'superseded',
			resolvedByUserId: input.actorUserId,
		})
		return {
			ok: false,
			status: 409,
			error:
				'The published version changed since this request was created. Approve the capability set again.',
		}
	}
	if (input.savedPackage.isInternetVisible) {
		await resolvePackageApprovalRequest(input.env.APP_DB, {
			id: approval.id,
			status: 'approved',
			resolvedByUserId: input.actorUserId,
		})
		return { ok: true }
	}
	const summary = await loadCapabilityApprovalSummary({
		env: input.env,
		ownerUserId: input.ownerUserId as OwnerId,
		savedPackage: input.savedPackage,
		requestUrl: input.request.url,
	})
	if (!summary.publishedCommit || !summary.fingerprintMatchesApproval) {
		return {
			ok: false,
			status: 409,
			error:
				'Review and approve the credential and capability summary before making this package internet-visible.',
		}
	}
	// Fingerprint match can be from an older commit; internet-visible needs a
	// pin row for the current published commit (and its dependency snapshot).
	const currentPin = await findPackageCapabilityApprovalByFingerprint(
		input.env.APP_DB,
		{
			packageId: input.savedPackage.id,
			ownerUserId: input.ownerUserId,
			fingerprint: summary.capabilitySet.fingerprint,
			publishedCommit: summary.publishedCommit,
		},
	)
	if (!currentPin) {
		return {
			ok: false,
			status: 409,
			error:
				'Approve the capability set for the current published commit before making this package internet-visible.',
		}
	}
	if (summary.dependencySnapshot) {
		if (
			!sameDependencySnapshotPin(
				currentPin.dependencySnapshotJson,
				summary.dependencySnapshot,
			)
		) {
			return {
				ok: false,
				status: 409,
				error:
					'The dependency snapshot changed since the capability pin. Approve the capability set again.',
			}
		}
	}
	// Re-read just before claim so the visibility write can CAS on updated_at.
	// clearInternetVisible always bumps updated_at when it clears, so a stale
	// approve cannot re-set isInternetVisible:true after clear completes.
	const livePackage = await getSavedPackageById(input.env.APP_DB, {
		userId: input.ownerUserId,
		packageId: input.savedPackage.id,
	})
	if (!livePackage) {
		return { ok: false, status: 404, error: 'Package not found.' }
	}
	if (livePackage.isInternetVisible) {
		await resolvePackageApprovalRequest(input.env.APP_DB, {
			id: approval.id,
			status: 'approved',
			resolvedByUserId: input.actorUserId,
		})
		return { ok: true }
	}
	// Claim the pending row before flipping the flag so a concurrent clear
	// that supersedes cannot leave internet-visible on with no approval.
	const resolved = await resolvePackageApprovalRequest(input.env.APP_DB, {
		id: approval.id,
		status: 'approved',
		resolvedByUserId: input.actorUserId,
	})
	if (!resolved) {
		const current = await getPackageApprovalRequest(input.env.APP_DB, {
			id: approval.id,
			packageId: input.savedPackage.id,
			ownerUserId: input.ownerUserId,
		})
		if (current?.status === 'approved') return { ok: true }
		return {
			ok: false,
			status: 409,
			error: 'This request was already resolved. Reload the page.',
		}
	}
	const changed = await updateSavedPackage(input.env.APP_DB, {
		userId: input.ownerUserId,
		packageId: input.savedPackage.id,
		isInternetVisible: true,
		expectedUpdatedAt: livePackage.updatedAt,
		audit: optionalOrgAuditWriter(input.env, { userId: input.actorUserId }),
	})
	if (!changed) {
		// Clear (or another writer) won the race after we claimed the request.
		// Do not re-enqueue: a concurrent clear deliberately withdrew the ask;
		// recreating a pending row would undo that cancellation. Callers that
		// still want internet-visible call packageUpdate / the toggle again.
		return {
			ok: false,
			status: 409,
			error:
				'Public serving was turned off while approving. Reload and request internet visibility again if you still want it on.',
		}
	}
	return { ok: true }
}
