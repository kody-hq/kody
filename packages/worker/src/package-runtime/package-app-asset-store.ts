import {
	type UploadedPackageAppAssetFile,
	uploadedPackageAppAssetMaxBytes,
} from '@kody-internal/shared/package-app-assets-declaration.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { publishBuildDocumentSchema } from '#worker/publish-offload/document-schema.ts'
import { publishOffloadLimits } from '#worker/publish-offload/policy.ts'
import {
	getPublishBuild,
	publishBuildBlobKey,
	readPublishBuildDocument,
} from '#worker/publish-offload/store.ts'
import {
	inferPackageAppAssetContentType,
	resolvePackageAppAssetSourcePath,
	validatePackageAppAssetsDirectory,
} from './package-app-assets-directory.ts'

type AssetVersion = {
	sourceId: string
	packageId: string
	commit: string
}

type AssetFile = Omit<UploadedPackageAppAssetFile, 'chunks'> & {
	contentType: string
}

type AssetManifest = {
	version: 1
	files: Array<AssetFile>
}

export type UploadedAppAssetsPublish = { commit: string; buildId?: string }

export class PackageAppAssetUploadError extends Error {}

export const missingUploadedAppAssetsMessage =
	'This app declares uploaded assets. Build the assets in the Git-ignored directory and run `kody package publish --build local`.'

function versionPrefix({ packageId, sourceId, commit }: AssetVersion) {
	return `package-app-assets/${encodeURIComponent(packageId)}/${encodeURIComponent(sourceId)}/${encodeURIComponent(commit)}/`
}

function manifestKey(version: AssetVersion) {
	return `${versionPrefix(version)}manifest.json`
}

function blobKey(version: AssetVersion, sha256: string) {
	return `${versionPrefix(version)}blobs/${sha256}`
}

async function readManifest(bucket: R2Bucket, version: AssetVersion) {
	const object = await withDeadline(
		{
			label: 'package_app_assets.get_manifest',
			timeoutMs: outboundTimeoutMs.r2,
		},
		() => bucket.get(manifestKey(version)),
	)
	return object ? await object.json<AssetManifest>() : null
}

export async function getUploadedPackageAppAsset(
	bucket: R2Bucket,
	version: AssetVersion,
	path: string,
	immutableHistory = false,
) {
	const manifest = await readManifest(bucket, version)
	const file = manifest?.files.find((entry) => entry.path === path)
	if (file && immutableHistory) {
		const declaration = await withDeadline(
			{
				label: 'package_app_assets.get_immutable',
				timeoutMs: outboundTimeoutMs.r2,
			},
			() => bucket.get(`${versionPrefix(version)}immutable.json`),
		)
		const prefixes = await declaration?.json<Array<string>>()
		if (!prefixes?.some((prefix) => path.startsWith(`${prefix}/`))) return null
	}
	return file ? { ...file, key: blobKey(version, file.sha256) } : null
}

function validateUpload(
	files: Array<UploadedPackageAppAssetFile>,
): AssetManifest {
	const seen = new Set<string>()
	let totalBytes = 0
	const manifest: AssetManifest = { version: 1, files: [] }
	for (const { path, sha256, size } of files) {
		if (
			seen.has(path) ||
			!resolvePackageAppAssetSourcePath({
				assetsDirectory: 'assets',
				relativePath: path,
			})
		) {
			throw new PackageAppAssetUploadError(
				'The uploaded app assets contain a duplicate or invalid path.',
			)
		}
		seen.add(path)
		totalBytes += size
		if (totalBytes > uploadedPackageAppAssetMaxBytes) {
			throw new PackageAppAssetUploadError(
				'Uploaded app assets exceed the 512 MiB total limit.',
			)
		}
		manifest.files.push({
			path,
			sha256,
			size,
			contentType: inferPackageAppAssetContentType(path),
		})
	}
	manifest.files.sort((a, b) =>
		a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
	)
	return manifest
}

