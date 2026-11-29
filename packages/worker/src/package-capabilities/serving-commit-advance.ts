import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Sentry from '@sentry/cloudflare'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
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
} from '#worker/repo/entity-sources.ts'
import { updatePackageServing } from '#worker/repo/package-serving-update.ts'
import { approvedCommitCache } from './approved-commit-cache.ts'
import {
	getServedPackageCapabilityApproval,
	hasPackageCapabilityApprovalForCommit,
	prepareCarriedForwardPackageCapabilityApproval,
	prepareMarkServedPackageCapabilityApprovals,
	type PackageCapabilityApprovalRecord,
} from './capability-approvals-repo.ts'
import {
	capabilityEntriesWithin,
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
 * For an internet-visible app with an approved commit that served:
 * - a commit whose capability set stays within that approval carries it
 *   forward in the same D1 transaction as the pointer move, so no request
 *   sees the new serving commit before its approval exists;
 * - a wider set (or one that could not be checked) does not serve. The
 *   source records it as `held_commit` and everyone stays on the approved
 *   commit until the owner approves it (`releaseHeldServingCommit`).
 *
 * Other apps and packages advance as soon as the build is complete
 * (ADR 0069).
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
}

export const advanceServingCommit = Effect.fn(
	'package-capabilities.serving-commit-advance.advanceServingCommit',
)(function* (input: ServingAdvanceInput) {
	const { env, ...update } = input
	const result = yield* legacy(
		'package-serving-update.updatePackageServing',
		() => updatePackageServing(env, { kind: 'advance', ...update }),
	)
	if (result.advanced && result.packageId) {
		approvedCommitCache.delete(result.packageId)
	}
	if (result.heldPackageId) {
		yield* settleProjection(input, result.heldPackageId)
	}
	return result.advanced
})

/**
 * Runs on the source's serving update queue, which is the only writer of the
 * source's job rows. The rows are written for a commit only once it serves,
 * so they never describe a build that was superseded or held before serving.
 */
export const advancePackageServingCommit = Effect.fn(
	'package-capabilities.serving-commit-advance.advancePackageServingCommit',
)(function* (input: ServingAdvanceInput) {
	const result = yield* decideAndAdvance(input)
	// An earlier commit can serve and fail its job sync just before the commit
	// that supersedes it is published. The rows still owe that sync.
	if (!result.advanced) yield* syncJobsToServingCommit(input)
	return result
})

const decideAndAdvance = Effect.fn(
	'package-capabilities.serving-commit-advance.decideAndAdvance',
)(function* (input: ServingAdvanceInput) {
	let decision = yield* decideServingAdvance(input)
	if (decision?.hold) {
		const held = yield* legacy('entity-sources.holdEntitySourceCommit', () =>
			holdEntitySourceCommit(input.env.APP_DB, {
				id: input.sourceId,
				userId: input.userId,
				commit: input.commit,
			}),
		)
		if (held) {
			// One notice per held commit: a republish of the same commit holds
			// it again without telling the owners twice.
			if (!decision.alreadyHeld) {
				const { notifyOwnersOfHeldPublish } = yield* legacy(
					'import.held-for-approval-notice',
					() => import('./held-for-approval-notice.ts'),
				)
				yield* notifyOwnersOfHeldPublish({
					env: input.env,
					ownerUserId: input.userId,
					packageId: decision.packageId,
				})
			}
			return {
				advanced: false,
				heldPackageId: decision.packageId,
			} as { advanced: boolean; packageId?: string; heldPackageId?: string }
		}
		// An approval or visibility change landed while deciding: decide again.
		decision = yield* decideServingAdvance(input)
		if (decision?.hold) {
			return { advanced: false } as {
				advanced: boolean
				packageId?: string
				heldPackageId?: string
			}
		}
	}
	return {
		advanced: yield* advanceToServing(input, decision),
		packageId: decision?.packageId,
	} as { advanced: boolean; packageId?: string; heldPackageId?: string }
})

/**
 * A carried-forward approval covers the new commit's profile grants too, so
 * apply them to its profile, which is new when the publisher changed. Both
 * people must still hold the access live; otherwise calls stay denied and the
 * owner gets a waiting item when one is (ADR 0104).
 */
