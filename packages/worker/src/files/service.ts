import { getAppBaseUrl, getCanonicalAppBaseUrl } from '#worker/app-base-url.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import {
	patchWorkspacePresentation,
	readWorkspacePresentation,
	workspacePresentationMediaType,
	type presentationPatchSchema,
} from '#universal/workspace-presentation.ts'
import {
	workspaceWorkbookMediaType,
	type workbookPatchSchema,
} from '#universal/workspace-workbook.ts'
import { fileObjectReader } from './object-storage.ts'
import { validatePresentationTimeline } from './presentation-compute.ts'
import {
	fileCollaborationEnabled,
	fileEffectivePermissions,
} from './feature.ts'
import {
	fileTreeAccess,
	fileTreePermission,
	loadFileAncestors,
} from './tree-access.ts'
import { fileRoomRpc } from './room-client.ts'
import type { FileSessionProof } from './room.ts'
import type { CommentCommand } from '#universal/file-collaboration.ts'
import {
	fileAssetEtag,
	fileAssetEtagMatches,
	parseFileRange,
} from '#universal/file-assets.ts'
import { fileBlobKey } from './object-keys.ts'
import {
	type pagePatchSchema,
	PagePatchError,
	patchWorkspacePage,
	workspacePageMediaType,
	workspaceDirectoryMediaType,
} from '#universal/workspace-page.ts'
import type { z } from 'zod'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	requireMcpRequest,
	requireMcpUser,
} from '#mcp/capabilities/meta/require-user.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	authorizeSurface,
	checkPermission,
} from '#worker/authorization/authorize.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { grantCreatorAccess } from '#worker/orgs/creator-access.ts'
import {
	optionalOrgAuditWriter,
	recordCommittedOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import type {
	FileMetadata,
	fileCreateSchema,
	fileWriteSchema,
	fileManageSchema,
} from '#universal/files.ts'
import { fileStoreRpc } from './client.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const parentNotFound = 'Parent page or directory not found.'

async function fileOperation<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run()
	} catch (error) {
		if (
			error instanceof Error &&
			/^(This (workspace|file|write)|Too many incomplete uploads|Files may contain|File (contents must|not found|revision not found)|Invalid workspace page|Invalid directory|Parent page|Reordering existing blocks in a shared Page)/.test(
				error.message,
			)
		)
			throw new McpCallerError(error.message, { cause: error })
		throw error
	}
}

