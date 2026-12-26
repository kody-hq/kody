import { AsyncLocalStorage } from 'node:async_hooks'
import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { workerDefaultCache } from './worker-default-cache.ts'
import { prepareNonceHtmlForDelivery } from './anonymous-html-nonce.ts'
import { getCanonicalAppBaseUrl } from '#worker/app-base-url.ts'
import {
	anonymousHtmlCacheControl,
	anonymousVisibilityGatedCacheControl,
	clearRetiredSiteBannerDismissCookie,
	type AnonymousDocumentCachePolicy,
	requestHasRetiredSiteBannerDismissCookie,
	requestNeedsPrivateHtml,
} from '#app/anonymous-html-cache.ts'
import { parseReferralCode } from '#universal/referral-program.ts'
import { prefersMarkdown } from '#app/markdown-negotiation.ts'

export const anonymousHtmlEdgeCacheHeader = 'X-Kody-Cache'
export const anonymousHtmlCacheAcceptHtml = 'html'
export const anonymousHtmlCacheKeyPathPrefix = '/__kody-anonymous-html'

const browserVaryStorageHeader = 'X-Kody-Browser-Vary'
/** The Cache-Control the render declared; the stored copy carries the store lifetime instead. */
const browserCacheControlStorageHeader = 'X-Kody-Browser-Cache-Control'
/** Epoch milliseconds at which the stored document was rendered. */
const renderedAtStorageHeader = 'X-Kody-Rendered-At'

/**
 * The Workers Cache API ignores `stale-while-revalidate`: `cache.match`
 * returns nothing once `max-age` has passed, so the window the marketing
 * policy declares never applied inside the Worker and one visitor per
 * minute, per URL and data center, waited for a full render. The Worker
 * implements a window itself: an entry is stored for the fresh and stale
 * lifetimes together, and its render time decides how it is served.
 *
 * Only while the `anonymous-html-stale-refresh` flag is on for the page, which
 * the caller states by passing `refresh`. Without it this module stores and
 * serves exactly as it did before the window existed.
 */
const anonymousHtmlFreshSeconds = 60
/**
 * Seconds past the fresh minute a marketing copy may still be served while
 * it is replaced, so no copy is served older than two minutes. The window
 * counts from the copy's render and a hit does not restart it. The pattern
 * this answers is one visit per page and location a little over a minute
 * after the one that rendered the copy (measured at 70 seconds); every such
 * gap from 60 to 120 seconds is covered. The policy header declares 300. Nothing measured needs more
 * than this, and a shorter window is a fresher page.
 */
const anonymousHtmlStaleSeconds = 60
/**
 * A background render that has not settled after this long is presumed
 * dropped (Workers cancels work that outlives `waitUntil`), so the next
 * stale request may start another.
 */
const refreshAbandonedAfterMs = 30_000
/** A render that stored nothing is not retried for this long. */
const refreshFailureBackoffMs = 10_000
/** Head start the stale response gets over its background render. */
const refreshDelayMs = 0
/** Background renders one isolate runs at once, across all pages. */
const maxConcurrentRefreshes = 8
/** Pages one isolate tracks at once, rendering or waiting out a failure. */
const maxRefreshMarks = 256

/**
 * Seconds a stored copy may be served past its fresh lifetime. Only the
 * marketing policy declares a stale window; visibility-gated documents answer
 * to an owner's switch and keep their hard one-minute limit.
 */
function staleSecondsForCacheControl(cacheControl: string | null) {
	return cacheControl === anonymousHtmlCacheControl
		? anonymousHtmlStaleSeconds
		: 0
}

type AnonymousHtmlRefresh = {
	cacheKeyUrl: string
	/** The stored render time of the stale copy this refresh replaces. */
	staleRenderedAt: string
	/**
	 * `stored`: the render replaced the stale copy. `superseded`: a storeable
	 * render found another copy under the key and left it there. `rejected`:
	 * nothing storeable came back.
	 */
	outcome: 'stored' | 'superseded' | 'rejected'
}
const refreshStorage = new AsyncLocalStorage<AnonymousHtmlRefresh>()
/**
 * Per cache key URL: the time before which no new refresh may start, and
 * whether a render is still running. Entries are dropped once that time
 * passes, so the map holds only the last half minute of stale pages.
 */
