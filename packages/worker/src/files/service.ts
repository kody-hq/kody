// effect-edge: account write lease callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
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

const parentNotFound = 'Parent page or directory not found.'

function fileOperation<T>(operation: Effect.Effect<T, unknown>) {
	return operation.pipe(
		Effect.catchCause((cause) => {
			const error = Cause.squash(cause)
			if (
				error instanceof Error &&
				/^(This (workspace|file|write)|Too many incomplete uploads|Files may contain|File (contents must|not found|revision not found)|Invalid workspace page|Invalid directory|Parent page)/.test(
					error.message,
				)
			)
				return Effect.fail(new McpCallerError(error.message, { cause: error }))
			return Effect.fail(error)
		}),
	)
}

const scope = Effect.fn('files.scope')(function* (
	ctx: CapabilityContext,
	focusFileId?: string,
) {
	requireMcpUser(ctx.callerContext)
	const request = requireMcpRequest(ctx.callerContext)
	if (!request.actor)
		return yield* Effect.fail(new McpCallerError('Sign in to open files.'))
	const access = yield* fileEffectivePermissions(ctx.env, request)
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
			? yield* loadFileAncestors(
					(id) =>
						durableObject('files.scope.metadata', () =>
							store.metadata(request.org.id, id),
						).pipe(Effect.mapError(outboundCause)),
					focusFileId,
				)
			: new Map(
					(yield* durableObject('files.scope.list', () =>
						store.list(request.org.id, true),
					).pipe(Effect.mapError(outboundCause))).map((file) => [
						file.id,
						file,
					]),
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
})

export const listFiles = Effect.fn('files.listFiles')(function* (
	ctx: CapabilityContext,
	includeTrash = false,
) {
	const s = yield* scope(ctx)
	const files = (yield* durableObject('files.listFiles.list', () =>
		s.store.list(s.request.org.id, includeTrash),
	).pipe(Effect.mapError(outboundCause))).filter((file) =>
		s.holds('file:read', file.id),
	)
	const storage = yield* durableObject('files.listFiles.storageUsage', () =>
		s.store.storageUsage(s.request.org.id),
	).pipe(Effect.mapError(outboundCause))
	return {
		files: files.map((file) => ({ ...file, access: s.accessFor(file.id) })),
		can_create: s.holds('file:create'),
		writes_enabled: storage.includedBytes > 0 || storage.external,
		storage: {
			...storage,
			usedBytes: s.canReadStorageUsage ? storage.usedBytes : null,
		},
	}
})
const describeFile = Effect.fn('files.describeFile')(function* (
	s: Effect.Success<ReturnType<typeof scope>>,
	fileId: string,
	revisionId?: string,
) {
	s.require('file:read', fileId)
	const initial = s.files.get(fileId)
	if (initial?.collaboration)
		yield* durableObject('files.describeFile.flushForRead', () =>
			fileRoomRpc(s.env, s.request.org.id, fileId).flushForRead(
				s.request,
				fileId,
			),
		).pipe(Effect.mapError(outboundCause))
	let file = initial?.collaboration
		? yield* durableObject('files.describeFile.metadata', () =>
				s.store.metadata(s.request.org.id, fileId),
			).pipe(Effect.mapError(outboundCause))
		: initial
	if (!file?.revisionId || file.trashedAt)
		return yield* Effect.fail(new McpCallerError('File not found.'))
	if (
		revisionId &&
		!file.revisions.some((revision) => revision.id === revisionId)
	) {
		const revision = yield* durableObject('files.describeFile.revision', () =>
			s.store.revision(s.request.org.id, fileId, revisionId),
		).pipe(Effect.mapError(outboundCause))
		if (!revision)
			return yield* Effect.fail(new McpCallerError('File revision not found.'))
		file = { ...file, revisions: [revision, ...file.revisions] }
	}

	return {
		file: { ...file, revisionId: revisionId ?? file.revisionId, content: '' },
		access: s.accessFor(fileId),
	}
})
export const getFileAsset = Effect.fn('files.getFileAsset')(function* (
	ctx: CapabilityContext,
	fileId: string,
	revisionId?: string,
	rangeHeader?: string | null,
	head = false,
) {
	const s = yield* scope(ctx, fileId),
		descriptor = yield* describeFile(s, fileId, revisionId)
	const revision = descriptor.file.revisions.find(
		(item) => item.id === descriptor.file.revisionId,
	)
	if (!revision)
		return yield* Effect.fail(new McpCallerError('File revision not found.'))
	const range = parseFileRange(rangeHeader ?? null, revision.bytes)
	const object =
		head || range === false
			? null
			: yield* fileObjectReader(ctx.env, s.request.org.id).get(
					fileBlobKey(s.request.org.id, fileId, revision.id),
					range ? { range } : undefined,
				)
	if (!head && range !== false && !object)
		return yield* Effect.fail(new McpCallerError('File not found.'))
	return { object, range, revision, ...descriptor }
})
export const getFile = Effect.fn('files.getFile')(function* (
	ctx: CapabilityContext,
	fileId: string,
	revisionId?: string,
	{ streamBinary = false } = {},
) {
	const s = yield* scope(ctx, fileId)
	s.require('file:read', fileId)
	if (streamBinary && s.files.get(fileId)?.encoding === 'base64')
		return yield* describeFile(s, fileId, revisionId)
	return {
		file: yield* fileOperation(
			Effect.gen(function* () {
				const metadata = s.files.get(fileId)
				if (
					!revisionId &&
					metadata?.encoding !== 'base64' &&
					metadata?.mediaType !== 'application/vnd.kody.directory' &&
					(metadata?.collaboration ||
						(yield* fileCollaborationEnabled(ctx.env, s.request)))
				)
					return yield* durableObject('files.getFile.read', () =>
						fileRoomRpc(ctx.env, s.request.org.id, fileId).read(
							s.request,
							fileId,
						),
					).pipe(Effect.mapError(outboundCause))
				if (revisionId && metadata?.collaboration)
					yield* durableObject('files.getFile.flushForRead', () =>
						fileRoomRpc(ctx.env, s.request.org.id, fileId).flushForRead(
							s.request,
							fileId,
						),
					).pipe(Effect.mapError(outboundCause))
				const file = yield* durableObject('files.getFile.read', () =>
					s.store.read(s.request.org.id, fileId, revisionId),
				).pipe(Effect.mapError(outboundCause))
				if (
					!revisionId &&
					s.request.credential.kind !== 'session' &&
					(yield* fileCollaborationEnabled(ctx.env, s.request))
				)
					yield* durableObject('files.getFile.noteActivity', () =>
						fileRoomRpc(ctx.env, s.request.org.id, fileId).noteActivity(
							s.request,
							fileId,
							'viewed',
						),
					).pipe(Effect.mapError(outboundCause))
				return file
			}),
		),
		access: s.accessFor(fileId),
	}
})
export const writeFile = Effect.fn('files.writeFile')(function* (
	ctx: CapabilityContext,
	input: z.infer<typeof fileCreateSchema> | z.infer<typeof fileWriteSchema>,
) {
	const s = yield* scope(ctx, 'name' in input ? input.parent_id : input.file_id)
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
		const enabled = yield* fileCollaborationEnabled(ctx.env, s.request)
		const metadata = yield* durableObject('files.writeFile.metadata', () =>
			s.store.metadata(s.request.org.id, input.file_id),
		).pipe(Effect.mapError(outboundCause))
		if (metadata?.collaboration && !enabled)
			return yield* Effect.fail(
				new McpCallerError(
					'Collaboration is temporarily disabled. Your saved file is still available.',
				),
			)
		if (
			metadata?.encoding !== 'base64' &&
			metadata?.mediaType !== 'application/vnd.kody.directory' &&
			(metadata?.collaboration ||
				(yield* fileCollaborationEnabled(ctx.env, s.request)))
		)
			return yield* legacy('files.writeFile.withAccountWriteLease', () =>
				withAccountWriteLease({
					db: ctx.env.APP_DB,
					env: ctx.env,
					stableUserId: s.request.org.id,
					holder: 'file-collaboration',
					write: () =>
						runEdge(
							durableObject('files.writeFile.write', () =>
								fileRoomRpc(ctx.env, s.request.org.id, input.file_id).write(
									s.request,
									input.file_id,
									input.write_id,
									input.base_revision_id,
									input.content,
								),
							).pipe(Effect.mapError(outboundCause)),
						),
				}),
			)
	}
	return yield* legacy('files.writeFile.withAccountWriteLease', () =>
		withAccountWriteLease({
			db: ctx.env.APP_DB,
			env: ctx.env,
			stableUserId: s.request.org.id,
			holder: 'files',
			write: () =>
				runEdge(
					Effect.gen(function* () {
						const result = yield* fileOperation(
							durableObject('files.writeFile.write', () =>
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
							).pipe(Effect.mapError(outboundCause)),
						)
						if (result.ok) {
							if (creating)
								yield* legacy('files.writeFile.grantCreatorAccess', () =>
									grantCreatorAccess({
										env: ctx.env,
										orgId: s.request.org.id,
										creatorUserId: s.request.actor!.userId,
										creatorProfileId: s.request.credential.profileId,
										neverRegrant: true,
										resources: [
											{ resourceType: 'file', resourceId: input.file_id },
										],
									}),
								)
							if (
								result.file.mediaType !== workspaceDirectoryMediaType &&
								(yield* fileCollaborationEnabled(ctx.env, s.request))
							)
								yield* durableObject('files.writeFile.noteActivity', () =>
									fileRoomRpc(
										ctx.env,
										s.request.org.id,
										input.file_id,
									).noteActivity(s.request, input.file_id, 'edited'),
								).pipe(Effect.mapError(outboundCause))
							yield* legacy(
								'files.writeFile.recordCommittedOrgAuditEvent',
								() =>
									recordCommittedOrgAuditEvent(
										optionalOrgAuditWriter(ctx.env, s.request),
										{
											orgId: s.request.org.id,
											action: creating ? 'file.create' : 'file.write',
											resourceType: 'file',
											resourceId: input.file_id,
											details: { revisionId: input.write_id },
										},
									),
							)
						}
						return result
					}),
				),
		}),
	)
})
export const deleteFile = Effect.fn('files.deleteFile')(function* (
	ctx: CapabilityContext,
	fileId: string,
) {
	const s = yield* scope(ctx, fileId)
	s.require('file:delete', fileId)
	return yield* legacy('files.deleteFile.withAccountWriteLease', () =>
		withAccountWriteLease({
			db: ctx.env.APP_DB,
			env: ctx.env,
			stableUserId: s.request.org.id,
			holder: 'files',
			write: () =>
				runEdge(
					Effect.gen(function* () {
						const deleted = yield* fileOperation(
							durableObject('files.deleteFile.remove', () =>
								s.store.remove(s.request.org.id, fileId),
							).pipe(Effect.mapError(outboundCause)),
						)
						if (deleted)
							yield* legacy(
								'files.deleteFile.recordCommittedOrgAuditEvent',
								() =>
									recordCommittedOrgAuditEvent(
										optionalOrgAuditWriter(ctx.env, s.request),
										{
											orgId: s.request.org.id,
											action: 'file.delete',
											resourceType: 'file',
											resourceId: fileId,
										},
									),
							)
						return { ok: true as const }
					}),
				),
		}),
	)
})

