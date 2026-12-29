import { directoryBatch } from './directory.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { workspacePresentationMediaType } from '#universal/workspace-presentation.ts'
import { preparePublicPresentation } from './presentation-compute.ts'
import {
	defaultFileAssetSettings,
	signedAssetRouteToken,
	type FileAssetSettings,
} from '#universal/file-assets.ts'
import { isWorkspaceContainer } from '#universal/workspace-page.ts'
import type { FileMetadata } from '#universal/files.ts'
import {
	sealFileShareValue,
	openFileShareValue,
} from '#worker/secrets/crypto.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { fileCollaborationAccess } from './collaboration-access.ts'
import { fileCollaborationEnabled, fileLinkEnabled } from './feature.ts'
import { fileStoreRpc } from './client.ts'
import { fileRoomRpc } from './room-client.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { getOrgById, getOrgBySlug, isOrgActive } from '#worker/orgs/repo.ts'
import {
	optionalOrgAuditWriter,
	recordCommittedOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { filePublicParentAllows, loadFileAncestors } from './tree-access.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export const fileSharingWorkspaceRequiredMessage =
	'Sharing links requires Files to be enabled for the whole workspace. Only Kody can turn this on for a workspace; there is no workspace owner setting. Ask through Kody support (/support) or metaPlatformFeedbackSubmit.'

export async function changeFilePublicLink(
	ctx: CapabilityContext,
	fileId: string,
	enabled: boolean,
) {
	const request = requireMcpRequest(ctx.callerContext)
	const { access } = await fileCollaborationAccess(ctx.env, request, fileId)
	if (!access.manage || !(await fileCollaborationEnabled(ctx.env, request)))
		throw new McpCallerError('File access management is required.')
	if (enabled && !(await fileLinkEnabled(ctx.env, request.org.id)))
		throw new McpCallerError(fileSharingWorkspaceRequiredMessage)
	if (
		enabled &&
		!filePublicParentAllows(
			await loadFileAncestors(
				(id) =>
					withDeadline(
						{
							label: 'file_store.metadata',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							fileStoreRpc(ctx.env, request.org.id).metadata(
								request.org.id,
								id,
							),
					),
				fileId,
			),
			fileId,
		)
	)
		throw new McpCallerError(
			'A restricted parent blocks public links on this item.',
		)
	if (enabled) {
		const file = await withDeadline(
			{
				label: 'public-links.metadata',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				fileStoreRpc(ctx.env, request.org.id).metadata(request.org.id, fileId),
		)
		if (file?.mediaType === workspacePresentationMediaType)
			await readScopedPublishedFile(ctx.env, request.org.id, file)
	}
	const token = enabled
		? crypto.randomUUID().replaceAll('-', '') +
			crypto.randomUUID().replaceAll('-', '')
		: null
	const tokenHash = token ? await sha256(token) : null
	const sealed = token
		? await sealFileShareValue(
				ctx.env,
				'public-link',
				`${request.org.id}:${fileId}`,
				token,
			)
		: undefined
	await withAccountWriteLease({
		db: ctx.env.APP_DB,
		env: ctx.env,
		ownerId: request.org.id,
		holder: 'file-public-link',
		write: async () => {
			const result = await withDeadline(
				{
					label: 'file_store.set_public_link',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					fileStoreRpc(ctx.env, request.org.id).setPublicLink(
						request.org.id,
						fileId,
						tokenHash,
						sealed,
					),
			)
			if (!result.ok) throw new McpCallerError('File not found.')
			await recordCommittedOrgAuditEvent(
				optionalOrgAuditWriter(ctx.env, request),
				{
					orgId: request.org.id,
					action: enabled
						? 'file.public-link.enable'
						: 'file.public-link.disable',
					resourceType: 'file',
					resourceId: fileId,
				},
			)
		},
	})
	return {
		href: token
			? `/shared-files/${encodeURIComponent(request.org.slug!)}/${fileId}/${token}`
			: null,
	}
}
/** Only the access-management boundary may recover a link for copying. */
export async function readManagedPublicLink(
	env: Env,
	ownerId: Parameters<typeof fileStoreRpc>[1],
	orgSlug: string,
	fileId: string,
) {
	const store = fileStoreRpc(env, ownerId)
	const sealed = await withDeadline(
		{
			label: 'store.public_link_secret',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => store.publicLinkSecret(ownerId, fileId),
	)
	if (!sealed) return null
	const token = await openFileShareValue(
		env,
		'public-link',
		`${ownerId}:${fileId}`,
		sealed,
	).catch((error: unknown) => {
		reportHandledError('read-managed-public-link-open-secret', error)
		return null
	})
	if (!token) return null
	if (
		!(await withDeadline(
			{
				label: 'store.public_link_matches',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			async () => store.publicLinkMatches(ownerId, fileId, await sha256(token)),
		))
	)
		return null
	return `/shared-files/${encodeURIComponent(orgSlug)}/${fileId}/${token}`
}

async function sha256(value: string) {
	return sha256Hex(new TextEncoder().encode(value))
}

async function publicLinkOrg(db: D1Database, slug: string, rootId: string) {
	const alias = await db
		.prepare(
			'SELECT target_org_id FROM file_public_root_aliases WHERE source_slug = ? AND root_id = ?',
		)
		.bind(slug.toLowerCase(), rootId)
		.first<{ target_org_id: string }>()
	return alias ? getOrgById(db, alias.target_org_id) : getOrgBySlug(db, slug)
}

/** Token scope is intersected with the live hierarchy. Restricted descendants are never published implicitly. */
export async function resolvePublicFileScope(
	env: Env,
	orgSlug: string,
	rootId: string,
	token: string,
	itemId = rootId,
	listing: 'item' | 'browse' | 'copy' = 'item',
	pageCursor?: string,
) {
	if (
		!/^[a-zA-Z0-9_-]+$/.test(orgSlug) ||
		!/^[a-f0-9]{64}$/.test(token) ||
		env.FILES_COLLABORATION_ENABLED === 'false'
	)
		throw new Error('Shared file unavailable.')
	const org = await publicLinkOrg(env.APP_DB, orgSlug, rootId)
	if (!org || !(await isOrgActive(env.APP_DB, org.id)))
		throw new Error('Shared file unavailable.')
	if (!(await fileLinkEnabled(env, org.id)))
		throw new Error('Shared file unavailable.')
	const ownerId = ownerIdFromStored(org.id),
		store = fileStoreRpc(env, ownerId)
	if (
		!(await withDeadline(
			{
				label: 'store.public_link_matches',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			async () => store.publicLinkMatches(ownerId, rootId, await sha256(token)),
		))
	)
		throw new Error('Shared file unavailable.')
	const chain = await withDeadline(
		{ label: 'store.ancestors', timeoutMs: outboundTimeoutMs.durableObject },
		() => store.ancestors(ownerId, itemId),
	)
	const root = chain.findIndex((file) => file.id === rootId)
	const file = chain[0]
	if (
		!file?.revisionId ||
		file.id !== itemId ||
		root < 0 ||
		!filePublicParentAllows(
			new Map(chain.map((item) => [item.id, item])),
			rootId,
		) ||
		chain
			.slice(0, root + 1)
			.some(
				(item) =>
					!item.revisionId ||
					item.trashedAt ||
					(item.id !== rootId && item.accessMode === 'restricted'),
			)
	)
		throw new Error('Shared file unavailable.')
	const files = chain.slice(0, root + 1)
	let nextCursor: string | null = null
	if (listing === 'browse' && isWorkspaceContainer(file.mediaType)) {
		const page = await directoryBatch(env, store, ownerId, itemId, pageCursor, {
			rootId,
			token,
		})
		for (const child of page.files) {
			if (
				child.revisionId &&
				child.accessMode !== 'restricted' &&
				!child.trashedAt &&
				child.parentId === itemId
			)
				files.push(child)
		}
		nextCursor = page.nextCursor
	} else if (listing === 'copy' && isWorkspaceContainer(file.mediaType)) {
		const directories = [itemId]
		const seen = new Set(files.map((item) => item.id))
		for (const parent of directories) {
			let cursor: string | undefined
			do {
				const page = await withDeadline(
					{
						label: 'store.directory_page',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => store.directoryPage(ownerId, parent, cursor, false, true),
				)
				for (const child of page.files) {
					if (
						!child.revisionId ||
						child.accessMode === 'restricted' ||
						child.trashedAt ||
						seen.has(child.id)
					)
						continue
					seen.add(child.id)
					files.push(child)
					if (files.length - root > 128)
						throw new Error(
							'Save up to 128 items at a time. Open a smaller folder to copy it.',
						)
					if (isWorkspaceContainer(child.mediaType)) directories.push(child.id)
				}
				cursor = page.nextCursor ?? undefined
			} while (cursor)
		}
	}
	return { ownerId, file, files, nextCursor }
}

/** Reads published bytes and prepares presentation audience data; callers authorize access. */
export async function readScopedPublishedFile(
	env: Env,
	ownerId: Parameters<typeof fileStoreRpc>[1],
	file: FileMetadata,
) {
	const published = file.collaboration
		? await withDeadline(
				{
					label: 'file_room.read_published',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					fileRoomRpc(env, ownerId, file.id).readPublished(ownerId, file.id),
			)
		: file.encoding === 'base64'
			? { ...file, content: '' }
			: await withDeadline(
					{
						label: 'file_store.read',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => fileStoreRpc(env, ownerId).read(ownerId, file.id),
				)
	return published.mediaType === workspacePresentationMediaType
		? {
				...published,
				content: await preparePublicPresentation(
					published.content,
					file.collaboration
						? await withDeadline(
								{
									label: 'public-links.presentationAudienceData',
									timeoutMs: outboundTimeoutMs.durableObject,
								},
								() =>
									fileRoomRpc(env, ownerId, file.id).presentationAudienceData(
										ownerId,
										file.id,
										published.headVersion ?? published.revisionId!,
									),
							)
						: undefined,
				),
			}
		: published
}

export async function publicFileScope(
	env: Env,
	orgSlug: string,
	rootId: string,
	token: string,
	itemId = rootId,
	cursor?: string,
) {
	const scope = await resolvePublicFileScope(
		env,
		orgSlug,
		rootId,
		token,
		itemId,
		'browse',
		cursor,
	)
	return {
		nextCursor: scope.nextCursor,
		ownerId: scope.ownerId,
		file: await readScopedPublishedFile(env, scope.ownerId, scope.file),
		files: scope.files.map(({ id, name, mediaType, parentId, encoding }) => ({
			id,
			name,
			mediaType,
			parentId: id === rootId ? undefined : parentId,
			encoding,
		})),
	}
}

export function sealSignedAsset(
	env: Env,
	ownerId: Parameters<typeof fileStoreRpc>[1],
	fileId: string,
	revisionId: string,
	expiresAt: number,
) {
	return sealFileShareValue(
		env,
		'asset-url',
		`${ownerId}:${fileId}`,
		JSON.stringify({ expiresAt, revisionId }),
	)
}

export function openSignedAsset(
	env: Env,
	ownerId: Parameters<typeof fileStoreRpc>[1],
	fileId: string,
	signature: string,
) {
	return openFileShareValue(env, 'asset-url', `${ownerId}:${fileId}`, signature)
}

async function managedAsset(ctx: CapabilityContext, fileId: string) {
	const { request, access } = await fileCollaborationAccess(
		ctx.env,
		requireMcpRequest(ctx.callerContext),
		fileId,
	)
	if (!access.manage || !(await fileCollaborationEnabled(ctx.env, request)))
		throw new McpCallerError('File access management is required.')
	const store = fileStoreRpc(ctx.env, request.org.id)
	const file = await withDeadline(
		{ label: 'store.metadata', timeoutMs: outboundTimeoutMs.durableObject },
		() => store.metadata(request.org.id, fileId),
	)
	if (
		!file?.revisionId ||
		file.trashedAt ||
		isWorkspaceContainer(file.mediaType)
	)
		throw new McpCallerError('File not found.')
	return {
		store,
		ownerId: request.org.id,
		slug: request.org.slug!,
		revisionId: file.revisionId,
	}
}

export async function getFileAssetSettings(
	ctx: CapabilityContext,
	fileId: string,
) {
	const { store, ownerId, slug } = await managedAsset(ctx, fileId)
	const chain = await loadFileAncestors(
		(id) =>
			withDeadline(
				{ label: 'store.metadata', timeoutMs: outboundTimeoutMs.durableObject },
				() => store.metadata(ownerId, id),
			),
		fileId,
	)
	const link = filePublicParentAllows(chain, fileId)
		? await readManagedPublicLink(ctx.env, ownerId, slug, fileId)
		: null
	return {
		...((await withDeadline(
			{
				label: 'store.asset_settings',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => store.assetSettings(ownerId, fileId),
		)) ?? defaultFileAssetSettings),
		publicAssetHref: link
			? `${link.replace('/shared-files/', '/shared-file-assets/')}/${fileId}?asset=1`
			: null,
	}
}

export async function setFileAssetSettings(
	ctx: CapabilityContext,
	fileId: string,
	settings: FileAssetSettings,
) {
	const { store, ownerId } = await managedAsset(ctx, fileId)
	await withDeadline(
		{
			label: 'store.set_asset_settings',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => store.setAssetSettings(ownerId, fileId, settings),
	)
	return { ok: true as const }
}

export async function mintFileAssetUrl(
	ctx: CapabilityContext,
	fileId: string,
	minutes: number,
) {
	const { ownerId, slug, revisionId } = await managedAsset(ctx, fileId)
	if (!(await fileLinkEnabled(ctx.env, ownerId)))
		throw new McpCallerError(fileSharingWorkspaceRequiredMessage)
	const expiresAt = Date.now() + minutes * 60_000
	const signature = await sealSignedAsset(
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
}

/** Resolves presentation metadata before the caller checks the audience credential. */
async function loadPresentationAudienceScope(
	env: Env,
	orgSlug: string,
	fileId: string,
	publicRootId?: string,
) {
	if (env.FILES_COLLABORATION_ENABLED === 'false')
		throw new Error('Presentation unavailable.')
	const org = publicRootId
		? await publicLinkOrg(env.APP_DB, orgSlug, publicRootId)
		: await getOrgBySlug(env.APP_DB, orgSlug)
	if (
		!org ||
		!(await isOrgActive(env.APP_DB, org.id)) ||
		!(await fileLinkEnabled(env, org.id))
	)
		throw new Error('Presentation unavailable.')
	const ownerId = ownerIdFromStored(org.id)
	const store = fileStoreRpc(env, ownerId)
	const chain = await loadFileAncestors(
		(id) =>
			withDeadline(
				{
					label: 'public-links.metadata',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() => store.metadata(ownerId, id),
			),
		fileId,
	)
	const file = chain.get(fileId)
	if (
		!file ||
		file.trashedAt ||
		file.mediaType !== workspacePresentationMediaType
	)
		throw new Error('Presentation unavailable.')
	return { ownerId, file, store, chain }
}

export async function resolveLivePresentationFile(
	env: Env,
	orgSlug: string,
	fileId: string,
) {
	const { ownerId, file, chain } = await loadPresentationAudienceScope(
		env,
		orgSlug,
		fileId,
	)
	if (!filePublicParentAllows(chain, fileId))
		throw new Error('Presentation unavailable.')
	return { ownerId, file }
}

export async function resolvePublicPresentationFile(
	env: Env,
	orgSlug: string,
	rootId: string,
	fileId: string,
	tokenHash: string,
) {
	const { ownerId, file, store, chain } = await loadPresentationAudienceScope(
		env,
		orgSlug,
		fileId,
		rootId,
	)
	if (
		!filePublicParentAllows(chain, rootId) ||
		!(await withDeadline(
			{
				label: 'public-links.publicLinkMatches',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() => store.publicLinkMatches(ownerId, rootId, tokenHash),
		))
	)
		throw new Error('Presentation unavailable.')
	for (const entry of chain.values()) {
		if (entry.id === rootId) return { ownerId, file }
		if (entry.trashedAt || entry.accessMode === 'restricted') break
	}
	throw new Error('Presentation unavailable.')
}

export async function resolveLivePresentationInvitation(
	env: Env,
	orgSlug: string,
	fileId: string,
	sessionId: string,
	token: string,
	knownRevision?: string,
) {
	if (!/^[a-f0-9]{64}$/.test(token))
		throw new Error('Presentation unavailable.')
	const { ownerId, file } = await resolveLivePresentationFile(
		env,
		orgSlug,
		fileId,
	)

	const invitationHash = await sha256(token)
	const result = await withDeadline(
		{
			label: 'public-links.publicPresentationSession',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			fileRoomRpc(env, ownerId, fileId).publicPresentationSession(
				ownerId,
				fileId,
				sessionId,
				knownRevision,
				invitationHash,
			),
	)
	if (!result) throw new Error('Presentation unavailable.')
	return { ownerId, file, ...result }
}
