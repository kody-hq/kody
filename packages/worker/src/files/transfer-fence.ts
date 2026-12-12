import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'

export type FilesTransferFence = {
	id: string
	role: 'source' | 'target'
}

export async function filesTransferState(
	db: D1Database,
	ownerId: OwnerId,
	fence: FilesTransferFence,
) {
	const orgColumn = fence.role === 'source' ? 'source_org_id' : 'target_org_id'
	const row = await db
		.withSession('first-primary')
		.prepare(
			`SELECT state FROM file_transfer_attempts WHERE id = ? AND ${orgColumn} = ?`,
		)
		.bind(fence.id, ownerId)
		.first<{ state: 'staging' | 'committed' | 'aborted' }>()
	if (!row)
		throw new Error('Files transfer attempt does not match this workspace.')
	return row.state
}