const applyCarriedForwardProfileGrants = Effect.fn(
	'package-capabilities.serving-commit-advance.applyCarriedForwardProfileGrants',
)(function* (
	input: ServingAdvanceInput,
	carried: { packageId: string; approvedByUserId: string },
) {
	yield* Effect.gen(function* () {
		const { applyApprovedPackageAppProfileGrants } = yield* legacy(
			'import.package-app-profile-publish',
			() => import('#worker/package-runtime/package-app-profile-publish.ts'),
		)
		const applied = yield* legacy(
			'package-app-profile-publish.applyApprovedPackageAppProfileGrants',
			() =>
				applyApprovedPackageAppProfileGrants({
					env: input.env,
					orgId: input.userId,
					packageId: carried.packageId,
					commit: input.commit,
					approvedByUserId: carried.approvedByUserId,
				}),
		)
		if (applied.status === 'missing' || applied.status === 'unavailable') {
			console.warn('carried-forward-profile-grants-not-applied', {
				packageId: carried.packageId,
				status: applied.status,
			})
		}
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.warn('carried-forward-profile-grants-failed', {
					packageId: carried.packageId,
					error: error instanceof Error ? error.message : String(error),
				})
			}),
		),
	)
})

const advanceToServing = Effect.fn(
	'package-capabilities.serving-commit-advance.advanceToServing',
)(function* (
	input: ServingAdvanceInput,
	decision: Exclude<ServingAdvanceDecision, { hold: true }> | null,
) {
	// A commit whose jobs the plan refuses is not served: the check throws
	// before the pointer moves. It writes nothing, so a commit that loses the
	// pointer write to a newer publish leaves the job rows on the commit that
	// is serving, with each job's enabled state as it was.
	if (!(yield* checkJobsOfCommit(input))) return false
	const advanced = yield* legacy(
		'entity-sources.advanceEntitySourceServingCommit',
		() =>
			advanceEntitySourceServingCommit(
				input.env.APP_DB,
				{ id: input.sourceId, userId: input.userId, commit: input.commit },
				decision?.carryForward ? [decision.carryForward] : [],
				decision
					? [
							prepareMarkServedPackageCapabilityApprovals(input.env.APP_DB, {
								sourceId: input.sourceId,
								userId: input.userId,
								commit: input.commit,
							}),
						]
					: [],
			),
	)
	if (advanced && decision) {
		approvedCommitCache.delete(decision.packageId)
	}
	if (advanced && decision?.carriedApprovedBy) {
		yield* applyCarriedForwardProfileGrants(input, {
			packageId: decision.packageId,
			approvedByUserId: decision.carriedApprovedBy,
		})
	}
	// Jobs switch with the code. A sync that fails here throws with the commit
	// already serving; a retry of this advance runs the sync again.
	if (advanced) yield* syncJobsToServingCommit(input)
	return advanced
})

/**
 * Serve the source's held commit when it no longer needs to wait: its
 * capabilities were approved, or its app is no longer internet-visible.
 * When nothing is held it settles the serving commit's definitions. No-op
 * when a newer publish superseded the held commit.
 */
export const releaseHeldServingCommit = Effect.fn(
	'package-capabilities.serving-commit-advance.releaseHeldServingCommit',
)(function* (input: {
	env: Env
	sourceId: string
	userId: OwnerId
	/** Who approved or turned internet-visible off. */
	actorUserId?: string | null
}) {
	const source = yield* legacy('entity-sources.getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, input.sourceId),
	)
	if (!source || source.user_id !== input.userId) return false
	if (!source.held_commit) {
		// An earlier release can move the pointer and then fail its job sync.
		// Nothing is held any more, so releasing again finishes the definitions
		// of the commit that serves.
		if (
			source.entity_kind === 'package' &&
			source.serving_commit &&
			source.serving_commit === source.published_commit
		) {
			yield* settleProjection(
				{ env: input.env, sourceId: source.id, userId: input.userId },
				source.entity_id,
			)
		}
		return false
	}
	if (source.held_commit !== source.published_commit) return false
	const advanced = yield* advanceServingCommit({
		env: input.env,
		sourceId: source.id,
		userId: input.userId,
		commit: source.held_commit,
		...(input.actorUserId
			? { actor: { userId: personIdFromStored(input.actorUserId) } }
			: {}),
	})
	if (advanced) {
		yield* settleProjection(
			{ env: input.env, sourceId: source.id, userId: input.userId },
			source.entity_id,
		)
	}
	return advanced
})

