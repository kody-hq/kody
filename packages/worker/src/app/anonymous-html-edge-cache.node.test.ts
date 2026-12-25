import { afterEach, expect, test, vi } from 'vitest'
import {
	anonymousHtmlCacheControl,
	anonymousVisibilityGatedCacheControl,
} from '#app/anonymous-html-cache.ts'
import {
	anonymousHtmlCacheAcceptHtml,
	anonymousHtmlCacheKeyPathPrefix,
	buildAnonymousHtmlCacheKey,
	isAnonymousHtmlCacheRequest,
	isAnonymousHtmlCacheStoreable,
	serveAnonymousHtmlFromCache,
} from '#app/anonymous-html-edge-cache.ts'

function htmlResponse(input: {
	status?: number
	cacheControl?: string
	contentType?: string
	setCookie?: string
}) {
	const headers = new Headers({
		'Content-Type': input.contentType ?? 'text/html; charset=utf-8',
		'Cache-Control': input.cacheControl ?? anonymousHtmlCacheControl,
		Vary: 'Cookie',
	})
	if (input.setCookie) headers.set('Set-Cookie', input.setCookie)
	return new Response('<html></html>', {
		status: input.status ?? 200,
		headers,
	})
}

const version = { CF_VERSION_METADATA: { id: 'version-1' } }
const canonicalEnv = {
	...version,
	APP_BASE_URL: 'https://kody.codes',
	APP_LEGACY_HOSTS: 'kody.codes.legacy.example',
	PACKAGE_APP_BASE_URL: 'https://kody-apps.example',
}

test('anonymous HTML Cache API stores only cookie-less 200 HTML with the shared TTL', () => {
	const home = 'https://kody.codes/'
	const requestCases: Array<
		[
			string,
			RequestInit,
			boolean,
			Parameters<typeof isAnonymousHtmlCacheRequest>[1]?,
		]
	> = [
		[home, {}, true],
		[`${home}?%61uthuser=&keep=1`, {}, false],
		[home, { method: 'HEAD' }, true],
		[home, { method: 'POST' }, false],
		[home, { headers: { Cookie: 'kody_session=stale' } }, false],
		[
			home,
			{
				headers: {
					Cookie:
						'kody_site_banner_dismiss=11111111-1111-4111-8111-111111111111',
				},
			},
			false,
		],
		[home, { headers: { Authorization: 'Bearer x' } }, false],
		[home, { headers: { 'Cache-Control': 'no-cache' } }, false],
		[home, { headers: { Accept: 'text/markdown' } }, false],
		[home, { headers: { Accept: 'text/html' } }, true],
		['https://kody.codes/llms.txt', {}, true],
		['https://kody.codes/docs/llms.txt', {}, true],
		['https://kody.codes/login', {}, true],
		['https://kody.codes/signup', {}, true],
		[
			'https://kody.codes/login',
			{ headers: { Cookie: 'kody_session=stale' } },
			false,
		],
		[
			'https://kody.codes/signup',
			{ headers: { Cookie: 'kody_session=stale' } },
			false,
		],
		['https://kody.codes/?ref=alice', {}, false],
		['https://kody.codes.legacy.example/', {}, false],
		['https://kody-apps.example/', {}, false],
		[
			'https://preview.example.workers.dev/pricing',
			{},
			true,
			{ ...version, APP_BASE_URL: 'https://preview.example.workers.dev' },
		],
		['http://localhost:3742/', {}, true, version],
		[home, {}, false, {}],
		// `pnpm run dev` and the Playwright web server: a stored page would hide
		// the next edit from an anonymous tab for the stale-while-revalidate window.
		['http://localhost:3742/', {}, false, { WRANGLER_IS_LOCAL_DEV: 'true' }],
	]
	expect(
		requestCases.filter(
			([url, init, expected, env = canonicalEnv]) =>
				isAnonymousHtmlCacheRequest(
					new Request(url, init),
					env,
					'marketing',
				) !== expected,
		),
	).toEqual([])

	const htmlKey = buildAnonymousHtmlCacheKey(
		new Request('https://preview.example.workers.dev/pricing?utm=1', {
			method: 'HEAD',
			headers: { Accept: 'text/html' },
		}),
		{ ...version, APP_BASE_URL: 'https://kody.codes' },
	)
	expect(htmlKey.method).toBe('GET')
	expect(htmlKey.url).toBe(
		`https://kody.codes${anonymousHtmlCacheKeyPathPrefix}/version-1/${anonymousHtmlCacheAcceptHtml}/pricing?utm=1`,
	)
	const keyFor = (url: string) =>
		buildAnonymousHtmlCacheKey(new Request(url), {
			...version,
			APP_BASE_URL: 'https://kody.codes',
		}).url
	expect(keyFor('https://preview.example.workers.dev/pricing?utm=1')).toBe(
		htmlKey.url,
	)
	// Each raw query the router can render gets its own entry.
	const rawQueryKeys = [
		'https://kody.codes/blog?x=a~b',
		'https://kody.codes/blog?x=a%7Eb',
		'https://kody.codes/blog?x=a~b&__worker_version=version-1',
		'https://kody.codes/blog?x=a~b&__accept=html',
		'https://kody.codes/blog?__accept=html&x=a~b',
		'https://kody.codes/blog?x=a+b',
		'https://kody.codes/blog?x=a%20b',
	].map(keyFor)
	expect(new Set(rawQueryKeys).size).toBe(rawQueryKeys.length)

	const storeableCases: Array<[Parameters<typeof htmlResponse>[0], boolean]> = [
		[{}, true],
		[{ cacheControl: anonymousVisibilityGatedCacheControl }, true],
		[{ status: 404 }, false],
		[{ setCookie: 'kody_session=x; Path=/' }, false],
		[{ contentType: 'application/json' }, false],
		[{ contentType: 'text/plain; charset=utf-8' }, true],
		[{ cacheControl: 'no-store' }, false],
		[
			{
				contentType: 'text/plain; charset=utf-8',
				cacheControl: 'public, max-age=300',
			},
			false,
		],
	]
	expect(
		storeableCases.filter(
			([input, expected]) =>
				isAnonymousHtmlCacheStoreable(htmlResponse(input)) !== expected,
		),
	).toEqual([])
})

