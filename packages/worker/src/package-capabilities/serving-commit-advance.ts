import * as Sentry from '@sentry/cloudflare'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	personIdFromStored,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { EnablerCredential } from '#worker/enablements/owner-cron-enablement.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import {
	advanceEntitySourceServingCommit,
	getEntitySourceById,
	holdEntitySourceCommit,
	readEntitySourceById,
} from '#worker/repo/entity-sources.ts'
import { updatePackageServing } from '#worker/repo/package-serving-update.ts'
import { pruneCredentialMappingsAfterPublish } from '#worker/repo/prune-published-credential-mappings.ts'
import {
	diffServingCredentialNeeds,
	reviewsCredentialNeedsAtServingHold,
} from '#worker/credentials/credential-needs-approval.ts'
import { planServingLegacyMigrationApprovals } from '#worker/credentials/legacy-migration-approvals.ts'
import { noteCredentialMappingWritesCommitted } from '#worker/credentials/credential-mappings.ts'
import { invalidateApprovedCommit } from './approved-commit-cache.ts'
import {
	getLatestPackageCapabilityApproval,
	getServedPackageCapabilityApproval,
	isCapabilityApprovalPinStale,
	prepareCarriedForwardPackageCapabilityApproval,
	prepareMarkServedPackageCapabilityApprovals,
	type PackageCapabilityApprovalRecord,
} from './capability-approvals-repo.ts'
import {
	capabilityEntriesWithin,
	extractAllowedProfileGrants,
	type CapabilitySet,
	type CapabilitySetEntry,
} from './capability-set.ts'
import { computePackageCapabilitySet } from './compute-package-capability-set.ts'
import { serializeDependencySnapshot } from './dependency-snapshot.ts'

/**
 * Start serving `commit` once its build is complete. Every runtime reader
 * (members, the owner, jobs and anonymous visitors) follows the serving
 * commit, so this is when everyone switches versions.
 *
 * An internet-visible app can advance with a matching approval. Otherwise,
 * when a served approval covers the candidate, that approval is carried
 * forward in the same D1 batch as the pointer move. A wider or unchecked set
 * is held for review. A self-published public app also holds a candidate if
 * its credential needs differ from the serving commit.
 *
 * See ADR 0069 and `releaseHeldServingCommit`.
 */
/** Who made the commit serve; jobs it adds are enabled as them. */
export type ServingAdvanceActor = {
	userId?: PersonId
	credential?: EnablerCredential | null
}

type ServingAdvanceInput = {
	env: Env
	sourceId: string
	userId: OwnerId
	commit: string
	actor?: ServingAdvanceActor
	reviewedFingerprint?: string
}

export async function advanceServingCommit(
	input: ServingAdvanceInput,
): Promise<boolean> {
	const { env, ...update } = input
	const result = await updatePackageServing(env, { kind: 'advance', ...update })
	if (result.advanced && result.packageId) {
		invalidateApprovedCommit(result.packageId)
	}
	if (result.heldPackageId) {
		await settleProjection(input, result.heldPackageId)
	}
	return result.advanced
}

/**
 * Runs on the source's serving update queue, which is the only writer of the
 * source's job rows. The rows are written for a commit only once it serves,
 * so they never describe a build that was superseded or held before serving.
 */
/** Raised when job rebinding fails after the serving pointer has already moved. */
export class ServingJobSyncFailedError extends Error {
	override readonly name = 'ServingJobSyncFailedError'
	readonly servingCommit: string

	constructor(message: string, servingCommit: string, options?: ErrorOptions) {
		super(message, options)
		this.servingCommit = servingCommit
	}
}

export async function advancePackageServingCommit(
	input: ServingAdvanceInput,
): Promise<{ advanced: boolean; packageId?: string; heldPackageId?: string }> {
	const result = await decideAndAdvance(input)
	// An earlier commit can serve and fail its job sync just before the commit
	// that supersedes it is published. The rows still owe that sync.
	if (!result.advanced) await syncJobsToServingCommit(input)
	if (!result.heldPackageId && (!result.advanced || !result.packageId)) {
		await refreshServingApprovalPinIfStale(input)
	}
	return result
}

