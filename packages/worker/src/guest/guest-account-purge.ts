import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
// soft-delete-read-filter: opt-out (purge lane: the orphan sweep must see
// soft-deleted users rows, so it only removes rows whose account is gone)
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import { auditDatabaseFromEnv, logAuditEvent } from '#worker/audit-log.ts'
import { scheduleUserDeletedEvent } from '#worker/identity/schedule-user-lifecycle-event.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { softDeletePurgeRetryBackoffMs } from '#worker/orgs/purge.ts'
import {
	finishLegacyUserDeletion,
	hardDeleteLivePersonWithOrgs,
} from '#worker/orgs/hard-purge.ts'
import {
	soleOwnerWithOtherMembersReason,
	UserDeleteBlockedSoleOwnerError,
} from '#worker/orgs/soft-delete.ts'

export const guestPurgeBatchSize = 10

export type GuestPurgeResult = {
	scanned: number
	purged: number
	failed: number
}

/**
 * Delete guests whose seven-day read-only hold is over, through the normal
 * account-deletion path. Runs on the hourly unverified-account purge lane.
 * A guest whose deletion failed after it set the `deleting_at` fence is
 * retried once the fence is older than the purge retry backoff. The retry
 * restamps the fence first so concurrent passes leave it alone, then finishes
 * through `finishLegacyUserDeletion` so the personal org is purged too.
 * Permanent: current guest deletions still leave this fence, so this retry
 * stays after the legacy deletion backlog is gone.
 */
export const pruneExpiredGuestAccounts = Effect.fn(
	'guest/guest-account-purge.pruneExpiredGuestAccounts',
)(function* (input: {
	env: Env
	now?: Date
	batchSize?: number
}): Effect.fn.Return<GuestPurgeResult, unknown> {
	const nowDate = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const now = nowDate.toISOString()
	const retryBackoffCutoff = new Date(
		nowDate.getTime() - softDeletePurgeRetryBackoffMs,
	).toISOString()
	const db = input.env.APP_DB
	const rows = yield* d1(
		'guest/guest-account-purge.pruneExpiredGuestAccounts.all',
		() =>
			db
				.prepare(
					`SELECT u.id, u.stable_user_id, u.personal_org_id, u.username, u.email,
			        u.deleting_at, g.created_at AS guest_created_at
			 FROM guest_accounts g
			 INNER JOIN users u ON u.stable_user_id = g.person_id
			 WHERE g.claimed_at IS NULL
			   AND g.delete_at <= ?
			   AND u.guest_expires_at IS NOT NULL
			   AND (u.deleting_at IS NULL OR datetime(u.deleting_at) < datetime(?))
			   AND u.deleted_at IS NULL
			 ORDER BY g.delete_at
			 LIMIT ?`,
				)
				.bind(now, retryBackoffCutoff, input.batchSize ?? guestPurgeBatchSize)
				.all<{
					id: number
					stable_user_id: string
					personal_org_id: string | null
					username: string
					email: string
					deleting_at: string | null
					guest_created_at: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	const result: GuestPurgeResult = {
		scanned: rows.results?.length ?? 0,
		purged: 0,
		failed: 0,
	}
	for (const row of rows.results ?? []) {
		{
			const outcome1 = yield* Effect.gen(function* () {
				if (row.deleting_at) {
					const claimed = yield* d1(
						'guest/guest-account-purge.pruneExpiredGuestAccounts.run',
						() =>
							db
								.prepare(
									`UPDATE users SET deleting_at = ?, updated_at = ?
						 WHERE id = ? AND deleted_at IS NULL AND deleting_at = ?`,
								)
								.bind(now, now, row.id, row.deleting_at)
								.run(),
					).pipe(Effect.mapError(outboundCause))
					if ((claimed.meta.changes ?? 0) !== 1)
						return { kind: 'continue' as const }
				}
				yield* Effect.gen(function* () {
					if (row.deleting_at) {
						yield* finishLegacyUserDeletion({
							env: input.env,
							dbUserId: row.id,
							stableUserId: ownerIdFromStored(row.stable_user_id),
						})
					} else {
						yield* hardDeleteLivePersonWithOrgs({
							env: input.env,
							dbUserId: row.id,
							personUserId: row.stable_user_id,
							personalOrgId: personalOrgIdFromUserRow(row),
						})
					}
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							const error = Cause.squash(cause)

							if (error instanceof UserDeleteBlockedSoleOwnerError) {
								// The guest stays until another Owner is promoted or the
								// other members are removed; the next pass checks again.
								yield* legacy(
									'guest/guest-account-purge.pruneExpiredGuestAccounts.logAuditEvent',
									() =>
										logAuditEvent({
											db: auditDatabaseFromEnv(input.env),
											category: 'account',
											action: 'guest_account_purge_skipped',
											result: 'failure',
											reason: soleOwnerWithOtherMembersReason,
										}),
								)
							}
							// Once the users row is gone this guest cannot be selected again,
							// so a later step failing (a tombstoned personal org is left for
							// the org lane) must not skip the event, audit, and guest row.
							const stillThere = yield* d1(
								'guest/guest-account-purge.pruneExpiredGuestAccounts.first',
								() =>
									db
										.prepare(`SELECT 1 AS present FROM users WHERE id = ?`)
										.bind(row.id)
										.first<{ present: number }>(),
							).pipe(Effect.mapError(outboundCause))
							if (stillThere) return yield* Effect.fail(error)
							console.warn('guest_account_purge_cleanup_incomplete', { error })
						}),
					),
				)
				// The account is gone, so the deletion event and audit go out even
				// if the guest_accounts delete fails; the sweep below removes it.
				scheduleUserDeletedEvent({
					env: input.env,
					user: {
						id: row.stable_user_id,
						username: row.username,
						email: row.email,
					},
					createdAt: row.guest_created_at,
				})
				yield* legacy(
					'guest/guest-account-purge.pruneExpiredGuestAccounts.logAuditEvent',
					() =>
						logAuditEvent({
							db: auditDatabaseFromEnv(input.env),
							category: 'account',
							action: 'guest_account_purged',
							result: 'success',
							reason: 'guest_hold_ended',
						}),
				)
				yield* d1(
					'guest/guest-account-purge.pruneExpiredGuestAccounts.run',
					() =>
						db
							.prepare(`DELETE FROM guest_accounts WHERE person_id = ?`)
							.bind(row.stable_user_id)
							.run(),
				).pipe(Effect.mapError(outboundCause))
				result.purged += 1
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						result.failed += 1
						console.error('guest_account_purge_failed', { error })
					}),
				),
			)
			if (outcome1?.kind === 'continue') continue
		}
	}
	// Expired guest rows whose account is already gone (a delete above failed
	// after its account deletion) cannot be selected again, so remove them.
	yield* Effect.catch(
		d1('guest/guest-account-purge.pruneExpiredGuestAccounts.run', () =>
			db
				.prepare(
					`DELETE FROM guest_accounts
				 WHERE claimed_at IS NULL
				   AND delete_at <= ?
				   AND NOT EXISTS (
				     SELECT 1 FROM users u WHERE u.stable_user_id = guest_accounts.person_id
				   )`,
				)
				.bind(now)
				.run(),
		).pipe(Effect.mapError(outboundCause)),
		Effect.fnUntraced(function* (error: unknown) {
			// Orphaned guest rows stay until a later sweep succeeds; they block
			// nothing because their account is already gone.
			console.warn('guest_account_orphan_sweep_failed', { error })
		}),
	)
	return result
})
