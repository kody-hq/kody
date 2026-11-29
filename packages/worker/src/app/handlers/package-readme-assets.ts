// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { loadPackagePage } from '#app/package-page.ts'
import { resolveCommunityPackageUrl } from '#worker/community/package-url.ts'
import { getCommunityListingById } from '#worker/community/repo.ts'
import {
	buildPackageReadmeAssetHeaders,
	loadPackageReadmeAssetBytes,
	packageReadmeAssetCacheControl,
	packageReadmeAssetPrivateCacheControl,
	sniffPackageReadmeImageContentType,
} from '#worker/community/package-readme-asset.ts'
import {
	isPackageReadmeImagePath,
	resolvePackageReadmeImagePath,
} from '#universal/package-readme-images.ts'
import { isReservedPackageFilesKodyId } from '#universal/package-files.ts'

function notFound() {
	return new Response('Not found', { status: 404 })
}

function selectedAssetPath(relativePath: string | undefined) {
	return resolvePackageReadmeImagePath(relativePath ?? '', '')
}

const servePublishedPackageReadmeAsset = Effect.fn(
	'package-readme-assets.servePublishedPackageReadmeAsset',
)(function* (input: {
	env: Env
	sourceId: string
	commit: string
	relativePath: string
	cacheControl: string
}) {
	if (!isPackageReadmeImagePath(input.relativePath)) return notFound()
	const bytes = yield* legacy(
		'package-readme-assets.servePublishedPackageReadmeAsset.loadPackageReadmeAssetBytes',
		() =>
			loadPackageReadmeAssetBytes({
				env: input.env,
				sourceId: input.sourceId,
				commit: input.commit,
				relativePath: input.relativePath,
			}),
	)
	if (!bytes) return notFound()
	const contentType = sniffPackageReadmeImageContentType(
		bytes,
		input.relativePath,
	)
	if (!contentType) return notFound()
	return new Response(Uint8Array.from(bytes), {
		headers: buildPackageReadmeAssetHeaders({
			contentType,
			byteLength: bytes.byteLength,
			etag: `"${input.commit}:${input.relativePath}:${bytes.byteLength}"`,
			cacheControl: input.cacheControl,
		}),
	})
})

export function createCommunityPackageAssetHandler(env: Env) {
	return ({
		request,
		params,
	}: {
		request: Request
		params: {
			username: string
			kodyId: string
			relativePath: string | undefined
		}
	}) =>
		runEdge(
			Effect.gen(function* () {
				if (isReservedPackageFilesKodyId(params.kodyId)) return notFound()
				const relativePath = selectedAssetPath(params.relativePath)
				if (!relativePath) return notFound()

				const publicTarget = yield* legacy(
					'package-readme-assets.createCommunityPackageAssetHandler.resolveCommunityPackageUrl',
					() =>
						resolveCommunityPackageUrl({
							db: env.APP_DB,
							username: params.username,
							kodyId: params.kodyId,
						}),
				)
				if (publicTarget) {
					const listing = yield* legacy(
						'package-readme-assets.createCommunityPackageAssetHandler.getCommunityListingById',
						() =>
							getCommunityListingById(env.APP_DB, {
								listingId: publicTarget.listingId,
								includeDelisted: false,
							}),
					)
					if (!listing) return notFound()
					return yield* servePublishedPackageReadmeAsset({
						env,
						sourceId: listing.sourceId,
						commit: listing.pinnedCommit,
						relativePath,
						cacheControl: packageReadmeAssetCacheControl,
					})
				}

				const page = yield* legacy(
					'package-readme-assets.createCommunityPackageAssetHandler.loadPackagePage',
					() =>
						loadPackagePage({
							env,
							request,
							username: params.username,
							kodyId: params.kodyId,
						}),
				)
				if (page.kind !== 'page' || !page.ownerPackage || !page.viewerIsOwner) {
					return notFound()
				}
				return yield* servePublishedPackageReadmeAsset({
					env,
					sourceId: page.ownerPackage.sourceId,
					commit: page.ownerPackage.publishedCommit ?? '',
					relativePath,
					cacheControl: packageReadmeAssetPrivateCacheControl,
				})
			}),
		)
}

export function createCommunityDetailAssetHandler(env: Env) {
	return ({
		params,
	}: {
		params: { listingId: string; relativePath: string | undefined }
	}) =>
		runEdge(
			Effect.gen(function* () {
				const relativePath = selectedAssetPath(params.relativePath)
				if (!relativePath) return notFound()

				const listing = yield* legacy(
					'package-readme-assets.createCommunityDetailAssetHandler.getCommunityListingById',
					() =>
						getCommunityListingById(env.APP_DB, {
							listingId: params.listingId,
							includeDelisted: false,
						}),
				)
				if (!listing) return notFound()

				return yield* servePublishedPackageReadmeAsset({
					env,
					sourceId: listing.sourceId,
					commit: listing.pinnedCommit,
					relativePath,
					cacheControl: packageReadmeAssetCacheControl,
				})
			}),
		)
}
