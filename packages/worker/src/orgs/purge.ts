import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * soft-delete-read-filter: opt-out
 *
 * Purge claims and hard-deletes soft-deleted rows past the retention window.
 *
 * It also finishes legacy account deletions: person rows the pre-soft-delete
 * deletion flow fenced with `deleting_at` but never finished (`deleted_at`
 * null). Those owners asked for a hard deletion and were never offered a
 * restore window, so they skip the 30-day window and the
 * `SOFT_DELETE_PURGE_ENABLED` gate (which guards purging restorable
 * soft-deleted accounts). They keep the same claim, retry backoff, and failure
 * audit as soft-delete candidates. Only an explicit `dryRun: true` previews
 * them.
 * Remove when: no account still has a legacy `deleting_at` fence without `deleted_at`.
 */

import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { softDeletePurgeCutoffIso } from '#worker/soft-delete/window.ts'
import { shouldRunRetentionCron } from '@kody-internal/shared/jobs/scheduled-lanes.ts'
import {
	finishLegacyUserDeletion,
	hardPurgeOrg,
	hardPurgeSoftDeletedUser,
} from '#worker/orgs/hard-purge.ts'
import { logOrgAuditEvent } from '#worker/orgs/org-audit.ts'
import {
	purgeFailureDetails,
	redactPurgeFailureDetail,
} from '#worker/orgs/purge-failure-details.ts'

export { shouldRunRetentionCron as shouldRunSoftDeletePurgeCron }

export const softDeletePurgeBatchSize = 5
export const softDeletePurgeRunTimeBudgetMs = 20_000
export const softDeletePurgeRetryBackoffMs = 6 * 60 * 60 * 1000

export function softDeletePurgeWritesEnabled(env: Env): boolean {
	return (
		(
			env as Env & { SOFT_DELETE_PURGE_ENABLED?: string }
		).SOFT_DELETE_PURGE_ENABLED?.trim() === 'true'
	)
}

export type SoftDeletePurgeCandidate = {
	kind: 'org' | 'user'
	id: OwnerId
	/**
	 * `deleted_at` for soft-deleted rows. For legacy deletions (`legacy: true`)
	 * this is the `deleting_at` fence, the closest record of when the deletion
	 * was requested or last retried.
	 * Remove when: no account still has a legacy `deleting_at` fence without `deleted_at`.
	 */
	deletedAt: string
	ageDays: number
	dbUserId?: number
	/** Pre-soft-delete account deletion left with `deleting_at` only. */
	legacy?: true
}

export type SoftDeletePurgeOutcomeKind =
	| 'purged'
	| 'failed'
	| 'skipped_claim'
	| 'would_purge'

export type SoftDeletePurgeOutcome = {
	kind: 'org' | 'user'
	id: OwnerId
	ageDays: number
	outcome: SoftDeletePurgeOutcomeKind
	legacy?: true
	error?: string
}

export type SoftDeletePurgeResult = {
	/** Soft-deleted (restorable) candidates were only listed. */
	dryRun: boolean
	/**
	 * Legacy deletion candidates were only listed.
	 * Remove when: no account still has a legacy `deleting_at` fence without `deleted_at`.
	 */
	legacyDryRun: boolean
	scanned: number
	purged: number
	failed: number
	timeBudgetExhausted: boolean
	outcomes: Array<SoftDeletePurgeOutcome>
}

function ageDays(deletedAt: string, now: Date) {
	const deletedMs = Date.parse(deletedAt)
	if (!Number.isFinite(deletedMs)) return 0
	return Math.floor((now.getTime() - deletedMs) / (24 * 60 * 60 * 1000))
}

function cutoffIso(now: Date, millisecondsAgo: number) {
	return new Date(now.getTime() - millisecondsAgo).toISOString()
}

/**
 * Personal orgs of soft-deleted or deletion-fenced people are left out: the
 * person purge removes its personal org after reading its billing identity.
 */