export const previewFileMove = Effect.fn('files.previewFileMove')(function* (
	ctx: CapabilityContext,
	fileId: string,
	parentId: string | null,
) {
	const s = yield* scope(ctx)
	s.require('file:read', fileId)
	s.require('file:write', fileId)
	if (parentId) {
		s.require('file:read', parentId, parentNotFound)
		s.require('file:write', parentId, parentNotFound)
	} else s.require('file:create')
	const file = s.files.get(fileId)
	if (!file) return yield* Effect.fail(new McpCallerError('File not found.'))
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
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const grants = differing.length
		? yield* d1('files.previewFileMove.all', () =>
				ctx.env.APP_DB.prepare(
					`SELECT id,resource_id FROM grants WHERE org_id = ? AND resource_type = 'file' AND deleted_at IS NULL AND (expires_at IS NULL OR expires_at > ?) AND resource_id IN (${differing.map(() => '?').join(',')})`,
				)
					.bind(s.request.org.id, now, ...differing.map((item) => item.id))
					.all<{ id: string; resource_id: string }>(),
			).pipe(Effect.mapError(outboundCause))
		: { results: [] }
	const epoch = yield* d1('files.previewFileMove.first', () =>
		ctx.env.APP_DB.prepare(
			'SELECT access_epoch FROM orgs WHERE id = ? AND deleted_at IS NULL',
		)
			.bind(s.request.org.id)
			.first<{ access_epoch: number }>(),
	).pipe(Effect.mapError(outboundCause))
	const { sha256Hex } = yield* legacy(
		'files.previewFileMove.loadSha256',
		() => import('@kody-internal/shared/sha256.ts'),
	)
	return {
		changed:
			differing.some((item) => item.mode === 'restricted') ||
			grants.results.length > 0,
		token: yield* legacy('files.previewFileMove.sha256Hex', () =>
			sha256Hex(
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
		),
	}
})

export const manageFile = Effect.fn('files.manageFile')(function* (
	ctx: CapabilityContext,
	input: z.infer<typeof fileManageSchema>,
) {
	const s = yield* scope(ctx)
	if (
		input.action === 'access' &&
		!(yield* fileCollaborationEnabled(ctx.env, s.request))
	)
		return yield* Effect.fail(
			new McpCallerError('File collaboration is not enabled.'),
		)
	const permission =
		input.action === 'access'
			? 'file:manage_access'
			: input.action === 'trash' || input.action === 'restore'
				? 'file:delete'
				: 'file:write'
	s.require('file:read', input.file_id)
	s.require(permission, input.file_id)
	return yield* legacy('files.manageFile.withAccountWriteLease', () =>
		withAccountWriteLease({
			db: ctx.env.APP_DB,
			env: ctx.env,
			stableUserId: s.request.org.id,
			holder: 'files',
			write: () =>
				runEdge(
					Effect.gen(function* () {
						const files = yield* durableObject('files.manageFile.list', () =>
							s.store.list(s.request.org.id, true),
						).pipe(Effect.mapError(outboundCause))
						const file = yield* fileOperation(
							durableObject('files.manageFile.manage', () =>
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
												s.holds('file:read', file.id) &&
												s.holds(permission, file.id),
										)
										.map((file) => file.id),
									writableParents: files
										.filter(
											(file) =>
												s.holds('file:read', file.id) &&
												s.holds('file:write', file.id),
										)
										.map((file) => file.id),
									canCreate: s.holds('file:create'),
								}),
							).pipe(Effect.mapError(outboundCause)),
						)
						yield* legacy('files.manageFile.recordCommittedOrgAuditEvent', () =>
							recordCommittedOrgAuditEvent(
								optionalOrgAuditWriter(ctx.env, s.request),
								{
									orgId: s.request.org.id,
									action: 'file.' + input.action,
									resourceType: 'file',
									resourceId: input.file_id,
									details: { operationId: input.operation_id },
								},
							),
						)
						return { file }
					}),
				),
		}),
	)
})

