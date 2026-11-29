import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Schedule from 'effect/Schedule'
import {
	d1,
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
/**
 * soft-delete-read-filter: opt-out
 *
 * Write-lease gates must see soft-deleted `users` rows so a tombstoned person
 * is never mistaken for a team org OwnerId (personal orgs reuse stable_user_id).
 */

import * as Sentry from '@sentry/cloudflare'
import { utcSqliteTimestamp } from '@kody-internal/shared/date-keys.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	userMeterNamespace,
	userMeterRpc,
	type UserMeterEnv,
	type UserMeterRpc,
} from '#worker/entitlements/user-meter-client.ts'
import { invalidatePackageAppOwnerCache } from '#app/package-app-owner.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	accountWriteLeaseHeartbeatMs,
	staleBlockingAccountWriteLeaseMs,
	writeLeaseTtlMs,
} from './write-lease-timing.ts'
import {
	durableObjectResetRetryDelaysMs,
	isTransientDurableObjectResetError,
} from '#worker/durable-object-reset-retry.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export class AccountDeletionInProgressError extends Error {
	constructor() {
		super('Account deletion is in progress; user-owned writes are disabled.')
		this.name = 'AccountDeletionInProgressError'
	}
}

export type BlockingAccountWriteLease = { holder: string; acquiredAt: string }

function blockingAccountWriteLeaseAgeMs(
	lease: BlockingAccountWriteLease,
	nowMs: number,
) {
	const acquiredAt = lease.acquiredAt.includes('T')
		? lease.acquiredAt
		: `${lease.acquiredAt.replace(' ', 'T')}Z`
	const acquiredMs = Date.parse(acquiredAt)
	return Number.isFinite(acquiredMs) ? Math.max(0, nowMs - acquiredMs) : null
}

function describeBlockingAccountWriteLease(
	lease: BlockingAccountWriteLease,
	nowMs: number,
) {
	const ageMs = blockingAccountWriteLeaseAgeMs(lease, nowMs)
	return ageMs == null
		? lease.holder
		: `${lease.holder} (started ${Math.round(ageMs / 1000)}s ago)`
}

/**
 * Deletion refused because writes are still running. This is a conflict the
 * caller resolves by retrying, so it is a caller error, not a server fault.
 */
export class AccountDeletionWritersActiveError extends McpCallerError {
	readonly activeWriteCount: number
	readonly blockingLeases: ReadonlyArray<BlockingAccountWriteLease>

	constructor(
		activeWriteCount: number,
		blockingLeases: ReadonlyArray<BlockingAccountWriteLease> = [],
		nowMs = Number.NaN,
	) {
		const named = blockingLeases
			.map((lease) => describeBlockingAccountWriteLease(lease, nowMs))
			.join(', ')
		const unnamed = activeWriteCount - blockingLeases.length
		const holders =
			named.length === 0
				? ''
				: ` Held by: ${named}${unnamed > 0 ? `, and ${unnamed} more` : ''}.`
		super(
			`Deletion is waiting for ${activeWriteCount} write(s) on this account to finish.${holders} The delete did not finish. Retry in a few seconds; a write that stopped without finishing stops blocking within ${Math.round(writeLeaseTtlMs / 60_000)} minutes.`,
		)
		this.name = 'AccountDeletionWritersActiveError'
		this.activeWriteCount = activeWriteCount
		this.blockingLeases = blockingLeases
	}
}

/**
 * The refusal to throw for a fenced deletion with active writers. A short
 * wait is routine; a lease that is still renewing after minutes is a writer
 * that will not finish, which operators need to hear about.
 */
export const accountDeletionWritersActive = Effect.fn(
	'account/deletion-state.accountDeletionWritersActive',
)(function* (
	marked: {
		leaseCount: number
		blockingLeases?: ReadonlyArray<BlockingAccountWriteLease>
	},
	nowMs?: number,
) {
	nowMs ??= yield* Clock.currentTimeMillis

	const error = new AccountDeletionWritersActiveError(
		marked.leaseCount,
		marked.blockingLeases ?? [],
		nowMs,
	)
	const stale = error.blockingLeases.flatMap((lease) => {
		const ageMs = blockingAccountWriteLeaseAgeMs(lease, nowMs)
		return ageMs != null && ageMs >= staleBlockingAccountWriteLeaseMs
			? [{ holder: lease.holder, ageSeconds: Math.round(ageMs / 1000) }]
			: []
	})
	if (stale.length > 0) {
		Sentry.withScope((scope) => {
			scope.setLevel('warning')
			scope.setFingerprint(['account-write-lease-stuck'])
			scope.setContext('account_write_leases', { stale })
			Sentry.captureMessage(
				`Account write lease still held after ${Math.round(staleBlockingAccountWriteLeaseMs / 60_000)} minutes: ${stale.map((lease) => lease.holder).join(', ')}.`,
			)
		})
	}
	return error
})

