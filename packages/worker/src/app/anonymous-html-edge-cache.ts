// effect-edge: Cloudflare execution-context background Promise
import * as Result from 'effect/Result'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { prepareNonceHtmlForDelivery } from './anonymous-html-nonce.ts'
import { getCanonicalAppBaseUrl } from '#worker/app-base-url.ts'
import {
	anonymousHtmlCacheControl,
	anonymousVisibilityGatedCacheControl,
	clearRetiredSiteBannerDismissCookie,
	type AnonymousDocumentCachePolicy,
	requestHasRetiredSiteBannerDismissCookie,
	requestHasSessionCookie,
} from '#app/anonymous-html-cache.ts'
import { parseReferralCode } from '#universal/referral-program.ts'
import { prefersMarkdown } from '#app/markdown-negotiation.ts'

export const anonymousHtmlEdgeCacheHeader = 'X-Kody-Cache'
export const anonymousHtmlCacheAcceptParam = '__accept'
export const anonymousHtmlCacheAcceptHtml = 'html'
export const anonymousHtmlCacheVersionParam = '__worker_version'

const browserVaryStorageHeader = 'X-Kody-Browser-Vary'

type AnonymousHtmlCacheEnv = {
	CF_VERSION_METADATA?: { id: string }
	APP_BASE_URL?: string | null
	PACKAGE_APP_BASE_URL?: string | null
	PACKAGE_APP_LEGACY_HOSTS?: string | null
	PACKAGE_APP_LEGACY_REDIRECT?: string | null
	WRANGLER_IS_LOCAL_DEV?: string | undefined
}

function requestBypassesAnonymousHtmlCache(request: Request) {
	const cacheControl = request.headers.get('Cache-Control') ?? ''
	return /\bno-cache\b/i.test(cacheControl)
}

export function isAnonymousHtmlCacheRequest(
	request: Request,
	env: AnonymousHtmlCacheEnv,
	policy?: AnonymousDocumentCachePolicy,
) {
	if (!policy) return false
	// Local dev persists caches.default under .wrangler/state and workerd
	// honors stale-while-revalidate, so a stored document outlives the edit
	// that changed it by minutes: the browser reload Vite triggers after an
	// HMR update carries no `no-cache` and would replay the pre-edit page.
	if (env.WRANGLER_IS_LOCAL_DEV === 'true') return false
	// A previous release may reference assets removed by the current deploy.
	// Without a deployment identity, rendering is safer than sharing HTML.
	if (!env.CF_VERSION_METADATA?.id.trim()) return false
	if (request.method !== 'GET' && request.method !== 'HEAD') return false
	if (request.headers.has('Authorization')) return false
	if (requestHasSessionCookie(request)) return false
	// Skip shared cache while the retired dismiss cookie is present so origin
	// can expire it (Set-Cookie responses are never stored).
	if (requestHasRetiredSiteBannerDismissCookie(request)) return false
	if (requestBypassesAnonymousHtmlCache(request)) return false
	if (prefersMarkdown(request)) return false
	let url: URL
	{
		const attempt = Result.try({
			try: () => new URL(request.url),
			catch: (error) => error,
		})
		if (Result.isFailure(attempt)) {
			return false
		} else {
			url = attempt.success
		}
	}
	// Legacy app hosts and package-app hosts have their own handlers (308
	// redirects, package apps) that must run on every request; only the
	// canonical first-party origin is safe to answer from the shared cache.
	// Permanent: saved MCP client configs keep pointing at legacy app hosts, so those hosts keep serving.
	if (url.origin !== getCanonicalAppBaseUrl({ env, requestUrl: url })) {
		return false
	}
	return !parseReferralCode({ searchParams: url.searchParams })
}