export const patchPage = Effect.fn('files.patchPage')(function* (
	ctx: CapabilityContext,
	input: z.infer<typeof pagePatchSchema>,
) {
	const s = yield* scope(ctx, input.file_id)
	s.require('file:read', input.file_id)
	s.require('file:write', input.file_id)
	// Read the declared base so retries produce the same payload, even after the write committed.
	const { file } = yield* getFile(ctx, input.file_id, input.base_revision_id)
	if (file.mediaType !== workspacePageMediaType)
		return yield* Effect.fail(
			new McpCallerError('This item is not a workspace page.'),
		)
	const content = yield* Effect.try({
		try: () => patchWorkspacePage(file.content, input.operations),
		catch: (error) =>
			new McpCallerError(
				error instanceof Error ? error.message : 'Invalid page edits.',
			),
	})
	return yield* writeFile(ctx, {
		file_id: input.file_id,
		write_id: input.write_id,
		base_revision_id: input.base_revision_id,
		content,
	})
})

export const getFileCollaboration = Effect.fn('files.getFileCollaboration')(
	function* (ctx: CapabilityContext, fileId: string, cursor?: string) {
		const s = yield* scope(ctx, fileId)
		s.require('file:read', fileId)
		if (!(yield* fileCollaborationEnabled(ctx.env, s.request)))
			return yield* Effect.fail(
				new McpCallerError('File collaboration is not enabled.'),
			)
		return yield* durableObject('files.getFileCollaboration.snapshot', () =>
			fileRoomRpc(ctx.env, s.request.org.id, fileId).snapshot(
				s.request,
				fileId,
				cursor,
			),
		).pipe(Effect.mapError(outboundCause))
	},
)
export const getFileThreadComments = Effect.fn('files.getFileThreadComments')(
	function* (
		ctx: CapabilityContext,
		fileId: string,
		threadId: string,
		cursor?: string,
	) {
		const s = yield* scope(ctx, fileId)
		s.require('file:read', fileId)
		if (!(yield* fileCollaborationEnabled(ctx.env, s.request)))
			return yield* Effect.fail(
				new McpCallerError('File collaboration is not enabled.'),
			)
		return yield* durableObject(
			'files.getFileThreadComments.threadComments',
			() =>
				fileRoomRpc(ctx.env, s.request.org.id, fileId).threadComments(
					s.request,
					fileId,
					threadId,
					cursor,
				),
		).pipe(Effect.mapError(outboundCause))
	},
)