async function retainFile(input: {
	bucket: R2Bucket
	version: AssetVersion
	buildId: string
	file: UploadedPackageAppAssetFile
}) {
	const { bucket, version, buildId, file } = input
	const key = blobKey(version, file.sha256)
	const existing = await withDeadline(
		{ label: 'package_app_assets.head_blob', timeoutMs: outboundTimeoutMs.r2 },
		() => bucket.head(key),
	)
	if (existing?.size === file.size) return
	if (file.size === 0) {
		await withDeadline(
			{
				label: 'package_app_assets.put_empty_blob',
				timeoutMs: outboundTimeoutMs.r2,
			},
			() => bucket.put(key, new Uint8Array(), { sha256: file.sha256 }),
		)
		return
	}
	let offset = 0
	let i = 0
	const chunks = new ReadableStream<Uint8Array>({
		async pull(controller) {
			const sha = file.chunks[i++]
			const object = sha
				? await withDeadline(
						{
							label: 'package_app_assets.get_chunk',
							timeoutMs: outboundTimeoutMs.r2,
						},
						() => bucket.get(publishBuildBlobKey(buildId, sha)),
					)
				: null
			const expectedSize = Math.min(
				file.size - offset,
				publishOffloadLimits.chunkBytes,
			)
			if (!object || object.size !== expectedSize) {
				throw new PackageAppAssetUploadError(
					'An uploaded app asset chunk is missing or has the wrong size. Build and upload again.',
				)
			}
			controller.enqueue(new Uint8Array(await object.arrayBuffer()))
			offset += object.size
			if (offset === file.size) controller.close()
		},
	})
	const stream = new FixedLengthStream(file.size)
	const abort = new AbortController()
	try {
		await Promise.all([
			chunks.pipeTo(stream.writable, { signal: abort.signal }),
			withDeadline(
				{
					label: 'package_app_assets.put_blob',
					timeoutMs: outboundTimeoutMs.durableObjectLongWork,
				},
				() => bucket.put(key, stream.readable, { sha256: file.sha256 }),
			),
		])
	} finally {
		abort.abort()
	}
}

export async function prepareUploadedPackageAppAssets(input: {
	env: Pick<Env, 'APP_DB' | 'REPO_SESSION_BLOBS'>
	sourceId: string
	publish: UploadedAppAssetsPublish
	directory: string
	clientDeclared: boolean
	immutablePrefixes: Array<string>
}): Promise<Array<string> | null> {
	const { APP_DB: db, REPO_SESSION_BLOBS: bucket } = input.env
	const { sourceId } = input
	const { commit, buildId } = input.publish
	const source = await db
		.prepare(
			`SELECT entity_id AS package_id FROM entity_sources
		 WHERE id = ? AND entity_kind = 'package' AND deleted_at IS NULL AND deleting_at IS NULL`,
		)
		.bind(sourceId)
		.first<{ package_id: string }>()
	if (!source || !bucket) return null
	const version = { packageId: source.package_id, sourceId, commit }
	if (!buildId && !(await readManifest(bucket, version))) return null
	const matchesBuild = async (id: string) => {
		const row = await getPublishBuild(db, id)
		if (
			!row ||
			row.package_id !== version.packageId ||
			row.source_id !== sourceId ||
			row.commit_sha !== commit ||
			(row.status !== 'sealed' && row.status !== 'committed')
		) {
			throw new PackageAppAssetUploadError(
				'The uploaded asset build does not match this package and commit.',
			)
		}
		const stored = await readPublishBuildDocument({ bucket, row })
		if (stored.kind !== 'ok') return undefined
		const document = publishBuildDocumentSchema.parse(stored.value)
		if (document.commit !== commit) {
			throw new PackageAppAssetUploadError(
				'The sealed asset upload is for a different commit.',
			)
		}
		return document.appAssets
	}
	const files = buildId ? await matchesBuild(buildId) : undefined
	const wanted = files ? validateUpload(files) : null
	if (wanted) {
		const check = validatePackageAppAssetsDirectory({
			assetsDirectory: input.directory,
			sourceFiles: {},
			uploadedPaths: wanted.files.map((file) => file.path),
			clientDeclared: input.clientDeclared,
		})
		if (!check.ok) throw new PackageAppAssetUploadError(check.message)
	}
	const leased = await db
		.prepare(
			`INSERT INTO package_app_asset_versions (source_id, package_id, published_commit, touched_at)
		 SELECT id, entity_id, ?, ? FROM entity_sources
		 WHERE id = ? AND deleted_at IS NULL AND deleting_at IS NULL
		 ON CONFLICT (source_id, published_commit) DO UPDATE SET touched_at = excluded.touched_at
		 WHERE package_app_asset_versions.deleting = 0
		 RETURNING source_id`,
		)
		.bind(commit, Date.now(), sourceId)
		.first<string>('source_id')
	if (!leased)
		throw new PackageAppAssetUploadError(
			'Old assets are being cleaned up. Retry the publish shortly.',
		)
	const existing = await readManifest(bucket, version)
	if (existing) {
		assertSameManifest(existing, wanted)
		return existing.files.map((file) => file.path)
	}
	if (!files || !wanted || !buildId) return null
	for (const file of files) await retainFile({ bucket, version, buildId, file })
	if (input.immutablePrefixes.length) {
		await withDeadline(
			{
				label: 'package_app_assets.put_immutable',
				timeoutMs: outboundTimeoutMs.r2,
			},
			() =>
				bucket.put(
					`${versionPrefix(version)}immutable.json`,
					JSON.stringify(input.immutablePrefixes),
				),
		)
	}
	const sealed = await withDeadline(
		{
			label: 'package_app_assets.seal_manifest',
			timeoutMs: outboundTimeoutMs.r2,
		},
		() =>
			bucket.put(manifestKey(version), JSON.stringify(wanted), {
				onlyIf: { etagDoesNotMatch: '*' },
			}),
	)
	if (!sealed) assertSameManifest(await readManifest(bucket, version), wanted)
	return wanted.files.map((file) => file.path)
}

