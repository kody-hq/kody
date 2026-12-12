import { fileIdSchema, type FileRevision } from '#universal/files.ts'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { z } from 'zod'

export const filesTransferSelectionSchema = z.union([
	z.literal('all'),
	z.object({ rootIds: z.array(fileIdSchema).min(1) }).strict(),
])

export type FilesTransferSelection = z.infer<
	typeof filesTransferSelectionSchema
>

export function combinedFilesFingerprint(
	packageFingerprint: string,
	fingerprint: string | null,
) {
	return sha256Hex(
		JSON.stringify(['org-transfer-files-v1', packageFingerprint, fingerprint]),
	)
}

type FileTransferItem = {
	id: string
	name: string
	parentId?: string
	mediaType: string
	collaboration?: boolean
	trashedAt?: string
	accessMode?: 'inherit' | 'restricted'
	revisionId?: string | null
	publicLink: boolean
	digest: string
}

type FileTransferGrant = {
	id: string
	resourceId: string
	subjectType: string
	subjectId: string
	active: boolean
	digest: string
}

type FileTransferRevision = {
	fileId: string
	revision: FileRevision
}

type FilesTransferFinding = {
	code:
		| 'files_root_not_found'
		| 'files_ancestor_required'
		| 'files_tree_invalid'
		| 'files_share_unmapped'
		| 'files_external_revision'
		| 'files_target_collision'
		| 'files_target_quota'
		| 'files_pending_upload'
		| 'files_pending_checkpoint'
		| 'files_inventory_incomplete'
		| 'files_workflow_step_limit'
	subject?: string
	message: string
}

function sortedByKey<T>(rows: ReadonlyArray<T>, key: (row: T) => string) {
	return rows.toSorted((a, b) => {
		const left = key(a)
		const right = key(b)
		return left < right ? -1 : left > right ? 1 : 0
	})
}

function orderedJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(orderedJson).join(',')}]`
	if (value && typeof value === 'object')
		return `{${sortedByKey(Object.entries(value), ([key]) => key)
			.filter(([, entry]) => entry !== undefined)
			.map(([key, entry]) => `${JSON.stringify(key)}:${orderedJson(entry)}`)
			.join(',')}}`
	return JSON.stringify(value)
}

export async function planFilesTransfer(input: {
	fromOrgId: string
	toOrgId: string
	selection: FilesTransferSelection
	items: ReadonlyArray<FileTransferItem>
	revisions: ReadonlyArray<FileTransferRevision>
	grants: ReadonlyArray<FileTransferGrant>
	pendingInvites: ReadonlyArray<{ id: string; resourceId: string }>
	activeTargetMemberIds: ReadonlySet<string>
	occupiedTargetIds: ReadonlySet<string>
	targetAvailableBytes: number
	inventoryComplete: boolean
}) {
	const { items, selection } = input
	const byId = new Map(items.map((item) => [item.id, item]))
	const children = new Map<string, Array<string>>()
	for (const { id, parentId } of items) {
		if (!parentId) continue
		const siblings = children.get(parentId)
		if (siblings) siblings.push(id)
		else children.set(parentId, [id])
	}
	const refusals: Array<FilesTransferFinding> = []
	if (!input.inventoryComplete)
		refusals.push({
			code: 'files_inventory_incomplete',
			message:
				'Files transfer inventory did not complete. Run a fresh dry run.',
		})
	const roots =
		selection === 'all' ? [] : [...new Set(selection.rootIds)].sort()
	const selected = new Set<string>()
	const queue = selection === 'all' ? [...byId.keys()] : [...roots]
	while (queue.length) {
		const id = queue.pop()!
		if (selected.has(id)) continue
		if (!byId.has(id)) {
			refusals.push({
				code: 'files_root_not_found',
				subject: id,
				message: 'The selected root is not in the source workspace.',
			})
			continue
		}
		selected.add(id)
		for (const child of children.get(id) ?? []) queue.push(child)
	}
	const activeShareResources = new Set(
		input.grants
			.filter((grant) => grant.active)
			.map((grant) => grant.resourceId),
	)
	const moved = sortedByKey(
		items.filter(({ id }) => selected.has(id)),
		({ id }) => id,
	)
	const ancestors = new Set<string>()
	for (const item of moved) {
		let cursor = item.parentId
		const visited = new Set([item.id])
		while (cursor) {
			const ancestor = byId.get(cursor)
			if (!ancestor || visited.has(cursor)) {
				refusals.push({
					code: 'files_tree_invalid',
					subject: item.id,
					message: `The parent chain for "${item.name}" is incomplete or cyclic.`,
				})
				break
			}
			visited.add(cursor)
			if (!selected.has(cursor)) {
				ancestors.add(cursor)
				if (
					ancestor.accessMode === 'restricted' ||
					ancestor.publicLink ||
					activeShareResources.has(cursor)
				) {
					refusals.push({
						code: 'files_ancestor_required',
						subject: cursor,
						message: `Include "${ancestor.name}" (${cursor}) to preserve inherited access for "${item.name}".`,
					})
					break
				}
			}
			cursor = ancestor.parentId
		}
		if (input.occupiedTargetIds.has(item.id))
			refusals.push({
				code: 'files_target_collision',
				subject: item.id,
				message: `The destination already has an item with the ID of "${item.name}".`,
			})
	}

	const revisions = sortedByKey(
		input.revisions.filter(({ fileId }) => selected.has(fileId)),
		({ fileId, revision }) => `${fileId}/${revision.id}`,
	)
	const revisionKeys = new Set(
		revisions.map(({ fileId, revision }) => `${fileId}/${revision.id}`),
	)
	for (const { id, name, revisionId } of moved) {
		if (revisionId && !revisionKeys.has(`${id}/${revisionId}`))
			refusals.push({
				code: 'files_inventory_incomplete',
				subject: id,
				message: `The current revision of "${name}" is missing from the Files inventory.`,
			})
	}
	let bytes = 0
	for (const { fileId, revision } of revisions) {
		bytes += revision.bytes + (revision.collaborationBytes ?? 0)
		if (revision.storageId)
			refusals.push({
				code: 'files_external_revision',
				subject: revision.id,
				message: `File ${fileId} has a revision stored on an external R2 or S3 provider; only managed storage can move.`,
			})
	}
	if (bytes > input.targetAvailableBytes)
		refusals.push({
			code: 'files_target_quota',
			message: `Files need ${bytes} bytes but the destination has ${input.targetAvailableBytes} bytes available.`,
		})

	const grants = sortedByKey(
		input.grants.filter(
			(grant) =>
				selected.has(grant.resourceId) || ancestors.has(grant.resourceId),
		),
		({ id }) => id,
	)
	const mappedGrantIds: Array<string> = []
	for (const { id, resourceId, subjectId, subjectType, active } of grants) {
		if (!active || !selected.has(resourceId)) continue
		if (subjectType === 'user' && input.activeTargetMemberIds.has(subjectId))
			mappedGrantIds.push(id)
		else
			refusals.push({
				code: 'files_share_unmapped',
				subject: id,
				message:
					subjectType === 'user'
						? 'The file share subject is not an active destination member.'
						: `Files transfer cannot move ${subjectType} shares.`,
			})
	}
	const pendingInvites = sortedByKey(
		input.pendingInvites.filter(({ resourceId }) => selected.has(resourceId)),
		({ id }) => id,
	)
	const report = {
		items: moved.length,
		folders: moved.filter(
			({ mediaType }) => mediaType === workspaceDirectoryMediaType,
		).length,
		trash: moved.filter(({ trashedAt }) => !!trashedAt).length,
		revisions: revisions.length,
		bytes,
		shares_mapped: mappedGrantIds.length,
		restrictions: moved.filter(({ accessMode }) => accessMode === 'restricted')
			.length,
		links_aliased: moved.filter(({ publicLink }) => publicLink).length,
		signed_urls_to_remint:
			'Signed asset URLs are not inventoried; remint any for moved files.',
		pending_invites: pendingInvites.length,
		refusals,
	}
	const fingerprint =
		refusals.length > 0
			? null
			: await sha256Hex(
					new TextEncoder().encode(
						orderedJson({
							version: 1,
							fromOrgId: input.fromOrgId,
							toOrgId: input.toOrgId,
							selection: selection === 'all' ? 'all' : roots,
							moved,
							ancestors: sortedByKey(
								[...ancestors].map((id) => byId.get(id)!),
								({ id }) => id,
							),
							revisions,
							grants,
							mappedGrantIds,
							pendingInvites,
							targetAvailableBytes: input.targetAvailableBytes,
						}),
					),
				)
	return {
		report,
		fingerprint,
		itemIds: moved.map(({ id }) => id),
		ancestorIds: [...ancestors].sort(),
		mappedGrantIds,
		items: moved,
		revisions,
		shareEvidence: grants,
	}
}