const checkJobsOfCommit = Effect.fn(
	'package-capabilities.serving-commit-advance.checkJobsOfCommit',
)(function* (input: ServingAdvanceInput) {
	const source = yield* legacy('entity-sources.getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, input.sourceId),
	)
	if (
		!source ||
		source.user_id !== input.userId ||
		source.entity_kind !== 'package' ||
		source.published_commit !== input.commit
	) {
		return false
	}
	yield* syncJobs(input, {
		packageId: source.entity_id,
		commit: input.commit,
		checkOnly: true,
	})
	return true
})

/**
 * Bring the job rows to the commit that is serving, as the publish-time
 * projection does. A source that has never served is left to that projection.
 */
const syncJobsToServingCommit = Effect.fn(
	'package-capabilities.serving-commit-advance.syncJobsToServingCommit',
)(function* (input: ServingAdvanceInput) {
	const source = yield* legacy('entity-sources.getEntitySourceById', () =>
		getEntitySourceById(input.env.APP_DB, input.sourceId),
	)
	if (
		!source ||
		source.user_id !== input.userId ||
		source.entity_kind !== 'package' ||
		!source.serving_commit
	) {
		return
	}
	yield* syncJobs(input, {
		packageId: source.entity_id,
		commit: source.serving_commit,
		checkOnly: false,
	})
})

const syncJobs = Effect.fn(
	'package-capabilities.serving-commit-advance.syncJobs',
)(function* (
	input: ServingAdvanceInput,
	target: { packageId: string; commit: string; checkOnly: boolean },
) {
	const { syncPublishedPackageJobs } = yield* legacy(
		'import.jobs-service',
		() => import('#worker/jobs/service.ts'),
	)
	yield* legacy('jobs.syncPublishedPackageJobs', () =>
		syncPublishedPackageJobs({
			env: input.env,
			userId: input.userId,
			baseUrl: getAppBaseUrl({ env: input.env }),
			packageId: target.packageId,
			sourceId: input.sourceId,
			commit: target.commit,
			checkOnly: target.checkOnly,
			actorUserId: input.actor?.userId,
			actorCredential: input.actor?.credential ?? null,
		}),
	).pipe(
		Effect.catch((error: unknown) =>
			Effect.fail(
				new Error(
					`Failed while rebinding package jobs: ${getErrorMessage(error)}`,
					{
						cause: error,
					},
				),
			),
		),
	)
})

/**
 * Subscriptions, skills, and package metadata follow the commit everyone
 * runs: publish projected the held commit, so a hold settles them back, and a
 * release moves them on with the code.
 */
const settleProjection = Effect.fn(
	'package-capabilities.serving-commit-advance.settleProjection',
)(function* (
	input: { env: Env; sourceId: string; userId: OwnerId },
	packageId: string,
) {
	// The same settle a failed publish rebuild runs (settleFailedPublishRebuild).
	const { refreshSavedPackageProjection } = yield* legacy(
		'import.package-registry-service',
		() => import('#worker/package-registry/service.ts'),
	)
	yield* legacy('package-registry.refreshSavedPackageProjection', () =>
		refreshSavedPackageProjection({
			env: input.env,
			baseUrl: getAppBaseUrl({ env: input.env }),
			userId: input.userId,
			packageId,
			sourceId: input.sourceId,
			rebuildArtifacts: false,
			audit: null,
		}),
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.error('held-commit-projection-settle-failed', {
					sourceId: input.sourceId,
					packageId,
					error,
				})
				Sentry.captureException(error, {
					tags: { scope: 'held-commit-projection-settle' },
					extra: { sourceId: input.sourceId, packageId },
				})
			}),
		),
	)
})

type ServingAdvanceDecision =
	| {
			hold: true
			packageId: string
			/** `commit` was already recorded as held before this decision. */
			alreadyHeld: boolean
	  }
	| {
			hold: false
			/** The package app whose approvals for `commit` are marked served. */
			packageId: string
			carryForward: D1PreparedStatement | null
			/** Who approved the carried-forward set, to re-apply its grants. */
			carriedApprovedBy?: string
	  }

