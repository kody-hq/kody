import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
// soft-delete-read-filter: opt-out
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	buildUserScopedDeleteOrUpdateSql,
	buildUserScopedTargetMatch,
} from '#worker/account/data-targets.ts'
import {
	deleteUserAccount,
	purgeOwnerOutOfBandSurfaces,
} from '#app/account-deletion.ts'
import { cancelKodySubscriptionsForSoftDelete } from '#worker/billing/soft-delete-billing.ts'
import { wipePinnedConnectionsForOrg } from '#worker/integrations/pinned-connections.ts'
import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import {
	type HardPurgeOrgMode,
	hardPurgeOrgDataTargets,
} from './data-targets.ts'
import {
	logOrgAuditEvent,
	optionalOrgAuditWriter,
	redactOrgAuditActorIdsForDeletedUser,
} from './org-audit.ts'
import {
	assertUserDeleteNotBlockedAsSoleOwner,
	listLiveSoleMemberTeamOrgIds,
	softDeleteOrg,
} from './soft-delete.ts'

/**
 * How this org relates to a person account for hard-purge policy. A
 * soft-deleted person, or one still fenced by a pre-soft-delete account
 * deletion (`deleting_at` set, `deleted_at` null), owns its personal org: the
 * person purge removes it after account deletion has read the org's billing
 * identity. A live matching person must not lose owner inventory; block until
 * the account is deleted or the org is repaired. The lookup uses personal_org_id
 * with a stable_user_id fallback for users whose personal_org_id is missing or
 * blank (legacy equal-id orgs, #3053).
 * Permanent: preserve personal-org billing inventory until person deletion.
 * Remove when: no users row has a missing or blank personal_org_id (drop the
 * stable_user_id fallback only).
 */
type PersonalOrgHardPurgeRelation =
	| 'soft_deleted_person'
	| 'live_person'
	| 'none'

export class PersonalOrgHardPurgeBlockedForLiveUserError extends Error {
	constructor(orgId: OwnerId) {
		super(`personal_org_hard_purge_blocked_live_user:${orgId}`)
		this.name = 'PersonalOrgHardPurgeBlockedForLiveUserError'
	}
}

/**
 * Soft delete cancels subscriptions best-effort. Purging the org row would drop
 * the only link to a subscription that is still billing, so purge refuses
 * until a retry cancels it.
 */
export class OrgPurgeBillingCancelFailedError extends Error {
	constructor(orgId: OwnerId) {
		super(`org_purge_billing_cancel_failed:${orgId}`)
		this.name = 'OrgPurgeBillingCancelFailedError'
	}
}

export class PersonalOrgPurgesWithPersonError extends Error {
	constructor(orgId: OwnerId) {
		super(`personal_org_purges_with_person:${orgId}`)
		this.name = 'PersonalOrgPurgesWithPersonError'
	}
}

