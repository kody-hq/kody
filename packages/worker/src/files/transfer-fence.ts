import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'

export type FilesTransferFence = {
	id: string
	role: 'source' | 'target'
}

export const filesTransferFenceSeconds = 24 * 60 * 60

export async function readFilesTransferAttempt(
	db: D1Database,
	ownerId: OwnerId,
	fence: FilesTransferFence,
) {
	const orgColumn = fence.role === 'source' ? 'source_org_id' : 'target_org_id'
	const session = db.withSession('first-primary')
	const row = await session
		.prepare(
			`SELECT state, expires_at AS expiresAt, expires_at <= unixepoch() AS expired FROM file_transfer_attempts WHERE id = ? AND ${orgColumn} = ?`,
		)
		.bind(fence.id, ownerId)
		.first<{
			state: 'staging' | 'committed' | 'aborted'
			expiresAt: number
			expired: number
		}>()
	if (!row)
		throw new Error('Files transfer attempt does not match this workspace.')
	if (row.state === 'staging' && row.expired) {
		const aborted = await session
			.prepare(
				`UPDATE file_transfer_attempts SET state = 'aborted'
			WHERE id = ? AND ${orgColumn} = ? AND state = 'staging' AND expires_at <= unixepoch()`,
			)
			.bind(fence.id, ownerId)
			.run()
		if (!aborted.meta.changes)
			return readFilesTransferAttempt(db, ownerId, fence)
		return {
			state: 'aborted' as const,
			expired: true,
			expiresAt: row.expiresAt,
		}
	}
	return {
		state: row.state,
		expired: Boolean(row.expired),
		expiresAt: row.expiresAt,
	}
}

export async function filesTransferState(
	db: D1Database,
	ownerId: OwnerId,
	fence: FilesTransferFence,
) {
	return (await readFilesTransferAttempt(db, ownerId, fence)).state
}
