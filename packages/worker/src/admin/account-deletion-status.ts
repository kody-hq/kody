// soft-delete-read-filter: opt-out
import { runD1WithRetry } from '#worker/d1-retry.ts'
import type { AdminUserTarget } from './users-data.ts'

export const adminAccountDeletionStatuses = [
	'soft_deleted',
	'cleanup_incomplete',
] as const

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
			        EXISTS (
			            SELECT 1 FROM admin_account_deletion_approvals a
			            WHERE a.target_stable_user_id = u.stable_user_id
			        ) AS has_approval
			 FROM users u
			 WHERE ${match.column} = ? AND u.deleted_at IS NOT NULL`,
			)
			.bind(match.value)
			.first<{
				stable_user_id: string
				username: string
				deleted_at: string
				has_approval: number
			}>(),
	)
	if (!row) return null
	return {
		stableUserId: row.stable_user_id,
		handle: row.username,
		deletedAt: row.deleted_at,
		cleanupStatus: row.has_approval
			? ('cleanup_incomplete' as const)
			: ('soft_deleted' as const),
		handleReleased: false as const,
	}
}
