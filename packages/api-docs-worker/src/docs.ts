import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { outbound, outboundCause } from '../../shared/src/effect/outbound.ts'
import { renderApiDocsPage } from './page.ts'

export const defaultOpenApiSpecUrl = 'https://api.kody.codes/openapi.json'
export const openApiProxyPath = '/openapi.json'

export type ApiDocsWorkerEnv = {
	OPENAPI_SPEC_URL?: string
	APP_COMMIT_SHA?: string
}

const allowedMethods = ['GET', 'HEAD'] as const

function withSecurityHeaders(response: Response) {
	const headers = new Headers(response.headers)
	headers.set('X-Content-Type-Options', 'nosniff')
	headers.set('Referrer-Policy', 'no-referrer')
	headers.delete('Set-Cookie')
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

function methodNotAllowed() {
	return withSecurityHeaders(
		new Response('Method not allowed', {
			status: 405,
			headers: {
				Allow: allowedMethods.join(', '),
				'Cache-Control': 'no-store',
			},
		}),
	)
}

function notFound() {
	return withSecurityHeaders(
		new Response('Not found', {
			status: 404,
			headers: { 'Cache-Control': 'no-store' },
		}),
	)
}

function copyOpenApiProxyHeaders(upstream: Response) {
	const headers = new Headers()
	if (upstream.status !== 304) {
		headers.set(
			'Content-Type',
			upstream.headers.get('Content-Type') ?? 'application/json; charset=utf-8',
		)
	}
	headers.set(
		'Cache-Control',
		upstream.headers.get('Cache-Control') ?? 'public, max-age=60',
	)
	const etag = upstream.headers.get('ETag')
	if (etag) headers.set('ETag', etag)
	return headers
}

const proxyOpenApiSpec = Effect.fn('apiDocs.proxyOpenApiSpec')(function* (
	request: Request,
	specUrl: string,
) {
	const upstreamHeaders = new Headers({ Accept: 'application/json' })
	const ifNoneMatch = request.headers.get('If-None-Match')
	if (ifNoneMatch) upstreamHeaders.set('If-None-Match', ifNoneMatch)

	const fetched = yield* Effect.result(
		outbound(
			'apiDocs.fetchOpenApi',
			() =>
				fetch(specUrl, {
					method: 'GET',
					headers: upstreamHeaders,
					redirect: 'follow',
				}),
			{ timeout: Duration.infinity },
		),
	)
	if (Result.isFailure(fetched)) {
		console.error(
			'api-docs-openapi-fetch-failed',
			outboundCause(fetched.failure),
		)
		return withSecurityHeaders(
			Response.json(
				{
					error: {
						code: 'upstream_unavailable',
						message: 'Could not fetch the live OpenAPI document.',
					},
				},
				{ status: 502, headers: { 'Cache-Control': 'no-store' } },
			),
		)
	}
	const upstream = fetched.success

	if (upstream.status === 304) {
		return withSecurityHeaders(
			new Response(null, {
				status: 304,
				headers: copyOpenApiProxyHeaders(upstream),
			}),
		)
	}

	if (!upstream.ok) {
		console.error('api-docs-openapi-upstream-status', upstream.status)
		return withSecurityHeaders(
			Response.json(
				{
					error: {
						code: 'upstream_error',
						message: `OpenAPI upstream returned HTTP ${upstream.status}.`,
					},
				},
				{ status: 502, headers: { 'Cache-Control': 'no-store' } },
			),
		)
	}

	const body =
		request.method === 'HEAD'
			? null
			: yield* outbound('apiDocs.readOpenApi', () => upstream.arrayBuffer(), {
					timeout: Duration.infinity,
				})
	return withSecurityHeaders(
		new Response(body, {
			status: upstream.status,
			headers: copyOpenApiProxyHeaders(upstream),
		}),
	)
})

function docsHtmlResponse(method: string, specUrl: string) {
	const html = renderApiDocsPage({
		title: 'Kody API Reference',
		specPath: openApiProxyPath,
	})
	const specOrigin = new URL(specUrl).origin
	return withSecurityHeaders(
		new Response(method === 'HEAD' ? null : html, {
			status: 200,
			headers: {
				'Content-Type': 'text/html; charset=utf-8',
				'Cache-Control': 'public, max-age=60',
				'Content-Security-Policy': `default-src 'none'; script-src https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https:; font-src https: data:; img-src 'self' https: data:; connect-src 'self' ${specOrigin}; worker-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'`,
			},
		}),
	)
}

/**
 * Public docs surface for `api-docs.kody.codes`. Answers `/health`, serves the
 * Scalar shell at `/`, and proxies `/openapi.json` from the configured API.
 */
export const handleApiDocsRequest = Effect.fn('apiDocs.handleApiDocsRequest')(
	function* (request: Request, env: ApiDocsWorkerEnv) {
		const url = new URL(request.url)
		if (url.pathname === '/health') {
			if (request.method !== 'GET' && request.method !== 'HEAD') {
				return methodNotAllowed()
			}
			return withSecurityHeaders(
				Response.json(
					{ ok: true, commit: env.APP_COMMIT_SHA ?? null },
					{ headers: { 'Cache-Control': 'no-store' } },
				),
			)
		}

		if (
			!allowedMethods.includes(
				request.method as (typeof allowedMethods)[number],
			)
		) {
			return methodNotAllowed()
		}

		if (url.pathname === openApiProxyPath) {
			const specUrl = env.OPENAPI_SPEC_URL?.trim() || defaultOpenApiSpecUrl
			return yield* proxyOpenApiSpec(request, specUrl)
		}

		if (url.pathname === '/' || url.pathname === '') {
			return docsHtmlResponse(
				request.method,
				env.OPENAPI_SPEC_URL?.trim() || defaultOpenApiSpecUrl,
			)
		}

		return notFound()
	},
)