const decideServingAdvance = Effect.fn(
	'package-capabilities.serving-commit-advance.decideServingAdvance',
)(function* (input: {
	env: Env
	sourceId: string
	userId: OwnerId
	commit: string
}) {
	const db = input.env.APP_DB
	let appPackageId: string | null = null
	let alreadyHeld = false
	return yield* Effect.gen(function* () {
		const source = yield* legacy('entity-sources.getEntitySourceById', () =>
			getEntitySourceById(db, input.sourceId),
		)
		if (
			!source ||
			source.user_id !== input.userId ||
			source.entity_kind !== 'package' ||
			source.published_commit !== input.commit ||
			source.serving_commit === input.commit
		) {
			return null as ServingAdvanceDecision | null
		}
		alreadyHeld = source.held_commit === input.commit
		const savedPackage = yield* legacy(
			'package-registry.getSavedPackageById',
			() =>
				getSavedPackageById(db, {
					userId: input.userId,
					packageId: source.entity_id,
				}),
		)
		if (!savedPackage?.hasApp) return null as ServingAdvanceDecision | null
		appPackageId = savedPackage.id
		const advance = {
			hold: false as const,
			packageId: savedPackage.id,
			carryForward: null,
		}
		if (!savedPackage.isInternetVisible)
			return advance as ServingAdvanceDecision
		// An app never approved for the public has nothing to carry forward.
		const served = yield* getServedPackageCapabilityApproval(db, {
			packageId: savedPackage.id,
			ownerUserId: savedPackage.userId,
			sourceId: source.id,
		})
		if (!served || served.publishedCommit === input.commit)
			return advance as ServingAdvanceDecision
		if (
			yield* hasPackageCapabilityApprovalForCommit(db, {
				packageId: savedPackage.id,
				ownerUserId: savedPackage.userId,
				publishedCommit: input.commit,
			})
		) {
			return advance as ServingAdvanceDecision
		}
		if (alreadyHeld) {
			return {
				hold: true,
				packageId: savedPackage.id,
				alreadyHeld,
			} as ServingAdvanceDecision
		}
		const computed = yield* computePackageCapabilitySet({
			env: input.env,
			ownerUserId: savedPackage.userId,
			packageId: savedPackage.id,
			packageKodyId: savedPackage.kodyId,
			sourceId: source.id,
			requestUrl: getAppBaseUrl({ env: input.env }),
			publishedCommit: input.commit,
		})
		if (!capabilitySetWithinApproval(computed.capabilitySet, served)) {
			return {
				hold: true,
				packageId: savedPackage.id,
				alreadyHeld,
			} as ServingAdvanceDecision
		}
		const approvedAt = DateTime.formatIso(yield* DateTime.now)
		return {
			...advance,
			carriedApprovedBy: served.approvedByUserId,
			carryForward: prepareCarriedForwardPackageCapabilityApproval(db, {
				id: crypto.randomUUID(),
				package_id: savedPackage.id,
				owner_user_id: savedPackage.userId,
				source_id: source.id,
				published_commit: input.commit,
				fingerprint: computed.capabilitySet.fingerprint,
				capability_set_json: JSON.stringify(computed.capabilitySet.entries),
				dependency_snapshot_json: serializeDependencySnapshot(
					computed.dependencySnapshot,
				),
				approved_by_user_id: served.approvedByUserId,
				approved_at: approvedAt,
			}),
		} as ServingAdvanceDecision
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				// Everyone keeps the approved commit they run now; the owner can
				// approve the new one from the approval page.
				console.warn('approval-carry-forward-failed', {
					sourceId: input.sourceId,
					commit: input.commit,
					error: error instanceof Error ? error.message : String(error),
				})
				return (
					appPackageId
						? { hold: true as const, packageId: appPackageId, alreadyHeld }
						: null
				) as ServingAdvanceDecision | null
			}),
		),
	)
})

const decodeJsonUnknown = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Unknown),
)

function capabilitySetWithinApproval(
	capabilitySet: CapabilitySet,
	approval: PackageCapabilityApprovalRecord,
) {
	if (capabilitySet.fingerprint === approval.fingerprint) return true
	const decoded = decodeJsonUnknown(approval.capabilitySetJson)
	if (Option.isNone(decoded)) return false
	const approvedEntries = decoded.value
	if (!Array.isArray(approvedEntries)) return false
	return capabilityEntriesWithin(
		capabilitySet.entries,
		approvedEntries as Array<CapabilitySetEntry>,
	)
}