export async function recoverServingCommitJobSync(
	input: ServingAdvanceInput,
): Promise<{
	sourceId: string
	userId: OwnerId
	packageId: string
	servingCommit: string
} | null> {
	const source = await readEntitySourceById(input.env.APP_DB, input.sourceId)
	if (
		!source ||
		source.user_id !== input.userId ||
		source.entity_kind !== 'package' ||
		!source.serving_commit ||
		source.serving_commit !== input.commit
	) {
		return null
	}
	await syncJobsToServingCommit(input)
	return {
		sourceId: source.id,
		userId: input.userId,
		packageId: source.entity_id,
		servingCommit: source.serving_commit,
	}
}

export async function settleServingCommitProjection(
	input: {
		env: Env
		sourceId: string
		userId: OwnerId
		actor?: ServingAdvanceActor
		expectedServingCommit?: string
	},
	packageId: string,
) {
	const { PackageProjectionSupersededError, refreshSavedPackageProjection } =
		await import('#worker/package-registry/service.ts')
	try {
		await refreshSavedPackageProjection({
			env: input.env,
			baseUrl: getAppBaseUrl({ env: input.env }),
			userId: input.userId,
			actorUserId: input.actor?.userId,
			actorCredential: input.actor?.credential ?? null,
			packageId,
			sourceId: input.sourceId,
			expectedServingCommit: input.expectedServingCommit,
			rebuildArtifacts: false,
			audit: null,
		})
	} catch (error) {
		if (error instanceof PackageProjectionSupersededError) {
			// A newer publish already took ownership of serving and projection.
			return
		}
		throw error
	}
}

async function refreshServingApprovalPinIfStale(input: ServingAdvanceInput) {
	try {
		const source = await readEntitySourceById(input.env.APP_DB, input.sourceId)
		if (
			!source ||
			source.user_id !== input.userId ||
			source.entity_kind !== 'package' ||
			!source.serving_commit ||
			source.serving_commit !== input.commit
		) {
			return
		}
		const { refreshStaleCapabilityApprovalPin } =
			await import('./capability-approval-service.ts')
		await refreshStaleCapabilityApprovalPin({
			env: input.env,
			ownerUserId: input.userId,
			packageId: source.entity_id,
			sourceId: source.id,
			publishedCommit: source.serving_commit,
			requestUrl: getAppBaseUrl({ env: input.env }),
		})
	} catch (error) {
		console.warn('stale-approval-pin-refresh-failed', {
			sourceId: input.sourceId,
			commit: input.commit,
			error: error instanceof Error ? error.message : String(error),
		})
	}
}

async function decideAndAdvance(
	input: ServingAdvanceInput,
): Promise<{ advanced: boolean; packageId?: string; heldPackageId?: string }> {
	let decision = await decideServingAdvance(input)
	while (decision?.hold) {
		const held = await holdEntitySourceCommit(input.env.APP_DB, {
			id: input.sourceId,
			userId: input.userId,
			commit: input.commit,
			fingerprint: decision.fingerprint,
		})
		if (held) {
			// One notice per held commit: a republish of the same commit holds
			// it again without telling the owners twice.
			if (!decision.alreadyHeld) {
				const { notifyOwnersOfHeldPublish } =
					await import('./held-for-approval-notice.ts')
				await notifyOwnersOfHeldPublish({
					env: input.env,
					ownerUserId: input.userId,
					packageId: decision.packageId,
				})
			}
			return { advanced: false, heldPackageId: decision.packageId }
		}
		// An approval or visibility change landed while deciding: decide again.
		decision = await decideServingAdvance(input)
	}
	return {
		advanced: await advanceToServing(input, decision),
		packageId: decision?.packageId,
	}
}

/**
 * A carried-forward approval covers the new commit's profile grants too, so
 * apply them to its profile, which is new when the publisher changed. Both
 * people must still hold the access live; otherwise calls stay denied and the
 * owner gets a waiting item when one is (ADR 0104).
 */
async function applyCarriedForwardProfileGrants(
	input: ServingAdvanceInput,
	carried: {
		packageId: string
		carriedApprovalId: string
		approvedByUserId: string
		allowedGrants?: ReturnType<typeof extractAllowedProfileGrants>
	},
) {
	try {
		const latest = await getLatestPackageCapabilityApproval(input.env.APP_DB, {
			packageId: carried.packageId,
			ownerUserId: input.userId,
			publishedCommit: input.commit,
		})
		if (latest?.id !== carried.carriedApprovalId) return
		const { applyApprovedPackageAppProfileGrants } =
			await import('#worker/package-runtime/package-app-profile-publish.ts')
		const applied = await applyApprovedPackageAppProfileGrants({
			env: input.env,
			orgId: input.userId,
			packageId: carried.packageId,
			commit: input.commit,
			approvedByUserId: carried.approvedByUserId,
			allowedGrants: carried.allowedGrants,
		})
		if (
			applied.status === 'missing' ||
			applied.status === 'unavailable' ||
			applied.status === 'superseded'
		) {
			console.warn('carried-forward-profile-grants-not-applied', {
				packageId: carried.packageId,
				status: applied.status,
			})
		}
	} catch (error) {
		console.warn('carried-forward-profile-grants-failed', {
			packageId: carried.packageId,
			error: error instanceof Error ? error.message : String(error),
		})
	}
}

