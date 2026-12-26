import {
	anonymousDocumentCachePolicy,
	anonymousDocumentStaleWindow,
} from '../document-cache-policy.ts'
import {
	getResponseHeaders,
	transferResponseBodyOwnership,
} from '@tanstack/react-start/server'
import { getGlobalStartContext, getRouterInstance } from '@tanstack/react-start'
import { getStartRequestEnv } from './request-env.ts'
import { secureNativeResponse } from '../../src/app/native-response-envelope.ts'
import { serveAnonymousHtmlFromCache } from '../../src/app/anonymous-html-edge-cache.ts'
import { anonymousHtmlStaleRefreshEnabled } from '../../src/app/anonymous-html-stale-refresh-flag.ts'
import { deferWork } from '../../src/deferred-work.ts'

export async function serveNativeDocument(
	request: Request,
	next: () => Promise<Response>,
) {
	const context = getGlobalStartContext()
	if (!context?.nonce)
		throw new Error('Document cache requires its request nonce')
	const env = getStartRequestEnv()
	const router = await getRouterInstance()
	const { pathname } = new URL(request.url)
	const policy = anonymousDocumentCachePolicy(router, pathname)
	let source: Response | undefined
	const result = await serveAnonymousHtmlFromCache(
		request,
		env,
		{
			waitUntil: (promise) => {
				void deferWork('anonymous-document-cache-write-failed', () => promise)
			},
		},
		async () => {
			source = await next()
			const response = secureNativeResponse(
				request,
				source,
				env,
				context.nonce,
				context.documentFailure,
				policy,
			)
			// Event cookies are merged after route middleware. They disqualify every
			// content type, including text indexes with an existing public policy.
			const eventHeaders = getResponseHeaders()
			if (eventHeaders.has('Set-Cookie'))
				response.headers.set('Cache-Control', 'no-store')
			const robots = eventHeaders.get('X-Robots-Tag')
			if (robots != null) response.headers.set('X-Robots-Tag', robots)
			return response
		},
		{
			policy:
				context.documentFailure || getResponseHeaders().has('Set-Cookie')
					? undefined
					: policy,
			nonce: context.nonce,
			// Only while the `anonymous-html-stale-refresh` flag is on for this
			// page, and never for a page that opted out of the stale window (the
			// Community index, whose listings answer to delisting). Without it the
			// cache stores and serves with no stale window at all. A stale copy is replaced by rendering a new request
			// that carries nothing of this visitor's, through the whole HTTP
			// boundary so it gets its own request context, nonce and Start event.
			// The deferred work sink of this request keeps it alive.
			refresh:
				anonymousDocumentStaleWindow(router, pathname) &&
				anonymousHtmlStaleRefreshEnabled(env, request)
					? async (refreshRequest) => {
							const { handleRequest } = await import('../http-entry.ts')
							const response = await handleRequest(refreshRequest, env)
							await response.body?.cancel()
						}
					: undefined,
		},
	)
	// Cloning for cache storage tees the SSR body. Tell Start that the returned
	// branch still owns its stream, otherwise middleware replacement disposes it.
	return source?.body && result.body
		? transferResponseBodyOwnership(source, result)
		: result
}
