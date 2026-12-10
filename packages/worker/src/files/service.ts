import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import {
	patchWorkspacePresentation,
	readWorkspacePresentation,
	workspacePresentationMediaType,
	type presentationPatchSchema,
} from '#universal/workspace-presentation.ts'
import {
	appendWorkbookLines,
	insertWorkbookLines,
	deleteWorkbookLines,
	patchWorkspaceWorkbook,
	fillWorkbookRange,
	randomizeWorkbookRange,
	removeWorkbookDuplicates,
	sortWorkbookRange,
	workbookCellNumber,
	workbookCellDate,
	workbookCellBoolean,
	type WorkbookCellUpdate,
	trimWorkbookWhitespace,
	clearWorkbookFormatting,
	readWorkspaceWorkbook,
	renameWorkbookSheet,
	deleteWorkbookSheet,
	duplicateWorkbookSheet,
	appendCopiedWorkbookSheet,
	createBlankWorkbookSheet,
	moveWorkbookSheet,
	setWorkbookSheetHidden,
	setWorkbookSheetTabColor,
	setWorkbookChart,
	setWorkbookNamedRange,
	setWorkbookPivot,
	summarizeWorkbookPivot,
	workbookPivotDetailRows,
	setWorkbookConditionalFormatRule,
	setWorkbookFreeze,
	setWorkbookFilterView,
	setWorkbookLineVisibility,
	setWorkbookLineGroup,
	setWorkbookMerges,
	resizeWorkbookColumn,
	resizeWorkbookRow,
	workspaceWorkbookMediaType,
	uniqueWorkbookSheetName,
	type workbookPatchSchema,
} from '#universal/workspace-workbook.ts'
import {
	applyWorkbookDataImport,
	splitWorkbookText,
	readWorkbookDelimitedRows,
	workbookSheetFromDelimitedRows,
	workbookSheetFromRows,
	workbookPivotResultsRows,
} from '#universal/workbook-csv.ts'
import {
	formatWorkbookValue,
	workbookColumnLabel,
} from '#universal/workbook-display.ts'
import { workbookFindPattern } from '#universal/workbook-find.ts'
import { parseDelimitedPreview } from '#universal/csv-preview.ts'
import {
	loadWorkbookSheetReferenceRewriter,
	loadWorkbookLineInsertionRewriter,
	loadWorkbookLineReferenceRewriter,
} from '#universal/workbook-sheet-references.ts'
import { fileObjectReader } from './object-storage.ts'
import {
	fileCollaborationEnabled,
	fileEffectivePermissions,
} from './feature.ts'
import {
	fileTreeAccess,
	fileTreePermission,
	loadFileAncestors,
} from './tree-access.ts'
import { fileRoomRpc, type FileSessionProof } from './room.ts'
import type { CommentCommand } from '#universal/file-collaboration.ts'
import { parseFileRange } from '#universal/file-assets.ts'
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
import { McpCallerError } from '#mcp/caller-error.ts'
import { checkPermission } from '#worker/authorization/authorize.ts'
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

