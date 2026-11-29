// effect-edge: file ancestor metadata callback
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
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

export const publicFileAssetHttp = Effect.fn(
	'public-file-assets.publicFileAssetHttp',
)(function* ({
	params,
}: {
	params: { orgSlug: string; rootId: string; token: string; itemId: string }
}) {
	const parsed = scope.safeParse(params)
	if (!parsed.success) return new Response('Not found', { status: 404 })
	const [
		{ getRequest },
		{ getStartRequestEnv },
		{ publicFileScope },
		{ fileBlobKey },
		{ fileObjectReader },
		{ parseFileRange, fileAssetPolicy, inlineFileType },
		{ detectFileMediaType },
	] = yield* Effect.all(
		[
			loadServerModule(
				'@tanstack/react-start/server',
				() => import('@tanstack/react-start/server'),
			),
			loadServerModule('./request-env.ts', () => import('./request-env.ts')),
			loadServerModule(
				'../../src/files/public-links.ts',
				() => import('../../src/files/public-links.ts'),
			),
			loadServerModule(
				'../../src/files/object-keys.ts',
				() => import('../../src/files/object-keys.ts'),
			),
			loadServerModule(
				'../../src/files/object-storage.ts',
				() => import('../../src/files/object-storage.ts'),
			),
			loadServerModule(
				'#universal/file-assets.ts',
				() => import('#universal/file-assets.ts'),
			),
			loadServerModule(
				'#universal/file-viewers.ts',
				() => import('#universal/file-viewers.ts'),
			),
		],
		{ concurrency: 'unbounded' },
	)
	return yield* Effect.catchCause(
		Effect.gen(function* () {
			const env = getStartRequestEnv()
			const request = getRequest()
			const query = new URL(request.url).searchParams
			const signed = params.token === signedAssetRouteToken
			const publicAsset = !signed && query.get('asset') === '1'
			const result = signed
				? yield* resolveSignedAsset(env, params, query.get('signature'))
				: yield* legacy('publicFileScope', () =>
						publicFileScope(
							env,
							params.orgSlug,
							params.rootId,
							params.token,
							params.itemId,
						),
					)
			const file = result.file
			const revision = file.revisions.find(
				(revision) => revision.id === file.revisionId,
			)
			if (!revision) return yield* Effect.fail(new Error('Not found'))
			const range = parseFileRange(
					request.headers.get('Range'),
					revision.bytes,
				),
				type = detectFileMediaType(file.name, file.mediaType)
			const { fileStoreRpc } = yield* loadServerModule(
				'../../src/files/client.ts',
				() => import('../../src/files/client.ts'),
			)
			const settings =
				signed || publicAsset
					? ((yield* Effect.mapError(
							outbound(
								'public-file-assets.assetSettings',
								() =>
									fileStoreRpc(env, result.ownerId).assetSettings(
										result.ownerId,
										file.id,
									),
								{ timeout: 'Infinity' },
							),
							outboundCause,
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
				headers.set('Content-Range', `bytes */${revision.bytes}`)
				return new Response(null, { status: 416, headers })
			}
			if (range)
				headers.set(
					'Content-Range',
					`bytes ${range.offset}-${range.offset + range.length - 1}/${revision.bytes}`,
				)
			headers.set(
				'Content-Length',
				String(range ? range.length : revision.bytes),
			)
			const object =
				request.method === 'HEAD'
					? null
					: yield* legacy('fileObjectReader.get', () =>
							fileObjectReader(env, result.ownerId).get(
								fileBlobKey(result.ownerId, file.id, revision.id),
								range ? { range } : undefined,
							),
						)
			if (request.method !== 'HEAD' && !object)
				return yield* Effect.fail(new Error('Not found'))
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
			return new Response(object?.body ?? null, {
				status: range ? 206 : 200,
				headers,
			})
		}),
		() =>
			Effect.sync(() => {
				return new Response('Shared file unavailable.', {
					status: 404,
					headers: { 'Cache-Control': 'private, no-store' },
				})
			}),
	)
})

const signedAssetPayload = z.object({
	expiresAt: z.number().int(),
	revisionId: fileIdSchema,
})

const resolveSignedAsset = Effect.fn('public-file-assets.resolveSignedAsset')(
	function* (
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
			return yield* Effect.fail(new Error('File unavailable.'))
		const { getOrgBySlug, isOrgActive } = yield* loadServerModule(
			'../../src/orgs/repo.ts',
			() => import('../../src/orgs/repo.ts'),
		)
		const { ownerIdFromStored } = yield* loadServerModule(
			'@kody-internal/shared/owner-person-ids.ts',
			() => import('@kody-internal/shared/owner-person-ids.ts'),
		)
		const { openSignedAsset } = yield* loadServerModule(
			'../../src/files/public-links.ts',
			() => import('../../src/files/public-links.ts'),
		)
		const { fileStoreRpc } = yield* loadServerModule(
			'../../src/files/client.ts',
			() => import('../../src/files/client.ts'),
		)
		const { fileLinkEnabled } = yield* loadServerModule(
			'../../src/files/feature.ts',
			() => import('../../src/files/feature.ts'),
		)
		const org = yield* legacy('getOrgBySlug', () =>
			getOrgBySlug(env.APP_DB, params.orgSlug),
		)
		if (
			!org ||
			!(yield* legacy('isOrgActive', () => isOrgActive(env.APP_DB, org.id))) ||
			!(yield* legacy('fileLinkEnabled', () => fileLinkEnabled(env, org.id)))
		)
			return yield* Effect.fail(new Error('File unavailable.'))
		const ownerId = ownerIdFromStored(org.id)
		const payload = signedAssetPayload.parse(
			JSON.parse(
				yield* legacy('openSignedAsset', () =>
					openSignedAsset(env, ownerId, params.itemId, signature),
				),
			),
		)
		if (payload.expiresAt <= (yield* Clock.currentTimeMillis))
			return yield* Effect.fail(new Error('File unavailable.'))
		const store = fileStoreRpc(env, ownerId)
		const { loadFileAncestors } = yield* loadServerModule(
			'../../src/files/tree-access.ts',
			() => import('../../src/files/tree-access.ts'),
		)
		const ancestors = yield* legacy('loadFileAncestors', () =>
			loadFileAncestors(
				(id) =>
					runEdge(
						outbound(
							'public-file-assets.metadata',
							() => store.metadata(ownerId, id),
							{ timeout: 'Infinity' },
						),
					),
				params.itemId,
			),
		)
		const file = ancestors.get(params.itemId)
		if (!file || [...ancestors.values()].some((ancestor) => ancestor.trashedAt))
			return yield* Effect.fail(new Error('File unavailable.'))
		const revision = yield* Effect.mapError(
			outbound(
				'public-file-assets.revision',
				() => store.revision(ownerId, file.id, payload.revisionId),
				{ timeout: 'Infinity' },
			),
			outboundCause,
		)
		if (!revision) return yield* Effect.fail(new Error('File unavailable.'))
		return {
			ownerId,
			file: { ...file, revisionId: revision.id, revisions: [revision] },
		}
	},
)
