import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { buildProvidersEnabled } from './flag.ts'
import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import { z } from 'zod'
import { invalidRequest } from '#worker/open-api/errors.ts'
import { readRequestBodyUpTo } from '#worker/read-request-body-up-to.ts'
import {
	inferPackageAppAssetContentType,
	resolvePackageAppAssetSourcePath,
} from '#worker/package-runtime/package-app-assets-directory.ts'
import {
	packageAppClientModuleNamePattern,
	packageAppVersionAssetName,
} from '#worker/package-runtime/package-app-client-module-name.ts'
import { sha256Hex } from './module-hashes.ts'
import type { PublishBuildRow } from './store.ts'

const assetSchema = z.object({
	directory: z.string().min(1).max(512),
	immutable: z.array(z.string().max(512)).max(100),
	files: z
		.array(
			z.object({
				path: z.string().min(1).max(512),
				sha256: z.string().regex(/^[a-f0-9]{64}$/),
				bytes: z
					.number()
					.int()
					.min(0)
					.max(95 * 1024 * 1024),
			}),
		)
		.min(1)
		.max(2000),
})

export function canonicalAssets(value: unknown) {
	const parsed = assetSchema.safeParse(value)
	if (!parsed.success)
		throw invalidRequest(
			'Invalid assets. Use at most 2,000 files, 95 MiB each. Compress or split larger files.',
		)
	const { directory, immutable, files } = parsed.data
	const sizes = new Map<string, number>()
	const paths = new Set<string>()
	let bytes = 0
	const entries = files.map((file) => {
		if (
			!resolvePackageAppAssetSourcePath({
				assetsDirectory: directory,
				relativePath: file.path,
			}) ||
			file.path === packageAppVersionAssetName ||
			packageAppClientModuleNamePattern.test(file.path) ||
			paths.has(file.path)
		)
			throw invalidRequest(
				'Reserved, unsafe or duplicate asset path: ' + file.path,
			)
		if (sizes.has(file.sha256) && sizes.get(file.sha256) !== file.bytes)
			throw invalidRequest('Conflicting lengths for the same asset digest.')
		sizes.set(file.sha256, file.bytes)
		paths.add(file.path)
		bytes += file.bytes
		return { ...file, type: inferPackageAppAssetContentType(file.path) }
	})
	if (bytes > 512 * 1024 * 1024)
		throw invalidRequest('Assets exceed 512 MiB. Compress or remove files.')
	return {
		directory,
		immutable: immutable.sort(),
		files: entries.sort((x, y) => (x.path < y.path ? -1 : 1)),
	}
}
export type AssetManifest = ReturnType<typeof canonicalAssets>
export function assetPrefix(id: string) {
	return 'package-assets/v1/' + id + '/'
}
function assetManifestKey(id: string, digest: string) {
	return assetPrefix(id) + 'manifests/' + digest
}
export async function readAssetManifest(
	bucket: R2Bucket,
	id: string,
	digest: string,
) {
	const object = await withDeadline(
		{ label: 'package_assets.get', timeoutMs: outboundTimeoutMs.r2 },
		() => bucket.get(assetManifestKey(id, digest)),
	)
	if (!object)
		throw invalidRequest(
			'Missing asset manifest. Run kody package publish on the machine with the generated files.',
		)
	return object.json<AssetManifest>()
}

async function missingAssets(
	bucket: R2Bucket,
	id: string,
	manifest: AssetManifest,
) {
	const missing = new Set<string>()
	const files = [...new Map(manifest.files.map((f) => [f.sha256, f])).values()]
	for (let i = 0; i < files.length; i += 6) {
		await Promise.all(
			files.slice(i, i + 6).map(async (file) => {
				const head = await withDeadline(
					{ label: 'package_assets.head', timeoutMs: outboundTimeoutMs.r2 },
					() => bucket.head(assetPrefix(id) + file.sha256),
				)
				if (head?.size !== file.bytes) missing.add(file.sha256)
			}),
		)
	}
	return [...missing]
}

export async function acceptsPrivateBuildAssets(
	env: Env,
	row: PublishBuildRow,
) {
	if (
		(row.origin !== 'context' && row.origin !== 'provider') ||
		!(await buildProvidersEnabled(
			env.APP_DB,
			row.requester_user_id,
			row.org_id,
		))
	)
		return false
	const app = await getSavedPackageById(env.APP_DB, {
		userId: row.owner_user_id,
		packageId: row.package_id,
	})
	return app?.isInternetVisible === false
}

export async function assetUpload(
	env: Env,
	row: PublishBuildRow,
	request: Request,
	action: string,
) {
	const bucket = env.REPO_SESSION_BLOBS
	if (
		row.status !== 'uploading' ||
		row.assets_sealed ||
		(row.origin !== 'cli' &&
			(action === 'prepare'
				? !(await acceptsPrivateBuildAssets(env, row))
				: !row.assets_digest))
	)
		throw invalidRequest('This ticket cannot upload assets.')
	if (action === 'prepare') {
		const body = await readRequestBodyUpTo(request, 4 * 1024 * 1024)
		if (!body.ok) throw invalidRequest('Asset manifest exceeds 4 MiB.')
		const manifest = canonicalAssets(
			JSON.parse(new TextDecoder().decode(body.bytes)),
		)
		const bytes = new TextEncoder().encode(JSON.stringify(manifest))
		const digest = await sha256Hex(bytes)
		const saved = await env.APP_DB.prepare(
			"UPDATE publish_builds SET assets_digest=? WHERE id=? AND status='uploading' AND (assets_digest IS NULL OR assets_digest=?)",
		)
			.bind(digest, row.id, digest)
			.run()
		if (!saved.meta.changes)
			throw invalidRequest('Asset output changed. Retry publish.')
		await withDeadline(
			{ label: 'package_assets.put', timeoutMs: 5 * 60_000 },
			() =>
				bucket.put(assetManifestKey(row.package_id, digest), bytes, {
					sha256: digest,
				}),
		)
		return Response.json({
			digest,
			missing: await missingAssets(bucket, row.package_id, manifest),
		})
	}
	if (!row.assets_digest)
		throw invalidRequest('Prepare the asset manifest first.')
	const manifest = await readAssetManifest(
		bucket,
		row.package_id,
		row.assets_digest,
	)
	if (action === 'seal') {
		const missing = await missingAssets(bucket, row.package_id, manifest)
		if (missing.length) return Response.json({ missing }, { status: 409 })
		const result = await env.APP_DB.prepare(
			"UPDATE publish_builds SET assets_sealed=1 WHERE id=? AND assets_digest=? AND status='uploading'",
		)
			.bind(row.id, row.assets_digest)
			.run()
		if (!result.meta.changes)
			throw invalidRequest('Asset ticket changed. Retry publish.')
		return Response.json({ digest: row.assets_digest })
	}
	const file = manifest.files.find((f) => f.sha256 === action)
	if (!file || request.headers.get('content-length') !== String(file.bytes))
		throw invalidRequest('Asset size differs from the manifest. Retry publish.')
	await withDeadline(
		{ label: 'package_assets.put', timeoutMs: 30 * 60_000 },
		() =>
			bucket.put(assetPrefix(row.package_id) + action, request.body, {
				sha256: action,
			}),
	)
	return Response.json({ sha256: action })
}
