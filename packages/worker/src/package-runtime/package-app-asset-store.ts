import {
	type UploadedPackageAppAssetFile,
	uploadedPackageAppAssetMaxBytes,
} from '@kody-internal/shared/package-app-assets-declaration.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createPublishedPackagePromiseCache } from '#worker/package-registry/published-package-cache.ts'
import {
	inferPackageAppAssetContentType,
	resolvePackageAppAssetSourcePath,
} from './package-app-assets-directory.ts'

export type PackageAssetRelease = { commit: string; hash: string }

export type PackageAssetReleases = {
	published?: PackageAssetRelease | null
	serving?: PackageAssetRelease | null
	held?: PackageAssetRelease | null
	history?: Array<PackageAssetRelease>
}

export function readPackageAssetReleases(source: {
	package_asset_releases?: string | null
}): PackageAssetReleases {
	return source.package_asset_releases
		? (JSON.parse(source.package_asset_releases) as PackageAssetReleases)
		: {}
}

export async function resolveSealedPackageAssetBuild(input: {
	env: Pick<Env, 'APP_DB' | 'REPO_SESSION_BLOBS'>
	buildId: string
	packageId: string
	sourceId: string
	commit: string
	requesterUserId: string
	orgId: string
}) {
	const { getPublishBuild, readPublishBuildDocument } =
		await import('#worker/publish-offload/store.ts')
	const build = await getPublishBuild(input.env.APP_DB, input.buildId)
	if (
		build?.origin === 'assets' &&
		build.status === 'sealed' &&
		build.package_id === input.packageId &&
		build.source_id === input.sourceId &&
		build.commit_sha === input.commit &&
		build.requester_user_id === input.requesterUserId &&
		build.org_id === input.orgId &&
		input.env.REPO_SESSION_BLOBS
	) {
		const document = await readPublishBuildDocument({
			bucket: input.env.REPO_SESSION_BLOBS,
			row: build,
		})
		if (
			document.kind === 'ok' &&
			document.value &&
			typeof document.value === 'object' &&
			'assetManifest' in document.value &&
			typeof document.value.assetManifest === 'string' &&
			/^[a-f0-9]{64}$/.test(document.value.assetManifest)
		)
			return document.value.assetManifest
	}
	throw new McpCallerError(
		'No sealed app asset upload matches this package and Git commit. Run `kody package publish` again from the built checkout.',
	)
}

type AssetManifest = {
	version: 1
	files: Array<UploadedPackageAppAssetFile & { contentType: string }>
}

function assetPrefix(packageId: string) {
	return `package-assets/v1/${encodeURIComponent(packageId)}/`
}

export function packageAssetBlobKey(packageId: string, sha256: string) {
	return assetPrefix(packageId) + sha256
}

function manifestKey(packageId: string, hash: string) {
	return `${assetPrefix(packageId)}manifests/${hash}`
}

const manifestCache = createPublishedPackagePromiseCache<AssetManifest | null>()

export function readPackageAssetManifest(
	env: Env,
	packageId: string,
	hash: string,
) {
	const key = manifestKey(packageId, hash)
	if (!env.REPO_SESSION_BLOBS) return Promise.resolve(null)
	return manifestCache.getOrLoadSettled({
		cacheKey: key,
		load: () =>
			withDeadline(
				{
					label: 'package_assets.read_manifest',
					timeoutMs: outboundTimeoutMs.r2,
				},
				async () => {
					const object = await env.REPO_SESSION_BLOBS.get(key)
					return {
						value: object ? await object.json<AssetManifest>() : null,
						retain: object !== null,
					}
				},
			),
	})
}

export function packageAssetManifest(
	files: Array<UploadedPackageAppAssetFile>,
): AssetManifest {
	const seen = new Set<string>()
	let bytes = 0
	return {
		version: 1,
		files: files
			.map((file) => {
				if (
					seen.has(file.path) ||
					!resolvePackageAppAssetSourcePath({
						assetsDirectory: 'assets',
						relativePath: file.path,
					})
				)
					throw new Error(
						'Uploaded package assets contain a duplicate or invalid path.',
					)
				seen.add(file.path)
				bytes += file.size
				if (bytes > uploadedPackageAppAssetMaxBytes)
					throw new Error(
						'Uploaded package assets exceed the 512 MiB release limit. Split or compress the largest files.',
					)
				return {
					...file,
					contentType: inferPackageAppAssetContentType(file.path),
				}
			})
			.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
	}
}

export async function missingPackageAssetBlobs(
	bucket: R2Bucket,
	packageId: string,
	files: AssetManifest['files'],
) {
	const sizes = new Map<string, number>()
	for (const { sha256, size } of files) {
		if (sizes.has(sha256) && sizes.get(sha256) !== size)
			throw new Error('One asset hash has conflicting file sizes.')
		sizes.set(sha256, size)
	}
	const unique = [...sizes]
	const missing: Array<string> = []
	for (let offset = 0; offset < unique.length; offset += 12) {
		await Promise.all(
			unique.slice(offset, offset + 12).map(async ([sha256, size]) => {
				const object = await withDeadline(
					{ label: 'package_assets.head', timeoutMs: outboundTimeoutMs.r2 },
					() => bucket.head(packageAssetBlobKey(packageId, sha256)),
				)
				if (object?.size !== size) missing.push(sha256)
			}),
		)
	}
	return missing.sort()
}

export async function sealPackageAssetManifest(
	bucket: R2Bucket,
	packageId: string,
	manifest: AssetManifest,
) {
	const body = JSON.stringify(manifest)
	const hash = await sha256Hex(body)
	await withDeadline(
		{ label: 'package_assets.seal_manifest', timeoutMs: outboundTimeoutMs.r2 },
		() =>
			bucket.put(manifestKey(packageId, hash), body, {
				onlyIf: { etagDoesNotMatch: '*' },
			}),
	)
	return hash
}

export async function deletePackageAssets(
	bucket: R2Bucket | undefined,
	packageId: string,
) {
	if (!bucket) return
	let cursor: string | undefined
	do {
		const page = await withDeadline(
			{
				label: 'package_assets.list_deleted_package',
				timeoutMs: outboundTimeoutMs.r2,
			},
			() => bucket.list({ prefix: assetPrefix(packageId), cursor }),
		)
		if (page.objects.length)
			await withDeadline(
				{
					label: 'package_assets.delete_package',
					timeoutMs: outboundTimeoutMs.r2,
				},
				() => bucket.delete(page.objects.map(({ key }) => key)),
			)
		cursor = page.truncated ? page.cursor : undefined
	} while (cursor)
}
