import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Exit from 'effect/Exit'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	describeCredentialNeedChange,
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
import { findPackageCapabilityApprovalByFingerprint } from '#worker/package-capabilities/capability-approvals-repo.ts'
import {
	approvePackageCapabilitySet,
	CapabilityApprovalError,
	loadCapabilityApprovalSummary,
} from '#worker/package-capabilities/capability-approval-service.ts'
import { serializeDependencySnapshot } from '#worker/package-capabilities/dependency-snapshot.ts'
import { readWentPublicSummary } from '#worker/package-capabilities/went-public-approval.ts'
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
import { isUserCodeError } from '#worker/user-code-error.ts'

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
export const loadPendingPackageApprovals = Effect.fn(
	'account-package-approval-requests.loadPendingPackageApprovals',
)(function* (input: {
	env: Env
	ownerUserId: string
	packageId: string
	publishedCommit: string | null
}): Effect.fn.Return<Array<AccountPackagePendingApproval>, unknown> {
	const pending = yield* legacy(
		'account-package-approval-requests.listPendingPackageApprovalRequests',
		() =>
			listPendingPackageApprovalRequests(input.env.APP_DB, {
				packageId: input.packageId,
				ownerUserId: input.ownerUserId,
			}),
	)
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
			approveAction: approveAction(request.reason),
		}))
})

export type ApproveCredentialNeedsResult =
	| { ok: true }
	| { ok: false; status: 400 | 404 | 409; error: string }

/**
 * After a needs-change publish lands on an internet-visible package, pin the
 * live capability set. Need reshapes still change the fingerprint; without
 * this pin the new commit stays refused for anonymous visitors until a
 * second Approve.
 */
