import { fileStoreRpc } from '#worker/files/client.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { planFilesTransfer, type FilesTransferSelection } from './files-plan.ts'

type Checkpoint = <T>(name: string, work: () => Promise<T>) => Promise<T>
type PlanInput = Parameters<typeof planFilesTransfer>[0]

async function collectPages<Row, Cursor>(
	checkpoint: Checkpoint,
	name: string,
	read: (cursor: Cursor | null) => Promise<{
		rows: Array<Row>
		nextCursor: Cursor | null
	}>,
	maxPages: number,
) {
	const rows: Array<Row> = []
	let cursor: Cursor | null = null
	for (let index = 0; index < maxPages; index++) {
		const page = await checkpoint(`${name} ${index + 1}`, () => read(cursor))
		rows.push(...page.rows)
		if (page.nextCursor === null) return { rows, complete: true }
		if (JSON.stringify(page.nextCursor) === JSON.stringify(cursor)) break
		cursor = page.nextCursor
	}
	return { rows, complete: false }
}

export async function reviewFilesInventory(input: {
	env: Env
	fromOrgId: string
	toOrgId: string
	selection: FilesTransferSelection
	checkpoint: Checkpoint
	maxPages?: number
	stagedTransferId?: string
}) {
	const { env, fromOrgId, toOrgId, checkpoint } = input
	const maxPages = input.maxPages ?? 256
	const from = ownerIdFromStored(fromOrgId)
	const to = ownerIdFromStored(toOrgId)
	const source = fileStoreRpc(env, from)
	const target = fileStoreRpc(env, to)
	const items = await collectPages(
		checkpoint,
		'Files source items',
		(cursor: string | null) =>
			withDeadline(
				{
					label: 'files.transfer.source_item_page',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				async () => {
					const page = await source.transferItemPage(from, cursor)
					return { rows: page.items, nextCursor: page.nextCursor }
				},
			),
		maxPages,
	)
	const revisions = await collectPages(
		checkpoint,
		'Files source revisions',
		(cursor: { fileId: string; revisionId: string } | null) =>
			withDeadline(
				{
					label: 'files.transfer.source_revision_page',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				async () => {
					const page = await source.transferRevisionPage(from, cursor)
					return { rows: page.revisions, nextCursor: page.nextCursor }
				},
			),
		maxPages,
	)
	const occupiedTargetIds = new Set<string>()
	const collisionPageSize = 32
	for (let index = 0; index < items.rows.length; index += collisionPageSize) {
		const fileIds = items.rows
			.slice(index, index + collisionPageSize)
			.map(({ id }) => id)
		const collisions = await checkpoint(
			`Files target collisions ${index / collisionPageSize + 1}`,
			() =>
				withDeadline(
					{
						label: 'files.transfer.target_collisions',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						target.transferCollisionIds(to, fileIds, input.stagedTransferId),
				),
		)
		for (const id of collisions) occupiedTargetIds.add(id)
	}
	const now = await checkpoint('Files inventory time', async () =>
		new Date().toISOString(),
	)
	const db = env.APP_DB
	const pageSize = 64
	const grants = await collectPages(
		checkpoint,
		'Files source shares',
		async (cursor: string | null) => {
			const { results } = await db
				.prepare(
					`SELECT g.*, COALESCE((SELECT json_group_array(p.permission)
						FROM grant_permissions p WHERE p.grant_id = g.id), '[]') AS transfer_permissions,
						EXISTS(SELECT 1 FROM org_memberships m
							JOIN users u ON u.stable_user_id = m.user_id${andLiveDeletedAtSql('u')}
							WHERE m.org_id = ? AND m.user_id = g.subject_id${andLiveDeletedAtSql('m')}
								AND u.suspended_at IS NULL AND u.deleting_at IS NULL)
							AS transfer_target_member
					FROM grants g WHERE g.org_id = ? AND g.resource_type = 'file'
						${andLiveDeletedAtSql('g')} AND (g.expires_at IS NULL OR g.expires_at > ?)
						AND g.id > ? ORDER BY g.id LIMIT ?`,
				)
				.bind(to, from, now, cursor ?? '', pageSize + 1)
				.all<{
					id: string
					resource_id: string
					subject_type: string
					subject_id: string
					expires_at: string | null
					transfer_permissions: string
					transfer_target_member: number
				}>()
			const rows = await Promise.all(
				results.slice(0, pageSize).map(async (row) => {
					const { transfer_permissions, transfer_target_member, ...grant } = row
					const permissions = (
						JSON.parse(transfer_permissions) as Array<string>
					).sort()
					return {
						id: grant.id,
						resourceId: grant.resource_id,
						subjectType: grant.subject_type,
						subjectId: grant.subject_id,
						active: true,
						targetMember: transfer_target_member === 1,
						permissions,
						expiresAt: grant.expires_at,
						digest: await sha256Hex(JSON.stringify([grant, permissions])),
					}
				}),
			)
			return {
				rows,
				nextCursor: results.length > pageSize ? rows.at(-1)!.id : null,
			}
		},
		maxPages,
	)
	const invites = await collectPages(
		checkpoint,
		'Files pending invites',
		async (cursor: string | null) => {
			const { results } = await db
				.prepare(
					`SELECT id, resource_id AS resourceId FROM invites
					WHERE org_id = ? AND resource_type = 'file' AND kind = 'grant'
					AND status = 'pending' AND expires_at > ? AND id > ?
					ORDER BY id LIMIT ?`,
				)
				.bind(from, now, cursor ?? '', pageSize + 1)
				.all<PlanInput['pendingInvites'][number]>()
			const rows = results.slice(0, pageSize)
			return {
				rows,
				nextCursor: results.length > pageSize ? rows.at(-1)!.id : null,
			}
		},
		maxPages,
	)
	const quota = await checkpoint('Files target quota', () =>
		withDeadline(
			{
				label: 'files.transfer.target_quota',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => target.transferQuota(to),
		),
	)
	const reviewed = await planFilesTransfer({
		fromOrgId,
		toOrgId,
		selection: input.selection,
		items: items.rows,
		revisions: revisions.rows,
		grants: grants.rows,
		pendingInvites: invites.rows,
		activeTargetMemberIds: new Set(
			grants.rows
				.filter(({ targetMember }) => targetMember)
				.map(({ subjectId }) => subjectId),
		),
		occupiedTargetIds,
		targetAvailableBytes: quota.availableBytes,
		inventoryComplete: [items, revisions, grants, invites].every(
			({ complete }) => complete,
		),
	})
	const guard = {
		targetQuota: quota.includedBytes,
		grantGuards: grants.rows.filter(({ id }) =>
			reviewed.mappedGrantIds.includes(id),
		),
	}
	const roomRecords: Array<{
		fileId: string
		key: string
		digest: string
	}> = []
	if (reviewed.fingerprint !== null) {
		for (const { id, collaboration } of reviewed.items) {
			if (!collaboration) continue
			const { fileRoomRpc } = await import('#worker/files/room.ts')
			const room = fileRoomRpc(env, from, id)
			const records = await collectPages(
				checkpoint,
				`Files collaboration ${id}`,
				(cursor: string | null) =>
					withDeadline(
						{
							label: 'files.transfer.room_review',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() => room.transferReviewRecord(from, id, cursor),
					),
				maxPages,
			)
			if (!records.complete) {
				reviewed.report.refusals.push({
					code: 'files_inventory_incomplete',
					subject: id,
					message: 'The collaboration evidence did not finish.',
				})
				return { ...reviewed, ...guard, fingerprint: null, roomRecords }
			}
			roomRecords.push(
				...records.rows.map((record) => ({ fileId: id, ...record })),
			)
		}
	}
	return {
		...reviewed,
		...guard,
		fingerprint:
			reviewed.fingerprint === null
				? null
				: await sha256Hex(
						JSON.stringify([
							'files-collaboration-v1',
							reviewed.fingerprint,
							roomRecords.map(({ fileId, key, digest }) => [
								fileId,
								key,
								digest,
							]),
						]),
					),
		roomRecords,
	}
}