const refreshMarks = isolateCollection(
	new Map<string, { until: number; running: boolean }>(),
)

/**
 * The request a background refresh renders: the stale entry's URL and
 * nothing else from the visitor who triggered it. No cookie, credential,
 * language, user agent or address of theirs can shape the shared copy.
 */
function buildAnonymousHtmlRefreshRequest(request: Request) {
	return new Request(request.url, {
		method: 'GET',
		headers: { Accept: 'text/html,text/plain;q=0.9,*/*;q=0.8' },
	})
}

/**
 * Start at most one background render per stale entry in this isolate.
 * `render` must run {@link serveAnonymousHtmlFromCache} for the refresh
 * request inside the scope this sets up; that call stores the document under
 * the usual store rules, and only over the copy this refresh set out to
 * replace ({@link storeAnonymousHtmlRefresh}).
 *
 * A render that finishes with nothing storeable (an error page, a redirect, a
 * response that sets a cookie or is no longer public, a truncated body)
 * removes the stale entry: the page may have changed for good, so the next
 * visitor gets a render of their own, as they would have without the stale
 * window. Only the copy this refresh set out to replace is removed
 * ({@link deleteAnonymousHtmlRenderedAt}). A render that throws or never
 * settles proves nothing and leaves the entry to run out its original
 * lifetime.
 */
function refreshStaleAnonymousHtml(
	cache: Cache,
	cacheKey: Request,
	/** The stored render time of the stale copy being replaced. */
	staleRenderedAt: string,
	request: Request,
	render: (request: Request) => Promise<unknown>,
): Promise<void> | undefined {
	const now = Date.now()
	let running = 0
	for (const [url, mark] of refreshMarks) {
		// A render Workers dropped never settles; its mark runs out here.
		if (mark.until <= now) refreshMarks.delete(url)
		else if (mark.running) running += 1
	}
	if (refreshMarks.has(cacheKey.url)) return undefined
	if (running >= maxConcurrentRefreshes) return undefined
	if (refreshMarks.size >= maxRefreshMarks) return undefined
	const mark = { until: now + refreshAbandonedAfterMs, running: true }
	refreshMarks.set(cacheKey.url, mark)
	const refresh: AnonymousHtmlRefresh = {
		cacheKeyUrl: cacheKey.url,
		staleRenderedAt,
		outcome: 'rejected',
	}
	return (async () => {
		try {
			// Rendering is CPU work on the isolate's one thread. Started in this
			// turn it would run before the stale response leaves, and the visitor
			// would wait for the render after all.
			await new Promise((resolve) => setTimeout(resolve, refreshDelayMs))
			await refreshStorage.run(refresh, () =>
				render(buildAnonymousHtmlRefreshRequest(request)),
			)
			if (refresh.outcome === 'rejected') {
				await deleteAnonymousHtmlRenderedAt(cache, cacheKey, staleRenderedAt)
			}
		} catch (error) {
			reportHandledError('serve-anonymous-html-from-cache-refresh', error)
		} finally {
			mark.running = false
			// A later attempt may already own the entry; leave its mark alone.
			if (refreshMarks.get(cacheKey.url) === mark) {
				// A superseded refresh has nothing to retry: the key holds a copy
				// that answers to its own render time.
				if (refresh.outcome !== 'rejected') refreshMarks.delete(cacheKey.url)
				else mark.until = Date.now() + refreshFailureBackoffMs
			}
		}
	})()
}

/**
 * Remove the entry only while it is still the copy rendered at `renderedAt`.
 * While a refresh renders, a visitor's miss (in this isolate once the stale
 * window ends, or in another isolate of the same location at any time) or
 * another isolate's refresh can store a newer copy under the same key, and
 * that copy must outlive a refresh that failed to replace the older one.
 *
 * The Cache API has no conditional delete, so this reads the entry and then
 * deletes it. A copy stored between those two calls is still removed; the
 * cost is one render a visitor waits for, never a wrong page.
 */