function assertSameManifest(
	existing: AssetManifest | null,
	wanted: AssetManifest | null,
) {
	if (wanted && JSON.stringify(existing) !== JSON.stringify(wanted)) {
		throw new PackageAppAssetUploadError(
			'Different assets are already sealed for this commit. Create a new commit to publish changed assets.',
		)
	}
}

async function deleteVersionObjects(bucket: R2Bucket, version: AssetVersion) {
	let cursor: string | undefined
	do {
		const page = await withDeadline(
			{
				label: 'package_app_assets.list_version',
				timeoutMs: outboundTimeoutMs.r2,
			},
			() => bucket.list({ prefix: versionPrefix(version), cursor }),
		)
		if (page.objects.length)
			await withDeadline(
				{
					label: 'package_app_assets.delete_version',
					timeoutMs: outboundTimeoutMs.r2,
				},
				() => bucket.delete(page.objects.map(({ key }) => key)),
			)
		cursor = page.truncated ? page.cursor : undefined
	} while (cursor)
}

const unreferencedAssetVersion = `
	NOT EXISTS (
		SELECT 1 FROM entity_sources AS source
		WHERE source.id = asset.source_id AND asset.published_commit IN (
			source.published_commit, source.serving_commit, source.held_commit
		)
	)
	AND NOT EXISTS (
		SELECT 1 FROM (
			SELECT published_commit FROM package_app_served_commits
			WHERE package_id = asset.package_id
			GROUP BY published_commit ORDER BY MAX(served_at) DESC, published_commit LIMIT 6
		) AS recent WHERE recent.published_commit = asset.published_commit
	)
	AND NOT EXISTS (
		SELECT 1 FROM (
			SELECT published_commit FROM package_app_served_commits
			WHERE package_id = asset.package_id AND internet_visible = 1
			GROUP BY published_commit ORDER BY MAX(served_at) DESC, published_commit LIMIT 6
		) AS recent_public WHERE recent_public.published_commit = asset.published_commit
	)`

type AssetVersionRow = {
	source_id: string
	package_id: string
	published_commit: string
}

async function deleteVersion(
	db: D1Database,
	bucket: R2Bucket,
	row: AssetVersionRow,
) {
	await deleteVersionObjects(bucket, {
		sourceId: row.source_id,
		packageId: row.package_id,
		commit: row.published_commit,
	})
	await db
		.prepare(
			`DELETE FROM package_app_asset_versions WHERE source_id = ? AND published_commit = ? AND deleting = 1`,
		)
		.bind(row.source_id, row.published_commit)
		.run()
}

export async function pruneUploadedPackageAppAssets(input: {
	db: D1Database
	bucket: R2Bucket
	now: Date
	batchSize: number
}) {
	const { db, bucket } = input
	const cutoff = input.now.getTime() - 30 * 24 * 60 * 60 * 1000
	const { results } = await db
		.prepare(
			`UPDATE package_app_asset_versions SET deleting = 1, touched_at = ?
		 WHERE (source_id, published_commit) IN (
			SELECT source_id, published_commit FROM package_app_asset_versions AS asset
			WHERE (deleting = 0 AND touched_at < ? AND (${unreferencedAssetVersion}))
				OR (deleting = 1 AND touched_at < ?)
			ORDER BY touched_at LIMIT ?
		 )
		 RETURNING source_id, package_id, published_commit`,
		)
		.bind(
			input.now.getTime(),
			cutoff,
			input.now.getTime() - 60 * 60 * 1000,
			input.batchSize,
		)
		.all<AssetVersionRow>()
	for (const row of results) await deleteVersion(db, bucket, row)
	return results.length
}

export async function deleteUploadedPackageAppAssetsForSource(
	env: Pick<Env, 'APP_DB' | 'REPO_SESSION_BLOBS'>,
	sourceId: string,
) {
	const { APP_DB: db, REPO_SESSION_BLOBS: bucket } = env
	if (!bucket) return
	const { results } = await db
		.prepare(
			`UPDATE package_app_asset_versions SET deleting = 1, touched_at = ? WHERE source_id = ?
		 RETURNING source_id, package_id, published_commit`,
		)
		.bind(Date.now(), sourceId)
		.all<AssetVersionRow>()
	for (const row of results) await deleteVersion(db, bucket, row)
}
