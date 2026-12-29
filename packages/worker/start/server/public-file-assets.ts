import { resolveRelativePreviewPath } from '#universal/html-preview.ts'
import {
	workspacePresentationMediaType,
	readWorkspacePresentation,
} from '#universal/workspace-presentation.ts'
import {
	defaultFileAssetSettings,
	signedAssetRouteToken,
} from '#universal/file-assets.ts'
import { z } from 'zod'
import { fileIdSchema } from '#universal/files.ts'
const scope = z.object({
	orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
	rootId: fileIdSchema,
	token: z.string().regex(/^[a-f0-9]{64}$/),
	itemId: fileIdSchema,
})

export async function publicFileAssetHttp({
	params,
}: {
	params: { orgSlug: string; rootId: string; token: string; itemId: string }
}) {
	const parsed = scope.safeParse(params)
	if (!parsed.success) return new Response('Not found', { status: 404 })
	const [
		{ getRequest },
		{ getStartRequestEnv },
		{ resolvePublicFileScope, resolveLivePresentationInvitation },
		{ fileBlobKey },
		{ fileObjectReader },
		{ parseFileRange, fileAssetPolicy, inlineFileType },
		{ detectFileMediaType },
	] = await Promise.all([
		import('@tanstack/react-start/server'),
		import('./request-env.ts'),
		import('../../src/files/public-links.ts'),
		import('../../src/files/object-keys.ts'),
		import('../../src/files/object-storage.ts'),
		import('#universal/file-assets.ts'),
		import('#universal/file-viewers.ts'),
	])
	try {
		const env = getStartRequestEnv()
		const request = getRequest()
		const query = new URL(request.url).searchParams
		const signed = params.token === signedAssetRouteToken
		const publicAsset =
			!signed && query.get('invite') !== '1' && query.get('asset') === '1'
		const { fileStoreRpc } = await import('../../src/files/client.ts')
		const sessionInvite = !signed && query.get('invite') === '1'
		const result = sessionInvite
			? await (async () => {
					const sessionId = z.uuid().parse(query.get('session'))
					if (query.get('deck') !== params.rootId) throw new Error('Not found')
					const live = await resolveLivePresentationInvitation(
						env,
						params.orgSlug,
						params.rootId,
						sessionId,
						params.token,
					)
					const pinned =
						live.deck &&
						readWorkspacePresentation(live.deck.content).timelineFile
					if (
						pinned?.fileId !== params.itemId ||
						pinned.revisionId !== query.get('revision')
					)
						throw new Error('Not found')
					const store = fileStoreRpc(env, live.ownerId)
					const asset = await store.metadata(live.ownerId, params.itemId)
					if (
						!asset ||
						asset.trashedAt ||
						asset.accessMode === 'restricted' ||
						asset.parentId !== live.file.parentId
					)
						throw new Error('Not found')
					const revision = await store.revision(
						live.ownerId,
						asset.id,
						pinned.revisionId,
					)
					if (!revision) throw new Error('Not found')
					return {
						ownerId: live.ownerId,
						file: { ...asset, revisionId: revision.id, revisions: [revision] },
					}
				})()
			: signed
				? await resolveSignedAsset(env, params, query.get('signature'))
				: await resolvePublicFileScope(
						env,
						params.orgSlug,
						params.rootId,
						params.token,
						params.itemId,
					)
		let file = result.file
		const relative = query.get('relative')
		if (relative != null) {
			// A standalone HTML file never publishes its siblings. A shared
			// folder allows only descendants of the same published parent.
			const names = resolveRelativePreviewPath(relative)
			if (
				!names ||
				signed ||
				sessionInvite ||
				query.has('session') ||
				query.has('revision') ||
				file.id === params.rootId ||
				!file.parentId ||
				file.mediaType !== 'text/html'
			)
				throw new Error('Not found')
			const path = await fileStoreRpc(env, result.ownerId).previewPath(
				result.ownerId,
				file.parentId,
				names,
			)
			const target = path.at(-1)
			if (
				!target ||
				path.some(
					(child) =>
						child.accessMode === 'restricted' ||
						child.trashedAt ||
						!child.revisionId,
				)
			)
				throw new Error('Not found')
			file = target
		}
		let revision = file.revisions.find(
			(revision) => revision.id === file.revisionId,
		)
		if (!signed && !sessionInvite && query.has('session')) {
			const sessionId = z.uuid().parse(query.get('session'))
			const deckId = z.uuid().parse(query.get('deck'))
			const { fileRoomRpc } = await import('../../src/files/room-client.ts')
			const { ownerId } = await resolvePublicFileScope(
				env,
				params.orgSlug,
				params.rootId,
				params.token,
				deckId,
			)
			const session = await fileRoomRpc(
				env,
				ownerId,
				deckId,
			).publicPresentationSession(ownerId, deckId, sessionId)
			const pinned =
				session?.deck &&
				readWorkspacePresentation(session.deck.content).timelineFile
			if (
				pinned?.fileId !== file.id ||
				pinned.revisionId !== query.get('revision')
			)
				throw new Error('Not found')
			revision =
				(await fileStoreRpc(env, ownerId).revision(
					ownerId,
					file.id,
					pinned.revisionId,
				)) ?? undefined
		}
		if (
			!revision ||
			(!signed &&
				query.has('revision') &&
				query.get('revision') !== revision.id)
		)
			throw new Error('Not found')
		const type = detectFileMediaType(file.name, file.mediaType)
		const publicDeck =
			!signed &&
			'content' in file &&
			typeof file.content === 'string' &&
			file.mediaType === workspacePresentationMediaType
				? new TextEncoder().encode(file.content)
				: undefined
		const bytes = publicDeck?.byteLength ?? revision.bytes
		const range = parseFileRange(request.headers.get('Range'), bytes)
		const settings =
			signed || publicAsset
				? ((await fileStoreRpc(env, result.ownerId).assetSettings(
						result.ownerId,
						file.id,
					)) ?? defaultFileAssetSettings)
				: defaultFileAssetSettings
		const headers = new Headers({
			'Content-Type': type,
			'Cache-Control': 'private, no-store',
			'Referrer-Policy': 'no-referrer',
			'X-Content-Type-Options': 'nosniff',
			'Content-Security-Policy': fileAssetPolicy(type),
			'X-Kody-File-Asset': '1',
			'Accept-Ranges': 'bytes',
		})
		const download =
			query.get('download') === 'true' ||
			settings.disposition === 'attachment' ||
			!inlineFileType(type)
		headers.set(
			'Content-Disposition',
			`${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
		)
		if (range === false) {
			headers.set('Content-Range', `bytes */${bytes}`)
			return new Response(null, { status: 416, headers })
		}
		if (range)
			headers.set(
				'Content-Range',
				`bytes ${range.offset}-${range.offset + range.length - 1}/${bytes}`,
			)
		headers.set('Content-Length', String(range ? range.length : bytes))
		const object =
			request.method === 'HEAD' || publicDeck
				? null
				: await fileObjectReader(env, result.ownerId).get(
						fileBlobKey(result.ownerId, file.id, revision.id),
						range ? { range } : undefined,
					)
		if (request.method !== 'HEAD' && !object && !publicDeck)
			throw new Error('Not found')
		if (signed || publicAsset) {
			headers.set('Access-Control-Allow-Origin', '*')
			headers.set(
				'Access-Control-Expose-Headers',
				'Accept-Ranges, Content-Disposition, Content-Range',
			)
		}
		if (publicAsset) {
			headers.set('Cache-Control', settings.cacheControl)
		}
		const body =
			request.method !== 'HEAD' && publicDeck
				? range
					? publicDeck.slice(range.offset, range.offset + range.length)
					: publicDeck
				: (object?.body ?? null)
		return new Response(body, {
			status: range ? 206 : 200,
			headers,
		})
	} catch {
		return new Response('Shared file unavailable.', {
			status: 404,
			headers: { 'Cache-Control': 'private, no-store' },
		})
	}
}

const signedAssetPayload = z.object({
	expiresAt: z.number().int(),
	revisionId: fileIdSchema,
})

async function resolveSignedAsset(
	env: Env,
	params: z.infer<typeof scope>,
	signature: string | null,
) {
	if (
		!signature ||
		signature.length > 512 ||
		params.rootId !== params.itemId ||
		env.FILES_COLLABORATION_ENABLED === 'false'
	)
		throw new Error('File unavailable.')
	const { getOrgBySlug, isOrgActive } = await import('../../src/orgs/repo.ts')
	const { ownerIdFromStored } =
		await import('@kody-internal/shared/owner-person-ids.ts')
	const { openSignedAsset } = await import('../../src/files/public-links.ts')
	const { fileStoreRpc } = await import('../../src/files/client.ts')
	const { fileLinkEnabled } = await import('../../src/files/feature.ts')
	const org = await getOrgBySlug(env.APP_DB, params.orgSlug)
	if (
		!org ||
		!(await isOrgActive(env.APP_DB, org.id)) ||
		!(await fileLinkEnabled(env, org.id))
	)
		throw new Error('File unavailable.')
	const ownerId = ownerIdFromStored(org.id)
	const payload = signedAssetPayload.parse(
		JSON.parse(await openSignedAsset(env, ownerId, params.itemId, signature)),
	)
	if (payload.expiresAt <= Date.now()) throw new Error('File unavailable.')
	const store = fileStoreRpc(env, ownerId)
	const { loadFileAncestors } = await import('../../src/files/tree-access.ts')
	const ancestors = await loadFileAncestors(
		(id) => store.metadata(ownerId, id),
		params.itemId,
	)
	const file = ancestors.get(params.itemId)
	if (!file || [...ancestors.values()].some((ancestor) => ancestor.trashedAt))
		throw new Error('File unavailable.')
	const revision = await store.revision(ownerId, file.id, payload.revisionId)
	if (!revision) throw new Error('File unavailable.')
	return {
		ownerId,
		file: { ...file, revisionId: revision.id, revisions: [revision] },
	}
}