async function advanceToServing(
	input: ServingAdvanceInput,
	decision: Exclude<ServingAdvanceDecision, { hold: true }> | null,
): Promise<boolean> {
	// A commit whose jobs the plan refuses is not served: the check throws
	// before the pointer moves. It writes nothing, so a commit that loses the
	// pointer write to a newer publish leaves the job rows on the commit that
	// is serving, with each job's enabled state as it was.
	const source = await checkJobsOfCommit(input)
	if (!source) return false
	const migrationApprovals = await planServingLegacyMigrationApprovals({
		env: input.env,
		source,
		commit: input.commit,
	})
	const advanced = await advanceEntitySourceServingCommit(
		input.env.APP_DB,
		{
			id: input.sourceId,
			userId: input.userId,
			commit: input.commit,
			expectedServingCommit: source.serving_commit,
		},
		decision?.carryForward ? [decision.carryForward] : [],
		[
			...migrationApprovals,
			...(decision
				? [
						prepareMarkServedPackageCapabilityApprovals(input.env.APP_DB, {
							sourceId: input.sourceId,
							userId: input.userId,
							commit: input.commit,
						}),
					]
				: []),
		],
	)
	if (advanced && decision) {
		invalidateApprovedCommit(decision.packageId)
	}
	if (advanced && migrationApprovals.length > 1)
		noteCredentialMappingWritesCommitted(input.env.APP_DB)
	if (advanced && decision?.carriedApprovedBy && decision.carriedApprovalId) {
		await applyCarriedForwardProfileGrants(input, {
			packageId: decision.packageId,
			carriedApprovalId: decision.carriedApprovalId,
			approvedByUserId: decision.carriedApprovedBy,
			allowedGrants: decision.carriedAllowedGrants,
		})
	}
	// Jobs switch with the code. A sync that fails here throws with the commit
	// already serving; a retry of this advance runs the sync again.
	if (advanced) await syncJobsToServingCommit(input)
	return advanced
}

/**
 * Serve the source's held commit when it no longer needs to wait: its
 * capabilities were approved, or its app is no longer internet-visible.
 * When nothing is held it settles the serving commit's definitions. No-op
 * when a newer publish superseded the held commit.
 */
export async function releaseHeldServingCommit(input: {
	env: Env
	sourceId: string
	userId: OwnerId
	/** Who approved or turned internet-visible off. */
	actorUserId?: string | null
	expectedCommit?: string
	reviewedFingerprint?: string
}): Promise<boolean> {
	const source = await readEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.user_id !== input.userId) return false
	if (input.expectedCommit && source.published_commit !== input.expectedCommit)
		return false
	if (!source.held_commit) {
		// An earlier release can move the pointer and then fail its job sync.
		// Nothing is held any more, so releasing again finishes the definitions
		// of the commit that serves.
		if (
			source.entity_kind === 'package' &&
			source.serving_commit &&
			source.serving_commit === source.published_commit
		) {
			await settleProjection(
				{ env: input.env, sourceId: source.id, userId: input.userId },
				source.entity_id,
			)
		}
		return false
	}
	if (source.held_commit !== source.published_commit) return false
	const advanced = await advanceServingCommit({
		env: input.env,
		sourceId: source.id,
		userId: input.userId,
		commit: source.held_commit,
		reviewedFingerprint: input.reviewedFingerprint,
		...(input.actorUserId
			? { actor: { userId: personIdFromStored(input.actorUserId) } }
			: {}),
	})
	if (advanced) {
		await settleProjection(
			{ env: input.env, sourceId: source.id, userId: input.userId },
			source.entity_id,
		)
	}
	return advanced
}

async function checkJobsOfCommit(input: ServingAdvanceInput) {
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (
		!source ||
		source.user_id !== input.userId ||
		source.entity_kind !== 'package' ||
		source.published_commit !== input.commit
	) {
		return false
	}
	await syncJobs(input, {
		packageId: source.entity_id,
		commit: input.commit,
		checkOnly: true,
	})
	return source
}

