// soft-delete-read-filter: opt-out
import { runD1WithRetry } from '#worker/d1-retry.ts'
import type { AdminUserTarget } from './users-data.ts'

export const adminAccountDeletionStatuses = [
	'soft_deleted',
	'cleanup_incomplete',
] as const

// A zero-lifetime approval is a receipt, not a link. Its consumption
// timestamp identifies the exact tombstone written in the same batch.
export function adminCleanupStartedSql(user: 'u' | 'person') {
	return `EXISTS (
		SELECT 1 FROM admin_account_deletion_approvals a
		WHERE a.target_stable_user_id = ${user}.stable_user_id
		  AND a.consumed_at = ${user}.deleted_at
		  AND a.expires_at = a.created_at
	)`
}

export function adminCleanupReceiptStatement(
	db: D1Database,
	input: {
		targetStableUserId: string
		actorStableUserId: string
		deletedAt: string
	},
) {
	return db
		.prepare(
			`INSERT INTO admin_account_deletion_approvals (
				id, target_stable_user_id, requested_by_stable_user_id, created_at, expires_at, consumed_at
			) SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
		)
		.bind(
			crypto.randomUUID(),
			input.targetStableUserId,
			input.actorStableUserId,
			input.deletedAt,
			input.deletedAt,
			input.deletedAt,
		)
}

export async function loadAdminDeletedAccountStatus(
	db: D1Database,
	target: AdminUserTarget,
) {
	const match =
		target.stableUserId !== undefined
			? { column: 'u.stable_user_id', value: target.stableUserId }
			: target.email !== undefined
				? { column: 'u.email COLLATE NOCASE', value: target.email.trim() }
				: {
						column: 'u.username COLLATE NOCASE',
						value: target.username?.trim(),
					}
	if (!match.value) return null
	const row = await runD1WithRetry(() =>
		db
			.prepare(
				`SELECT u.stable_user_id, u.username, u.deleted_at,
			        ${adminCleanupStartedSql('u')} AS cleanup_started
			 FROM users u
			 WHERE ${match.column} = ? AND u.deleted_at IS NOT NULL`,
			)
			.bind(match.value)
			.first<{
				stable_user_id: string
				username: string
				deleted_at: string
				cleanup_started: number
			}>(),
	)
	if (!row) return null
	return {
		stableUserId: row.stable_user_id,
		handle: row.username,
		deletedAt: row.deleted_at,
		cleanupStatus: row.cleanup_started
			? ('cleanup_incomplete' as const)
			: ('soft_deleted' as const),
		handleReleased: false as const,
	}
}