async function deleteAnonymousHtmlRenderedAt(
	cache: Cache,
	cacheKey: Request,
	renderedAt: string,
) {
	const current = await cache.match(cacheKey)
	if (!current) return
	// Only the headers are needed. Not awaited: nothing here depends on the
	// body being released first.
	void current.body?.cancel().catch(() => {})
	if (current.headers.get(renderedAtStorageHeader) !== renderedAt) return
	await cache.delete(cacheKey)
}

/**
 * Store a background refresh's page only over the copy it set out to replace.
 * While the refresh rendered, a visitor's miss (in this isolate once the stale
 * window ended, or in another isolate of the same location at any time) or
 * another isolate's refresh can have stored a different copy under the same
 * key. That copy was stored later than the one this refresh read, and an
 * unconditional `put` would replace it with a page that may be older and
 * restart its freshness clock.
 *
 * An absent entry is stored over: the stale copy ran out its lifetime or a
 * failed refresh removed it, nothing is there to protect, and the next
 * visitor would otherwise wait for a render this one has already done.
 *
 * The Cache API has no conditional put, so this reads the entry and then
 * stores. A copy stored between those two calls is still replaced; the page
 * that replaces it was rendered within the same half minute.
 */
async function storeAnonymousHtmlRefresh(
	cache: Cache,
	cacheKey: Request,
	response: Response,
	staleRenderedAt: string,
): Promise<AnonymousHtmlRefresh['outcome']> {
	const stored = await storeCompleteAnonymousHtml(
		cache,
		cacheKey,
		response,
		true,
		async () => {
			const current = await cache.match(cacheKey)
			if (!current) return true
			// Only the headers are needed; a failed release changes nothing here.
			void current.body?.cancel().catch(() => {})
			return current.headers.get(renderedAtStorageHeader) === staleRenderedAt
		},
	)
	return stored === 'superseded' ? 'superseded' : stored ? 'stored' : 'rejected'
}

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
	if (requestNeedsPrivateHtml(request)) return false
	// Skip shared cache while the retired dismiss cookie is present so origin
	// can expire it (Set-Cookie responses are never stored).
	if (requestHasRetiredSiteBannerDismissCookie(request)) return false
	if (requestBypassesAnonymousHtmlCache(request)) return false
	if (prefersMarkdown(request)) return false
	let url: URL
	try {
		url = new URL(request.url)
	} catch {
		return false
	}
	// Legacy app hosts and package-app hosts have their own handlers (308
	// redirects, package apps) that must run on every request; only the
	// canonical first-party origin is safe to answer from the shared cache.
	// Permanent: saved MCP client configs keep pointing at legacy app hosts, so those hosts keep serving.
	if (url.origin !== getCanonicalAppBaseUrl({ env, requestUrl: url })) {
		return false
	}
	return (
		!url.searchParams.has('authuser') &&
		!parseReferralCode({ searchParams: url.searchParams })
	)
}

/**
 * Keep the URL search string without reserializing `searchParams`, since the
 * router can distinguish encodings such as `%7E` and `~`. Prefix the request
 * path with the Worker version and representation rather than adding query
 * parameters that could replace caller-supplied values.
 */