export const commentOnFile = Effect.fn('files.commentOnFile')(function* (
	ctx: CapabilityContext,
	fileId: string,
	command: CommentCommand,
) {
	const s = yield* scope(ctx, fileId)
	s.require('file:read', fileId)
	if (!(yield* fileCollaborationEnabled(ctx.env, s.request)))
		return yield* Effect.fail(
			new McpCallerError('File collaboration is not enabled.'),
		)
	return yield* legacy('files.commentOnFile.withAccountWriteLease', () =>
		withAccountWriteLease({
			db: ctx.env.APP_DB,
			env: ctx.env,
			stableUserId: s.request.org.id,
			holder: 'file-comments',
			write: () =>
				runEdge(
					durableObject('files.commentOnFile.comment', () =>
						fileRoomRpc(ctx.env, s.request.org.id, fileId).comment(
							s.request,
							fileId,
							command,
						),
					).pipe(Effect.mapError(outboundCause)),
				),
		}),
	)
})
export const connectFileCollaboration = Effect.fn(
	'files.connectFileCollaboration',
)(function* (
	ctx: CapabilityContext,
	fileId: string,
	sessionId: string,
	session: FileSessionProof,
) {
	const s = yield* scope(ctx, fileId)
	s.require('file:read', fileId)
	if (!(yield* fileCollaborationEnabled(ctx.env, s.request)))
		return yield* Effect.fail(
			new McpCallerError('File collaboration is not enabled.'),
		)
	return yield* durableObject(
		'files.connectFileCollaboration.openSession',
		() =>
			fileRoomRpc(ctx.env, s.request.org.id, fileId).openSession(
				s.request,
				fileId,
				sessionId,
				session,
			),
	).pipe(Effect.mapError(outboundCause))
})