async function loadStoreAncestors(
	store: ReturnType<typeof fileStoreRpc>,
	ownerId: Parameters<typeof fileStoreRpc>[1],
	fileId: string,
) {
	if (typeof store.ancestors === 'function') {
		const chain = await withDeadline(
			{
				label: 'store.ancestors',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => store.ancestors(ownerId, fileId),
		)
		return new Map(chain.map((file) => [file.id, file]))
	}
	return loadFileAncestors(
		(id) =>
			withDeadline(
				{
					label: 'store.metadata',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => store.metadata(ownerId, id),
			),
		fileId,
	)
}

async function fileAccess(ctx: CapabilityContext) {
	requireMcpUser(ctx.callerContext)
	const request = requireMcpRequest(ctx.callerContext)
	if (!request.actor) throw new McpCallerError('Sign in to open files.')
	const access = await fileEffectivePermissions(ctx.env, request)
	const orgRead = checkPermission(access, 'file:read')
	return {
		request,
		access,
		orgRead,
		store: fileStoreRpc(ctx.env, request.org.id),
		canReadStorageUsage: access.permissions.has('file:read') && orgRead.allowed,
	}
}

/** Used bytes describe the whole workspace and require workspace-wide file:read. */
async function visibleStorageUsage({
	request,
	store,
	canReadStorageUsage,
}: Pick<
	Awaited<ReturnType<typeof fileAccess>>,
	'request' | 'store' | 'canReadStorageUsage'
>) {
	const storage = await store.storageUsage(request.org.id)
	return {
		...storage,
		usedBytes: canReadStorageUsage ? storage.usedBytes : null,
	}
}

export async function readStorageUsage(ctx: CapabilityContext) {
	// The same dispatch gate `fileList` passes.
	await authorizeSurface(
		{ env: ctx.env, request: ctx.callerContext.request },
		'file:read',
	)
	return visibleStorageUsage(await fileAccess(ctx))
}

async function scope(ctx: CapabilityContext, focusFileId?: string) {
	const { request, access, store, orgRead, canReadStorageUsage } =
		await fileAccess(ctx)
	const canRead =
		orgRead.allowed ||
		[...access.resourcePermissions].some(
			([key, permissions]) =>
				key.startsWith('file:') && permissions.has('file:read'),
		)
	const files = !canRead
		? new Map<string, FileMetadata>()
		: focusFileId
			? await loadStoreAncestors(store, request.org.id, focusFileId)
			: new Map(
					(
						await withDeadline(
							{
								label: 'store.list',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => store.list(request.org.id, true),
						)
					).map((file) => [file.id, file]),
				)
	const decide = (permission: OrgPermission, id?: string) => {
		if (!id || !permission.startsWith('file:'))
			return checkPermission(access, permission)
		if (!canRead && !orgRead.allowed) return orgRead
		return fileTreeAccess(access, files, permission, id)
	}
	const holds = (permission: OrgPermission, id?: string) =>
		decide(permission, id).allowed
	/** `notFound` names a missing `id`; a missing ancestor is always the parent. */
	const require = (
		permission: OrgPermission,
		id?: string,
		notFound = 'File not found.',
	) => {
		const decision = decide(permission, id)
		if (decision.allowed) return
		if ('error' in decision) throw decision.error
		throw new McpCallerError(
			decision.missing === 'file' ? notFound : parentNotFound,
		)
	}

	return {
		request,
		env: ctx.env,
		store,
		files,
		holds,
		canReadStorageUsage,
		require,
		accessFor: (id: string) => ({
			write: holds('file:write', id),
			comment: holds('file:comment', id) || holds('file:write', id),
			delete: holds('file:delete', id),
			manage_access: holds('file:manage_access', id),
		}),
	}
}

export async function listFiles(ctx: CapabilityContext, includeTrash = false) {
	const s = await scope(ctx)
	const files = Array.from(s.files.values()).filter(
		(file) =>
			(includeTrash || !file.trashedAt) && s.holds('file:read', file.id),
	)
	const storage = await visibleStorageUsage(s)
	return {
		files: files.map((file) => ({ ...file, access: s.accessFor(file.id) })),
		can_create: s.holds('file:create'),
		writes_enabled: storage.includedBytes > 0 || storage.external,
		storage,
	}
}
/** Lists readable Pages that link to a readable target. */
export async function listPageBacklinks(
	ctx: CapabilityContext,
	fileId: string,
	cursor?: string,
) {
	const s = await scope(ctx)
	s.require('file:read', fileId)
	const target = s.files.get(fileId)
	if (!target || target.trashedAt) throw new McpCallerError('File not found.')
	const readablePages = [...s.files.values()].filter(
		(file) =>
			file.mediaType === workspacePageMediaType &&
			!file.trashedAt &&
			s.holds('file:read', file.id),
	)
	const path = '/@' + s.request.org.slug + '/-/files'
	const { sourceIds, nextCursor } = await s.store.pageBacklinks(
		s.request.org.id,
		fileId,
		[
			...new Set(
				[
					getAppBaseUrl({
						env: ctx.env,
						requestUrl: ctx.callerContext.baseUrl,
					}),
					getCanonicalAppBaseUrl({ env: ctx.env }),
				].map((origin) => new URL(path, origin).href),
			),
		],
		readablePages.map(({ id }) => id),
		cursor,
	)

	// Permanent: a source can move or lose access while the store indexes Pages.
	const current = await scope(ctx)
	current.require('file:read', fileId)
	if (!current.files.has(fileId) || current.files.get(fileId)?.trashedAt)
		throw new McpCallerError('File not found.')
	const canSee = (id: string) => {
		const file = current.files.get(id)
		return !!file && !file.trashedAt && current.holds('file:read', id)
	}
	return {
		pages: sourceIds
			.filter(canSee)
			.map((id) => ({ id, name: current.files.get(id)!.name }))
			.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
		nextCursor: nextCursor && canSee(nextCursor) ? nextCursor : null,
	}
}

async function describeFile(
	s: Awaited<ReturnType<typeof scope>>,
	fileId: string,
	revisionId?: string,
) {
	s.require('file:read', fileId)
	const initial = s.files.get(fileId)
	const shouldFlush = Boolean(
		initial?.collaboration && initial.encoding !== 'base64',
	)
	const flushed = shouldFlush
		? await withDeadline(
				{
					label: 'file_room.flush_for_read',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					fileRoomRpc(s.env, s.request.org.id, fileId).flushForRead(
						s.request,
						fileId,
					),
			)
		: false
	let file =
		shouldFlush && flushed !== false
			? await s.store.metadata(s.request.org.id, fileId)
			: initial
	if (!file?.revisionId || file.trashedAt)
		throw new McpCallerError('File not found.')
	if (
		revisionId &&
		!file.revisions.some((revision) => revision.id === revisionId)
	) {
		const revision = await s.store.revision(
			s.request.org.id,
			fileId,
			revisionId,
		)
		if (!revision) throw new McpCallerError('File revision not found.')
		file = { ...file, revisions: [revision, ...file.revisions] }
	}

	return {
		file: { ...file, revisionId: revisionId ?? file.revisionId, content: '' },
		access: s.accessFor(fileId),
	}
}
export async function getFileAsset(
	ctx: CapabilityContext,
	fileId: string,
	revisionId?: string,
	rangeHeader?: string | null,
	head = false,
	ifNoneMatch?: string | null,
	ifRange?: string | null,
) {
	const s = await scope(ctx, fileId),
		descriptor = await describeFile(s, fileId, revisionId)
	const revision = descriptor.file.revisions.find(
		(item) => item.id === descriptor.file.revisionId,
	)
	if (!revision) throw new McpCallerError('File revision not found.')
	const etag = fileAssetEtag(revision.sha256)
	const notModified = fileAssetEtagMatches(ifNoneMatch ?? null, etag)
	if (notModified) {
		return {
			object: null,
			range: null,
			revision,
			etag,
			notModified: true,
			...descriptor,
		}
	}
	// A range of a newer revision must never complete an older cached part.
	const range =
		ifRange && ifRange !== etag
			? null
			: parseFileRange(rangeHeader ?? null, revision.bytes)
	const object =
		head || range === false
			? null
			: await fileObjectReader(ctx.env, s.request.org.id).get(
					fileBlobKey(s.request.org.id, fileId, revision.id),
					range ? { range } : undefined,
				)
	if (!head && range !== false && !object)
		throw new McpCallerError('File not found.')
	return { object, range, revision, etag, notModified: false, ...descriptor }
}
/**
 * Tells the file room about a read or save that went straight to the store.
 * Callers keep going when it fails: open viewers and the recent-people list
 * miss this one activity, and the room syncs to the stored file on its next
 * call. Await it, so a reader right after a save finds the room up to date.
 */
async function noteRoomActivity(
	s: Awaited<ReturnType<typeof scope>>,
	fileId: string,
	action: 'viewed' | 'edited',
) {
	if (!(await fileCollaborationEnabled(s.env, s.request))) return
	await withDeadline(
		{
			label: 'file_room.note_activity',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			fileRoomRpc(s.env, s.request.org.id, fileId).noteActivity(
				s.request,
				fileId,
				action,
			),
	)
}

/**
 * The room checks access again with live membership, so its denial must still
 * stop a read. Errors cross the Durable Object boundary as messages only.
 */
function isRoomAccessDenial(error: unknown) {
	return (
		error instanceof Error &&
		/^File (access was revoked|not found)\./.test(error.message)
	)
}

export async function getFile(
	ctx: CapabilityContext,
	fileId: string,
	revisionId?: string,
	{ streamBinary = false } = {},
) {
	const s = await scope(ctx, fileId)
	s.require('file:read', fileId)
	if (streamBinary && s.files.get(fileId)?.encoding === 'base64')
		return describeFile(s, fileId, revisionId)
	return {
		file: await fileOperation(async () => {
			const metadata = s.files.get(fileId)
			if (
				!revisionId &&
				metadata?.encoding !== 'base64' &&
				metadata?.mediaType !== 'application/vnd.kody.directory' &&
				(metadata?.collaboration ||
					(await fileCollaborationEnabled(ctx.env, s.request)))
			)
				return withDeadline(
					{
						label: 'file_room.read',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						fileRoomRpc(ctx.env, s.request.org.id, fileId).read(
							s.request,
							fileId,
						),
				)
			if (
				revisionId &&
				metadata?.collaboration &&
				metadata.encoding !== 'base64'
			)
				await withDeadline(
					{
						label: 'file_room.flush_for_read',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						fileRoomRpc(ctx.env, s.request.org.id, fileId).flushForRead(
							s.request,
							fileId,
						),
				)
			const file = await s.store.read(s.request.org.id, fileId, revisionId)
			if (!revisionId && s.request.credential.kind !== 'session')
				await noteRoomActivity(s, fileId, 'viewed').catch((error: unknown) => {
					if (isRoomAccessDenial(error)) throw error
					reportHandledError('get-file-note-activity', error)
				})
			return file
		}),
		access: s.accessFor(fileId),
	}
}
export async function writeFile(
	ctx: CapabilityContext,
	input: z.infer<typeof fileCreateSchema> | z.infer<typeof fileWriteSchema>,
) {
	const s = await scope(ctx, 'name' in input ? input.parent_id : input.file_id)
	const creating = 'name' in input
	if (creating) {
		if (input.parent_id) {
			s.require('file:read', input.parent_id, parentNotFound)
			s.require('file:write', input.parent_id, parentNotFound)
		} else {
			s.require('file:create')
		}
	} else {
		s.require('file:read', input.file_id)
		s.require('file:write', input.file_id)
		const enabled = await fileCollaborationEnabled(ctx.env, s.request)
		const metadata = await s.store.metadata(s.request.org.id, input.file_id)
		if (metadata?.collaboration && !enabled)
			throw new McpCallerError(
				'Collaboration is temporarily disabled. Your saved file is still available.',
			)
		if (
			metadata?.encoding !== 'base64' &&
			metadata?.mediaType !== 'application/vnd.kody.directory' &&
			(metadata?.collaboration ||
				(await fileCollaborationEnabled(ctx.env, s.request)))
		)
			return withAccountWriteLease({
				db: ctx.env.APP_DB,
				env: ctx.env,
				ownerId: s.request.org.id,
				holder: 'file-collaboration',
				write: () =>
					fileOperation(() =>
						withDeadline(
							{
								label: 'file_room.write',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								fileRoomRpc(ctx.env, s.request.org.id, input.file_id).write(
									s.request,
									input.file_id,
									input.write_id,
									input.base_revision_id,
									input.content,
								),
						),
					),
			})
	}
	return withAccountWriteLease({
		db: ctx.env.APP_DB,
		env: ctx.env,
		ownerId: s.request.org.id,
		holder: 'files',
		write: async () => {
			const result = await fileOperation(() =>
				s.store.write({
					ownerId: s.request.org.id,
					fileId: input.file_id,
					writeId: input.write_id,
					baseRevisionId: creating ? null : input.base_revision_id,
					content: input.content,
					actorId: s.request.actor!.userId,
					profileId: s.request.credential.profileId ?? null,
					author: s.request.actor!.username ?? 'Member',
					maxBytes: Number(ctx.env.FILES_INCLUDED_BYTES ?? 0),
					...(creating
						? {
								create: {
									name: input.name,
									mediaType: input.media_type,
									encoding: input.encoding,
									parentId: input.parent_id,
								},
							}
						: {}),
				}),
			)
			if (result.ok) {
				if (creating)
					await grantCreatorAccess({
						env: ctx.env,
						orgId: s.request.org.id,
						creatorUserId: s.request.actor!.userId,
						creatorProfileId: s.request.credential.profileId,
						neverRegrant: true,
						resources: [{ resourceType: 'file', resourceId: input.file_id }],
					})
				if (result.file.mediaType !== workspaceDirectoryMediaType)
					await noteRoomActivity(s, input.file_id, 'edited').catch(
						(error: unknown) =>
							reportHandledError('write-file-note-activity', error),
					)
				await recordCommittedOrgAuditEvent(
					optionalOrgAuditWriter(ctx.env, s.request),
					{
						orgId: s.request.org.id,
						action: creating ? 'file.create' : 'file.write',
						resourceType: 'file',
						resourceId: input.file_id,
						details: { revisionId: input.write_id },
					},
				)
			}
			return result
		},
	})
}
export async function deleteFile(ctx: CapabilityContext, fileId: string) {
	const s = await scope(ctx, fileId)
	s.require('file:delete', fileId)
	return withAccountWriteLease({
		db: ctx.env.APP_DB,
		env: ctx.env,
		ownerId: s.request.org.id,
		holder: 'files',
		write: async () => {
			const deleted = await fileOperation(() =>
				s.store.remove(s.request.org.id, fileId),
			)
			if (deleted)
				await recordCommittedOrgAuditEvent(
					optionalOrgAuditWriter(ctx.env, s.request),
					{
						orgId: s.request.org.id,
						action: 'file.delete',
						resourceType: 'file',
						resourceId: fileId,
					},
				)
			return { ok: true as const }
		},
	})
}

export async function previewFileMove(
	ctx: CapabilityContext,
	fileId: string,
	parentId: string | null,
) {
	const s = await scope(ctx)
	s.require('file:read', fileId)
	s.require('file:write', fileId)
	if (parentId) {
		s.require('file:read', parentId, parentNotFound)
		s.require('file:write', parentId, parentNotFound)
	} else s.require('file:create')
	const file = s.files.get(fileId)
	if (!file) throw new McpCallerError('File not found.')
	const chain = (id?: string | null) => {
		const values: Array<{ id: string; version: number; mode: string }> = []
		const seen = new Set<string>()
		while (id && !seen.has(id)) {
			seen.add(id)
			const item = s.files.get(id)
			if (!item) throw new McpCallerError(parentNotFound)
			values.push({
				id,
				version: item.metadataVersion ?? 0,
				mode: item.accessMode ?? 'inherit',
			})
			id = item.parentId
		}
		return values
	}
	const before = chain(file.parentId),
		after = chain(parentId)
	const differing = [
		...before.filter((item) => !after.some((next) => next.id === item.id)),
		...after.filter(
			(item) => !before.some((previous) => previous.id === item.id),
		),
	]
	const grants = differing.length
		? await ctx.env.APP_DB.prepare(
				`SELECT id,resource_id FROM grants WHERE org_id = ? AND resource_type = 'file' AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND resource_id IN (${differing.map(() => '?').join(',')})`,
			)
				.bind(
					s.request.org.id,
					new Date().toISOString(),
					...differing.map((item) => item.id),
				)
				.all<{ id: string; resource_id: string }>()
		: { results: [] }
	const epoch = await ctx.env.APP_DB.prepare(
		'SELECT access_epoch FROM orgs WHERE id = ? AND deleted_at IS NULL',
	)
		.bind(s.request.org.id)
		.first<{ access_epoch: number }>()
	const { sha256Hex } = await import('@kody-internal/shared/sha256.ts')
	return {
		changed:
			differing.some((item) => item.mode === 'restricted') ||
			grants.results.length > 0,
		token: await sha256Hex(
			new TextEncoder().encode(
				JSON.stringify({
					fileId,
					version: file.metadataVersion ?? 0,
					parentId,
					before,
					after,
					epoch: epoch?.access_epoch,
				}),
			),
		),
	}
}

export async function manageFile(
	ctx: CapabilityContext,
	input: z.infer<typeof fileManageSchema>,
) {
	const s = await scope(ctx)
	if (
		input.action === 'access' &&
		!(await fileCollaborationEnabled(ctx.env, s.request))
	)
		throw new McpCallerError('File collaboration is not enabled.')
	const permission =
		input.action === 'access'
			? 'file:manage_access'
			: input.action === 'trash' || input.action === 'restore'
				? 'file:delete'
				: 'file:write'
	s.require('file:read', input.file_id)
	s.require(permission, input.file_id)
	return withAccountWriteLease({
		db: ctx.env.APP_DB,
		env: ctx.env,
		ownerId: s.request.org.id,
		holder: 'files',
		write: async () => {
			const files = await s.store.list(s.request.org.id, true)
			const file = await fileOperation(() =>
				s.store.manage({
					ownerId: s.request.org.id,
					fileId: input.file_id,
					operationId: input.operation_id,
					expectedVersion: input.expected_version,
					action: input.action,
					name: input.name,
					parentId: input.parent_id,
					accessMode: input.access_mode,
					allowedIds: files
						.filter(
							(file) =>
								s.holds('file:read', file.id) && s.holds(permission, file.id),
						)
						.map((file) => file.id),
					writableParents: files
						.filter(
							(file) =>
								s.holds('file:read', file.id) && s.holds('file:write', file.id),
						)
						.map((file) => file.id),
					canCreate: s.holds('file:create'),
				}),
			)
			await recordCommittedOrgAuditEvent(
				optionalOrgAuditWriter(ctx.env, s.request),
				{
					orgId: s.request.org.id,
					action: 'file.' + input.action,
					resourceType: 'file',
					resourceId: input.file_id,
					details: { operationId: input.operation_id },
				},
			)
			return { file }
		},
	})
}

/** Applies presentation edits against the supplied base revision. */
export async function patchPresentation(
	ctx: CapabilityContext,
	input: z.infer<typeof presentationPatchSchema>,
) {
	const s = await scope(ctx, input.file_id)
	s.require('file:read', input.file_id)
	s.require('file:write', input.file_id)
	if (
		input.approve_audience_data !== undefined &&
		!s.accessFor(input.file_id).manage_access
	)
		throw new McpCallerError(
			'Management access is required to approve audience data.',
		)
	const { file } = await getFile(ctx, input.file_id, input.base_revision_id)
	if (file.mediaType !== workspacePresentationMediaType)
		throw new McpCallerError('This item is not a workspace presentation.')
	let content: string
	try {
		content = patchWorkspacePresentation(
			file.content,
			input.operations,
			input.timeline_html,
		)
		if (input.timeline_file || typeof input.timeline_html === 'string') {
			const deck = readWorkspacePresentation(content)
			let source = input.timeline_html ?? ''
			if (input.timeline_file) {
				const { file: timeline } = await getFile(
					ctx,
					input.timeline_file.fileId,
					input.timeline_file.revisionId,
				)
				if (timeline.mediaType !== 'text/html')
					throw new Error('The timeline file must be HTML.')
				source =
					timeline.encoding === 'base64'
						? new TextDecoder().decode(base64ToBytes(timeline.content))
						: timeline.content
			}
			const validated = await validatePresentationTimeline(
				input.file_id,
				source,
				deck.slides.map((slide) => slide.sceneId ?? slide.title),
			)
			deck.importDiagnostics = validated.presentation.importDiagnostics
			if (input.timeline_file) {
				if (validated.hasPrivateNotes)
					throw new Error(
						'Import the timeline asset with private speaker notes removed before attaching it.',
					)
				deck.timelineFile = input.timeline_file
				deck.timelineHtml = undefined
			} else deck.timelineHtml = validated.timelineHtml
			content = JSON.stringify(deck)
		}
		if (input.data_sources !== undefined) {
			for (const { fileId } of Object.values(input.data_sources)) {
				const source = await scope(ctx, fileId)
				source.require('file:read', fileId)
			}
			content = JSON.stringify({
				...readWorkspacePresentation(content),
				dataSources: input.data_sources,
				audienceData: undefined,
			})
		}
	} catch (error) {
		throw new McpCallerError(
			error instanceof Error ? error.message : 'Invalid presentation changes.',
		)
	}
	const audienceData = input.approve_audience_data
	if (audienceData) {
		const deck = readWorkspacePresentation(content)
		if (
			Object.keys(audienceData).some(
				(key) => !Object.hasOwn(deck.dataSources ?? {}, key),
			)
		)
			throw new McpCallerError(
				'An audience snapshot references an undeclared data source.',
			)
	}
	if (audienceData !== undefined && content === file.content) {
		await withDeadline(
			{
				label: 'service.approvePresentationAudienceData',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				fileRoomRpc(
					ctx.env,
					s.request.org.id,
					input.file_id,
				).approvePresentationAudienceData(
					s.request,
					input.file_id,
					input.base_revision_id,
					audienceData,
				),
		)
		return { ok: true as const, file }
	}
	const result = await writeFile(ctx, {
		file_id: input.file_id,
		write_id: input.write_id,
		base_revision_id: input.base_revision_id,
		content,
	})
	const revisionId = result.ok
		? (result.file.headVersion ?? result.file.revisionId)
		: undefined
	if (revisionId && audienceData !== undefined) {
		await withDeadline(
			{
				label: 'service.approvePresentationAudienceData',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				fileRoomRpc(
					ctx.env,
					s.request.org.id,
					input.file_id,
				).approvePresentationAudienceData(
					s.request,
					input.file_id,
					revisionId,
					audienceData,
				),
		)
	}
	return result
}

/** Applies workbook edits against the supplied base revision. */
export async function patchWorkbook(
	ctx: CapabilityContext,
	input: z.infer<typeof workbookPatchSchema>,
) {
	const s = await scope(ctx, input.file_id)
	s.require('file:read', input.file_id)
	s.require('file:write', input.file_id)
	const { file } = await getFile(ctx, input.file_id, input.base_revision_id)
	if (file.mediaType !== workspaceWorkbookMediaType)
		throw new McpCallerError('This item is not a workspace workbook.')
	const copy = input.copy_sheet_from
	const source = copy
		? (await getFile(ctx, copy.file_id, copy.revision_id)).file
		: null
	if (source && source.mediaType !== workspaceWorkbookMediaType)
		throw new McpCallerError('The source item is not a workspace workbook.')
	let content: string
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
		const { appCompute } = await import('#worker/app-compute-binding.ts')
		const result = await appCompute().patch(
			file.content,
			input,
			source?.content ?? null,
		)
		if (!result.ok) throw new McpCallerError(result.message)
		content = result.value
	} else if (
		typeof __KODY_ORIGIN_ENGINE_LOADER__ !== 'undefined' &&
		__KODY_ORIGIN_ENGINE_LOADER__
	) {
		const { workbookEngine } = await import('./origin-engine-loader.ts')
		const result = await workbookEngine().patch(
			file.content,
			input,
			source?.content ?? null,
		)
		if (!result.ok) throw new McpCallerError(result.message)
		content = result.value
	} else {
		try {
			const { applyWorkbookPatch } = await import('./workbook-patch.ts')
			content = await applyWorkbookPatch(
				file.content,
				input,
				source?.content ?? null,
			)
		} catch (error) {
			throw new McpCallerError(
				error instanceof Error ? error.message : 'Invalid workbook changes.',
			)
		}
	}
	return writeFile(ctx, {
		file_id: input.file_id,
		write_id: input.write_id,
		base_revision_id: input.base_revision_id,
		content,
	})
}

export async function patchPage(
	ctx: CapabilityContext,
	input: z.infer<typeof pagePatchSchema>,
) {
	const s = await scope(ctx, input.file_id)
	s.require('file:read', input.file_id)
	s.require('file:write', input.file_id)
	const rejected = async (message: string, operationIndex: number | null) => {
		const { file } = await getFile(ctx, input.file_id)
		if (file.mediaType !== workspacePageMediaType)
			throw new McpCallerError('This item is not a workspace page.')
		const currentRevisionId = file.headVersion ?? file.revisionId
		return {
			ok: false as const,
			code: 'invalid_patch' as const,
			message:
				currentRevisionId === input.base_revision_id
					? message
					: `${message} This batch was built on an older version; rebuild it from current and send it with current_revision_id as base_revision_id.`,
			operation_index: operationIndex,
			current_revision_id: currentRevisionId,
			current: file.content,
		}
	}
	// Read the declared base so retries produce the same payload, even after the write committed.
	const file = await getFile(ctx, input.file_id, input.base_revision_id).then(
		(result) => result.file,
		(error: unknown) => {
			if (
				error instanceof Error &&
				error.message === 'File revision not found.'
			)
				return null
			throw error
		},
	)
	if (!file)
		return rejected(
			'base_revision_id is not a version of this page. Use fileGet headVersion, or revisionId when headVersion is absent.',
			null,
		)
	if (file.mediaType !== workspacePageMediaType)
		throw new McpCallerError('This item is not a workspace page.')
	let content: string
	try {
		content = patchWorkspacePage(file.content, input.operations)
	} catch (error) {
		if (error instanceof PagePatchError)
			return rejected(error.message, error.operationIndex)
		throw error
	}
	return writeFile(ctx, {
		file_id: input.file_id,
		write_id: input.write_id,
		base_revision_id: input.base_revision_id,
		content,
	})
}

export async function getFileCollaboration(
	ctx: CapabilityContext,
	fileId: string,
	cursor?: string,
) {
	const s = await scope(ctx, fileId)
	s.require('file:read', fileId)
	if (!(await fileCollaborationEnabled(ctx.env, s.request)))
		throw new McpCallerError('File collaboration is not enabled.')
	return withDeadline(
		{ label: 'file_room.snapshot', timeoutMs: outboundTimeoutMs.durableObject },
		() =>
			fileRoomRpc(ctx.env, s.request.org.id, fileId).snapshot(
				s.request,
				fileId,
				cursor,
			),
	)
}
export async function getFileThreadComments(
	ctx: CapabilityContext,
	fileId: string,
	threadId: string,
	cursor?: string,
) {
	const s = await scope(ctx, fileId)
	s.require('file:read', fileId)
	if (!(await fileCollaborationEnabled(ctx.env, s.request)))
		throw new McpCallerError('File collaboration is not enabled.')
	return withDeadline(
		{
			label: 'file_room.thread_comments',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			fileRoomRpc(ctx.env, s.request.org.id, fileId).threadComments(
				s.request,
				fileId,
				threadId,
				cursor,
			),
	)
}

export async function commentOnFile(
	ctx: CapabilityContext,
	fileId: string,
	command: CommentCommand,
) {
	const s = await scope(ctx, fileId)
	s.require('file:read', fileId)
	if (!(await fileCollaborationEnabled(ctx.env, s.request)))
		throw new McpCallerError('File collaboration is not enabled.')
	return withAccountWriteLease({
		db: ctx.env.APP_DB,
		env: ctx.env,
		ownerId: s.request.org.id,
		holder: 'file-comments',
		write: () =>
			withDeadline(
				{
					label: 'file_room.comment',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					fileRoomRpc(ctx.env, s.request.org.id, fileId).comment(
						s.request,
						fileId,
						command,
					),
			),
	})
}
export async function connectFileCollaboration(
	ctx: CapabilityContext,
	fileId: string,
	sessionId: string,
	session: FileSessionProof,
	observe = false,
) {
	const s = await scope(ctx, fileId)
	s.require('file:read', fileId)
	if (!(await fileCollaborationEnabled(ctx.env, s.request)))
		throw new McpCallerError('File collaboration is not enabled.')
	return withDeadline(
		{
			label: 'file_room.open_session',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			fileRoomRpc(ctx.env, s.request.org.id, fileId).openSession(
				s.request,
				fileId,
				sessionId,
				session,
				observe,
			),
	)
}

export async function getFileHistory(
	ctx: CapabilityContext,
	fileId: string,
	cursor?: string,
) {
	const s = await scope(ctx, fileId)
	s.require('file:read', fileId)
	return s.store.history(s.request.org.id, fileId, cursor)
}
export async function listFileDirectory(
	ctx: CapabilityContext,
	parentId: string | null,
	cursor?: string,
) {
	const request = requireMcpRequest(ctx.callerContext)
	requireMcpUser(ctx.callerContext)
	const effective = await fileEffectivePermissions(ctx.env, request)
	const store = fileStoreRpc(ctx.env, request.org.id)
	const files = parentId
		? await loadStoreAncestors(store, request.org.id, parentId)
		: new Map<string, FileMetadata>()
	if (parentId) {
		const decision = fileTreeAccess(effective, files, 'file:read', parentId)
		if (!decision.allowed) {
			if ('error' in decision) throw decision.error
			throw new McpCallerError(parentNotFound)
		}
	}
	const page = await withDeadline(
		{
			label: 'store.directory_page',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => store.directoryPage(request.org.id, parentId, cursor),
	)
	for (const file of page.files) files.set(file.id, file)
	return {
		...page,
		files: page.files.filter((file) =>
			fileTreePermission(effective, files, 'file:read', file.id),
		),
	}
}

export async function applyFileLiveUpdate(
	ctx: CapabilityContext,
	fileId: string,
	operationId: string,
	update: string,
) {
	const s = await scope(ctx, fileId)
	s.require('file:write', fileId)
	if (!(await fileCollaborationEnabled(ctx.env, s.request)))
		throw new McpCallerError('File collaboration is not enabled.')
	return withDeadline(
		{ label: 'file_room.update', timeoutMs: outboundTimeoutMs.durableObject },
		() =>
			fileRoomRpc(ctx.env, s.request.org.id, fileId).update(
				s.request,
				fileId,
				operationId,
				update,
			),
	)
}

export async function setFileAgentPresence(
	ctx: CapabilityContext,
	fileId: string,
	presence: Parameters<ReturnType<typeof fileRoomRpc>['setAgentPresence']>[2],
) {
	const s = await scope(ctx, fileId)
	s.require('file:read', fileId)
	if (!(await fileCollaborationEnabled(ctx.env, s.request)))
		throw new McpCallerError('File collaboration is not enabled.')
	return withDeadline(
		{
			label: 'file_room.set_agent_presence',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			fileRoomRpc(ctx.env, s.request.org.id, fileId).setAgentPresence(
				s.request,
				fileId,
				presence,
			),
	)
}