export function buildAnonymousHtmlCacheKey(
	request: Request,
	env: AnonymousHtmlCacheEnv,
) {
	const versionId = env.CF_VERSION_METADATA?.id.trim()
	if (!versionId) throw new Error('HTML cache requires Worker version metadata')
	const url = new URL(request.url)
	url.searchParams.set(anonymousHtmlCacheVersionParam, versionId)
	const origin = getCanonicalAppBaseUrl({ env, requestUrl: url })
	url.searchParams.set(
		anonymousHtmlCacheAcceptParam,
		anonymousHtmlCacheAcceptHtml,
	)
	return new Request(`${origin}${url.pathname}${url.search}`, {
		method: 'GET',
	})
}

export function isAnonymousHtmlCacheStoreable(response: Response) {
	if (response.status !== 200) return false
	if (response.headers.has('Set-Cookie')) return false
	const contentType = response.headers.get('Content-Type') ?? ''
	const lowerType = contentType.toLowerCase()
	// Marketing HTML plus the llms.txt plain-text indexes share this store.
	if (!lowerType.includes('text/html') && !lowerType.includes('text/plain')) {
		return false
	}
	const cacheControl = response.headers.get('Cache-Control')
	return (
		cacheControl === anonymousHtmlCacheControl ||
		cacheControl === anonymousVisibilityGatedCacheControl
	)
}

function stripCookieVary(headers: Headers) {
	const vary = headers.get('Vary')
	if (!vary) return
	const parts = vary
		.split(',')
		.map((part) => part.trim())
		.filter((part) => part.length > 0 && part.toLowerCase() !== 'cookie')
	if (parts.length === 0) headers.delete('Vary')
	else headers.set('Vary', parts.join(', '))
}

/**
 * A streamed SSR document that fails part-way (render error, HMR mid-flight,
 * client abort) can still end cleanly at whatever bytes were written. Only a
 * body that reached the closing `</html>` is a document worth sharing; a
 * shorter one served as a HIT is a blank page for every anonymous visitor
 * until the entry expires. Plain-text companions (llms.txt) only need a
 * non-empty body.
 */
export function isCompleteHtmlDocument(html: string) {
	return /<\/html\s*>/i.test(html)
}

function isStoreableAnonymousCacheBody(contentType: string, body: string) {
	const lowerType = contentType.toLowerCase()
	if (lowerType.includes('text/html')) return isCompleteHtmlDocument(body)
	if (lowerType.includes('text/plain')) return body.length > 0
	return false
}