test('routes that do not opt in never look up shared entries', () => {
	expect(
		isAnonymousHtmlCacheRequest(
			new Request('https://kody.codes/account'),
			canonicalEnv,
		),
	).toBe(false)
})

afterEach(() => {
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

/**
 * The Cache API as Cloudflare documents it: an entry is gone once its
 * `max-age` has passed, and `stale-while-revalidate` is not supported by
 * `cache.put` or `cache.match`.
 */
function stubDocumentedCacheApi() {
	const stored = new Map<string, { response: Response; expiresAt: number }>()
	vi.stubGlobal('caches', {
		default: {
			match: async (key: Request) => {
				const entry = stored.get(key.url)
				if (!entry || Date.now() >= entry.expiresAt) return undefined
				return entry.response.clone()
			},
			put: async (key: Request, response: Response) => {
				const maxAge = Number(
					/max-age=(\d+)/.exec(
						response.headers.get('Cache-Control') ?? '',
					)?.[1],
				)
				stored.set(key.url, {
					response,
					expiresAt: Date.now() + maxAge * 1000,
				})
			},
		},
	})
}

async function visitsSeventySecondsApart(input: {
	policy: 'marketing' | 'visibility'
	cacheControl: string
	visits: number
}) {
	stubDocumentedCacheApi()
	vi.useFakeTimers({ toFake: ['Date'] })
	const env = { ...version, APP_BASE_URL: 'https://kody.codes' }
	const url = 'https://kody.codes/community'
	const counts = { waitedForRender: 0, backgroundRenders: 0 }
	const lookups: Record<string, number> = {}
	for (let visit = 0; visit < input.visits; visit += 1) {
		const pending: Array<Promise<unknown>> = []
		const ctx = {
			waitUntil: (work: Promise<unknown>) => void pending.push(work),
		}
		const serve = (request: Request, visitor: boolean): Promise<Response> =>
			serveAnonymousHtmlFromCache(
				request,
				env,
				ctx,
				async () => {
					if (visitor) counts.waitedForRender += 1
					else counts.backgroundRenders += 1
					return htmlResponse({ cacheControl: input.cacheControl })
				},
				{
					policy: input.policy,
					refresh: (refreshRequest) => serve(refreshRequest, false),
				},
			)
		const response = await serve(new Request(url), true)
		await response.text()
		while (pending.length > 0) await pending.shift()
		const lookup = response.headers.get('X-Kody-Cache') ?? 'none'
		lookups[lookup] = (lookups[lookup] ?? 0) + 1
		vi.setSystemTime(Date.now() + 70_000)
	}
	return { ...counts, lookups }
}

test('of 100 visits 70 seconds apart, one waits for a marketing render and every visibility-gated visit still does', async () => {
	// Without stale serving every one of these visits was a miss: the Cache
	// API dropped the entry at 60 seconds and the visitor waited for the render.
	await expect(
		visitsSeventySecondsApart({
			policy: 'marketing',
			cacheControl: anonymousHtmlCacheControl,
			visits: 100,
		}),
	).resolves.toEqual({
		waitedForRender: 1,
		backgroundRenders: 99,
		lookups: { MISS: 1, STALE: 99 },
	})
	await expect(
		visitsSeventySecondsApart({
			policy: 'visibility',
			cacheControl: anonymousVisibilityGatedCacheControl,
			visits: 100,
		}),
	).resolves.toEqual({
		waitedForRender: 100,
		backgroundRenders: 0,
		lookups: { MISS: 100 },
	})
})