export const getFileHistory = Effect.fn('files.getFileHistory')(function* (
	ctx: CapabilityContext,
	fileId: string,
	cursor?: string,
) {
	const s = yield* scope(ctx, fileId)
	s.require('file:read', fileId)
	return yield* durableObject('files.getFileHistory.history', () =>
		s.store.history(s.request.org.id, fileId, cursor),
	).pipe(Effect.mapError(outboundCause))
})
export const listFileDirectory = Effect.fn('files.listFileDirectory')(
	function* (ctx: CapabilityContext, parentId: string | null, cursor?: string) {
		const request = requireMcpRequest(ctx.callerContext)
		requireMcpUser(ctx.callerContext)
		const effective = yield* fileEffectivePermissions(ctx.env, request)
		const store = fileStoreRpc(ctx.env, request.org.id)
		const files = parentId
			? yield* loadFileAncestors(
					(id) =>
						durableObject('files.listFileDirectory.metadata', () =>
							store.metadata(request.org.id, id),
						).pipe(Effect.mapError(outboundCause)),
					parentId,
				)
			: new Map<string, FileMetadata>()
		if (parentId) {
			const decision = fileTreeAccess(effective, files, 'file:read', parentId)
			if (!decision.allowed) {
				if ('error' in decision) return yield* Effect.fail(decision.error)
				return yield* Effect.fail(new McpCallerError(parentNotFound))
			}
		}
		const page = yield* durableObject(
			'files.listFileDirectory.directoryPage',
			() => store.directoryPage(request.org.id, parentId, cursor),
		).pipe(Effect.mapError(outboundCause))
		for (const file of page.files) files.set(file.id, file)
		return {
			...page,
			files: page.files.filter((file) =>
				fileTreePermission(effective, files, 'file:read', file.id),
			),
		}
	},
)

export const applyFileLiveUpdate = Effect.fn('files.applyFileLiveUpdate')(
	function* (
		ctx: CapabilityContext,
		fileId: string,
		operationId: string,
		update: string,
	) {
		const s = yield* scope(ctx, fileId)
		s.require('file:write', fileId)
		if (!(yield* fileCollaborationEnabled(ctx.env, s.request)))
			return yield* Effect.fail(
				new McpCallerError('File collaboration is not enabled.'),
			)
		return yield* durableObject('files.applyFileLiveUpdate.update', () =>
			fileRoomRpc(ctx.env, s.request.org.id, fileId).update(
				s.request,
				fileId,
				operationId,
				update,
			),
		).pipe(Effect.mapError(outboundCause))
	},
)

export const setFileAgentPresence = Effect.fn('files.setFileAgentPresence')(
	function* (
		ctx: CapabilityContext,
		fileId: string,
		presence: Parameters<ReturnType<typeof fileRoomRpc>['setAgentPresence']>[2],
	) {
		const s = yield* scope(ctx, fileId)
		s.require('file:read', fileId)
		if (!(yield* fileCollaborationEnabled(ctx.env, s.request)))
			return yield* Effect.fail(
				new McpCallerError('File collaboration is not enabled.'),
			)
		return yield* durableObject(
			'files.setFileAgentPresence.setAgentPresence',
			() =>
				fileRoomRpc(ctx.env, s.request.org.id, fileId).setAgentPresence(
					s.request,
					fileId,
					presence,
				),
		).pipe(Effect.mapError(outboundCause))
	},
)