export class AccountWriteLeaseLostError extends Error {
	constructor() {
		super('Account write lease was released before the operation completed.')
		this.name = 'AccountWriteLeaseLostError'
	}
}

export type AccountWriteLease = {
	token: string
	stableUserId: OwnerId
	holder: string
	acquiredAt: string
}

type ListedAccountWriteLease = {
	token: string
	holder: string
	acquired_at: string
}

function requireUserMeterEnv(env: UserMeterEnv) {
	if (!userMeterNamespace(env)) {
		throw new Error('USER_METER Durable Object binding is not configured.')
	}
	return env
}

const runUserMeterRpc = Effect.fn('account/deletion-state.runUserMeterRpc')(
	function* <T>(input: {
		env: UserMeterEnv
		stableUserId: OwnerId
		operation: (meter: UserMeterRpc) => Effect.Effect<T, unknown>
	}) {
		return yield* Effect.suspend(() =>
			input.operation(
				userMeterRpc({ env: input.env, userId: input.stableUserId }),
			),
		).pipe(
			Effect.retry({
				schedule: Schedule.recurs(durableObjectResetRetryDelaysMs.length).pipe(
					Schedule.modifyDelay(({ attempt }) =>
						Effect.succeed(durableObjectResetRetryDelaysMs[attempt - 1] ?? 0),
					),
				),
				while: isTransientDurableObjectResetError,
			}),
		)
	},
)

