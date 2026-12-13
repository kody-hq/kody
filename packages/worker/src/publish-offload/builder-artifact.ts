import {
	publishBuilderArtifactPath,
	publishBuilderDiscoveryPath,
} from '@kody-internal/shared/publish-builder-artifact.ts'

declare const __KODY_PUBLISH_BUILDER_DIGEST__: string

export function deployedPublishBuilderDigest() {
	return typeof __KODY_PUBLISH_BUILDER_DIGEST__ === 'string'
		? __KODY_PUBLISH_BUILDER_DIGEST__
		: undefined
}

export async function servePublishBuilderArtifact(
	request: Request,
	url: URL,
	assets: Env['ASSETS'] | undefined,
): Promise<Response | undefined> {
	const digest = deployedPublishBuilderDigest()
	if (!digest || (request.method !== 'GET' && request.method !== 'HEAD')) return
	if (url.pathname === publishBuilderDiscoveryPath) {
		return new Response(
			request.method === 'HEAD' ? null : JSON.stringify({ digest }),
			{
				headers: {
					'Content-Type': 'application/json',
					'Cache-Control': 'no-store',
				},
			},
		)
	}
	if (url.pathname !== publishBuilderArtifactPath(digest) || !assets) return
	const response = await assets.fetch(request)
	if (!response.ok && response.status !== 304) return response
	const headers = new Headers(response.headers)
	headers.set('Content-Type', 'application/octet-stream')
	headers.set('Cache-Control', 'public, max-age=31536000, immutable')
	return new Response(response.body, { status: response.status, headers })
}
