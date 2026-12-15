import { fileStoreRpc } from '#worker/files/client.ts'
import { fileRoomRpc } from '#worker/files/room-client.ts'
import { normalizeFileStorageQuota } from '#worker/files/quota.ts'
import {
	filesTransferFenceSeconds,
	type FilesTransferFence,
} from '#worker/files/transfer-fence.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { moveReviewedFileGrantsStatement } from './batch.ts'
import {
	filesWorkflowStepHeadroom,
	filesWorkflowStepLimit,
	reviewFilesInventory,
} from './files-inventory.ts'
import type { FilesTransferSelection } from './files-plan.ts'

type Inventory = Awaited<ReturnType<typeof reviewFilesInventory>>
type Checkpoint = Parameters<typeof reviewFilesInventory>[0]['checkpoint']

export type ReviewedFiles = {
	selection: FilesTransferSelection
	fingerprint: string
	packageFingerprint: string
}

export function filesTransferApply(input: {
	env: Env
	transferId: string
	fromOrgId: string
	toOrgId: string
	review: ReviewedFiles
	otherApplySteps?: number
	checkpoint: Checkpoint
}) {
	const { env, transferId } = input
	let usedSteps = input.otherApplySteps ?? 0
	let reservedSteps = filesWorkflowStepHeadroom
	const checkpoint: Checkpoint = (name, work) => {
		if (usedSteps >= filesWorkflowStepLimit - reservedSteps)
			throw new Error(
				'Files apply ran out of its staging step budget. Run a fresh transfer dry run.',
			)
		usedSteps++
		return input.checkpoint(name, work)
	}
	const db = env.APP_DB
	const source = ownerIdFromStored(input.fromOrgId)
	const target = ownerIdFromStored(input.toOrgId)
	const from = fileStoreRpc(env, source)
	const to = fileStoreRpc(env, target)
	const sourceFence: FilesTransferFence = { id: transferId, role: 'source' }
	const targetFence: FilesTransferFence = { id: transferId, role: 'target' }
	const inventory = (phase: 'Review' | 'Fenced' | 'Cutover') =>
		reviewFilesInventory({
			env,
			fromOrgId: source,
			toOrgId: target,
			selection: input.review.selection,
			stagedTransferId: phase === 'Cutover' ? transferId : undefined,
			otherApplySteps: input.otherApplySteps,
			checkpoint: (name, work) => checkpoint(`${phase} ${name}`, work),
		})
	const check = (evidence: Inventory) => {
		if (evidence.fingerprint !== input.review.fingerprint)
			throw new Error(
				'Files changed since review. Run a fresh transfer dry run.',
			)
	}
	const rooms = (evidence: Inventory) =>
		evidence.items.filter(({ collaboration }) => collaboration)
	const ownerFences = [
		{ owner: source, store: from, fence: sourceFence },
		{ owner: target, store: to, fence: targetFence },
	].toSorted((a, b) => a.owner.localeCompare(b.owner))

	return {
		async review() {
			const evidence = await inventory('Review')
			check(evidence)
			return evidence
		},
		async stage(evidence: Inventory) {
			reservedSteps += evidence.cleanupSteps
			await checkpoint('Record Files transfer attempt', async () => {
				await db
					.prepare(`INSERT INTO file_transfer_attempts (id, source_org_id, target_org_id, state, expires_at)
					VALUES (?, ?, ?, 'staging', unixepoch() + ?) ON CONFLICT(id) DO NOTHING`)
					.bind(transferId, source, target, filesTransferFenceSeconds)
					.run()
				return true
			})
			for (const { owner, store, fence } of ownerFences)
				if (
					!(await checkpoint(`Fence Files ${fence.role} store`, () =>
						withDeadline(
							{
								label: 'files.transfer.fence_store',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => store.transferAcquireFence(owner, fence),
						),
					))
				)
					throw new Error('Another operation holds the workspace Files fence.')
			for (const { id } of rooms(evidence))
				for (const { owner, fence } of ownerFences)
					if (
						!(await checkpoint(`Fence Files ${fence.role} room ${id}`, () =>
							withDeadline(
								{
									label: 'files.transfer.fence_room',
									timeoutMs: outboundTimeoutMs.durableObject,
								},
								() =>
									fileRoomRpc(env, owner, id).transferAcquireFence(
										owner,
										id,
										fence,
									),
							),
						))
					)
						throw new Error('Another operation holds a FileRoom fence.')
			check(await inventory('Fenced'))
			const selected = new Set(evidence.itemIds)
			for (const item of evidence.items)
				await checkpoint(`Stage Files item ${item.id}`, async () => {
					const staged = await withDeadline(
						{
							label: 'files.transfer.stage_item',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							to.transferStageItem({
								ownerId: target,
								source,
								transferId,
								fileId: item.id,
								expectedDigest: item.digest,
								detachFromParent:
									item.parentId !== undefined && !selected.has(item.parentId),
							}),
					)
					if (!staged.ok) throw new Error(staged.reason)
					await withDeadline(
						{
							label: 'files.transfer.prepare_source_item',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() => from.transferPrepareItem(source, sourceFence, item.id),
					)
					await withDeadline(
						{
							label: 'files.transfer.prepare_target_item',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							to.transferPrepareItem(
								target,
								targetFence,
								item.id,
								evidence.checkpointReservations[item.id],
							),
					)
					return staged
				})
			for (const { fileId, revision } of evidence.revisions) {
				const objects = revision.collaborationSha256
					? (['content', 'collaboration'] as const)
					: (['content'] as const)
				for (const object of objects)
					await checkpoint(
						`Copy Files ${object} ${fileId} ${revision.id}`,
						() =>
							withDeadline(
								{
									label: 'files.transfer.copy_object',
									timeoutMs: outboundTimeoutMs.durableObject,
								},
								() =>
									to.transferCopyObject({
										ownerId: target,
										fence: targetFence,
										source,
										fileId,
										revision,
										object,
									}),
							),
					)
				await checkpoint(`Stage Files revision ${fileId} ${revision.id}`, () =>
					withDeadline(
						{
							label: 'files.transfer.stage_revision',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							to.transferStageRevision({
								ownerId: target,
								transferId,
								fileId,
								revision,
							}),
					),
				)
			}
			for (const [index, batch] of evidence.roomBatches.entries())
				await checkpoint(`Stage Files room batch ${index + 1}`, async () => {
					await withDeadline(
						{
							label: 'files.transfer.install_record',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							fileRoomRpc(env, target, batch.fileId).transferInstallRecords({
								...batch,
								source,
								ownerId: target,
								transferId,
							}),
					)
					return true
				})
			const final = await inventory('Cutover')
			check(final)
			return final
		},
		cutover(evidence: Inventory, sourceSlug: string, now: string) {
			const shares = JSON.stringify(
				evidence.grantGuards.map(
					({ id, subjectId, resourceId, expiresAt, permissions }) => ({
						id,
						subjectId,
						resourceId,
						expiresAt,
						permissions,
					}),
				),
			)
			const items = JSON.stringify(evidence.itemIds)
			const sourceAccess = JSON.stringify([
				...evidence.itemIds,
				...evidence.ancestorIds,
			])
			const linked = JSON.stringify(
				evidence.items
					.filter(({ publicLink }) => publicLink)
					.map(({ id }) => id),
			)
			return [
				db
					.prepare(`INSERT INTO file_transfer_attempts (id, source_org_id, target_org_id, state)
					VALUES (?1, ?2, ?3, CASE WHEN
						EXISTS(SELECT 1 FROM file_transfer_attempts WHERE id=?1 AND source_org_id=?2 AND target_org_id=?3 AND state='staging' AND expires_at > unixepoch())
						AND COALESCE(
							(SELECT included_bytes FROM file_storage_quota_overrides WHERE org_id=?3),
							(SELECT included_bytes FROM file_storage_default_quota WHERE id=1),
							?4
						)=?5
						AND NOT EXISTS(
							SELECT 1 FROM grants g
							WHERE g.org_id=?2 AND g.resource_type='file' AND g.deleted_at IS NULL
							AND (g.expires_at IS NULL OR g.expires_at>?6)
							AND g.resource_id IN (SELECT value FROM json_each(?7))
							AND g.id NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?8))
						)
						AND NOT EXISTS(
							SELECT id, resource_id FROM invites
							WHERE org_id=?2 AND resource_type='file' AND kind='grant'
								AND status='pending' AND expires_at>?6
								AND resource_id IN (SELECT value FROM json_each(?9))
							EXCEPT SELECT json_extract(value,'$.id'), json_extract(value,'$.resourceId')
							FROM json_each(?10)
						)
						AND NOT EXISTS(
							SELECT json_extract(value,'$.id'), json_extract(value,'$.resourceId')
							FROM json_each(?10)
							EXCEPT SELECT id, resource_id FROM invites
							WHERE org_id=?2 AND resource_type='file' AND kind='grant'
								AND status='pending' AND expires_at>?6
								AND resource_id IN (SELECT value FROM json_each(?9))
						)
						AND NOT EXISTS(
							SELECT 1 FROM grants g
							WHERE g.org_id=?3 AND g.resource_type='file' AND g.deleted_at IS NULL
							AND (g.expires_at IS NULL OR g.expires_at>?6)
							AND g.resource_id IN (SELECT value FROM json_each(?9))
						)
						AND NOT EXISTS(
							SELECT 1 FROM json_each(?8) expected
							WHERE NOT EXISTS(
								SELECT 1 FROM grants g
								WHERE g.id=json_extract(expected.value,'$.id')
								AND g.org_id=?2 AND g.resource_type='file' AND g.deleted_at IS NULL
								AND g.resource_id=json_extract(expected.value,'$.resourceId')
								AND g.subject_type='user' AND g.subject_id=json_extract(expected.value,'$.subjectId')
								AND (g.expires_at IS NULL OR g.expires_at>?6)
								AND g.expires_at IS json_extract(expected.value,'$.expiresAt')
								AND (SELECT json_group_array(permission) FROM (
									SELECT permission FROM grant_permissions WHERE grant_id=g.id ORDER BY permission
								))=json_extract(expected.value,'$.permissions')
								AND EXISTS(
									SELECT 1 FROM org_memberships m JOIN users u ON u.stable_user_id=m.user_id
									WHERE m.org_id=?3 AND m.user_id=g.subject_id AND m.deleted_at IS NULL AND u.deleted_at IS NULL
										AND u.suspended_at IS NULL AND u.deleting_at IS NULL
								)
							)
						)
					THEN 'committed' ELSE 'invalid' END)
					ON CONFLICT(id) DO UPDATE SET state=excluded.state`)
					.bind(
						transferId,
						source,
						target,
						normalizeFileStorageQuota(Number(env.FILES_INCLUDED_BYTES ?? 0)),
						evidence.targetQuota,
						now,
						sourceAccess,
						shares,
						items,
						JSON.stringify(evidence.inviteGuards),
					),
				moveReviewedFileGrantsStatement(db, source, target, shares),
				db
					.prepare(`UPDATE file_public_root_aliases SET target_org_id=?
					WHERE target_org_id=? AND root_id IN (SELECT value FROM json_each(?))`)
					.bind(target, source, items),
				db
					.prepare(`INSERT INTO file_public_root_aliases (source_slug, root_id, target_org_id)
					SELECT ?, value, ? FROM json_each(?)`)
					.bind(sourceSlug.toLowerCase(), target, linked),
			]
		},
		async clean(evidence: Inventory) {
			const { checkpoint } = input
			const state = await checkpoint(
				'Conclude Files transfer attempt',
				async () => {
					await db
						.prepare(`UPDATE file_transfer_attempts SET state='aborted'
					WHERE id=? AND state='staging'`)
						.bind(transferId)
						.run()
					return (
						(
							await db
								.withSession('first-primary')
								.prepare('SELECT state FROM file_transfer_attempts WHERE id=?')
								.bind(transferId)
								.first<{ state: string }>()
						)?.state ?? null
					)
				},
			)
			if (!state) return
			for (const { id } of rooms(evidence))
				for (const { owner, fence } of ownerFences)
					await checkpoint(
						`Release Files ${fence.role} room ${id}`,
						async () => {
							await withDeadline(
								{
									label: 'files.transfer.release_room',
									timeoutMs: outboundTimeoutMs.durableObject,
								},
								() =>
									fileRoomRpc(env, owner, id).transferReleaseFence(
										owner,
										fence,
									),
							)
							return true
						},
					)
			for (const { id } of evidence.items)
				await checkpoint(`Discard Files item staging ${id}`, async () => {
					await withDeadline(
						{
							label: 'files.transfer.discard_item',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() => to.transferDiscardItem(target, targetFence, id),
					)
					return true
				})
			for (const { owner, store, fence } of ownerFences)
				await checkpoint(`Release Files ${fence.role} store`, async () => {
					await withDeadline(
						{
							label: 'files.transfer.release_store',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() => store.transferReleaseFence(owner, fence),
					)
					return true
				})
			if (state === 'aborted')
				for (const { fileId, revision } of evidence.revisions)
					await checkpoint(
						`Discard Files objects ${fileId} ${revision.id}`,
						async () => {
							await withDeadline(
								{
									label: 'files.transfer.discard_objects',
									timeoutMs: outboundTimeoutMs.durableObject,
								},
								() =>
									to.transferDiscardObjects(
										target,
										targetFence,
										fileId,
										revision.id,
										Boolean(revision.collaborationSha256),
									),
							)
							return true
						},
					)
		},
	}
}