const listOrgCandidates = Effect.fn('orgs/purge.listOrgCandidates')(
	function* (input: {
		db: D1Database
		ageCutoff: string
		retryBackoffCutoff: string
		batchSize: number
	}) {
		const { results } = yield* d1('orgs/purge.listOrgCandidates.all', () =>
			input.db
				.prepare(
					`SELECT id, deleted_at
				 FROM orgs
				 WHERE deleted_at IS NOT NULL
				   AND datetime(deleted_at) < datetime(?)
				   AND (deleting_at IS NULL OR datetime(deleting_at) < datetime(?))
				   AND NOT EXISTS (
				     SELECT 1 FROM users u
				     WHERE (u.deleted_at IS NOT NULL OR u.deleting_at IS NOT NULL)
				       AND (
				         (NULLIF(TRIM(u.personal_org_id), '') = orgs.id)
				         OR (NULLIF(TRIM(u.personal_org_id), '') IS NULL AND u.stable_user_id = orgs.id)
				       )
				   )
				 ORDER BY (deleting_at IS NULL) DESC, datetime(deleted_at) ASC, id ASC
				 LIMIT ?`,
				)
				.bind(input.ageCutoff, input.retryBackoffCutoff, input.batchSize)
				.all<{ id: OwnerId; deleted_at: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return results ?? []
	},
)

const listUserCandidates = Effect.fn('orgs/purge.listUserCandidates')(
	function* (input: {
		db: D1Database
		ageCutoff: string
		retryBackoffCutoff: string
		batchSize: number
	}) {
		const { results } = yield* d1('orgs/purge.listUserCandidates.all', () =>
			input.db
				.prepare(
					`SELECT id AS db_user_id, stable_user_id AS id, deleted_at
				 FROM users
				 WHERE deleted_at IS NOT NULL
				   AND datetime(deleted_at) < datetime(?)
				   AND (deleting_at IS NULL OR datetime(deleting_at) < datetime(?))
				 ORDER BY (deleting_at IS NULL) DESC, datetime(deleted_at) ASC, id ASC
				 LIMIT ?`,
				)
				.bind(input.ageCutoff, input.retryBackoffCutoff, input.batchSize)
				.all<{ db_user_id: number; id: OwnerId; deleted_at: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return results ?? []
	},
)

const listLegacyUserCandidates = Effect.fn(
	'orgs/purge.listLegacyUserCandidates',
)(function* (input: {
	db: D1Database
	retryBackoffCutoff: string
	batchSize: number
}) {
	// The backoff on `deleting_at` also keeps this lane off deletions that are
	// in flight right now (account deletion stamps the fence when it starts).
	const { results } = yield* d1('orgs/purge.listLegacyUserCandidates.all', () =>
		input.db
			.prepare(
				`SELECT id AS db_user_id, stable_user_id AS id, deleting_at
				 FROM users
				 WHERE deleted_at IS NULL
				   AND deleting_at IS NOT NULL
				   AND datetime(deleting_at) < datetime(?)
				 ORDER BY datetime(deleting_at) ASC, id ASC
				 LIMIT ?`,
			)
			.bind(input.retryBackoffCutoff, input.batchSize)
			.all<{ db_user_id: number; id: OwnerId; deleting_at: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return results ?? []
})

export const listSoftDeletePurgeCandidates = Effect.fn(
	'orgs/purge.listSoftDeletePurgeCandidates',
)(function* (input: {
	env: Env
	now?: Date
	batchSize?: number
}): Effect.fn.Return<
	{
		scanned: number
		candidates: Array<SoftDeletePurgeCandidate>
	},
	unknown
> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const ageCutoff = yield* softDeletePurgeCutoffIso(now)
	const retryBackoffCutoff = cutoffIso(now, softDeletePurgeRetryBackoffMs)
	const batchSize = input.batchSize ?? softDeletePurgeBatchSize
	const orgs = yield* listOrgCandidates({
		db: input.env.APP_DB,
		ageCutoff,
		retryBackoffCutoff,
		batchSize,
	})
	const users = yield* listUserCandidates({
		db: input.env.APP_DB,
		ageCutoff,
		retryBackoffCutoff,
		batchSize,
	})
	const legacyUsers = yield* listLegacyUserCandidates({
		db: input.env.APP_DB,
		retryBackoffCutoff,
		batchSize,
	})
	const candidates: Array<SoftDeletePurgeCandidate> = [
		...orgs.map((row) => ({
			kind: 'org' as const,
			id: row.id,
			deletedAt: row.deleted_at,
			ageDays: ageDays(row.deleted_at, now),
		})),
		...users.map((row) => ({
			kind: 'user' as const,
			id: row.id,
			deletedAt: row.deleted_at,
			ageDays: ageDays(row.deleted_at, now),
			dbUserId: row.db_user_id,
		})),
		...legacyUsers.map((row) => ({
			kind: 'user' as const,
			id: row.id,
			deletedAt: row.deleting_at,
			ageDays: ageDays(row.deleting_at, now),
			dbUserId: row.db_user_id,
			legacy: true as const,
		})),
	]
	return { scanned: candidates.length, candidates }
})

const claimOrgForPurge = Effect.fn('orgs/purge.claimOrgForPurge')(
	function* (input: {
		db: D1Database
		orgId: string
		nowIso: string
		retryBackoffCutoff: string
	}): Effect.fn.Return<boolean, unknown> {
		const created = yield* d1('orgs/purge.claimOrgForPurge.run', () =>
			input.db
				.prepare(
					`UPDATE orgs
				 SET deleting_at = ?, updated_at = ?
				 WHERE id = ?
				   AND deleted_at IS NOT NULL
				   AND deleting_at IS NULL`,
				)
				.bind(input.nowIso, input.nowIso, input.orgId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		if ((created.meta.changes ?? 0) === 1) return true
		const restamped = yield* d1('orgs/purge.claimOrgForPurge.run', () =>
			input.db
				.prepare(
					`UPDATE orgs
				 SET deleting_at = ?, updated_at = ?
				 WHERE id = ?
				   AND deleted_at IS NOT NULL
				   AND datetime(deleting_at) < datetime(?)`,
				)
				.bind(input.nowIso, input.nowIso, input.orgId, input.retryBackoffCutoff)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return (restamped.meta.changes ?? 0) === 1
	},
)

const claimUserForPurge = Effect.fn('orgs/purge.claimUserForPurge')(
	function* (input: {
		db: D1Database
		userId: string
		nowIso: string
		retryBackoffCutoff: string
	}): Effect.fn.Return<boolean, unknown> {
		const created = yield* d1('orgs/purge.claimUserForPurge.run', () =>
			input.db
				.prepare(
					`UPDATE users
				 SET deleting_at = ?, updated_at = ?
				 WHERE stable_user_id = ?
				   AND deleted_at IS NOT NULL
				   AND deleting_at IS NULL`,
				)
				.bind(input.nowIso, input.nowIso, input.userId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		if ((created.meta.changes ?? 0) === 1) return true
		const restamped = yield* d1('orgs/purge.claimUserForPurge.run', () =>
			input.db
				.prepare(
					`UPDATE users
				 SET deleting_at = ?, updated_at = ?
				 WHERE stable_user_id = ?
				   AND deleted_at IS NOT NULL
				   AND datetime(deleting_at) < datetime(?)`,
				)
				.bind(
					input.nowIso,
					input.nowIso,
					input.userId,
					input.retryBackoffCutoff,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return (restamped.meta.changes ?? 0) === 1
	},
)

/**
 * Claim a legacy deletion by restamping its `deleting_at` fence. Only rows
 * still fenced, still without `deleted_at`, and past the retry backoff are
 * claimed, so concurrent passes and in-flight deletions are left alone. The
 * restamp starts the next backoff window if this attempt fails.
 * Remove when: no account still has a legacy `deleting_at` fence without `deleted_at`.
 */
const claimLegacyUserForPurge = Effect.fn('orgs/purge.claimLegacyUserForPurge')(
	function* (input: {
		db: D1Database
		userId: string
		nowIso: string
		retryBackoffCutoff: string
	}): Effect.fn.Return<boolean, unknown> {
		const claimed = yield* d1('orgs/purge.claimLegacyUserForPurge.run', () =>
			input.db
				.prepare(
					`UPDATE users
				 SET deleting_at = ?, updated_at = ?
				 WHERE stable_user_id = ?
				   AND deleted_at IS NULL
				   AND deleting_at IS NOT NULL
				   AND datetime(deleting_at) < datetime(?)`,
				)
				.bind(
					input.nowIso,
					input.nowIso,
					input.userId,
					input.retryBackoffCutoff,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return (claimed.meta.changes ?? 0) === 1
	},
)

export const pruneSoftDeleted = Effect.fn('orgs/purge.pruneSoftDeleted')(
	function* (input: {
		env: Env
		now?: Date
		timeBudgetMs?: number
		batchSize?: number
		/**
		 * When true, list only. When false, hard-delete soft-deleted rows if
		 * writes are enabled. Legacy deletions run unless this is true.
		 * Remove when: no account still has a legacy `deleting_at` fence without `deleted_at`.
		 */
		dryRun?: boolean
		enableWrites?: boolean
	}): Effect.fn.Return<SoftDeletePurgeResult, unknown> {
		const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
		const dryRun =
			input.dryRun === true ||
			(input.dryRun !== false &&
				!(
					input.enableWrites === true || softDeletePurgeWritesEnabled(input.env)
				))
		const legacyDryRun = input.dryRun === true
		const budgetMs = input.timeBudgetMs ?? softDeletePurgeRunTimeBudgetMs
		const started = yield* Clock.currentTimeMillis
		const preview = yield* listSoftDeletePurgeCandidates({
			env: input.env,
			now,
			batchSize: input.batchSize,
		})
		const outcomes: Array<SoftDeletePurgeOutcome> = []
		let purged = 0
		let failed = 0
		let timeBudgetExhausted = false

		const legacyFlag = (candidate: SoftDeletePurgeCandidate) =>
			candidate.legacy ? { legacy: true as const } : {}
		const retryBackoffCutoff = cutoffIso(now, softDeletePurgeRetryBackoffMs)
		const nowIso = now.toISOString()

		for (const candidate of preview.candidates) {
			const candidateDryRun = candidate.legacy ? legacyDryRun : dryRun
			if (candidateDryRun) {
				outcomes.push({
					kind: candidate.kind,
					id: candidate.id,
					ageDays: candidate.ageDays,
					outcome: 'would_purge',
					...legacyFlag(candidate),
				})
				continue
			}
			if ((yield* Clock.currentTimeMillis) - started > budgetMs) {
				timeBudgetExhausted = true
				break
			}
			{
				const outcome1 = yield* Effect.gen(function* () {
					const claimed =
						candidate.kind === 'org'
							? yield* claimOrgForPurge({
									db: input.env.APP_DB,
									orgId: candidate.id,
									nowIso,
									retryBackoffCutoff,
								})
							: candidate.legacy
								? yield* claimLegacyUserForPurge({
										db: input.env.APP_DB,
										userId: candidate.id,
										nowIso,
										retryBackoffCutoff,
									})
								: yield* claimUserForPurge({
										db: input.env.APP_DB,
										userId: candidate.id,
										nowIso,
										retryBackoffCutoff,
									})
					if (!claimed) {
						outcomes.push({
							kind: candidate.kind,
							id: candidate.id,
							ageDays: candidate.ageDays,
							outcome: 'skipped_claim',
							...legacyFlag(candidate),
						})
						return { kind: 'continue' as const }
					}
					if (candidate.kind === 'org') {
						yield* hardPurgeOrg({ env: input.env, orgId: candidate.id })
					} else if (candidate.legacy) {
						if (candidate.dbUserId == null) {
							return yield* Effect.fail(
								new Error(`user_purge_missing_db_id:${candidate.id}`),
							)
						}
						yield* finishLegacyUserDeletion({
							env: input.env,
							dbUserId: candidate.dbUserId,
							stableUserId: candidate.id,
						})
					} else {
						if (candidate.dbUserId == null) {
							return yield* Effect.fail(
								new Error(`user_purge_missing_db_id:${candidate.id}`),
							)
						}
						yield* hardPurgeSoftDeletedUser({
							env: input.env,
							dbUserId: candidate.dbUserId,
							stableUserId: candidate.id,
						})
					}
					purged += 1
					outcomes.push({
						kind: candidate.kind,
						id: candidate.id,
						ageDays: candidate.ageDays,
						outcome: 'purged',
						...legacyFlag(candidate),
					})
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = Cause.squash(cause)

							failed += 1
							const message = redactPurgeFailureDetail(
								error instanceof Error ? error.message : String(error),
							)
							const cleanupErrors = purgeFailureDetails(error)
							const lane = candidate.legacy
								? 'legacy_deletion_finish'
								: 'soft_delete'
							console.warn(
								JSON.stringify({
									message: 'soft_delete_purge_candidate_failed',
									kind: candidate.kind,
									lane,
									error: message,
									cleanupErrors,
								}),
							)
							outcomes.push({
								kind: candidate.kind,
								id: candidate.id,
								ageDays: candidate.ageDays,
								outcome: 'failed',
								...legacyFlag(candidate),
								error: message,
							})
							// A failed audit write must not abort the rest of the batch.
							yield* Effect.catch(
								logOrgAuditEvent({
									env: input.env,
									orgId: candidate.id,
									action:
										candidate.kind === 'org'
											? 'org.purge_failed'
											: 'user.purge_failed',
									result: 'failure',
									detailsJson: JSON.stringify({
										error: message,
										...(candidate.legacy ? { lane } : {}),
										...(cleanupErrors.length > 0 ? { cleanupErrors } : {}),
									}),
									createdAt: nowIso,
								}),
								(auditError: unknown) =>
									Effect.sync(() => {
										// This failure then has no audit row, only this log and the
										// purge_failed log above; the candidate is still retried.
										console.warn(
											JSON.stringify({
												message: 'soft_delete_purge_failure_audit_failed',
												kind: candidate.kind,
												lane,
												error: redactPurgeFailureDetail(
													auditError instanceof Error
														? auditError.message
														: String(auditError),
												),
											}),
										)
									}),
							)
						}),
					),
				)
				if (outcome1?.kind === 'continue') continue
			}
		}

		return {
			dryRun,
			legacyDryRun,
			scanned: preview.scanned,
			purged,
			failed,
			timeBudgetExhausted,
			outcomes,
		}
	},
)