const pinInternetVisibleCapabilitiesAfterNeedsPublish = Effect.fn(
	'account-package-approval-requests.pinInternetVisibleCapabilitiesAfterNeedsPublish',
)(function* (input: {
	env: Env
	request: Request
	savedPackage: SavedPackageRecord
	ownerUserId: string
	actorUserId: string
}): Effect.fn.Return<ApproveCredentialNeedsResult | null, unknown> {
	if (!input.savedPackage.isInternetVisible) return null
	const live =
		(yield* legacy(
			'account-package-approval-requests.getSavedPackageById',
			() =>
				getSavedPackageById(input.env.APP_DB, {
					userId: input.ownerUserId,
					packageId: input.savedPackage.id,
				}),
		)) ?? input.savedPackage
	if (!live.isInternetVisible) return null
	return yield* Effect.gen(function* () {
		const summary = yield* legacy(
			'account-package-approval-requests.loadCapabilityApprovalSummary',
			() =>
				loadCapabilityApprovalSummary({
					env: input.env,
					ownerUserId: input.ownerUserId as OwnerId,
					savedPackage: live,
					requestUrl: input.request.url,
				}),
		)
		if (!summary.publishedCommit) return null
		yield* legacy(
			'account-package-approval-requests.approvePackageCapabilitySet',
			() =>
				approvePackageCapabilitySet({
					env: input.env,
					ownerUserId: input.ownerUserId as OwnerId,
					actorUserId: input.actorUserId,
					savedPackage: live,
					requestUrl: input.request.url,
					expectedFingerprint: summary.capabilitySet.fingerprint,
					enqueueWentPublic: false,
					recordPin: true,
				}),
		)
		return null
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof CapabilityApprovalError) {
					return {
						ok: false as const,
						status: 409 as const,
						error: error.message,
					}
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

/**
 * Publishes a paused commit whose credential needs changed. The click
 * (`package:publish`) is the owner's approval of that exact commit, so it also
 * counts as the locked-publish approval (`package:write`); checks and the
 * fast-forward rules still apply. On an internet-visible package it also pins
 * the live capability set so anonymous serving is not left waiting on a second
 * Approve after a visitor-flag (or other fingerprint) change.
 */
export const approveCredentialNeedsRequest = Effect.fn(
	'account-package-approval-requests.approveCredentialNeedsRequest',
)(function* (input: {
	env: Env
	request: Request
	savedPackage: SavedPackageRecord
	ownerUserId: string
	actorUserId: string
	requestId: string
}): Effect.fn.Return<ApproveCredentialNeedsResult, unknown> {
	const approval = yield* legacy(
		'account-package-approval-requests.getPackageApprovalRequest',
		() =>
			getPackageApprovalRequest(input.env.APP_DB, {
				id: input.requestId,
				packageId: input.savedPackage.id,
				ownerUserId: input.ownerUserId,
			}),
	)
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
	const source = yield* legacy(
		'account-package-approval-requests.getEntitySourceById',
		() => getEntitySourceById(input.env.APP_DB, input.savedPackage.sourceId),
	)
	if (!source || source.user_id !== input.ownerUserId) {
		return { ok: false, status: 404, error: 'Package source not found.' }
	}
	const supersede = Effect.fn('account-package-approval-requests.supersede')(
		function* () {
			yield* legacy(
				'account-package-approval-requests.resolvePackageApprovalRequest',
				() =>
					resolvePackageApprovalRequest(input.env.APP_DB, {
						id: approval.id,
						status: 'superseded',
						resolvedByUserId: input.actorUserId,
					}),
			)
			return {
				ok: false as const,
				status: 409 as const,
				error:
					'The published version changed since this publish was paused. Publish again to request approval.',
			}
		},
	)
	const approved = Effect.fn('account-package-approval-requests.approved')(
		function* () {
			yield* legacy(
				'account-package-approval-requests.resolvePackageApprovalRequest',
				() =>
					resolvePackageApprovalRequest(input.env.APP_DB, {
						id: approval.id,
						status: 'approved',
						resolvedByUserId: input.actorUserId,
					}),
			)
			return { ok: true as const }
		},
	)
	const { uploadedBuildId, ...overwriteOptions } = readPausedExternalPublish(
		approval.details,
	)
	const commitRecorded = source.published_commit === approval.pendingCommit
	const artifactsReady =
		source.serving_commit === approval.pendingCommit ||
		source.held_commit === approval.pendingCommit
	// The source pointer can move before an uploaded build is finalized.
	if (commitRecorded && (!uploadedBuildId || artifactsReady)) {
		const pinFailed =
			yield* pinInternetVisibleCapabilitiesAfterNeedsPublish(input)
		if (pinFailed) return pinFailed
		return yield* approved()
	}
	if (!commitRecorded && source.published_commit !== approval.baseCommit) {
		return yield* supersede()
	}
	const sessionGone = Effect.fn(
		'account-package-approval-requests.sessionGone',
	)(function* () {
		yield* legacy(
			'account-package-approval-requests.resolvePackageApprovalRequest',
			() =>
				resolvePackageApprovalRequest(input.env.APP_DB, {
					id: approval.id,
					status: 'superseded',
					resolvedByUserId: input.actorUserId,
				}),
		)
		return {
			ok: false as const,
			status: 409 as const,
			error:
				'This paused publish is no longer available. Publish again to request approval.',
		}
	})
	const pausedSession = readPausedSessionPublish(approval.details)
	if (pausedSession) {
		const sessionRow = yield* legacy(
			'account-package-approval-requests.getRepoSessionById',
			() =>
				getRepoSessionById(input.env, {
					userId: ownerIdFromStored(input.ownerUserId),
					sessionId: pausedSession.sessionId,
				}),
		)
		if (!sessionRow) return yield* sessionGone()
		let sessionResult: RepoSessionPublishResult
		{
			const attempt2 = yield* Effect.exit(
				Effect.gen(function* () {
					return yield* legacy(
						'account-package-approval-requests.publishSession',
						() =>
							repoSessionRpc(input.env, pausedSession.sessionId).publishSession(
								{
									sessionId: pausedSession.sessionId,
									userId: input.ownerUserId,
									force: pausedSession.force,
									destructiveOverwriteConfirmed:
										pausedSession.destructiveOverwriteConfirmed,
									privateVisibilityChangeConfirmed:
										pausedSession.privateVisibilityChangeConfirmed,
									...(pausedSession.expectedPackageScope !== undefined
										? {
												expectedPackageScope:
													pausedSession.expectedPackageScope,
											}
										: {}),
									allowLockedPublish: true,
									credentialNeedsApproved: true,
									expectedHeadCommit: approval.pendingCommit,
									// The app runs as whoever pushed, not as the approver.
									requestedByUserId: approval.requestedByUserId ?? null,
									rebuildPackageArtifacts: true,
								},
							),
					)
				}),
			)
			if (Exit.isFailure(attempt2)) {
				const error = Cause.squash(attempt2.cause)

				// Other failures may be transient, so the request stays pending.
				if (isPausedSessionMovedError(error)) return yield* sessionGone()
				return yield* Effect.fail(error)
			} else {
				sessionResult = attempt2.value
			}
		}
		switch (sessionResult.status) {
			case 'ok': {
				const pinFailed =
					yield* pinInternetVisibleCapabilitiesAfterNeedsPublish(input)
				if (pinFailed) return pinFailed
				return yield* approved()
			}
			case 'base_moved':
			case 'checks_outdated':
				return yield* supersede()
			case 'locked':
			case 'approval_required':
				return { ok: false, status: 409, error: sessionResult.message }
			default: {
				const exhaustive: never = sessionResult
				return yield* Effect.fail(
					new Error(`Unknown publish status: ${String(exhaustive)}`),
				)
			}
		}
	}
	const sessionId = `approve-credential-needs-${input.savedPackage.id}`
	const baseUrl = getAppBaseUrl({
		env: input.env,
		requestUrl: input.request.url,
	})
	let result: RepoExternalPublishResult
	{
		const attempt3 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* legacy(
					'account-package-approval-requests.publishFromExternalRef',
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
							allowLockedPublish: true,
							credentialNeedsApproved: true,
							// The app runs as whoever pushed, not as the approver.
							requestedByUserId: approval.requestedByUserId,
							baseUrl,
							rebuildPackageArtifacts: !uploadedBuildId,
							...(uploadedBuildId ? { uploadedBuildId } : {}),
							deferBundleCheckToRebuild: true,
						}),
				)
			}),
		)
		if (Exit.isFailure(attempt3)) {
			const error = Cause.squash(attempt3.cause)

			if (isArtifactsHeadChangedBeforePublishMessage(getErrorMessage(error))) {
				return yield* supersede()
			}
			if (
				uploadedBuildId &&
				isPublishComputeLimitMessage(getErrorMessage(error))
			) {
				return { ok: false, status: 400, error: getErrorMessage(error) }
			}
			return yield* Effect.fail(error)
		} else {
			result = attempt3.value
		}
	}
	switch (result.status) {
		case 'published':
		case 'already_published': {
			if (uploadedBuildId) {
				const { rebuildPublishedPackageArtifactsViaRepoSession } =
					yield* legacy(
						'account-package-approval-requests.import',
						() => import('#mcp/capabilities/repo/package-artifact-rebuild.ts'),
					)
				const userId = ownerIdFromStored(input.ownerUserId)
				const attempt4 = yield* Effect.gen(function* () {
					yield* legacy(
						'account-package-approval-requests.rebuildPublishedPackageArtifactsViaRepoSession',
						() =>
							rebuildPublishedPackageArtifactsViaRepoSession({
								env: input.env,
								rpcSessionId: sessionId,
								sourceId: source.id,
								userId,
								publishedCommit: approval.pendingCommit,
								baseUrl,
								uploadedBuild: { buildId: uploadedBuildId },
							}),
					)

					return { kind: 'continue' } as const
				}).pipe(
					Effect.catchCause((caughtCause) =>
						Effect.gen(function* () {
							const error = Cause.squash(caughtCause)

							const message = getErrorMessage(error)
							if (
								!isPublishComputeLimitMessage(message) &&
								!isUserCodeError(error)
							)
								return yield* Effect.fail(error)
							const { settleFailedPublishRebuild } = yield* legacy(
								'account-package-approval-requests.import',
								() =>
									import('#mcp/capabilities/repo/settle-failed-publish-rebuild.ts'),
							)
							yield* legacy(
								'account-package-approval-requests.settleFailedPublishRebuild',
								() =>
									settleFailedPublishRebuild({
										env: input.env,
										baseUrl,
										ownerUserId: userId,
										packageId: input.savedPackage.id,
										sourceId: source.id,
										failedCommit: approval.pendingCommit,
										sentryScope:
											'package-approval.restore-after-upload-finalize-failure',
									}),
							)
							return {
								kind: 'return',
								value: { ok: false, status: 400, error: message },
							} as const
						}),
					),
				)
				if (attempt4.kind === 'return') return attempt4.value
			}
			const pinFailed =
				yield* pinInternetVisibleCapabilitiesAfterNeedsPublish(input)
			if (pinFailed) return pinFailed
			return yield* approved()
		}
		case 'not_fast_forward':
			return yield* supersede()
		case 'checks_failed':
			return {
				ok: false,
				status: 400,
				error:
					'Publish checks failed for this commit. Fix the package and publish again.',
			}
		case 'locked':
		case 'approval_required':
			return { ok: false, status: 409, error: result.message }
		default: {
			const exhaustive: never = result
			return yield* Effect.fail(
				new Error(`Unknown publish status: ${String(exhaustive)}`),
			)
		}
	}
})