const insertOrVerifyDoRepairAudit = Effect.fn(
	'account/deletion-state.insertOrVerifyDoRepairAudit',
)(function* (input: {
	db: D1Database
	repairId: string
	stableUserId: OwnerId
	token: string
	holder: string
	acquiredAt: string
	repairedByUserId: string
	reason: string
	now: string
}) {
	const inserted = yield* d1(
		'account/deletion-state.insertOrVerifyDoRepairAudit.run',
		() =>
			input.db
				.prepare(
					`INSERT OR IGNORE INTO account_write_lease_repairs (
				id, target_user_id, lease_token, lease_holder,
				lease_acquired_at, repaired_by_user_id, reason, created_at
			)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				)
				.bind(
					input.repairId,
					input.stableUserId,
					input.token,
					input.holder,
					input.acquiredAt,
					input.repairedByUserId,
					input.reason,
					input.now,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((inserted.meta.changes ?? 0) === 1) return undefined
	const existing = yield* d1(
		'account/deletion-state.insertOrVerifyDoRepairAudit.first',
		() =>
			input.db
				.prepare(
					`SELECT target_user_id, lease_token, lease_holder, lease_acquired_at,
				repaired_by_user_id, reason
			FROM account_write_lease_repairs
			WHERE id = ?`,
				)
				.bind(input.repairId)
				.first<{
					target_user_id: string
					lease_token: string
					lease_holder: string
					lease_acquired_at: string
					repaired_by_user_id: string
					reason: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (
		!existing ||
		existing.target_user_id !== input.stableUserId ||
		existing.lease_token !== input.token ||
		existing.lease_holder !== input.holder ||
		existing.lease_acquired_at !== input.acquiredAt ||
		existing.repaired_by_user_id !== input.repairedByUserId ||
		existing.reason !== input.reason
	) {
		return yield* Effect.fail(
			new Error('Active account write lease did not match repair request.'),
		)
	}
})

const findMatchingRepairAudit = Effect.fn(
	'account/deletion-state.findMatchingRepairAudit',
)(function* (input: {
	db: D1Database
	stableUserId: OwnerId
	token: string
	expectedAcquiredAt: string
	repairedByUserId: string
	reason: string
}) {
	return yield* d1('account/deletion-state.findMatchingRepairAudit.first', () =>
		input.db
			.prepare(
				`SELECT id
			FROM account_write_lease_repairs
			WHERE target_user_id = ?
				AND lease_token = ?
				AND lease_acquired_at = ?
				AND repaired_by_user_id = ?
				AND reason = ?
			ORDER BY created_at DESC, id DESC
			LIMIT 1`,
			)
			.bind(
				input.stableUserId,
				input.token,
				input.expectedAcquiredAt,
				input.repairedByUserId,
				input.reason,
			)
			.first<{ id: string }>(),
	).pipe(Effect.mapError(outboundCause))
})

export type MarkAccountDeletingResult = {
	leaseCount: number
	blockingLeases: Array<BlockingAccountWriteLease>
	/** True when this invocation wrote `users.deleting_at`. */
	created: boolean
	deletingAt: string
}

export const markAccountDeleting = Effect.fn(
	'account/deletion-state.markAccountDeleting',
)(function* (input: {
	db: D1Database
	dbUserId: number
	now?: Date
	env: UserMeterEnv
}): Effect.fn.Return<MarkAccountDeletingResult, unknown> {
	// D1 deleting_at is set first: it is the permanent point gate and must be
	// written before any UserMeter call so the gate is never missed even if
	// the DO call subsequently fails. Only roll back a tombstone this
	// invocation created (`WHERE deleting_at IS NULL`) so a concurrent or
	// retrying delete cannot wipe another attempt's fence.
	const now = utcSqliteTimestamp(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
	)
	const createResult = yield* d1(
		'account/deletion-state.markAccountDeleting.run',
		() =>
			input.db
				.prepare(
					`UPDATE users
			SET deleting_at = ?, updated_at = ?
			WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
				)
				.bind(now, now, input.dbUserId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	const created = (createResult.meta.changes ?? 0) === 1
	const userRow = yield* d1(
		'account/deletion-state.markAccountDeleting.first',
		() =>
			input.db
				.prepare(
					`SELECT stable_user_id, deleting_at
			FROM users
			WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.dbUserId)
				.first<{ stable_user_id: OwnerId; deleting_at: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	const stableUserId = userRow?.stable_user_id
	const deletingAt = userRow?.deleting_at
	if (!stableUserId || !deletingAt) {
		return yield* Effect.fail(
			new Error('Account could not be marked for deletion.'),
		)
	}
	// Invalidate before the UserMeter RPC so same-isolate package-app serve
	// cannot keep using the pre-fence cached row for the duration of that call.
	invalidatePackageAppOwnerCache({ stableUserId })
	return yield* Effect.gen(function* () {
		const env = requireUserMeterEnv(input.env)
		const marked = yield* runUserMeterRpc({
			env,
			stableUserId,
			operation: Effect.fn('account/deletion-state.operation')(
				function* (meter) {
					return yield* durableObject(
						'account/deletion-state.operation.markDeleting',
						() => meter.markDeleting({ deletingAt }),
					).pipe(Effect.mapError(outboundCause))
				},
			),
		})
		return {
			leaseCount: marked.leaseCount,
			blockingLeases: marked.blockingLeases ?? [],
			created,
			deletingAt,
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				if (created) {
					yield* d1('account/deletion-state.markAccountDeleting.run', () =>
						input.db
							.prepare(
								`UPDATE users
					SET deleting_at = NULL, updated_at = ?
					WHERE id = ? AND deleting_at = ?${andLiveDeletedAtSql()}`,
							)
							.bind(now, input.dbUserId, now)
							.run(),
					).pipe(Effect.mapError(outboundCause))
					invalidatePackageAppOwnerCache({ stableUserId })
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

/**
 * Undo {@link markAccountDeleting} when deletion aborts before cleanup.
 * Clears D1 `users.deleting_at` first (permanent gate), then the UserMeter
 * tombstone. Pass `expectedDeletingAt` so a concurrent/retry fence is left
 * alone. A later write may still fail closed if the DO clear is delayed.
 */
export const abortAccountDeleting = Effect.fn(
	'account/deletion-state.abortAccountDeleting',
)(function* (input: {
	db: D1Database
	dbUserId: number
	now?: Date
	env: UserMeterEnv
	/**
	 * When set, clear D1 and UserMeter only if they still hold this exact
	 * fence. Omit for an operator abort of whatever leftover tombstone exists.
	 */
	expectedDeletingAt?: string
}) {
	const userRow = yield* d1(
		'account/deletion-state.abortAccountDeleting.first',
		() =>
			input.db
				.prepare(
					`SELECT stable_user_id
			FROM users
			WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.dbUserId)
				.first<{ stable_user_id: OwnerId }>(),
	).pipe(Effect.mapError(outboundCause))
	const now = utcSqliteTimestamp(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
	)
	const result = input.expectedDeletingAt
		? yield* d1('account/deletion-state.abortAccountDeleting.run', () =>
				input.db
					.prepare(
						`UPDATE users
					SET deleting_at = NULL, updated_at = ?
					WHERE id = ? AND deleting_at = ?${andLiveDeletedAtSql()}`,
					)
					.bind(now, input.dbUserId, input.expectedDeletingAt)
					.run(),
			).pipe(Effect.mapError(outboundCause))
		: yield* d1('account/deletion-state.abortAccountDeleting.run', () =>
				input.db
					.prepare(
						`UPDATE users
					SET deleting_at = NULL, updated_at = ?
					WHERE id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(now, input.dbUserId)
					.run(),
			).pipe(Effect.mapError(outboundCause))
	if (!input.expectedDeletingAt && (result.meta.changes ?? 0) !== 1) {
		return yield* Effect.fail(
			new Error('Account deletion fence could not be cleared.'),
		)
	}
	const stableUserId = userRow?.stable_user_id
	if (!stableUserId) {
		return yield* Effect.fail(
			new Error('Account deletion fence could not be cleared.'),
		)
	}
	const env = requireUserMeterEnv(input.env)
	yield* runUserMeterRpc({
		env,
		stableUserId,
		operation: Effect.fn('account/deletion-state.operation')(function* (meter) {
			return yield* durableObject(
				'account/deletion-state.operation.clearDeleting',
				() =>
					meter.clearDeleting(
						input.expectedDeletingAt
							? { expectedDeletingAt: input.expectedDeletingAt }
							: undefined,
					),
			).pipe(Effect.mapError(outboundCause))
		}),
	})
	invalidatePackageAppOwnerCache({ stableUserId })
})

/**
 * Drop a UserMeter deletion tombstone without touching D1 `users.deleting_at`.
 *
 * Completed account deletion deletes the D1 user row but `UserMeter.purge()`
 * restores the tombstone so in-flight cleanup stays fenced. This clear runs
 * after the user row is gone so the purged object holds no state.
 */
export const clearUserMeterDeletionTombstone = Effect.fn(
	'account/deletion-state.clearUserMeterDeletionTombstone',
)(function* (input: {
	env: UserMeterEnv
	stableUserId: OwnerId
}): Effect.fn.Return<{ cleared: boolean }, unknown> {
	if (!userMeterNamespace(input.env)) {
		return { cleared: false }
	}
	return yield* runUserMeterRpc({
		env: input.env,
		stableUserId: input.stableUserId,
		operation: Effect.fn('account/deletion-state.operation')(function* (meter) {
			return yield* durableObject(
				'account/deletion-state.operation.clearDeleting',
				() => meter.clearDeleting(),
			).pipe(Effect.mapError(outboundCause))
		}),
	})
})

/**
 * Operator entry for {@link abortAccountDeleting}. Resolves `users.id` from
 * `stable_user_id` so admin tools never take the numeric D1 join key.
 */
export const abortAccountDeletingByStableUserId = Effect.fn(
	'account/deletion-state.abortAccountDeletingByStableUserId',
)(function* (input: {
	db: D1Database
	stableUserId: OwnerId
	now?: Date
	env: UserMeterEnv
}) {
	const userRow = yield* d1(
		'account/deletion-state.abortAccountDeletingByStableUserId.first',
		() =>
			input.db
				.prepare(
					`SELECT id
			FROM users
			WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.stableUserId)
				.first<{ id: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!userRow) {
		return yield* Effect.fail(new Error('User not found.'))
	}
	yield* abortAccountDeleting({
		db: input.db,
		dbUserId: userRow.id,
		now: input.now,
		env: input.env,
	})
})

export type MarkOrgDeletingResult = {
	leaseCount: number
	blockingLeases: Array<BlockingAccountWriteLease>
	/** True when this invocation wrote `orgs.deleting_at`. */
	created: boolean
	deletingAt: string
}

/**
 * Fence OwnerId writes under an org before soft-delete sweeps resources.
 * Sets `orgs.deleting_at`, then the org-id UserMeter tombstone.
 * {@link assertAccountWritableDb} treats a deleting/deleted org as
 * non-writable even when a live personal-user row shares the same id, so
 * leftover-tombstone heal cannot clear this fence while the org is fenced.
 */
export const markOrgDeleting = Effect.fn(
	'account/deletion-state.markOrgDeleting',
)(function* (input: {
	db: D1Database
	orgId: OwnerId
	now?: Date
	env: UserMeterEnv
}): Effect.fn.Return<MarkOrgDeletingResult, unknown> {
	const now = utcSqliteTimestamp(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
	)
	const createResult = yield* d1(
		'account/deletion-state.markOrgDeleting.run',
		() =>
			input.db
				.prepare(
					`UPDATE orgs
			SET deleting_at = ?, updated_at = ?
			WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
				)
				.bind(now, now, input.orgId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	const created = (createResult.meta.changes ?? 0) === 1
	const orgRow = yield* d1('account/deletion-state.markOrgDeleting.first', () =>
		input.db
			.prepare(
				`SELECT deleting_at
			FROM orgs
			WHERE id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.orgId)
			.first<{ deleting_at: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	const deletingAt = orgRow?.deleting_at
	if (!deletingAt) {
		return yield* Effect.fail(
			new Error('Organization could not be marked for deletion.'),
		)
	}

	invalidatePackageAppOwnerCache({ stableUserId: input.orgId })
	return yield* Effect.gen(function* () {
		const env = requireUserMeterEnv(input.env)
		const marked = yield* runUserMeterRpc({
			env,
			stableUserId: input.orgId,
			operation: Effect.fn('account/deletion-state.operation')(
				function* (meter) {
					return yield* durableObject(
						'account/deletion-state.operation.markDeleting',
						() => meter.markDeleting({ deletingAt }),
					).pipe(Effect.mapError(outboundCause))
				},
			),
		})
		return {
			leaseCount: marked.leaseCount,
			blockingLeases: marked.blockingLeases ?? [],
			created,
			deletingAt,
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				if (created) {
					yield* d1('account/deletion-state.markOrgDeleting.run', () =>
						input.db
							.prepare(
								`UPDATE orgs
					SET deleting_at = NULL, updated_at = ?
					WHERE id = ? AND deleting_at = ?${andLiveDeletedAtSql()}`,
							)
							.bind(now, input.orgId, deletingAt)
							.run(),
					).pipe(Effect.mapError(outboundCause))
					invalidatePackageAppOwnerCache({ stableUserId: input.orgId })
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

/**
 * Undo {@link markOrgDeleting} when org soft-delete aborts before cleanup.
 */
export const abortOrgDeleting = Effect.fn(
	'account/deletion-state.abortOrgDeleting',
)(function* (input: {
	db: D1Database
	orgId: OwnerId
	now?: Date
	env: UserMeterEnv
	expectedDeletingAt?: string
}) {
	const now = utcSqliteTimestamp(
		input.now ?? new Date(yield* Clock.currentTimeMillis),
	)
	if (input.expectedDeletingAt) {
		yield* d1('account/deletion-state.abortOrgDeleting.run', () =>
			input.db
				.prepare(
					`UPDATE orgs
				SET deleting_at = NULL, updated_at = ?
				WHERE id = ? AND deleting_at = ?${andLiveDeletedAtSql()}`,
				)
				.bind(now, input.orgId, input.expectedDeletingAt)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	} else {
		yield* d1('account/deletion-state.abortOrgDeleting.run', () =>
			input.db
				.prepare(
					`UPDATE orgs
				SET deleting_at = NULL, updated_at = ?
				WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(now, input.orgId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	}
	const env = requireUserMeterEnv(input.env)
	yield* runUserMeterRpc({
		env,
		stableUserId: input.orgId,
		operation: Effect.fn('account/deletion-state.operation')(function* (meter) {
			return yield* durableObject(
				'account/deletion-state.operation.clearDeleting',
				() =>
					meter.clearDeleting(
						input.expectedDeletingAt
							? { expectedDeletingAt: input.expectedDeletingAt }
							: undefined,
					),
			).pipe(Effect.mapError(outboundCause))
		}),
	})
	invalidatePackageAppOwnerCache({ stableUserId: input.orgId })
})

/**
 * OwnerIds may be a personal org (same id as `users.stable_user_id`) or a
 * team org (`orgs.id` with no users row). A soft-deleted or deleting person
 * must stay non-writable even while their personal org row is still live —
 * never treat a missing *live* users row as a team org when a tombstone
 * exists. A live person whose personal org (same id) is deleting/deleted is
 * also blocked so org soft-delete fencing cannot be cleared by leftover
 * UserMeter heal. Only OwnerIds with no users row at all use the live org
 * check alone (team orgs).
 */
export const assertAccountWritableDb = Effect.fn(
	'account/deletion-state.assertAccountWritableDb',
)(function* (db: D1Database, stableUserId: OwnerId) {
	// `stableUserId` is an OwnerId: a personal org id, a team org id, or (legacy
	// equal-id shape) a person id. Resolve the person by stable_user_id or
	// personal_org_id, and the org by id (or the person's personal_org_id).
	// Pre-Teams test DBs may lack `orgs`; treat that as no org row.
	// Remove when: no org still has the legacy equal-id shape (`orgs.id` equals the person's stable user id, #3053).
	const userStatement = db
		.prepare(
			`SELECT deleting_at, stable_user_id, personal_org_id
			 FROM users
			 WHERE (stable_user_id = ? OR personal_org_id = ?)
			   ${andLiveDeletedAtSql()}`,
		)
		.bind(stableUserId, stableUserId)
	const softDeletedPersonStatement = db
		.prepare(
			`SELECT 1 AS present
			FROM users
			WHERE (stable_user_id = ? OR personal_org_id = ?)
			  AND deleted_at IS NOT NULL`,
		)
		.bind(stableUserId, stableUserId)
	const orgStatement = db
		.prepare(`SELECT deleting_at, deleted_at FROM orgs WHERE id = ?`)
		.bind(stableUserId)

	const [row, orgOutcome] = yield* Effect.all(
		[
			d1('account/deletion-state.assertAccountWritableDb.first', () =>
				userStatement.first<{
					deleting_at: string | null
					stable_user_id: string
					personal_org_id: string | null
				}>(),
			).pipe(Effect.mapError(outboundCause)),
			Effect.matchEffect(
				d1('account/deletion-state.assertAccountWritableDb.first', () =>
					orgStatement.first<{
						deleting_at: string | null
						deleted_at: string | null
					}>(),
				).pipe(Effect.mapError(outboundCause)),
				{
					onSuccess: (org) =>
						Effect.sync(() => {
							return { org, orgsTableMissing: false }
						}),
					onFailure: Effect.fnUntraced(function* (error: unknown) {
						if (
							error instanceof Error &&
							/no such table:\s*orgs/i.test(error.message)
						) {
							return { org: null, orgsTableMissing: true }
						}
						return yield* Effect.fail(error)
					}),
				},
			),
		],
		{ concurrency: 'unbounded' },
	)
	let { org, orgsTableMissing } = orgOutcome

	if (row) {
		if (row.deleting_at)
			return yield* Effect.fail(new AccountDeletionInProgressError())
		const personalOrgId = row.personal_org_id?.trim() || row.stable_user_id
		if (!org && personalOrgId !== stableUserId && !orgsTableMissing) {
			org =
				(yield* d1('account/deletion-state.assertAccountWritableDb.first', () =>
					db
						.prepare(`SELECT deleting_at, deleted_at FROM orgs WHERE id = ?`)
						.bind(personalOrgId)
						.first<{
							deleting_at: string | null
							deleted_at: string | null
						}>(),
				).pipe(Effect.mapError(outboundCause))) ?? null
		}
		if (org && (org.deleted_at || org.deleting_at)) {
			return yield* Effect.fail(new AccountDeletionInProgressError())
		}
		return undefined
	}
	// Soft-deleted persons still have a users row; do not treat them as team
	// orgs via the live-org fallback below.
	const softDeletedPerson = yield* d1(
		'account/deletion-state.assertAccountWritableDb.first',
		() =>
			softDeletedPersonStatement.first<{
				present: number
			}>(),
	).pipe(Effect.mapError(outboundCause))
	if (softDeletedPerson) {
		return yield* Effect.fail(new AccountDeletionInProgressError())
	}
	if (orgsTableMissing || !org || org.deleted_at || org.deleting_at) {
		return yield* Effect.fail(new AccountDeletionInProgressError())
	}
})

/**
 * After dropping a leftover UserMeter tombstone, re-read D1. A deletion that
 * started in that window already wrote `users.deleting_at` and may have had
 * its DO fence cleared; restore that tombstone before failing closed. Otherwise
 * re-run {@link assertAccountWritableDb} (team orgs, soft-deleted persons,
 * personal-org fences).
 */
const assertAccountWritableAfterLeftoverTombstoneClear = Effect.fn(
	'account/deletion-state.assertAccountWritableAfterLeftoverTombstoneClear',
)(function* (input: {
	db: D1Database
	env: UserMeterEnv
	stableUserId: OwnerId
}) {
	// Lease / meter keys are OwnerIds (personal org id). Resolve the person by
	// stable_user_id or personal_org_id so distinct signup orgs restore the fence.
	const row = yield* d1(
		'account/deletion-state.assertAccountWritableAfterLeftoverTombstoneClear.first',
		() =>
			input.db
				.prepare(
					`SELECT deleting_at, personal_org_id, stable_user_id
			 FROM users
			 WHERE (stable_user_id = ? OR personal_org_id = ?)
			   ${andLiveDeletedAtSql()}`,
				)
				.bind(input.stableUserId, input.stableUserId)
				.first<{
					deleting_at: string | null
					personal_org_id: string | null
					stable_user_id: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	const deletingAt = row?.deleting_at
	if (deletingAt) {
		const meterOwnerId = ownerIdFromStored(
			row.personal_org_id?.trim() || row.stable_user_id,
		)
		yield* runUserMeterRpc({
			env: input.env,
			stableUserId: meterOwnerId,
			operation: Effect.fn('account/deletion-state.operation')(
				function* (meter) {
					return yield* durableObject(
						'account/deletion-state.operation.markDeleting',
						() => meter.markDeleting({ deletingAt }),
					).pipe(Effect.mapError(outboundCause))
				},
			),
		})
		return yield* Effect.fail(new AccountDeletionInProgressError())
	}
	yield* assertAccountWritableDb(input.db, input.stableUserId)
})

export const assertAccountWritable = Effect.fn(
	'account/deletion-state.assertAccountWritable',
)(function* (env: Env, stableUserId: OwnerId) {
	yield* assertAccountWritableDb(env.APP_DB, stableUserId)
})

/**
 * Live lease frames keyed by stable user id, propagated down the current
 * async call chain. Nested {@link withAccountWriteLease} calls for the same
 * user reuse the outer lease while its frame is still active instead of
 * paying another acquire/release round trip: the outer lease spans the nested
 * write, so deletion stays blocked for exactly as long as it does today. MCP
 * requests, app requests, job runs, and package invocations all take a lease
 * at their boundary, so before this reuse a single execute call that invoked
 * one package export paid for two full leases.
 *
 * Frames deactivate when the outer lease releases. Detached work (for
 * example fibers spawned inside `write`) inherits this Effect
 * context, and without the active flag it would keep skipping acquisition
 * after the lease row was already released.
 */
type AccountWriteLeaseFrame = { active: boolean }
const HeldAccountWriteLeases = Context.Reference<
	ReadonlyMap<string, AccountWriteLeaseFrame>
>('account/held-write-leases', { defaultValue: () => new Map() })

export const withAccountWriteLease = Effect.fn(
	'account/deletion-state.withAccountWriteLease',
)(function* <T>(input: {
	db: D1Database
	stableUserId: OwnerId
	holder?: string
	env: UserMeterEnv
	write: () => Effect.Effect<T, unknown>
}) {
	const heldLeases = yield* HeldAccountWriteLeases
	if (heldLeases.get(input.stableUserId)?.active) {
		return yield* Effect.suspend(input.write)
	}
	const frame: AccountWriteLeaseFrame = { active: true }
	const nextHeldLeases = new Map(heldLeases)
	nextHeldLeases.set(input.stableUserId, frame)
	return yield* acquireDoAccountWriteLeaseAndWrite({
		...input,
		env: requireUserMeterEnv(input.env),
		frame,
	}).pipe(
		Effect.provideService(HeldAccountWriteLeases, nextHeldLeases),
		Effect.ensuring(
			Effect.sync(() => {
				frame.active = false
			}),
		),
	)
})

const acquireDoAccountWriteLeaseAndWrite = Effect.fn(
	'account/deletion-state.acquireDoAccountWriteLeaseAndWrite',
)(function* <T>(input: {
	db: D1Database
	stableUserId: OwnerId
	holder?: string
	env: UserMeterEnv
	frame: AccountWriteLeaseFrame
	write: () => Effect.Effect<T, unknown>
}) {
	yield* assertAccountWritableDb(input.db, input.stableUserId)
	const lease: AccountWriteLease = {
		token: crypto.randomUUID(),
		stableUserId: input.stableUserId,
		holder: input.holder ?? 'unspecified',
		acquiredAt: utcSqliteTimestamp(new Date(yield* Clock.currentTimeMillis)),
	}
	const acquire = Effect.fn('account/deletion-state.acquire')(function* () {
		return yield* runUserMeterRpc({
			env: input.env,
			stableUserId: lease.stableUserId,
			operation: Effect.fn('account/deletion-state.operation')(
				function* (meter) {
					return yield* durableObject(
						'account/deletion-state.operation.acquireWriteLease',
						() =>
							meter.acquireWriteLease({
								token: lease.token,
								holder: lease.holder,
								acquiredAt: lease.acquiredAt,
							}),
					).pipe(Effect.mapError(outboundCause))
				},
			),
		})
	})
	let acquired = yield* acquire()
	if (!acquired.acquired) {
		// Live D1 + meter tombstone is a leftover fence (completed deletion
		// restored the tombstone; before random ids, the same email signed up
		// again with the same email-hash id). Re-check D1
		// before clearing so a deletion that started after the first acquire
		// keeps its tombstone, then re-check after the clear so a deletion that
		// landed in that window cannot acquire a write lease.
		yield* assertAccountWritableDb(input.db, input.stableUserId)
		yield* clearUserMeterDeletionTombstone({
			env: input.env,
			stableUserId: lease.stableUserId,
		})
		yield* assertAccountWritableAfterLeftoverTombstoneClear({
			db: input.db,
			env: input.env,
			stableUserId: lease.stableUserId,
		})
		acquired = yield* acquire()
	}
	if (!acquired.acquired) {
		return yield* Effect.fail(new AccountDeletionInProgressError())
	}
	// Releasing reports whether the lease row was still there, so one DO round
	// trip both proves the lease was held for the whole write and releases it.
	const release = Effect.fn('account/deletion-state.release')(function* () {
		return yield* runUserMeterRpc({
			env: input.env,
			stableUserId: lease.stableUserId,
			operation: Effect.fn('account/deletion-state.operation')(
				function* (meter) {
					return yield* durableObject(
						'account/deletion-state.operation.releaseWriteLease',
						() => meter.releaseWriteLease({ token: lease.token }),
					).pipe(Effect.mapError(outboundCause))
				},
			),
		})
	})
	// Without renewal the lease lapses, which is how a killed writer stops
	// blocking deletion. A failed renewal is retried on the next beat.
	const renew = runUserMeterRpc({
		env: input.env,
		stableUserId: lease.stableUserId,
		operation: (meter) =>
			durableObject('account/deletion-state.renewWriteLease', () =>
				meter.renewWriteLease({ token: lease.token }),
			).pipe(Effect.mapError(outboundCause)),
	}).pipe(
		Effect.catch(() => Effect.succeed({ renewed: true })),
		Effect.tap((renewed) =>
			Effect.sync(() => {
				if (!renewed.renewed) input.frame.active = false
			}),
		),
	)
	return yield* Effect.uninterruptibleMask((restore) =>
		Effect.gen(function* () {
			const heartbeat = yield* Effect.forkChild(
				Effect.scheduleFrom(
					renew,
					{ renewed: true },
					Schedule.fixed(accountWriteLeaseHeartbeatMs).pipe(
						Schedule.while(
							({ input }: { input: { renewed: boolean } }) => input.renewed,
						),
					),
				),
				{ startImmediately: true },
			)
			const written = yield* Effect.exit(restore(Effect.suspend(input.write)))
			yield* Fiber.interrupt(heartbeat)
			input.frame.active = false
			const released = yield* release()
			if (written._tag === 'Failure')
				return yield* Effect.failCause(written.cause)
			if (!released.released)
				return yield* Effect.fail(new AccountWriteLeaseLostError())
			return written.value
		}),
	)
})

export const listActiveAccountWriteLeases = Effect.fn(
	'account/deletion-state.listActiveAccountWriteLeases',
)(function* (
	env: UserMeterEnv,
	stableUserId: OwnerId,
): Effect.fn.Return<Array<ListedAccountWriteLease>, unknown> {
	const requiredEnv = requireUserMeterEnv(env)
	const leases: Array<ListedAccountWriteLease> = []
	let startAfter: string | null = null
	for (;;) {
		const page = yield* runUserMeterRpc({
			env: requiredEnv,
			stableUserId,
			operation: Effect.fn('account/deletion-state.operation')(
				function* (meter) {
					return yield* durableObject(
						'account/deletion-state.operation.listWriteLeases',
						() =>
							meter.listWriteLeases({
								pageSize: 500,
								startAfter,
							}),
					).pipe(Effect.mapError(outboundCause))
				},
			),
		})
		for (const lease of page.leases) {
			leases.push({
				token: lease.token,
				holder: lease.holder,
				acquired_at: lease.acquiredAt,
			})
		}
		if (!page.nextStartAfter) break
		startAfter = page.nextStartAfter
	}
	return leases
})

export const repairAccountWriteLease = Effect.fn(
	'account/deletion-state.repairAccountWriteLease',
)(function* (input: {
	db: D1Database
	stableUserId: OwnerId
	token: string
	expectedAcquiredAt: string
	repairedByUserId: string
	reason: string
	env: UserMeterEnv
}) {
	if (input.reason.trim().length < 10) {
		return yield* Effect.fail(
			new Error('Lease repair requires a detailed audit reason.'),
		)
	}
	const reason = input.reason.trim()
	const env = requireUserMeterEnv(input.env)
	const prepared = yield* runUserMeterRpc({
		env,
		stableUserId: input.stableUserId,
		operation: Effect.fn('account/deletion-state.operation')(function* (meter) {
			return yield* durableObject(
				'account/deletion-state.operation.prepareWriteLeaseRepair',
				() =>
					meter.prepareWriteLeaseRepair({
						token: input.token,
						expectedAcquiredAt: input.expectedAcquiredAt,
					}),
			).pipe(Effect.mapError(outboundCause))
		}),
	})
	if (prepared.prepared) {
		const now = utcSqliteTimestamp(
			new Date(yield* Clock.currentTimeMillis),
		)
		yield* insertOrVerifyDoRepairAudit({
			db: input.db,
			repairId: prepared.repairId,
			stableUserId: input.stableUserId,
			token: prepared.token,
			holder: prepared.holder,
			acquiredAt: prepared.acquiredAt,
			repairedByUserId: input.repairedByUserId,
			reason,
			now,
		})
		// Finalize DO lease; fail closed on transport errors (audit row persists for retry).
		yield* runUserMeterRpc({
			env,
			stableUserId: input.stableUserId,
			operation: Effect.fn('account/deletion-state.operation')(
				function* (meter) {
					return yield* durableObject(
						'account/deletion-state.operation.finalizeWriteLeaseRepair',
						() =>
							meter.finalizeWriteLeaseRepair({
								token: prepared.token,
								repairId: prepared.repairId,
								expectedAcquiredAt: prepared.acquiredAt,
							}),
					).pipe(Effect.mapError(outboundCause))
				},
			),
		})
		return { repaired: true as const, repairId: prepared.repairId }
	}
	// Lost-finalize retry: matching audit + absent DO lease → already repaired.
	const existingAudit = yield* findMatchingRepairAudit({
		db: input.db,
		stableUserId: input.stableUserId,
		token: input.token,
		expectedAcquiredAt: input.expectedAcquiredAt,
		repairedByUserId: input.repairedByUserId,
		reason,
	})
	if (existingAudit) {
		const stillHeld = yield* runUserMeterRpc({
			env,
			stableUserId: input.stableUserId,
			operation: Effect.fn('account/deletion-state.operation')(
				function* (meter) {
					return yield* durableObject(
						'account/deletion-state.operation.assertWriteLeaseHeld',
						() =>
							meter.assertWriteLeaseHeld({
								token: input.token,
							}),
					).pipe(Effect.mapError(outboundCause))
				},
			),
		})
		if (!stillHeld.held) {
			return { repaired: true as const, repairId: existingAudit.id }
		}
		return yield* Effect.fail(
			new Error('Active account write lease did not match repair request.'),
		)
	}
	return yield* Effect.fail(
		new Error('Active account write lease did not match repair request.'),
	)
})
