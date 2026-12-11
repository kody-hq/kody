import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { inferPackageAppAssetContentType } from '#worker/package-runtime/package-app-assets-directory.ts'
import { directAssetsDocumentSchema } from '#worker/publish-offload/direct-assets.ts'
import { sha256Hex } from '#worker/publish-offload/module-hashes.ts'
import {
	publishBuildBlobKey,
	publishBuildDocumentKey,
} from '#worker/publish-offload/store.ts'
import type { PackagePreviewRow } from './repo.ts'

export async function readStaticPreviewAsset(input: {
	bucket: R2Bucket
	preview: PackagePreviewRow
	pathname: string
	method: string
}) {
	const { build_id: buildId, deployment_digest: digest } = input.preview
	if (!buildId || !digest || input.preview.kind !== 'static') return null
	let path: string
	try {
		const segments = input.pathname.slice(1).split('/').map(decodeURIComponent)
		if (
			segments.some(
				(segment) => segment.includes('/') || segment.includes('\\'),
			)
		)
			return null
		path = segments.join('/')
	} catch {
		return null
	}
	const manifest = await withDeadline(
		{ label: 'preview_manifest.get', timeoutMs: outboundTimeoutMs.r2 },
		async () => {
			const stored = await input.bucket.get(
				publishBuildDocumentKey(buildId, digest),
			)
			return stored ? await stored.text() : null
		},
	)
	if (manifest === null || (await sha256Hex(manifest)) !== digest) return null
	const parsed = directAssetsDocumentSchema.safeParse(JSON.parse(manifest))
	if (!parsed.success) return null
	const file =
		parsed.data.files.find(({ path: candidate }) => candidate === path) ??
		parsed.data.files.find(
			({ path: candidate }) =>
				candidate ===
				`${path && !path.endsWith('/') ? `${path}/` : path}index.html`,
		)
	if (!file) return null
	const contentType = inferPackageAppAssetContentType(file.path)
	let offset = 0
	const body =
		input.method === 'HEAD'
			? null
			: new ReadableStream<Uint8Array>({
					async pull(controller) {
						const hash = file.chunks[offset++]
						if (!hash) {
							controller.close()
							return
						}
						const bytes = await withDeadline(
							{ label: 'preview_blob.get', timeoutMs: outboundTimeoutMs.r2 },
							async () => {
								const object = await input.bucket.get(
									publishBuildBlobKey(buildId, hash),
								)
								if (!object) throw new Error('Preview asset chunk unavailable.')
								return await object.arrayBuffer()
							},
						)
						controller.enqueue(new Uint8Array(bytes))
					},
				})
	return { body, contentType, size: file.size }
}