const personalOrgHardPurgeRelation = Effect.fn(
	'orgs/hard-purge.personalOrgHardPurgeRelation',
)(function* (
	db: D1Database,
	orgId: OwnerId,
): Effect.fn.Return<PersonalOrgHardPurgeRelation, unknown> {
	const row = yield* d1(
		'orgs/hard-purge.personalOrgHardPurgeRelation.first',
		() =>
			db
				.prepare(
					`SELECT deleted_at, deleting_at FROM users
				 WHERE (
				 	(personal_org_id IS NOT NULL AND TRIM(personal_org_id) != '' AND personal_org_id = ?)
				 	OR ((personal_org_id IS NULL OR TRIM(personal_org_id) = '') AND stable_user_id = ?)
				 )
				 LIMIT 1`,
				)
				.bind(orgId, orgId)
				.first<{ deleted_at: string | null; deleting_at: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return 'none'
	return row.deleted_at || row.deleting_at
		? 'soft_deleted_person'
		: 'live_person'
})

export const hardPurgeOrg = Effect.fn('orgs/hard-purge.hardPurgeOrg')(
	function* (input: {
		env: Env
		orgId: OwnerId
	}): Effect.fn.Return<void, unknown> {
		const relation = yield* personalOrgHardPurgeRelation(
			input.env.APP_DB,
			input.orgId,
		)
		if (relation === 'live_person') {
			return yield* Effect.fail(
				new PersonalOrgHardPurgeBlockedForLiveUserError(input.orgId),
			)
		}
		if (relation === 'soft_deleted_person') {
			return yield* Effect.fail(
				new PersonalOrgPurgesWithPersonError(input.orgId),
			)
		}
		const billing = yield* legacy(
			'orgs/hard-purge.hardPurgeOrg.cancelKodySubscriptionsForSoftDelete',
			() =>
				cancelKodySubscriptionsForSoftDelete({
					env: input.env,
					ownerId: input.orgId,
				}),
		)
		if (billing.failed > 0) {
			return yield* Effect.fail(
				new OrgPurgeBillingCancelFailedError(input.orgId),
			)
		}
		yield* wipeOrgPinnedConnections(input.env, input.orgId)
		// Team org: collect the same out-of-band keys account deletion collects
		// for this owner id, delete those objects, then delete D1 rows (including
		// owner-scoped inventory without deleted_at).
		yield* legacy(
			'orgs/hard-purge.hardPurgeOrg.purgeOwnerOutOfBandSurfaces',
			() =>
				purgeOwnerOutOfBandSurfaces({
					env: input.env,
					ownerId: input.orgId,
				}),
		)
		yield* deleteOrgRows({ env: input.env, orgId: input.orgId, mode: 'team' })
	},
)

export const hardPurgeOrgIfPresent = Effect.fn(
	'orgs/hard-purge.hardPurgeOrgIfPresent',
)(function* (env: Env, orgId: OwnerId) {
	return yield* Effect.gen(function* () {
		yield* hardPurgeOrg({ env, orgId })
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				if (
					error instanceof Error &&
					error.message.startsWith('org_purge_missing_row:')
				) {
					return undefined
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

/**
 * Tombstoned organizations this person was the only Owner of, other than
 * their personal org. Nobody is left to restore them once the person is
 * hard-deleted, so the person's hard delete purges them.
 */
export const listTombstonedSoleOwnedOrgIds = Effect.fn(
	'orgs/hard-purge.listTombstonedSoleOwnedOrgIds',
)(function* (db: D1Database, userId: string, personalOrgId: string) {
	const rows = yield* d1(
		'orgs/hard-purge.listTombstonedSoleOwnedOrgIds.all',
		() =>
			db
				.prepare(
					`SELECT o.id AS id
			 FROM orgs o
			 INNER JOIN org_memberships m
			   ON m.org_id = o.id AND m.user_id = ? AND m.role = 'owner'
			 WHERE o.deleted_at IS NOT NULL
			   AND o.id != ?
			   AND NOT EXISTS (
			     SELECT 1 FROM org_memberships other
			     WHERE other.org_id = o.id
			       AND other.role = 'owner'
			       AND other.user_id != ?
			   )`,
				)
				.bind(userId, personalOrgId, userId)
				.all<{ id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? []).map((row) => row.id)
})

/**
 * Team-org step of every hard delete of a person who was not soft-deleted
 * first (unverified-account purge, guest purge, guest merge, and the
 * `deleting_at` retry). It applies the account-deletion rules of
 * `softDeleteUserAccount` before `deleteUserAccount` removes the person's
 * memberships:
 *
 * - The only Owner of a team org that still has other members blocks the
 *   deletion (`UserDeleteBlockedSoleOwnerError`). Nothing is changed.
 * - A team org whose only member is this person is tombstoned and then purged
 *   now, because these paths have no restore window.
 * - Shared orgs with another Owner stay; `deleteUserAccount` removes the
 *   membership.
 *
 * Safe to retry: an org tombstoned by a failed attempt is purged next time.
 */
export const purgeSoleMemberTeamOrgsForPersonHardDelete = Effect.fn(
	'orgs/hard-purge.purgeSoleMemberTeamOrgsForPersonHardDelete',
)(function* (input: {
	env: Env
	personUserId: OwnerId
	personalOrgId: OwnerId
}): Effect.fn.Return<{ purgedOrgIds: Array<string> }, unknown> {
	const db = input.env.APP_DB
	yield* assertUserDeleteNotBlockedAsSoleOwner({
		db,
		userId: input.personUserId,
	})
	const liveOrgIds = yield* listLiveSoleMemberTeamOrgIds({
		db,
		userId: input.personUserId,
		personalOrgId: input.personalOrgId,
	})
	for (const orgId of liveOrgIds) {
		yield* softDeleteOrg({
			env: input.env,
			orgId,
			actorUserId: input.personUserId,
		})
	}
	// Orgs a failed attempt already tombstoned. An org that ever had another
	// member keeps its restore window and is left to the org purge lane.
	const tombstoned = yield* d1(
		'orgs/hard-purge.purgeSoleMemberTeamOrgsForPersonHardDelete.all',
		() =>
			db
				.prepare(
					`SELECT o.id AS id
			 FROM orgs o
			 INNER JOIN org_memberships m ON m.org_id = o.id AND m.user_id = ?
			 WHERE o.deleted_at IS NOT NULL
			   AND o.id != ?
			   AND NOT EXISTS (
			     SELECT 1 FROM org_memberships other
			     WHERE other.org_id = o.id AND other.user_id != ?
			   )`,
				)
				.bind(input.personUserId, input.personalOrgId, input.personUserId)
				.all<{ id: OwnerId }>(),
	).pipe(Effect.mapError(outboundCause))
	const purgedOrgIds = [
		...new Set([
			...liveOrgIds,
			...(tombstoned.results ?? []).map((row) => row.id),
		]),
	]
	for (const orgId of purgedOrgIds) {
		yield* hardPurgeOrgIfPresent(input.env, orgId)
	}
	return { purgedOrgIds }
})

const wipeOrgPinnedConnections = Effect.fn(
	'orgs/hard-purge.wipeOrgPinnedConnections',
)(function* (env: Env, orgId: OwnerId) {
	// Orgs soft-deleted before soft delete wiped pinned connections still have
	// them. Wipe and revoke them while the app and its client secret exist;
	// the inventory deletes any the wipe cannot see (tombstoned rows).
	yield* legacy(
		'orgs/hard-purge.wipeOrgPinnedConnections.wipePinnedConnectionsForOrg',
		() =>
			wipePinnedConnectionsForOrg({
				env,
				orgId,
				audit: optionalOrgAuditWriter(env, null),
			}),
	)
})

const deleteOrgRows = Effect.fn('orgs/hard-purge.deleteOrgRows')(
	function* (input: { env: Env; orgId: OwnerId; mode: HardPurgeOrgMode }) {
		const db = input.env.APP_DB
		for (const target of hardPurgeOrgDataTargets(input.mode)) {
			const match = buildUserScopedTargetMatch({
				target,
				mcpUserId: input.orgId,
				dbUserId: -1,
			})
			const { sql, params } = buildUserScopedDeleteOrUpdateSql(match)
			yield* d1('orgs/hard-purge.deleteOrgRows.run', () =>
				db
					.prepare(sql)
					.bind(...params)
					.run(),
			).pipe(Effect.mapError(outboundCause))
		}
		const orgDelete = yield* d1('orgs/hard-purge.deleteOrgRows.run', () =>
			db.prepare(`DELETE FROM orgs WHERE id = ?`).bind(input.orgId).run(),
		).pipe(Effect.mapError(outboundCause))
		if ((orgDelete.meta.changes ?? 0) === 0) {
			return yield* Effect.fail(
				new Error(`org_purge_missing_row:${input.orgId}`),
			)
		}
		yield* logOrgAuditEvent({
			env: input.env,
			orgId: input.orgId,
			action: 'org.purged',
			result: 'success',
			resourceType: 'org',
			resourceId: input.orgId,
		})
	},
)

/**
 * Hard-delete a person account and then its personal org. Account deletion
 * reads the Stripe customer from the personal org row, so that row must still
 * exist while it cancels subscriptions and deletes the customer. Pinned
 * connections are wiped first, while the owner's OAuth apps still exist.
 */
const purgePersonAndPersonalOrg = Effect.fn(
	'orgs/hard-purge.purgePersonAndPersonalOrg',
)(function* (input: {
	env: Env
	dbUserId: number
	stableUserId: OwnerId
	storageOwnerId: OwnerId
	personUserId: string
	personalOrgId: OwnerId | null
	purgeSoftDeleted?: boolean
}) {
	if (input.personalOrgId) {
		yield* wipeOrgPinnedConnections(input.env, input.personalOrgId)
	}
	yield* redactOrgAuditActorIdsForDeletedUser({
		env: input.env,
		userId: input.stableUserId,
	})
	const result = yield* legacy(
		'orgs/hard-purge.purgePersonAndPersonalOrg.deleteUserAccount',
		() =>
			deleteUserAccount({
				env: input.env,
				dbUserId: input.dbUserId,
				mcpUserId: input.storageOwnerId,
				personUserId: input.personUserId,
				purgeSoftDeleted: input.purgeSoftDeleted,
			}),
	)
	if (input.personalOrgId) {
		yield* deleteOrgRows({
			env: input.env,
			orgId: input.personalOrgId,
			mode: 'personal',
		})
	}
	return result
})

/**
 * Hard-delete a live (never soft-deleted) person with every org that would
 * otherwise be left without members: sole-member team orgs first, then the
 * person, then the personal org row. Use this instead of calling
 * `deleteUserAccount` directly; see
 * docs/contributing/architecture/data-storage/account-lifecycle.md.
 *
 * Throws `UserDeleteBlockedSoleOwnerError` before changing anything when the
 * person is the only Owner of a team org that still has other members.
 */
export const hardDeleteLivePersonWithOrgs = Effect.fn(
	'orgs/hard-purge.hardDeleteLivePersonWithOrgs',
)(function* (input: {
	env: Env
	dbUserId: number
	/** The person's `users.stable_user_id`. */
	personUserId: string
	personalOrgId: OwnerId
	keepOAuthGrants?: boolean
}) {
	yield* purgeSoleMemberTeamOrgsForPersonHardDelete({
		env: input.env,
		personUserId: input.personUserId as OwnerId,
		personalOrgId: input.personalOrgId,
	})
	const result = yield* legacy(
		'orgs/hard-purge.hardDeleteLivePersonWithOrgs.deleteUserAccount',
		() =>
			deleteUserAccount({
				env: input.env,
				dbUserId: input.dbUserId,
				mcpUserId: input.personalOrgId,
				personUserId: input.personUserId,
				keepOAuthGrants: input.keepOAuthGrants,
			}),
	)
	// Account deletion read the Stripe customer from this row, so it goes
	// last. Tombstoned first: if the row delete fails, the org lane purges it.
	const db = input.env.APP_DB
	const deletedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
	const tombstoned = yield* d1(
		'orgs/hard-purge.hardDeleteLivePersonWithOrgs.run',
		() =>
			db
				.prepare(
					`UPDATE orgs SET deleted_at = ?
				 WHERE id = ? AND deleted_at IS NULL
				   AND NOT EXISTS (
				     SELECT 1 FROM users u
				     WHERE COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id) = orgs.id
				   )`,
				)
				.bind(deletedAt, input.personalOrgId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((tombstoned.meta.changes ?? 0) === 1) {
		yield* deleteOrgRows({
			env: input.env,
			orgId: input.personalOrgId,
			mode: 'personal',
		})
	}
	return result
})

const softDeletedOrgId = Effect.fn('orgs/hard-purge.softDeletedOrgId')(
	function* (
		db: D1Database,
		orgId: OwnerId,
	): Effect.fn.Return<OwnerId | null, unknown> {
		const row = yield* d1('orgs/hard-purge.softDeletedOrgId.first', () =>
			db
				.prepare(`SELECT id FROM orgs WHERE id = ? AND deleted_at IS NOT NULL`)
				.bind(orgId)
				.first<{ id: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return row ? orgId : null
	},
)

export const hardPurgeSoftDeletedUser = Effect.fn(
	'orgs/hard-purge.hardPurgeSoftDeletedUser',
)(function* (input: {
	env: Env
	dbUserId: number
	stableUserId: OwnerId
}): Effect.fn.Return<void, unknown> {
	const personalOrgRow = yield* d1(
		'orgs/hard-purge.hardPurgeSoftDeletedUser.first',
		() =>
			input.env.APP_DB.prepare(
				`SELECT personal_org_id, stable_user_id FROM users WHERE id = ?`,
			)
				.bind(input.dbUserId)
				.first<{ personal_org_id: string | null; stable_user_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	const storageOwnerId = personalOrgRow
		? personalOrgIdFromUserRow(personalOrgRow)
		: input.stableUserId
	const personUserId =
		personalOrgRow?.stable_user_id?.trim() || input.stableUserId
	yield* purgePersonAndPersonalOrg({
		env: input.env,
		dbUserId: input.dbUserId,
		stableUserId: input.stableUserId,
		storageOwnerId,
		personUserId,
		personalOrgId: yield* softDeletedOrgId(input.env.APP_DB, storageOwnerId),
		purgeSoftDeleted: true,
	})
	yield* logOrgAuditEvent({
		env: input.env,
		orgId: storageOwnerId,
		action: 'user.purged',
		result: 'success',
		resourceType: 'user',
		resourceId: input.stableUserId,
		targetUserId: input.stableUserId,
	})
})

export class LegacyUserDeletionNotPendingError extends Error {
	constructor(stableUserId: OwnerId, reason: string) {
		super(`legacy_user_deletion_not_pending:${reason}:${stableUserId}`)
		this.name = 'LegacyUserDeletionNotPendingError'
	}
}

/**
 * Finish an account deletion that started before soft delete existed.
 *
 * That flow fenced the account with `deleting_at`, removed outside storage,
 * and deleted D1 rows last. When any step warned it stopped and left
 * `deleting_at` set with `deleted_at` null, meaning "retry later". Nothing
 * retried it. The owner asked for deletion and was never offered a restore
 * window. The retry resumes that hard deletion:
 *
 * 1. Tombstone the personal org so the org lane can finish a partial purge.
 * 2. Re-run `deleteUserAccount` on the fenced row. It reuses the existing
 *    fence, re-collects inventory, and treats storage that is already gone
 *    (404 Artifacts repos, missing KV keys) as done, so a retry is safe.
 * 3. Purge the personal org graph (the Teams backfill created one per person)
 *    after step 2 has read its billing identity.
 *
 * Idempotent: a missing users row means a prior attempt deleted the person. A
 * personal org left behind by a failed graph purge stays tombstoned for the
 * org lane.
 *
 * Permanent: guest purge also uses this to retry a fenced guest deletion, so
 * it stays after the legacy backlog is gone.
 */
export const finishLegacyUserDeletion = Effect.fn(
	'orgs/hard-purge.finishLegacyUserDeletion',
)(function* (input: {
	env: Env
	dbUserId: number
	stableUserId: OwnerId
}): Effect.fn.Return<{ alreadyGone: boolean }, unknown> {
	const row = yield* d1('orgs/hard-purge.finishLegacyUserDeletion.first', () =>
		input.env.APP_DB.prepare(
			`SELECT personal_org_id, stable_user_id, deleted_at, deleting_at
			 FROM users WHERE id = ?`,
		)
			.bind(input.dbUserId)
			.first<{
				personal_org_id: string | null
				stable_user_id: string
				deleted_at: string | null
				deleting_at: string | null
			}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return { alreadyGone: true }
	if (row.stable_user_id !== input.stableUserId) {
		return yield* Effect.fail(
			new LegacyUserDeletionNotPendingError(input.stableUserId, 'id_mismatch'),
		)
	}
	if (row.deleted_at) {
		// Soft-deleted rows belong to the regular purge lane and its window.
		return yield* Effect.fail(
			new LegacyUserDeletionNotPendingError(input.stableUserId, 'soft_deleted'),
		)
	}
	if (!row.deleting_at) {
		return yield* Effect.fail(
			new LegacyUserDeletionNotPendingError(input.stableUserId, 'live'),
		)
	}
	const storageOwnerId = personalOrgIdFromUserRow(row)
	const personUserId = row.stable_user_id.trim() || input.stableUserId
	yield* purgeSoleMemberTeamOrgsForPersonHardDelete({
		env: input.env,
		personUserId: input.stableUserId,
		personalOrgId: storageOwnerId,
	})
	// Tombstone a still-live personal org first: if this attempt removes the
	// person and then fails on the org, the org lane can still purge it.
	const deletingAt = row.deleting_at
	yield* d1('orgs/hard-purge.finishLegacyUserDeletion.run', () =>
		input.env.APP_DB.prepare(
			`UPDATE orgs SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`,
		)
			.bind(deletingAt, storageOwnerId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	const result = yield* purgePersonAndPersonalOrg({
		env: input.env,
		dbUserId: input.dbUserId,
		stableUserId: input.stableUserId,
		storageOwnerId,
		personUserId,
		personalOrgId: yield* softDeletedOrgId(input.env.APP_DB, storageOwnerId),
	})
	if ((result.deletedRowCounts.users ?? 0) === 0) {
		const stillThere = yield* d1(
			'orgs/hard-purge.finishLegacyUserDeletion.first',
			() =>
				input.env.APP_DB.prepare(`SELECT 1 AS present FROM users WHERE id = ?`)
					.bind(input.dbUserId)
					.first<{ present: number }>(),
		).pipe(Effect.mapError(outboundCause))
		if (stillThere) {
			return yield* Effect.fail(
				new Error(`legacy_user_deletion_row_not_removed:${input.stableUserId}`),
			)
		}
	}
	yield* logOrgAuditEvent({
		env: input.env,
		orgId: storageOwnerId,
		action: 'user.purged',
		result: 'success',
		resourceType: 'user',
		resourceId: input.stableUserId,
		targetUserId: input.stableUserId,
		detailsJson: JSON.stringify({ lane: 'legacy_deletion_finish' }),
	})
	return { alreadyGone: false }
})