/**
 * Bring the job rows to the commit that is serving, as the publish-time
 * projection does. A source that has never served is left to that projection.
 */
async function syncJobsToServingCommit(input: ServingAdvanceInput) {
	const source = await readEntitySourceById(input.env.APP_DB, input.sourceId)
	if (
		!source ||
		source.user_id !== input.userId ||
		source.entity_kind !== 'package' ||
		!source.serving_commit
	) {
		return
	}
	if (source.serving_commit === input.commit) {
		await pruneCredentialMappingsAfterPublish({
			env: input.env,
			source,
			publishedCommit: input.commit,
			actorUserId: input.actor?.userId,
		})
	}
	await syncJobs(input, {
		packageId: source.entity_id,
		commit: source.serving_commit,
		checkOnly: false,
	})
}

async function syncJobs(
	input: ServingAdvanceInput,
	target: { packageId: string; commit: string; checkOnly: boolean },
) {
	const { syncPublishedPackageJobs } = await import('#worker/jobs/service.ts')
	await syncPublishedPackageJobs({
		env: input.env,
		userId: input.userId,
		baseUrl: getAppBaseUrl({ env: input.env }),
		packageId: target.packageId,
		sourceId: input.sourceId,
		commit: target.commit,
		checkOnly: target.checkOnly,
		actorUserId: input.actor?.userId,
		actorCredential: input.actor?.credential ?? null,
	}).catch((error: unknown) => {
		const message = `Failed while rebinding package jobs: ${getErrorMessage(error)}`
		if (!target.checkOnly) {
			throw new ServingJobSyncFailedError(message, target.commit, {
				cause: error,
			})
		}
		throw new Error(message, { cause: error })
	})
}

/**
 * Subscriptions, skills, and package metadata follow the commit everyone
 * runs: publish projected the held commit, so a hold settles them back, and a
 * release moves them on with the code.
 */
async function settleProjection(
	input: { env: Env; sourceId: string; userId: OwnerId },
	packageId: string,
) {
	// The same settle a failed publish rebuild runs (settleFailedPublishRebuild).
	const { refreshSavedPackageProjection } =
		await import('#worker/package-registry/service.ts')
	try {
		await refreshSavedPackageProjection({
			env: input.env,
			baseUrl: getAppBaseUrl({ env: input.env }),
			userId: input.userId,
			packageId,
			sourceId: input.sourceId,
			rebuildArtifacts: false,
			audit: null,
		})
	} catch (error) {
		console.error('held-commit-projection-settle-failed', {
			sourceId: input.sourceId,
			packageId,
			error,
		})
		Sentry.captureException(error, {
			tags: { scope: 'held-commit-projection-settle' },
			extra: { sourceId: input.sourceId, packageId },
		})
	}
}

type ServingAdvanceDecision =
	| {
			hold: true
			packageId: string
			/** `commit` was already recorded as held before this decision. */
			alreadyHeld: boolean
			fingerprint?: string
	  }
	| {
			hold: false
			/** The package app whose approvals for `commit` are marked served. */
			packageId: string
			carryForward: D1PreparedStatement | null
			/** Row ID of the carried-forward approval statement, to verify CAS won before applying grants. */
			carriedApprovalId?: string
			/** Who approved the carried-forward set, to re-apply its grants. */
			carriedApprovedBy?: string
			/** Reviewed profile grants from the carried-forward capability set. */
			carriedAllowedGrants?: ReturnType<typeof extractAllowedProfileGrants>
	  }