export function buildAnonymousHtmlCacheEntry(response: Response, html: string) {
	const headers = new Headers(response.headers)
	headers.delete(anonymousHtmlEdgeCacheHeader)
	const originalVary = headers.get('Vary')
	if (originalVary) {
		headers.set(browserVaryStorageHeader, originalVary)
	}
	stripCookieVary(headers)
	return new Response(html, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

const storeCompleteAnonymousHtml = Effect.fn(
	'anonymous-html-edge-cache.storeCompleteAnonymousHtml',
)(function* (cache: Cache, cacheKey: Request, response: Response) {
	// Buffer first: an errored or truncated body must never reach `put`.
	const body = yield* outbound(
		'anonymous-html-edge-cache.text',
		() => response.text(),
		{ timeout: Infinity },
	).pipe(Effect.mapError(outboundCause))
	const contentType = response.headers.get('Content-Type') ?? ''
	if (!isStoreableAnonymousCacheBody(contentType, body)) {
		if (contentType.toLowerCase().includes('text/html')) {
			console.warn('anonymous-html-cache-skip-incomplete', {
				url: cacheKey.url,
				bytes: body.length,
			})
		}
		return
	}
	yield* outbound(
		'anonymous-html-edge-cache.put',
		() => cache.put(cacheKey, buildAnonymousHtmlCacheEntry(response, body)),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
})

function withAnonymousHtmlCacheLookup(
	response: Response,
	lookup: 'HIT' | 'MISS',
	method: string,
) {
	const headers = new Headers(response.headers)
	if (lookup === 'HIT') {
		const storedVary = headers.get(browserVaryStorageHeader)
		headers.delete(browserVaryStorageHeader)
		if (storedVary) {
			headers.set('Vary', storedVary)
		} else {
			headers.set('Vary', 'Cookie')
		}
	}
	headers.set(anonymousHtmlEdgeCacheHeader, lookup)
	if (method === 'HEAD') {
		return new Response(null, {
			status: response.status,
			statusText: response.statusText,
			headers,
		})
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

export function workerDefaultCache(): Cache | null {
	if (typeof caches === 'undefined') return null
	const store = caches as CacheStorage & { default?: Cache }
	return store.default ?? null
}

export const serveAnonymousHtmlFromCache = Effect.fn(
	'anonymous-html-edge-cache.serveAnonymousHtmlFromCache',
)(function* (
	request: Request,
	env: AnonymousHtmlCacheEnv,
	ctx: Pick<ExecutionContext, 'waitUntil'>,
	next: () => Promise<Response>,
	options: { policy?: AnonymousDocumentCachePolicy; nonce?: string } = {},
): Effect.fn.Return<Response, unknown> {
	const eligible = isAnonymousHtmlCacheRequest(request, env, options.policy)
	if (!eligible) {
		return prepareNonceHtmlForDelivery(
			yield* outbound('anonymous-html-edge-cache.next', () => next(), {
				timeout: Infinity,
			}).pipe(Effect.mapError(outboundCause)),
			{ cached: false },
		)
	}

	const cacheKey = buildAnonymousHtmlCacheKey(request, env)
	const cache = workerDefaultCache()
	if (cache) {
		const cached = yield* outbound(
			'anonymous-html-edge-cache.match',
			() => cache.match(cacheKey),
			{ timeout: outboundTimeoutMs.http },
		)
			.pipe(Effect.mapError(outboundCause))
			.pipe(Effect.catch(() => Effect.sync(() => undefined)))
		if (cached) {
			return prepareNonceHtmlForDelivery(
				withAnonymousHtmlCacheLookup(cached, 'HIT', request.method),
				{ cached: true, nonce: options.nonce },
			)
		}
	}

	const response = yield* outbound(
		'anonymous-html-edge-cache.next',
		() => next(),
		{ timeout: Infinity },
	).pipe(Effect.mapError(outboundCause))
	if (
		request.method === 'GET' &&
		cache &&
		isAnonymousHtmlCacheStoreable(response)
	) {
		ctx.waitUntil(
			runEdge(
				storeCompleteAnonymousHtml(cache, cacheKey, response.clone()).pipe(
					Effect.catch((error: unknown) =>
						Effect.sync(() => {
							console.debug('anonymous-html-cache-put-failed', error)
						}),
					),
				),
			),
		)
	}
	return prepareNonceHtmlForDelivery(
		withAnonymousHtmlCacheLookup(response, 'MISS', request.method),
		{ cached: false },
	)
})

function expireRetiredSiteBannerDismissCookie(
	request: Request,
	response: Response,
): Response {
	if (!requestHasRetiredSiteBannerDismissCookie(request)) return response
	const headers = new Headers(response.headers)
	headers.append(
		'Set-Cookie',
		clearRetiredSiteBannerDismissCookie({
			secure: new URL(request.url).protocol === 'https:',
		}),
	)
	// Do not let intermediaries store the clear response; the next request
	// without the cookie can use the shared anonymous HTML cache again.
	headers.set('Cache-Control', 'no-store')
	headers.delete('Vary')
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

export const deliverAnonymousDocument = Effect.fn(
	'anonymous-html-edge-cache.deliverAnonymousDocument',
)(function* (request: Request, response: Response) {
	return expireRetiredSiteBannerDismissCookie(
		request,
		yield* Effect.sync(() =>
			prepareNonceHtmlForDelivery(response, { cached: false }),
		),
	)
})
