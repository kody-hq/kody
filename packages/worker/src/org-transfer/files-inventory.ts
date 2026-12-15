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

export const filesWorkflowStepLimit = 10_000
export const filesWorkflowStepHeadroom = 128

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
	otherApplySteps?: number
}) {
	const { env, fromOrgId, toOrgId } = input
	let inventorySteps = 0
	const checkpoint: Checkpoint = (name, work) => {
		inventorySteps++
		return input.checkpoint(name, work)
	}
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
			() => target.transferQuota(to, input.stagedTransferId),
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
		inviteGuards: invites.rows.filter(({ resourceId }) =>
			reviewed.itemIds.includes(resourceId),
		),
		grantGuards: grants.rows.filter(({ id }) =>
			reviewed.mappedGrantIds.includes(id),
		),
	}
	if (reviewed.fingerprint !== null) {
		const pending = new Set(
			await checkpoint('Files source pending uploads', () =>
				withDeadline(
					{
						label: 'files.transfer.pending_uploads',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => source.transferPendingFileIds(from),
				),
			),
		)
		for (const item of reviewed.items) {
			if (!pending.has(item.id)) continue
			reviewed.report.refusals.push({
				code: 'files_pending_upload',
				subject: item.id,
				message: `Finish the pending upload for "${item.name}" before rerunning the dry run.`,
			})
			reviewed.fingerprint = null
		}
	}
	const roomBatches: Array<{
		fileId: string
		records: Array<{ key: string; digest: string }>
	}> = []
	const checkpointReservations: Record<string, number> = {}
	let trashedRoomBytes = 0
	const roomCount = reviewed.items.filter(
		({ collaboration }) => collaboration,
	).length
	const cleanupSteps =
		3 + reviewed.items.length + 2 * roomCount + reviewed.revisions.length
	const stagingSteps =
		3 +
		reviewed.items.length +
		2 * roomCount +
		reviewed.revisions.reduce(
			(sum, { revision }) => sum + (revision.collaborationSha256 ? 3 : 2),
			0,
		)
	const projectedApplySteps = () =>
		(input.otherApplySteps ?? 0) +
		3 * inventorySteps +
		stagingSteps +
		roomBatches.length +
		cleanupSteps +
		filesWorkflowStepHeadroom
	const budgetExceeded = () => {
		reviewed.report.refusals.push({
			code: 'files_workflow_step_limit',
			message: `Files apply is projected to need at least ${projectedApplySteps()} workflow steps including cleanup and reserved headroom; the limit is ${filesWorkflowStepLimit}. Select fewer items and run another dry run.`,
		})
		return {
			...reviewed,
			...guard,
			fingerprint: null,
			roomBatches,
			checkpointReservations,
			cleanupSteps,
		}
	}
	if (reviewed.fingerprint !== null) {
		if (projectedApplySteps() > filesWorkflowStepLimit) return budgetExceeded()
		for (const { id, collaboration, trashedAt } of reviewed.items) {
			if (!collaboration) continue
			const { fileRoomRpc } = await import('#worker/files/room-client.ts')
			const room = fileRoomRpc(env, from, id)
			let cursor: string | null = null
			let complete = false
			let pendingCheckpoint = false
			for (let index = 0; index < maxPages; index++) {
				const page = await checkpoint(
					`Files collaboration ${id} ${index + 1}`,
					() =>
						withDeadline(
							{
								label: 'files.transfer.room_review',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => room.transferReviewRecord(from, id, cursor, !!trashedAt),
						),
				)
				pendingCheckpoint ||= page.pendingCheckpoint
				if (pendingCheckpoint && !trashedAt) {
					reviewed.report.refusals.push({
						code: 'files_pending_checkpoint',
						subject: id,
						message:
							'The file has uncheckpointed collaboration edits. Retry after the source room saves them.',
					})
					reviewed.fingerprint = null
					break
				}
				if (pendingCheckpoint) trashedRoomBytes += page.roomBytes
				if (page.checkpointBytes)
					checkpointReservations[id] = page.checkpointBytes
				if (page.rows.length)
					roomBatches.push({ fileId: id, records: page.rows })
				if (projectedApplySteps() > filesWorkflowStepLimit)
					return budgetExceeded()
				if (page.nextCursor === null) {
					complete = true
					break
				}
				if (page.nextCursor === cursor) break
				cursor = page.nextCursor
			}
			if (reviewed.fingerprint === null) break
			if (!complete) {
				reviewed.report.refusals.push({
					code: 'files_inventory_incomplete',
					subject: id,
					message: 'The collaboration evidence did not finish.',
				})
				return {
					...reviewed,
					...guard,
					fingerprint: null,
					roomBatches,
					checkpointReservations,
					cleanupSteps,
				}
			}
		}
	}
	const reservations = Object.entries(checkpointReservations)
	reviewed.report.bytes +=
		trashedRoomBytes + reservations.reduce((sum, [, bytes]) => sum + bytes, 0)
	if (
		reviewed.fingerprint !== null &&
		reviewed.report.bytes > quota.availableBytes
	) {
		reviewed.report.refusals.push({
			code: 'files_target_quota',
			message: `Files need ${reviewed.report.bytes} bytes but the destination has ${quota.availableBytes} bytes available.`,
		})
		reviewed.fingerprint = null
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
							roomBatches.flatMap(({ fileId, records }) =>
								records.map(({ key, digest }) => [fileId, key, digest]),
							),
							...reservations,
						]),
					),
		roomBatches,
		checkpointReservations,
		cleanupSteps,
	}
}