async function decideServingAdvance(input: {
	env: Env
	sourceId: string
	userId: OwnerId
	commit: string
	reviewedFingerprint?: string
}): Promise<ServingAdvanceDecision | null> {
	const db = input.env.APP_DB
	let appPackageId: string | null = null
	let alreadyHeld = false
	try {
		const source = await readEntitySourceById(db, input.sourceId)
		if (
			!source ||
			source.user_id !== input.userId ||
			source.entity_kind !== 'package' ||
			source.published_commit !== input.commit ||
			source.serving_commit === input.commit
		) {
			return null
		}
		alreadyHeld = source.held_commit === input.commit
		const savedPackage = await getSavedPackageById(db, {
			userId: input.userId,
			packageId: source.entity_id,
		})
		if (!savedPackage?.hasApp) return null
		appPackageId = savedPackage.id
		const advance = {
			hold: false as const,
			packageId: savedPackage.id,
			carryForward: null,
		}
		if (!savedPackage.isInternetVisible) return advance
		// An app never approved for the public has nothing to carry forward.
		const served = await getServedPackageCapabilityApproval(db, {
			packageId: savedPackage.id,
			ownerUserId: savedPackage.userId,
			sourceId: source.id,
		})
		const compute = () =>
			computePackageCapabilitySet({
				env: input.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				packageKodyId: savedPackage.kodyId,
				sourceId: source.id,
				requestUrl: getAppBaseUrl({ env: input.env }),
				publishedCommit: input.commit,
			})
		const latestForCommit = () =>
			getLatestPackageCapabilityApproval(db, {
				packageId: savedPackage.id,
				ownerUserId: savedPackage.userId,
				publishedCommit: input.commit,
			})
		if (alreadyHeld) {
			if (input.reviewedFingerprint) {
				const computed = await compute()
				if (
					computed.capabilitySet.fingerprint === input.reviewedFingerprint &&
					(await latestForCommit())?.fingerprint === input.reviewedFingerprint
				)
					return advance
			}
			return { hold: true, packageId: savedPackage.id, alreadyHeld }
		}
		if (
			(await reviewsCredentialNeedsAtServingHold({
				...input,
				source,
				savedPackage,
			})) &&
			(await diffServingCredentialNeeds({ env: input.env, source })).length > 0
		) {
			return { hold: true, packageId: savedPackage.id, alreadyHeld }
		}
		if (!served) return advance
		const computed = await compute()
		const expectedCapabilitySetJson = JSON.stringify(
			computed.capabilitySet.entries,
		)
		const expectedDependencySnapshotJson = serializeDependencySnapshot({
			...computed.dependencySnapshot,
			reviewDeclarations: computed.declarations,
		})
		const latest = await latestForCommit()
		const latestMatchesFingerprint =
			latest?.fingerprint === computed.capabilitySet.fingerprint
		if (
			latestMatchesFingerprint &&
			latest &&
			!isCapabilityApprovalPinStale(latest, {
				capabilitySetJson: expectedCapabilitySetJson,
				dependencySnapshotJson: expectedDependencySnapshotJson,
			})
		) {
			return advance
		}
		if (
			!latestMatchesFingerprint &&
			!capabilitySetWithinApproval(computed.capabilitySet, served)
		) {
			return {
				hold: true,
				packageId: savedPackage.id,
				alreadyHeld,
				fingerprint: computed.capabilitySet.fingerprint,
			}
		}
		const approvedByUserId =
			(latestMatchesFingerprint ? latest?.approvedByUserId : null) ??
			served.approvedByUserId
		const carriedApprovalId = crypto.randomUUID()
		return {
			...advance,
			carriedApprovalId,
			carriedApprovedBy: approvedByUserId,
			carriedAllowedGrants: extractAllowedProfileGrants(computed.capabilitySet),
			carryForward: prepareCarriedForwardPackageCapabilityApproval(
				db,
				{
					id: carriedApprovalId,
					package_id: savedPackage.id,
					owner_user_id: savedPackage.userId,
					source_id: source.id,
					published_commit: input.commit,
					fingerprint: computed.capabilitySet.fingerprint,
					capability_set_json: expectedCapabilitySetJson,
					dependency_snapshot_json: expectedDependencySnapshotJson,
					approved_by_user_id: approvedByUserId,
					approved_at: new Date().toISOString(),
				},
				latest ?? null,
			),
		}
	} catch (error) {
		// Everyone keeps the approved commit they run now; the owner can
		// approve the new one from the approval page.
		console.warn('approval-carry-forward-failed', {
			sourceId: input.sourceId,
			commit: input.commit,
			error: error instanceof Error ? error.message : String(error),
		})
		return appPackageId
			? { hold: true, packageId: appPackageId, alreadyHeld }
			: null
	}
}

/** Return whether every capability in a candidate is covered by an approval. */
function capabilitySetWithinApproval(
	capabilitySet: CapabilitySet,
	approval: PackageCapabilityApprovalRecord,
) {
	if (capabilitySet.fingerprint === approval.fingerprint) return true
	let approvedEntries: unknown
	try {
		approvedEntries = JSON.parse(approval.capabilitySetJson)
	} catch {
		return false
	}
	if (!Array.isArray(approvedEntries)) return false
	return capabilityEntriesWithin(
		capabilitySet.entries,
		approvedEntries as Array<CapabilitySetEntry>,
	)
}
