import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import { ifNoneMatchMatches } from '@kody-internal/shared/if-none-match.ts'
import { createPublishedPackagePromiseCache } from '#worker/package-registry/published-package-cache.ts'
import {
	assetPrefix,
	readAssetManifest,
	type AssetManifest,
} from '#worker/publish-offload/asset-upload.ts'

const manifests = createPublishedPackagePromiseCache<AssetManifest>()

function singleRange(value: string, size: number) {
	const parts = /^bytes=(\d*)-(\d*)$/i.exec(value)
	if (!parts || !size || (!parts[1] && !parts[2])) return null
	const offset = parts[1]
		? Number(parts[1])
		: Math.max(0, size - Number(parts[2]))
	const end =
		parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1
	return offset <= end ? { offset, length: end - offset + 1 } : null
}

export function resolveAssetByteRange(input: {
	request: Request
	size: number
	etag: string | null
}):
	| { kind: 'full' }
	| { kind: 'partial'; offset: number; length: number; contentRange: string }
	| { kind: 'unsatisfiable'; contentRange: string } {
	const requested =
		input.request.method === 'GET' &&
		(!input.request.headers.has('If-Range') ||
			(input.etag !== null &&
				input.request.headers.get('If-Range') === input.etag))
			? input.request.headers.get('Range')
			: null
	const single = requested && /^bytes=(\d+-\d*|-\d+)$/i.test(requested)
	if (!single) return { kind: 'full' }
	const range = singleRange(requested, input.size)
	if (!range) {
		return {
			kind: 'unsatisfiable',
			contentRange: `bytes */${input.size}`,
		}
	}
	return {
		kind: 'partial',
		offset: range.offset,
		length: range.length,
		contentRange: `bytes ${range.offset}-${range.offset + range.length - 1}/${input.size}`,
	}
}

export async function serveExternalAsset(input: {
	env: Env
	packageId: string
	owner: string
	digest: string
	request: Request
	path: string
	immutable: boolean
	appBasePath: string
	cacheControl: string
	publicHistoryOnly?: boolean
	onCurrent?: () => void
}) {
	const { env, packageId, digest, request, path } = input
	const bucket = env.REPO_SESSION_BLOBS
	const load = (key: string) =>
		manifests.getOrCreate({
			cacheKey: packageId + ':' + key,
			create: () => readAssetManifest(bucket, packageId, key),
		})
	let file = (await load(digest)).files.find((f) => f.path === path)
	if (file) input.onCurrent?.()
	if (!file && input.immutable) {
		const history =
			await env.APP_DB.prepare(`SELECT assets_manifest_digest FROM package_app_asset_releases
 WHERE package_id=? AND EXISTS (SELECT 1 FROM saved_packages WHERE id=package_app_asset_releases.package_id AND (was_public=1 OR (?=0 AND is_internet_visible=0)) AND user_id=? AND deleted_at IS NULL) AND assets_manifest_digest<>? AND assets_manifest_digest<>''
 ORDER BY served_at DESC,rowid DESC LIMIT 5`)
				.bind(packageId, input.publicHistoryOnly ? 1 : 0, input.owner, digest)
				.all<{ assets_manifest_digest: string }>()
		for (const older of history.results) {
			const previous = await load(older.assets_manifest_digest)
			if (!previous.immutable.some((prefix) => path.startsWith(prefix + '/')))
				continue
			file = previous.files.find((f) => f.path === path)
			if (file) break
		}
	}
	if (!file) return null
	const etag = '"' + file.sha256 + '"'
	const headers = new Headers({
		'Cache-Control': input.cacheControl,
		'Content-Type': file.type,
		'X-Content-Type-Options': 'nosniff',
		'Accept-Ranges': 'bytes',
		ETag: etag,
	})
	if (file.type.startsWith('text/javascript'))
		headers.set(
			'Service-Worker-Allowed',
			input.appBasePath.replace(/\/+$/, '') + '/',
		)
	if (ifNoneMatchMatches(request.headers.get('If-None-Match'), etag))
		return new Response(null, { status: 304, headers })
	const resolved = resolveAssetByteRange({ request, size: file.bytes, etag })
	if (resolved.kind === 'unsatisfiable') {
		headers.set('Content-Range', resolved.contentRange)
		return new Response(null, { status: 416, headers })
	}
	const range =
		resolved.kind === 'partial'
			? { offset: resolved.offset, length: resolved.length }
			: null
	if (resolved.kind === 'partial')
		headers.set('Content-Range', resolved.contentRange)
	headers.set('Content-Length', String(range?.length ?? file.bytes))
	if (request.method === 'HEAD') return new Response(null, { headers })
	const blob = await withDeadline(
		{ label: 'package_assets.get', timeoutMs: outboundTimeoutMs.r2 },
		() =>
			bucket.get(assetPrefix(packageId) + file.sha256, range ? { range } : {}),
	)
	return blob
		? new Response(blob.body, { headers, status: range ? 206 : 200 })
		: null
}