export type ApproveWentPublicResult =
	| { ok: true }
	| { ok: false; status: 400 | 404 | 409; error: string }

/**
 * Flips internet-visible on for a pending `went_public` request. Capability
 * approval must still match the live set; the storage-change re-prompt stays
 * on the fingerprint path.
 */
export const approveWentPublicRequest = Effect.fn(
	'account-package-approval-requests.approveWentPublicRequest',
)(function* (input: {
	env: Env
	request: Request
	savedPackage: SavedPackageRecord
	ownerUserId: string
	actorUserId: string
	requestId: string
}): Effect.fn.Return<ApproveWentPublicResult, unknown> {
	const approval = yield* legacy(
		'account-package-approval-requests.getPackageApprovalRequest',
		() =>
			getPackageApprovalRequest(input.env.APP_DB, {
				id: input.requestId,
				packageId: input.savedPackage.id,
				ownerUserId: input.ownerUserId,
			}),
	)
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
	const source = yield* legacy(
		'account-package-approval-requests.getEntitySourceById',
		() => getEntitySourceById(input.env.APP_DB, input.savedPackage.sourceId),
	)
	if (!source || source.user_id !== input.ownerUserId) {
		return { ok: false, status: 404, error: 'Package source not found.' }
	}
	if (source.published_commit !== approval.baseCommit) {
		yield* legacy(
			'account-package-approval-requests.resolvePackageApprovalRequest',
			() =>
				resolvePackageApprovalRequest(input.env.APP_DB, {
					id: approval.id,
					status: 'superseded',
					resolvedByUserId: input.actorUserId,
				}),
		)
		return {
			ok: false,
			status: 409,
			error:
				'The published version changed since this request was created. Approve the capability set again.',
		}
	}
	if (input.savedPackage.isInternetVisible) {
		yield* legacy(
			'account-package-approval-requests.resolvePackageApprovalRequest',
			() =>
				resolvePackageApprovalRequest(input.env.APP_DB, {
					id: approval.id,
					status: 'approved',
					resolvedByUserId: input.actorUserId,
				}),
		)
		return { ok: true }
	}
	const summary = yield* legacy(
		'account-package-approval-requests.loadCapabilityApprovalSummary',
		() =>
			loadCapabilityApprovalSummary({
				env: input.env,
				ownerUserId: input.ownerUserId as OwnerId,
				savedPackage: input.savedPackage,
				requestUrl: input.request.url,
			}),
	)
	const { publishedCommit } = summary
	if (!publishedCommit || !summary.fingerprintMatchesApproval) {
		return {
			ok: false,
			status: 409,
			error:
				'Review and approve the credential and capability summary before making this package internet-visible.',
		}
	}
	// Fingerprint match can be from an older commit; internet-visible needs a
	// pin row for the current published commit (and its dependency snapshot).
	const currentPin = yield* legacy(
		'account-package-approval-requests.findPackageCapabilityApprovalByFingerprint',
		() =>
			findPackageCapabilityApprovalByFingerprint(input.env.APP_DB, {
				packageId: input.savedPackage.id,
				ownerUserId: input.ownerUserId,
				fingerprint: summary.capabilitySet.fingerprint,
				publishedCommit,
			}),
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
		const liveSnapshotJson = serializeDependencySnapshot(
			summary.dependencySnapshot,
		)
		if (currentPin.dependencySnapshotJson !== liveSnapshotJson) {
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
	const livePackage = yield* legacy(
		'account-package-approval-requests.getSavedPackageById',
		() =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.ownerUserId,
				packageId: input.savedPackage.id,
			}),
	)
	if (!livePackage) {
		return { ok: false, status: 404, error: 'Package not found.' }
	}
	if (livePackage.isInternetVisible) {
		yield* legacy(
			'account-package-approval-requests.resolvePackageApprovalRequest',
			() =>
				resolvePackageApprovalRequest(input.env.APP_DB, {
					id: approval.id,
					status: 'approved',
					resolvedByUserId: input.actorUserId,
				}),
		)
		return { ok: true }
	}
	// Claim the pending row before flipping the flag so a concurrent clear
	// that supersedes cannot leave internet-visible on with no approval.
	const resolved = yield* legacy(
		'account-package-approval-requests.resolvePackageApprovalRequest',
		() =>
			resolvePackageApprovalRequest(input.env.APP_DB, {
				id: approval.id,
				status: 'approved',
				resolvedByUserId: input.actorUserId,
			}),
	)
	if (!resolved) {
		const current = yield* legacy(
			'account-package-approval-requests.getPackageApprovalRequest',
			() =>
				getPackageApprovalRequest(input.env.APP_DB, {
					id: approval.id,
					packageId: input.savedPackage.id,
					ownerUserId: input.ownerUserId,
				}),
		)
		if (current?.status === 'approved') return { ok: true }
		return {
			ok: false,
			status: 409,
			error: 'This request was already resolved. Reload the page.',
		}
	}
	const changed = yield* legacy(
		'account-package-approval-requests.updateSavedPackage',
		() =>
			updateSavedPackage(input.env.APP_DB, {
				userId: input.ownerUserId,
				packageId: input.savedPackage.id,
				isInternetVisible: true,
				expectedUpdatedAt: livePackage.updatedAt,
				audit: optionalOrgAuditWriter(input.env, { userId: input.actorUserId }),
			}),
	)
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
})