async function scope(ctx: CapabilityContext, focusFileId?: string) {
	requireMcpUser(ctx.callerContext)
	const request = requireMcpRequest(ctx.callerContext)
	if (!request.actor) throw new McpCallerError('Sign in to open files.')
	const access = await fileEffectivePermissions(ctx.env, request)
	const store = fileStoreRpc(ctx.env, request.org.id)
	const orgRead = checkPermission(access, 'file:read')
	const canRead =
		orgRead.allowed ||
		[...access.resourcePermissions].some(
			([key, permissions]) =>
				key.startsWith('file:') && permissions.has('file:read'),
		)
	const files = !canRead
		? new Map<string, FileMetadata>()
		: focusFileId
			? await loadFileAncestors(
					(id) =>
						withDeadline(
							{
								label: 'store.metadata',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() => store.metadata(request.org.id, id),
						),
					focusFileId,
				)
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
		canReadStorageUsage: access.permissions.has('file:read') && orgRead.allowed,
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
	const storage = await s.store.storageUsage(s.request.org.id)
	return {
		files: files.map((file) => ({ ...file, access: s.accessFor(file.id) })),
		can_create: s.holds('file:create'),
		writes_enabled: storage.includedBytes > 0 || storage.external,
		storage: {
			...storage,
			usedBytes: s.canReadStorageUsage ? storage.usedBytes : null,
		},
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
		[new URL(path, getAppBaseUrl(ctx)).href],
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
	if (initial?.collaboration)
		await withDeadline(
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
	let file = initial?.collaboration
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
) {
	const s = await scope(ctx, fileId),
		descriptor = await describeFile(s, fileId, revisionId)
	const revision = descriptor.file.revisions.find(
		(item) => item.id === descriptor.file.revisionId,
	)
	if (!revision) throw new McpCallerError('File revision not found.')
	const range = parseFileRange(rangeHeader ?? null, revision.bytes)
	const object =
		head || range === false
			? null
			: await fileObjectReader(ctx.env, s.request.org.id).get(
					fileBlobKey(s.request.org.id, fileId, revision.id),
					range ? { range } : undefined,
				)
	if (!head && range !== false && !object)
		throw new McpCallerError('File not found.')
	return { object, range, revision, ...descriptor }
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
			if (revisionId && metadata?.collaboration)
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
			if (
				!revisionId &&
				s.request.credential.kind !== 'session' &&
				(await fileCollaborationEnabled(ctx.env, s.request))
			)
				await withDeadline(
					{
						label: 'file_room.note_activity',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						fileRoomRpc(ctx.env, s.request.org.id, fileId).noteActivity(
							s.request,
							fileId,
							'viewed',
						),
				)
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
				stableUserId: s.request.org.id,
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
		stableUserId: s.request.org.id,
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
				if (
					result.file.mediaType !== workspaceDirectoryMediaType &&
					(await fileCollaborationEnabled(ctx.env, s.request))
				)
					await withDeadline(
						{
							label: 'file_room.note_activity',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							fileRoomRpc(
								ctx.env,
								s.request.org.id,
								input.file_id,
							).noteActivity(s.request, input.file_id, 'edited'),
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
		stableUserId: s.request.org.id,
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
		stableUserId: s.request.org.id,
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
			const { importHyperFramesPresentation } =
				await import('./hyperframes-import.ts')
			const validated = await importHyperFramesPresentation(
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

async function workbookWriteIdPrefix(
	operation: string,
	input: { file_id: string; write_id: string },
	sheetId: string | null,
) {
	const { sha256Hex } = await import('@kody-internal/shared/sha256.ts')
	const seed = await sha256Hex(
		new TextEncoder().encode(
			JSON.stringify([operation, input.file_id, input.write_id, sheetId]),
		),
	)
	// Keep UUIDv8 IDs stable when the same write is retried.
	return (
		seed.slice(0, 8) +
		'-' +
		seed.slice(8, 12) +
		'-8' +
		seed.slice(13, 16) +
		'-8' +
		seed.slice(17, 20) +
		'-' +
		seed.slice(20, 24)
	)
}

async function replaceWorkbookText(
	content: string,
	options: NonNullable<z.infer<typeof workbookPatchSchema>['replace_text']>,
) {
	const workbook = readWorkspaceWorkbook(content)
	const sheets =
		options.scope === 'workbook'
			? workbook.sheets.filter(({ hidden }) => !hidden)
			: workbook.sheets.filter(({ id }) => id === options.sheet_id)
	if (!sheets.length) throw new Error('This sheet is no longer available.')
	const engine = options.regex ? (await import('re2js')).RE2JS : undefined
	const pattern = workbookFindPattern(
		options.query,
		{
			regex: options.regex,
			matchCase: options.match_case,
			matchEntireCell: options.match_entire_cell,
			all: true,
		},
		engine,
	)
	if (!pattern) throw new Error('Enter a valid search pattern.')
	const encoder = new TextEncoder()
	let replacementBytes = 0
	const updates = sheets.flatMap((sheet) => {
		let rows = sheet.rows
		let columns = sheet.columns
		if (options.scope === undefined || options.scope === 'range') {
			const top = rows.indexOf(options.first_row_id)
			const bottom = rows.indexOf(options.last_row_id)
			const left = columns.indexOf(options.first_column_id)
			const right = columns.indexOf(options.last_column_id)
			if (top < 0 || bottom < top || left < 0 || right < left)
				throw new Error('Choose a valid range on this sheet.')
			rows = rows.slice(top, bottom + 1)
			columns = columns.slice(left, right + 1)
		}
		const selectedRows = new Set(rows)
		const selectedColumns = new Set(columns)
		return Object.entries(sheet.cells).flatMap(([key, cell]) => {
			const [row_id, column_id] = key.split(':')
			if (
				!row_id ||
				!column_id ||
				!selectedRows.has(row_id) ||
				!selectedColumns.has(column_id)
			)
				return []
			const formula = cell.format !== 'text' && cell.input.startsWith('=')
			if (formula && !options.include_formulas) return []
			const input = pattern.replace(cell.input, options.replacement)
			if (input === cell.input) return []
			if (input.length > 65536)
				throw new Error('Replacement is too long for a cell.')
			replacementBytes += encoder.encode(input).byteLength
			if (replacementBytes > 65536)
				throw new Error('The replacement would exceed the workbook size limit.')
			return [
				{
					sheet_id: sheet.id,
					row_id,
					column_id,
					input,
					...(!formula && input.startsWith('=')
						? { format: 'text' as const }
						: {}),
				},
			]
		})
	})
	return patchWorkspaceWorkbook(content, updates)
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
	let content: string
	try {
		let base = file.content
		if (input.append_lines) {
			const workbook = readWorkspaceWorkbook(base)
			appendWorkbookLines(workbook, input.append_lines)
			base = JSON.stringify(workbook)
		}
		if (input.insert_lines) {
			const workbook = readWorkspaceWorkbook(base)
			const rewrite = await loadWorkbookLineInsertionRewriter()
			insertWorkbookLines(workbook, input.insert_lines, rewrite)
			base = JSON.stringify(workbook)
		}
		if (input.delete_lines) {
			const workbook = readWorkspaceWorkbook(base)
			const rewrite = await loadWorkbookLineReferenceRewriter()
			deleteWorkbookLines(workbook, input.delete_lines, rewrite)
			base = JSON.stringify(workbook)
		}
		if (input.import_data) {
			const data = input.import_data
			if (new TextEncoder().encode(data.text).byteLength > 65536)
				throw new Error('Choose a delimited text file under 64 KiB.')
			const values =
				data.custom_separator === undefined
					? readWorkbookDelimitedRows(data.text, data.delimiter)
					: parseDelimitedPreview(data.text, data.custom_separator)
			if (!values) throw new Error('The file contains an invalid quoted field.')
			if (!values.length) throw new Error('This file contains no rows.')
			const workbook = readWorkspaceWorkbook(base)
			const prefix = await workbookWriteIdPrefix(
				'workbook-import',
				input,
				data.placement === 'new-sheet' ? null : data.sheet_id,
			)
			const lineId = (axis: 'rows' | 'columns', index: number) =>
				prefix +
				(2 * index + Number(axis === 'columns')).toString(16).padStart(8, '0')
			const plainText = Boolean(data.plain_text)
			if (data.placement === 'new-sheet') {
				const taken = new Set(
					workbook.sheets.map(({ name }) => name.toLowerCase()),
				)
				workbook.sheets.push(
					workbookSheetFromDelimitedRows(
						values,
						uniqueWorkbookSheetName(data.sheet_name, taken),
						{ plainText, lineId, sheetId: prefix + 'ffffffff' },
					),
				)
				if (
					new TextEncoder().encode(JSON.stringify(workbook)).byteLength > 65536
				)
					throw new Error(
						'Adding this sheet would exceed the workbook size limit.',
					)
			} else {
				applyWorkbookDataImport(
					workbook,
					{
						sheetId: data.sheet_id,
						rowId: data.row_id,
						columnId: data.column_id,
						placement: data.placement,
						values,
						plainText,
					},
					lineId,
				)
			}
			base = JSON.stringify(workbook)
		}
		content =
			input.cells || input.dropdown
				? patchWorkspaceWorkbook(base, input.cells ?? [], input.dropdown)
				: base
		for (const [operation, range] of [
			['randomize', input.randomize_range],
			['trim', input.trim_whitespace],
			['replace', input.replace_text],
			['clear-formatting', input.clear_formatting],
			['deduplicate', input.remove_duplicates],
			['sort', input.sort_range],
			['split', input.split_text],
			['fill', input.fill_range],
		] as const) {
			if (!range) continue
			if (operation === 'replace') {
				content = await replaceWorkbookText(content, range)
				continue
			}
			const workbook = readWorkspaceWorkbook(content)
			const sheet = workbook.sheets.find(({ id }) => id === range.sheet_id)
			if (!sheet) throw new Error('This sheet is no longer available.')
			const top = sheet.rows.indexOf(range.first_row_id)
			const bottom = sheet.rows.indexOf(range.last_row_id)
			const left = sheet.columns.indexOf(range.first_column_id)
			const right = sheet.columns.indexOf(range.last_column_id)
			if (top < 0 || bottom < top || left < 0 || right < left)
				throw new Error('Choose a valid range on this sheet.')
			const bounds = { top, bottom, left, right }
			const columns = sheet.columns.slice(left, right + 1)
			let updates: Array<WorkbookCellUpdate>
			if (operation === 'trim' || operation === 'clear-formatting') {
				const rows = new Set(sheet.rows.slice(top, bottom + 1))
				const selectedColumns = new Set(columns)
				const keys = Object.keys(sheet.cells).filter((key) => {
					const [row, column] = key.split(':')
					return rows.has(row!) && selectedColumns.has(column!)
				})
				updates =
					operation === 'trim'
						? trimWorkbookWhitespace(sheet, keys)
						: clearWorkbookFormatting(sheet, keys)
			} else {
				if (operation === 'randomize' && top === bottom)
					throw new Error(
						'Choose a range with at least two rows on this sheet.',
					)
				if (
					operation === 'deduplicate' &&
					range.columns.some((id) => !columns.includes(id))
				)
					throw new Error('Choose matching columns inside the selected range.')
				if (
					operation === 'sort' &&
					range.rules.some(({ column }) => !columns.includes(column))
				)
					throw new Error('Choose sort columns inside the selected range.')
				const hasFormulas = Object.values(sheet.cells).some(
					(cell) => cell.format !== 'text' && cell.input.startsWith('='),
				)
				const computed = hasFormulas
					? await import('#universal/workbook-formulas.ts').then(
							({ calculateWorkbook }) => calculateWorkbook(workbook),
						)
					: undefined
				const isSpill = computed
					? (key: string) =>
							Boolean(
								computed.spillOrigin(sheet.id, key) ||
								computed.spillRange(sheet.id, key),
							)
					: undefined
				if (operation === 'fill') {
					updates = await fillWorkbookRange(
						sheet,
						bounds,
						range.direction,
						isSpill,
					)
				} else if (operation === 'split') {
					const split = splitWorkbookText(
						sheet,
						bounds,
						range.separator,
						isSpill,
					)
					if (!split)
						throw new Error('Choose a separator to split this selection.')
					if (!split.length)
						throw new Error('No cells in the selection contain that separator.')
					updates = split
				} else if (operation === 'deduplicate') {
					const result = await removeWorkbookDuplicates(
						sheet,
						bounds,
						range,
						(key) =>
							computed?.result(sheet.id, key) ??
							workbookCellNumber(sheet.cells[key]) ??
							workbookCellBoolean(sheet.cells[key]) ??
							computed?.(sheet.id, key) ??
							sheet.cells[key]?.input ??
							'',
						isSpill,
					)
					updates = result.updates
				} else if (operation === 'sort') {
					updates = await sortWorkbookRange(
						sheet,
						bounds,
						range,
						(key) =>
							computed?.number(sheet.id, key) ??
							workbookCellNumber(sheet.cells[key]) ??
							computed?.(sheet.id, key) ??
							sheet.cells[key]?.input ??
							'',
						isSpill,
					)
				} else {
					const { sha256Hex } = await import('@kody-internal/shared/sha256.ts')
					const seed = await sha256Hex(new TextEncoder().encode(input.write_id))
					// Keep retries on the same permutation for the same revision.
					let state = Number.parseInt(seed.slice(0, 8), 16) || 1
					const random = () => {
						state ^= state << 13
						state ^= state >>> 17
						state ^= state << 5
						return (state >>> 0) / 0x100000000
					}
					updates = await randomizeWorkbookRange(sheet, bounds, random, isSpill)
				}
			}
			content = patchWorkspaceWorkbook(
				content,
				updates.map(({ key, ...cell }) => {
					const [row_id, column_id] = key.split(':')
					return {
						...cell,
						sheet_id: sheet.id,
						row_id: row_id!,
						column_id: column_id!,
					}
				}),
			)
		}
		if (input.rename_sheet) {
			const workbook = readWorkspaceWorkbook(content)
			const rewriteReferences = await loadWorkbookSheetReferenceRewriter()
			if (
				renameWorkbookSheet(
					workbook,
					input.rename_sheet.sheet_id,
					input.rename_sheet.name,
					rewriteReferences,
				)
			)
				content = JSON.stringify(workbook)
		}
		if (input.add_sheet) {
			const { name, after_sheet_id } = input.add_sheet
			const workbook = readWorkspaceWorkbook(content)
			const after = after_sheet_id
				? workbook.sheets.findIndex(({ id }) => id === after_sheet_id)
				: workbook.sheets.length - 1
			if (after < 0) throw new Error('This sheet is no longer available.')
			const prefix = await workbookWriteIdPrefix(
				'workbook-add-sheet',
				input,
				after_sheet_id ?? null,
			)
			let next = 0
			const sheet = createBlankWorkbookSheet(
				workbook,
				() => prefix + (next++).toString(16).padStart(8, '0'),
			)
			if (name) {
				const names = new Set(
					workbook.sheets.map(({ name }) => name.toLowerCase()),
				)
				sheet.name = uniqueWorkbookSheetName(name, names)
			}
			workbook.sheets.splice(after + 1, 0, sheet)
			content = JSON.stringify(workbook)
			if (new TextEncoder().encode(content).byteLength > 65536)
				throw new Error(
					'Adding this sheet would exceed the workbook size limit.',
				)
		}
		if (input.duplicate_sheet) {
			const { sheet_id, name } = input.duplicate_sheet
			const workbook = readWorkspaceWorkbook(content)
			const index = workbook.sheets.findIndex(({ id }) => id === sheet_id)
			const source = workbook.sheets[index]
			if (!source) throw new Error('This sheet is no longer available.')
			const prefix = await workbookWriteIdPrefix(
				'workbook-duplicate',
				input,
				sheet_id,
			)
			let next = 0
			const copy = duplicateWorkbookSheet(
				source,
				() => prefix + (next++).toString(16).padStart(8, '0'),
			)
			const names = new Set(
				workbook.sheets.map(({ name }) => name.toLowerCase()),
			)
			copy.name = uniqueWorkbookSheetName(name ?? copy.name, names)
			workbook.sheets.splice(index + 1, 0, copy)
			content = JSON.stringify(workbook)
			if (new TextEncoder().encode(content).byteLength > 65536)
				throw new Error(
					'Adding this sheet would exceed the workbook size limit.',
				)
		}
		if (input.copy_sheet_from) {
			const { file_id, revision_id, sheet_id } = input.copy_sheet_from
			const { file: source } = await getFile(ctx, file_id, revision_id)
			if (source.mediaType !== workspaceWorkbookMediaType)
				throw new Error('The source item is not a workspace workbook.')
			const prefix = await workbookWriteIdPrefix(
				'workbook-copy-sheet',
				input,
				sheet_id,
			)
			let next = 0
			;({ content } = await appendCopiedWorkbookSheet(
				readWorkspaceWorkbook(content),
				readWorkspaceWorkbook(source.content),
				sheet_id,
				() => prefix + (next++).toString(16).padStart(8, '0'),
			))
		}
		if (input.move_sheet) {
			const workbook = readWorkspaceWorkbook(content)
			if (moveWorkbookSheet(workbook, input.move_sheet))
				content = JSON.stringify(workbook)
		}
		if (input.sheet_tab_color) {
			const workbook = readWorkspaceWorkbook(content)
			if (
				setWorkbookSheetTabColor(
					workbook,
					input.sheet_tab_color.sheet_id,
					input.sheet_tab_color.color,
				)
			)
				content = JSON.stringify(workbook)
		}
		if (input.sheet_visibility) {
			const workbook = readWorkspaceWorkbook(content)
			if (
				setWorkbookSheetHidden(
					workbook,
					input.sheet_visibility.sheet_id,
					input.sheet_visibility.hidden,
				)
			)
				content = JSON.stringify(workbook)
		}
		if (input.sheet_gridlines) {
			const workbook = readWorkspaceWorkbook(content)
			const { sheet_id, visible } = input.sheet_gridlines
			const sheet = workbook.sheets.find(({ id }) => id === sheet_id)
			if (!sheet) throw new Error('This sheet is no longer available.')
			sheet.hideGridlines = visible ? undefined : true
			content = JSON.stringify(workbook)
		}
		if (input.resize_column) {
			const workbook = readWorkspaceWorkbook(content)
			if (resizeWorkbookColumn(workbook, input.resize_column))
				content = JSON.stringify(workbook)
		}
		if (input.resize_row) {
			const workbook = readWorkspaceWorkbook(content)
			if (resizeWorkbookRow(workbook, input.resize_row))
				content = JSON.stringify(workbook)
		}
		if (input.freeze) {
			const workbook = readWorkspaceWorkbook(content)
			setWorkbookFreeze(workbook, input.freeze)
			content = JSON.stringify(workbook)
		}
		if (input.named_range) {
			const workbook = readWorkspaceWorkbook(content)
			if (setWorkbookNamedRange(workbook, input.named_range))
				content = JSON.stringify(workbook)
		}
		if (input.chart) {
			const workbook = readWorkspaceWorkbook(content)
			if (
				setWorkbookChart(
					workbook,
					input.chart.sheet_id,
					input.chart.chart_id,
					input.chart.chart,
				)
			)
				content = JSON.stringify(workbook)
		}
		if (input.pivot) {
			const workbook = readWorkspaceWorkbook(content)
			if (
				setWorkbookPivot(
					workbook,
					input.pivot.sheet_id,
					input.pivot.pivot_id,
					input.pivot.pivot,
				)
			)
				content = JSON.stringify(workbook)
		}
		for (const [output, selection] of [
			['snapshot', input.pivot_snapshot],
			['details', input.pivot_details],
		] as const) {
			if (!selection) continue
			const { sheet_id, pivot_id, name } = selection
			const workbook = readWorkspaceWorkbook(content)
			const source = workbook.sheets.find(({ id }) => id === sheet_id)
			const pivot = source?.pivots?.find(({ id }) => id === pivot_id)
			if (!source || !pivot)
				throw new Error('This pivot is no longer available.')
			const hasFormulas = Object.values(source.cells).some(
				(cell) => cell.format !== 'text' && cell.input.startsWith('='),
			)
			const computed = hasFormulas
				? await import('#universal/workbook-formulas.ts').then(
						({ calculateWorkbook }) => calculateWorkbook(workbook),
					)
				: undefined
			const numberFormat = Object.values(source.cells).some(
				(cell) => cell.numberFormatCode,
			)
				? (await import('@univerjs/core')).numfmt.format
				: undefined
			const number = (key: string) =>
				computed?.number(source.id, key) ??
				workbookCellNumber(source.cells[key])
			const display = (key: string) => {
				const cell = source.cells[key]
				return formatWorkbookValue(
					computed?.(source.id, key) ?? cell?.input ?? '',
					cell?.format ?? computed?.format(source.id, key),
					number(key),
					cell?.numberFormatCode,
					numberFormat,
				)
			}
			const date = (key: string, includeTime?: boolean) =>
				workbookCellDate(
					source.cells[key],
					number(key),
					source.cells[key]?.format ?? computed?.format(source.id, key),
					includeTime,
				)
			let rows: Parameters<typeof workbookSheetFromRows>[0]
			if (output === 'details') {
				rows = workbookPivotDetailRows(
					source,
					pivot,
					display,
					number,
					selection.row_labels,
					selection.column_labels,
					date,
				)
				if (rows.length < 2)
					throw new Error('No source rows match this pivot selection.')
			} else {
				const results = summarizeWorkbookPivot(
					source,
					pivot,
					display,
					number,
					date,
				)
				if (!results)
					throw new Error('Choose a pivot with a valid source range.')
				rows = workbookPivotResultsRows(
					pivot,
					results,
					(column) =>
						display(pivot.firstRow + ':' + column) ||
						'Column ' + workbookColumnLabel(source.columns.indexOf(column)),
				)
			}
			const prefix = await workbookWriteIdPrefix(
				output === 'details'
					? 'workbook-pivot-details'
					: 'workbook-pivot-snapshot',
				input,
				pivot_id,
			)
			const names = new Set(
				workbook.sheets.map(({ name }) => name.toLowerCase()),
			)
			workbook.sheets.push(
				workbookSheetFromRows(
					rows,
					uniqueWorkbookSheetName(
						name ?? (output === 'details' ? 'Pivot details' : 'Pivot results'),
						names,
					),
					{
						sheetId: prefix + 'ffffffff',
						formulaLikeText: true,
						lineId: (axis, index) =>
							prefix +
							(2 * index + Number(axis === 'columns'))
								.toString(16)
								.padStart(8, '0'),
					},
				),
			)
			content = JSON.stringify(workbook)
			if (new TextEncoder().encode(content).byteLength > 65536)
				throw new Error(
					'Adding this sheet would exceed the workbook size limit.',
				)
		}
		if (input.conditional_format) {
			const workbook = readWorkspaceWorkbook(content)
			const { sheet_id, rule_id, rule, placement } = input.conditional_format
			if (
				setWorkbookConditionalFormatRule(
					workbook,
					sheet_id,
					rule_id,
					rule,
					placement,
				)
			)
				content = JSON.stringify(workbook)
		}
		if (input.filter_view) {
			const workbook = readWorkspaceWorkbook(content)
			setWorkbookFilterView(workbook, input.filter_view)
			content = JSON.stringify(workbook)
		}
		if (input.line_visibility) {
			const workbook = readWorkspaceWorkbook(content)
			setWorkbookLineVisibility(workbook, input.line_visibility)
			content = JSON.stringify(workbook)
		}
		if (input.line_group) {
			const workbook = readWorkspaceWorkbook(content)
			setWorkbookLineGroup(workbook, input.line_group)
			content = JSON.stringify(workbook)
		}
		if (input.merge_cells) {
			const workbook = readWorkspaceWorkbook(content)
			setWorkbookMerges(workbook, input.merge_cells)
			content = JSON.stringify(workbook)
		}
		if (input.delete_sheet) {
			const workbook = readWorkspaceWorkbook(content)
			const rewriteReferences = await loadWorkbookSheetReferenceRewriter()
			deleteWorkbookSheet(
				workbook,
				input.delete_sheet.sheet_id,
				rewriteReferences,
			)
			content = JSON.stringify(workbook)
		}
	} catch (error) {
		throw new McpCallerError(
			error instanceof Error ? error.message : 'Invalid workbook changes.',
		)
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
		stableUserId: s.request.org.id,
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
		? await loadFileAncestors(
				(id) =>
					withDeadline(
						{
							label: 'store.metadata',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() => store.metadata(request.org.id, id),
					),
				parentId,
			)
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