export function buildAnonymousHtmlCacheKey(
	request: Request,
	env: AnonymousHtmlCacheEnv,
) {
	const versionId = env.CF_VERSION_METADATA?.id.trim()
	if (!versionId) throw new Error('HTML cache requires Worker version metadata')
	const url = new URL(request.url)
	const origin = getCanonicalAppBaseUrl({ env, requestUrl: url })
	const keyPrefix = [
		anonymousHtmlCacheKeyPathPrefix,
		encodeURIComponent(versionId),
		anonymousHtmlCacheAcceptHtml,
	].join('/')
	return new Request(`${origin}${keyPrefix}${url.pathname}${url.search}`, {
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
function isCompleteHtmlDocument(html: string) {
	return /<\/html\s*>/i.test(html)
}

function isStoreableAnonymousCacheBody(contentType: string, body: string) {
	const lowerType = contentType.toLowerCase()
	if (lowerType.includes('text/html')) return isCompleteHtmlDocument(body)
	if (lowerType.includes('text/plain')) return body.length > 0
	return false
}

function buildAnonymousHtmlCacheEntry(
	response: Response,
	html: string,
	/** Store for the stale window, with the render time. Off: the plain copy. */
	timed: boolean,
) {
	const headers = new Headers(response.headers)
	headers.delete(anonymousHtmlEdgeCacheHeader)
	const originalVary = headers.get('Vary')
	if (originalVary) {
		headers.set(browserVaryStorageHeader, originalVary)
	}
	stripCookieVary(headers)
	// The Cache API expires on `max-age` alone, so the stored copy states the
	// whole lifetime. Deliveries restore the declared policy.
	const cacheControl = headers.get('Cache-Control')
	if (timed && cacheControl) {
		headers.set(browserCacheControlStorageHeader, cacheControl)
		headers.set(
			'Cache-Control',
			`public, max-age=${anonymousHtmlFreshSeconds + staleSecondsForCacheControl(cacheControl)}`,
		)
		headers.set(renderedAtStorageHeader, String(Date.now()))
		headers.delete('Age')
	}
	return new Response(html, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

async function storeCompleteAnonymousHtml(
	cache: Cache,
	cacheKey: Request,
	response: Response,
	timed: boolean,
	/** Asked once the body is known to be storeable; false leaves the entry. */
	mayReplace?: () => Promise<boolean>,
) {
	// Buffer first: an errored or truncated body must never reach `put`.
	const body = await response.text()
	const contentType = response.headers.get('Content-Type') ?? ''
	if (!isStoreableAnonymousCacheBody(contentType, body)) {
		if (contentType.toLowerCase().includes('text/html')) {
			console.warn('anonymous-html-cache-skip-incomplete', {
				url: cacheKey.url,
				bytes: body.length,
			})
		}
		return false
	}
	if (mayReplace && !(await mayReplace())) return 'superseded' as const
	await cache.put(cacheKey, buildAnonymousHtmlCacheEntry(response, body, timed))
	return true
}

type AnonymousHtmlCacheEntryRead = {
	lookup: 'HIT' | 'STALE'
	/** Present on a copy stored with its render time. */
	timed?: {
		ageSeconds: number
		cacheControl: string
		/** The stored render time, as written. */
		renderedAt: string
	}
}

/**
 * How a matched entry may be served, or null for a miss.
 *
 * A plain copy (stored with the stale window off) is whatever the Cache API
 * still returns, as before the window existed. A timed copy answers to its
 * own render time, which no later hit moves: fresh for a minute, then stale for the marketing window
 * when `staleWindow` is on, then a miss. With the window off a timed copy
 * past its fresh minute is a miss, which is what ends stale serving when the
 * flag is turned off while such copies are still in the cache.
 */
function readAnonymousHtmlCacheEntry(
	cached: Response,
	policy: AnonymousDocumentCachePolicy | undefined,
	staleWindow: boolean,
): AnonymousHtmlCacheEntryRead | null {
	const renderedAtHeader = cached.headers.get(renderedAtStorageHeader)
	if (renderedAtHeader === null) return { lookup: 'HIT' }
	const renderedAt = Number(renderedAtHeader)
	const cacheControl = cached.headers.get(browserCacheControlStorageHeader)
	if (!Number.isFinite(renderedAt) || renderedAt <= 0 || !cacheControl) {
		return null
	}
	const ageSeconds = Math.max(0, Math.floor((Date.now() - renderedAt) / 1000))
	const timed = { ageSeconds, cacheControl, renderedAt: renderedAtHeader }
	if (ageSeconds < anonymousHtmlFreshSeconds) return { lookup: 'HIT', timed }
	const staleSeconds =
		staleWindow && policy === 'marketing'
			? staleSecondsForCacheControl(cacheControl)
			: 0
	if (ageSeconds < anonymousHtmlFreshSeconds + staleSeconds) {
		return { lookup: 'STALE', timed }
	}
	return null
}

function withAnonymousHtmlCacheLookup(
	response: Response,
	lookup: 'HIT' | 'STALE' | 'MISS',
	method: string,
	entry?: AnonymousHtmlCacheEntryRead & { reportAge: boolean },
) {
	const headers = new Headers(response.headers)
	if (entry) {
		if (entry.timed) {
			headers.delete(renderedAtStorageHeader)
			headers.delete(browserCacheControlStorageHeader)
			// A copy past its fresh lifetime is for this delivery only: nothing
			// downstream may keep it and add its own lifetime on top.
			headers.set(
				'Cache-Control',
				lookup === 'STALE' ? 'private, no-store' : entry.timed.cacheControl,
			)
			if (entry.reportAge) {
				headers.set('Age', String(entry.timed.ageSeconds))
			}
		}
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

export async function serveAnonymousHtmlFromCache(
	request: Request,
	env: AnonymousHtmlCacheEnv,
	ctx: Pick<ExecutionContext, 'waitUntil'>,
	next: () => Promise<Response>,
	options: {
		policy?: AnonymousDocumentCachePolicy
		nonce?: string
		/**
		 * Turns the stale window on for this request. Render the given anonymous
		 * request through this same function, outside the triggering visitor's
		 * request. Without it nothing is stored for, or served from, the window.
		 */
		refresh?: (request: Request) => Promise<unknown>
	} = {},
): Promise<Response> {
	const staleWindow = options.refresh !== undefined
	const eligible = isAnonymousHtmlCacheRequest(request, env, options.policy)
	if (!eligible) {
		return prepareNonceHtmlForDelivery(await next(), { cached: false })
	}

	const cacheKey = buildAnonymousHtmlCacheKey(request, env)
	const cache = workerDefaultCache()
	const refresh = refreshStorage.getStore()
	if (refresh) {
		// A background refresh: render, never serve the entry being replaced, and
		// settle only once the copy is stored, superseded or rejected.
		const response = await next()
		if (
			cache &&
			request.method === 'GET' &&
			refresh.cacheKeyUrl === cacheKey.url &&
			isAnonymousHtmlCacheStoreable(response)
		) {
			refresh.outcome = await storeAnonymousHtmlRefresh(
				cache,
				cacheKey,
				response,
				refresh.staleRenderedAt,
			)
		} else {
			await response.body?.cancel()
		}
		return new Response(null, {
			status: 204,
			headers: { 'Cache-Control': 'no-store' },
		})
	}
	if (cache) {
		const cached = await cache.match(cacheKey).catch((error: unknown) => {
			// Hot path: one log per failed read, then the uncached fallback.
			reportHandledError('serve-anonymous-html-from-cache-match', error)
			return undefined
		})
		const entry = cached
			? readAnonymousHtmlCacheEntry(cached, options.policy, staleWindow)
			: null
		if (cached && entry) {
			if (entry.lookup === 'STALE' && entry.timed && options.refresh) {
				const refreshing = refreshStaleAnonymousHtml(
					cache,
					cacheKey,
					entry.timed.renderedAt,
					request,
					options.refresh,
				)
				if (refreshing) ctx.waitUntil(refreshing)
			}
			return prepareNonceHtmlForDelivery(
				withAnonymousHtmlCacheLookup(cached, entry.lookup, request.method, {
					...entry,
					reportAge: staleWindow,
				}),
				{ cached: true, nonce: options.nonce },
			)
		}
		await cached?.body?.cancel()
	}

	const response = await next()
	if (
		request.method === 'GET' &&
		cache &&
		isAnonymousHtmlCacheStoreable(response)
	) {
		ctx.waitUntil(
			storeCompleteAnonymousHtml(
				cache,
				cacheKey,
				response.clone(),
				staleWindow,
			).catch((error: unknown) => {
				reportHandledError('serve-anonymous-html-from-cache-put', error)
			}),
		)
	}
	return prepareNonceHtmlForDelivery(
		withAnonymousHtmlCacheLookup(response, 'MISS', request.method),
		{ cached: false },
	)
}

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

export async function deliverAnonymousDocument(
	request: Request,
	response: Response,
) {
	return expireRetiredSiteBannerDismissCookie(
		request,
		await prepareNonceHtmlForDelivery(response, { cached: false }),
	)
}
