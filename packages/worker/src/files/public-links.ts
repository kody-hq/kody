// effect-edge: account write lease callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	defaultFileAssetSettings,
	signedAssetRouteToken,
	type FileAssetSettings,
} from '#universal/file-assets.ts'
import { isWorkspaceContainer } from '#universal/workspace-page.ts'
import type { FileMetadata } from '#universal/files.ts'
import { sealFileShareValue, openFileShareValue } from '#mcp/secrets/crypto.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { fileCollaborationAccess } from './collaboration-access.ts'
import { fileCollaborationEnabled, fileLinkEnabled } from './feature.ts'
import { fileStoreRpc } from './client.ts'
import { fileRoomRpc } from './room.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { getOrgBySlug, isOrgActive } from '#worker/orgs/repo.ts'
import {
	optionalOrgAuditWriter,
	recordCommittedOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { filePublicParentAllows, loadFileAncestors } from './tree-access.ts'

export const changeFilePublicLink = Effect.fn('files.changeFilePublicLink')(
	function* (ctx: CapabilityContext, fileId: string, enabled: boolean) {
		const request = requireMcpRequest(ctx.callerContext)
		const { access } = yield* fileCollaborationAccess(ctx.env, request, fileId)
		if (!access.manage || !(yield* fileCollaborationEnabled(ctx.env, request)))
			return yield* Effect.fail(
				new McpCallerError('File access management is required.'),
			)
		if (enabled && !(yield* fileLinkEnabled(ctx.env, request.org.id)))
			return yield* Effect.fail(
				new McpCallerError(
					'Sharing links requires Files to be enabled for the organization.',
				),
			)
		if (
			enabled &&
			!filePublicParentAllows(
				yield* loadFileAncestors(
					(id) =>
						durableObject('files.changeFilePublicLink.metadata', () =>
							fileStoreRpc(ctx.env, request.org.id).metadata(
								request.org.id,
								id,
							),
						).pipe(Effect.mapError(outboundCause)),
					fileId,
				),
				fileId,
			)
		)
			return yield* Effect.fail(
				new McpCallerError(
					'A restricted parent blocks public links on this item.',
				),
			)
		const token = enabled
			? crypto.randomUUID().replaceAll('-', '') +
				crypto.randomUUID().replaceAll('-', '')
			: null
		const tokenHash = token ? yield* sha256(token) : null
		const sealed = token
			? yield* legacy('files.changeFilePublicLink.sealFileShareValue', () =>
					sealFileShareValue(
						ctx.env,
						'public-link',
						`${request.org.id}:${fileId}`,
						token,
					),
				)
			: undefined
		yield* legacy('files.changeFilePublicLink.withAccountWriteLease', () =>
			withAccountWriteLease({
				db: ctx.env.APP_DB,
				env: ctx.env,
				stableUserId: request.org.id,
				holder: 'file-public-link',
				write: () =>
					runEdge(
						Effect.gen(function* () {
							yield* durableObject(
								'files.changeFilePublicLink.setPublicLink',
								() =>
									fileStoreRpc(ctx.env, request.org.id).setPublicLink(
										request.org.id,
										fileId,
										tokenHash,
										sealed,
									),
							).pipe(Effect.mapError(outboundCause))
							yield* legacy(
								'files.changeFilePublicLink.recordCommittedOrgAuditEvent',
								() =>
									recordCommittedOrgAuditEvent(
										optionalOrgAuditWriter(ctx.env, request),
										{
											orgId: request.org.id,
											action: enabled
												? 'file.public-link.enable'
												: 'file.public-link.disable',
											resourceType: 'file',
											resourceId: fileId,
										},
									),
							)
						}),
					),
			}),
		)
		return {
			href: token
				? `/shared-files/${encodeURIComponent(request.org.slug!)}/${fileId}/${token}`
				: null,
		}
	},
)
/** Only the access-management boundary may recover a link for copying. */
export const readManagedPublicLink = Effect.fn('files.readManagedPublicLink')(
	function* (
		env: Env,
		ownerId: Parameters<typeof fileStoreRpc>[1],
		orgSlug: string,
		fileId: string,
	) {
		const store = fileStoreRpc(env, ownerId)
		const sealed = yield* durableObject(
			'files.readManagedPublicLink.publicLinkSecret',
			() => store.publicLinkSecret(ownerId, fileId),
		).pipe(Effect.mapError(outboundCause))
		if (!sealed) return null
		const token = yield* legacy(
			'files.readManagedPublicLink.openFileShareValue',
			() =>
				openFileShareValue(env, 'public-link', `${ownerId}:${fileId}`, sealed),
		).pipe(Effect.orElseSucceed(() => null))
		if (!token) return null
		const tokenHash = yield* sha256(token)
		if (
			!(yield* durableObject(
				'files.readManagedPublicLink.publicLinkMatches',
				() => store.publicLinkMatches(ownerId, fileId, tokenHash),
			).pipe(Effect.mapError(outboundCause)))
		)
			return null
		return `/shared-files/${encodeURIComponent(orgSlug)}/${fileId}/${token}`
	},
)

const sha256 = Effect.fn('files.sha256')(function* (value: string) {
	return yield* legacy('files.sha256.sha256Hex', () =>
		sha256Hex(new TextEncoder().encode(value)),
	)
})

/** Token scope is intersected with the live hierarchy. Restricted descendants are never published implicitly. */
export const resolvePublicFileScope = Effect.fn('files.resolvePublicFileScope')(
	function* (
		env: Env,
		orgSlug: string,
		rootId: string,
		token: string,
		itemId = rootId,
	) {
		if (
			!/^[a-zA-Z0-9_-]+$/.test(orgSlug) ||
			!/^[a-f0-9]{64}$/.test(token) ||
			env.FILES_COLLABORATION_ENABLED === 'false'
		)
			return yield* Effect.fail(new Error('Shared file unavailable.'))
		const org = yield* legacy('files.resolvePublicFileScope.getOrgBySlug', () =>
			getOrgBySlug(env.APP_DB, orgSlug),
		)
		if (
			!org ||
			!(yield* legacy('files.resolvePublicFileScope.isOrgActive', () =>
				isOrgActive(env.APP_DB, org.id),
			))
		)
			return yield* Effect.fail(new Error('Shared file unavailable.'))
		if (!(yield* fileLinkEnabled(env, org.id)))
			return yield* Effect.fail(new Error('Shared file unavailable.'))
		const ownerId = ownerIdFromStored(org.id),
			store = fileStoreRpc(env, ownerId)
		const tokenHash = yield* sha256(token)
		if (
			!(yield* durableObject(
				'files.resolvePublicFileScope.publicLinkMatches',
				() => store.publicLinkMatches(ownerId, rootId, tokenHash),
			).pipe(Effect.mapError(outboundCause)))
		)
			return yield* Effect.fail(new Error('Shared file unavailable.'))
		const files = yield* durableObject(
			'files.resolvePublicFileScope.list',
			() => store.list(ownerId, false),
		).pipe(Effect.mapError(outboundCause))
		const byId = new Map(files.map((file) => [file.id, file]))
		if (!filePublicParentAllows(byId, rootId))
			return yield* Effect.fail(new Error('Shared file unavailable.'))
		const visible = files.filter((file) => {
			const seen = new Set<string>()
			let current: typeof file | undefined = file
			while (current && !seen.has(current.id)) {
				seen.add(current.id)
				if (current.id === rootId) return true
				if (current.accessMode === 'restricted') return false
				current = current.parentId ? byId.get(current.parentId) : undefined
			}
			return false
		})
		const file = visible.find((file) => file.id === itemId)
		if (!file) return yield* Effect.fail(new Error('Shared file unavailable.'))
		return { ownerId, file, files: visible }
	},
)

/** This helper reads only a file already checked against a public scope. */
export const readScopedPublishedFile = Effect.fn(
	'files.readScopedPublishedFile',
)(function* (
	env: Env,
	ownerId: Parameters<typeof fileStoreRpc>[1],
	file: FileMetadata,
) {
	return file.collaboration
		? yield* durableObject('files.readScopedPublishedFile.readPublished', () =>
				fileRoomRpc(env, ownerId, file.id).readPublished(ownerId, file.id),
			).pipe(Effect.mapError(outboundCause))
		: file.encoding === 'base64'
			? { ...file, content: '' }
			: yield* durableObject('files.readScopedPublishedFile.read', () =>
					fileStoreRpc(env, ownerId).read(ownerId, file.id),
				).pipe(Effect.mapError(outboundCause))
})

export const publicFileScope = Effect.fn('files.publicFileScope')(function* (
	env: Env,
	orgSlug: string,
	rootId: string,
	token: string,
	itemId = rootId,
) {
	const scope = yield* resolvePublicFileScope(
		env,
		orgSlug,
		rootId,
		token,
		itemId,
	)
	return {
		ownerId: scope.ownerId,
		file: yield* readScopedPublishedFile(env, scope.ownerId, scope.file),
		files: scope.files.map(({ id, name, mediaType, parentId, encoding }) => ({
			id,
			name,
			mediaType,
			parentId: id === rootId ? undefined : parentId,
			encoding,
		})),
	}
})

export const sealSignedAsset = Effect.fn('files.sealSignedAsset')(function* (
	env: Env,
	ownerId: Parameters<typeof fileStoreRpc>[1],
	fileId: string,
	revisionId: string,
	expiresAt: number,
) {
	return yield* legacy('files.sealSignedAsset.sealFileShareValue', () =>
		sealFileShareValue(
			env,
			'asset-url',
			`${ownerId}:${fileId}`,
			JSON.stringify({ expiresAt, revisionId }),
		),
	)
})

export const openSignedAsset = Effect.fn('files.openSignedAsset')(function* (
	env: Env,
	ownerId: Parameters<typeof fileStoreRpc>[1],
	fileId: string,
	signature: string,
) {
	return yield* legacy('files.openSignedAsset.openFileShareValue', () =>
		openFileShareValue(env, 'asset-url', `${ownerId}:${fileId}`, signature),
	)
})

const managedAsset = Effect.fn('files.managedAsset')(function* (
	ctx: CapabilityContext,
	fileId: string,
) {
	const { request, access } = yield* fileCollaborationAccess(
		ctx.env,
		requireMcpRequest(ctx.callerContext),
		fileId,
	)
	if (!access.manage || !(yield* fileCollaborationEnabled(ctx.env, request)))
		return yield* Effect.fail(
			new McpCallerError('File access management is required.'),
		)
	const store = fileStoreRpc(ctx.env, request.org.id)
	const file = yield* durableObject('files.managedAsset.metadata', () =>
		store.metadata(request.org.id, fileId),
	).pipe(Effect.mapError(outboundCause))
	if (
		!file?.revisionId ||
		file.trashedAt ||
		isWorkspaceContainer(file.mediaType)
	)
		return yield* Effect.fail(new McpCallerError('File not found.'))
	return {
		store,
		ownerId: request.org.id,
		slug: request.org.slug!,
		revisionId: file.revisionId,
	}
})

export const getFileAssetSettings = Effect.fn('files.getFileAssetSettings')(
	function* (ctx: CapabilityContext, fileId: string) {
		const { store, ownerId, slug } = yield* managedAsset(ctx, fileId)
		const chain = yield* loadFileAncestors(
			(id) =>
				durableObject('files.getFileAssetSettings.metadata', () =>
					store.metadata(ownerId, id),
				).pipe(Effect.mapError(outboundCause)),
			fileId,
		)
		const link = filePublicParentAllows(chain, fileId)
			? yield* readManagedPublicLink(ctx.env, ownerId, slug, fileId)
			: null
		return {
			...((yield* durableObject(
				'files.getFileAssetSettings.assetSettings',
				() => store.assetSettings(ownerId, fileId),
			).pipe(Effect.mapError(outboundCause))) ?? defaultFileAssetSettings),
			publicAssetHref: link
				? `${link.replace('/shared-files/', '/shared-file-assets/')}/${fileId}?asset=1`
				: null,
		}
	},
)

export const setFileAssetSettings = Effect.fn('files.setFileAssetSettings')(
	function* (
		ctx: CapabilityContext,
		fileId: string,
		settings: FileAssetSettings,
	) {
		const { store, ownerId } = yield* managedAsset(ctx, fileId)
		yield* durableObject('files.setFileAssetSettings.setAssetSettings', () =>
			store.setAssetSettings(ownerId, fileId, settings),
		).pipe(Effect.mapError(outboundCause))
		return { ok: true as const }
	},
)

export const mintFileAssetUrl = Effect.fn('files.mintFileAssetUrl')(function* (
	ctx: CapabilityContext,
	fileId: string,
	minutes: number,
) {
	const { ownerId, slug, revisionId } = yield* managedAsset(ctx, fileId)
	if (!(yield* fileLinkEnabled(ctx.env, ownerId)))
		return yield* Effect.fail(
			new McpCallerError(
				'Sharing links requires Files to be enabled for the organization.',
			),
		)
	const expiresAt = (yield* Clock.currentTimeMillis) + minutes * 60_000
	const signature = yield* sealSignedAsset(
		ctx.env,
		ownerId,
		fileId,
		revisionId,
		expiresAt,
	)
	return {
		href: `/shared-file-assets/${encodeURIComponent(slug)}/${fileId}/${signedAssetRouteToken}/${fileId}?${new URLSearchParams({ signature })}`,
		expiresAt: new Date(expiresAt).toISOString(),
		revisionId,
	}
})
