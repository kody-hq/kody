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
			delete: async (key: Request) => stored.delete(key.url),
		},
	})
}

async function visitsApart(input: {
	policy: 'marketing' | 'visibility'
	cacheControl: string
	visits: number
	gapSeconds: number
	/** Whether the page is inside the stale window, as the middleware decides. */
	staleWindow: boolean
}) {
	stubDocumentedCacheApi()
	vi.useFakeTimers({ toFake: ['Date'] })
	const env = { ...version, APP_BASE_URL: 'https://kody.codes' }
	const url = 'https://kody.codes/community'
	const counts = { waitedForRender: 0, backgroundRenders: 0 }
	const lookups: Record<string, number> = {}
	let oldestServedSeconds = 0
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
					refresh: input.staleWindow
						? (refreshRequest) => serve(refreshRequest, false)
						: undefined,
				},
			)
		const response = await serve(new Request(url), true)
		await response.text()
		while (pending.length > 0) await pending.shift()
		const lookup = response.headers.get('X-Kody-Cache') ?? 'none'
		lookups[lookup] = (lookups[lookup] ?? 0) + 1
		oldestServedSeconds = Math.max(
			oldestServedSeconds,
			Number(response.headers.get('Age') ?? 0),
		)
		vi.setSystemTime(Date.now() + input.gapSeconds * 1000)
	}
	vi.useRealTimers()
	vi.unstubAllGlobals()
	return { ...counts, lookups, oldestServedSeconds }
}

const marketingVisits = {
	policy: 'marketing' as const,
	cacheControl: anonymousHtmlCacheControl,
	visits: 100,
}

test('of 100 visits 70 seconds apart, one waits for a marketing render inside the stale window and all 100 outside it', async () => {
	// Without stale serving every one of these visits is a miss: the Cache
	// API drops the entry at 60 seconds and the visitor waits for the render.
	await expect(
		visitsApart({ ...marketingVisits, gapSeconds: 70, staleWindow: false }),
	).resolves.toEqual({
		waitedForRender: 100,
		backgroundRenders: 0,
		lookups: { MISS: 100 },
		oldestServedSeconds: 0,
	})
	await expect(
		visitsApart({ ...marketingVisits, gapSeconds: 70, staleWindow: true }),
	).resolves.toEqual({
		waitedForRender: 1,
		backgroundRenders: 99,
		lookups: { MISS: 1, STALE: 99 },
		oldestServedSeconds: 70,
	})
	// Visibility-gated pages never use the window, whatever the caller passes.
	await expect(
		visitsApart({
			policy: 'visibility',
			cacheControl: anonymousVisibilityGatedCacheControl,
			visits: 100,
			gapSeconds: 70,
			staleWindow: true,
		}),
	).resolves.toEqual({
		waitedForRender: 100,
		backgroundRenders: 0,
		lookups: { MISS: 100 },
		oldestServedSeconds: 0,
	})
})

test('the two-minute ceiling covers every gap from 60 to 120 seconds and nothing is served older', async () => {
	const waited: Record<number, { off: number; on: number }> = {}
	let oldestServedSeconds = 0
	for (const gapSeconds of [30, 59, 60, 70, 90, 119, 120, 130, 300]) {
		const off = await visitsApart({
			...marketingVisits,
			gapSeconds,
			staleWindow: false,
		})
		const on = await visitsApart({
			...marketingVisits,
			gapSeconds,
			staleWindow: true,
		})
		waited[gapSeconds] = { off: off.waitedForRender, on: on.waitedForRender }
		oldestServedSeconds = Math.max(oldestServedSeconds, on.oldestServedSeconds)
	}
	// Off, a copy is gone 60 seconds after its render however often it is
	// read, so steady traffic still sends one visitor a minute to a render.
	expect(waited).toEqual({
		30: { off: 50, on: 1 },
		59: { off: 50, on: 1 },
		60: { off: 100, on: 1 },
		70: { off: 100, on: 1 },
		90: { off: 100, on: 1 },
		119: { off: 100, on: 1 },
		120: { off: 100, on: 100 },
		130: { off: 100, on: 100 },
		300: { off: 100, on: 100 },
	})
	expect(oldestServedSeconds).toBe(119)
})

/**
 * Every cache call and response of a fixed run of requests, as text. The
 * same run against the module on `main` (before the stale window existed)
 * produced {@link transcriptWithoutStaleWindow}.
 */
async function transcriptOfFixedRun() {
	const lines: Array<string> = []
	const headerText = (headers: Headers) =>
		[...headers.entries()]
			.map(([name, value]) => `${name}=${value}`)
			.sort()
			.join('; ')
	const stored = new Map<string, { response: Response; expiresAt: number }>()
	vi.stubGlobal('caches', {
		default: {
			match: async (key: Request) => {
				const entry = stored.get(key.url)
				const found = entry && Date.now() < entry.expiresAt
				lines.push(
					`  match ${new URL(key.url).pathname}${new URL(key.url).search} -> ${found ? 'found' : 'nothing'}`,
				)
				return found ? entry.response.clone() : undefined
			},
			put: async (key: Request, response: Response) => {
				const maxAge = Number(
					/max-age=(\d+)/.exec(
						response.headers.get('Cache-Control') ?? '',
					)?.[1],
				)
				lines.push(
					`  put ${new URL(key.url).pathname}${new URL(key.url).search} ${response.status} [${headerText(response.headers)}] ${await response.clone().text()}`,
				)
				stored.set(key.url, {
					response,
					expiresAt: Date.now() + maxAge * 1000,
				})
			},
			delete: async (key: Request) => {
				lines.push(`  delete ${new URL(key.url).pathname}`)
				return stored.delete(key.url)
			},
		},
	})
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date('2026-06-01T00:00:00Z'))
	const env = { ...version, APP_BASE_URL: 'https://kody.codes' }
	const run = async (
		label: string,
		request: Request,
		render: () => Response,
		policy: 'marketing' | 'visibility' | 'none' = 'marketing',
	) => {
		lines.push(label)
		const pending: Array<Promise<unknown>> = []
		let renders = 0
		const response = await serveAnonymousHtmlFromCache(
			request,
			env,
			{ waitUntil: (work: Promise<unknown>) => void pending.push(work) },
			async () => {
				renders += 1
				return render()
			},
			{
				policy: policy === 'none' ? undefined : policy,
				nonce: 'deliverynonce',
			},
		)
		const body = await response.text()
		await Promise.all(pending)
		lines.push(
			`  renders ${renders}; response ${response.status} [${headerText(response.headers)}] ${body}`,
		)
	}
	const advance = (seconds: number) =>
		vi.setSystemTime(Date.now() + seconds * 1000)
	const page = (body: string, init: { status?: number } = {}) =>
		new Response(`<!DOCTYPE html><html><body>${body}</body></html>`, {
			status: init.status ?? 200,
			headers: {
				'Content-Type': 'text/html; charset=utf-8',
				'Cache-Control': anonymousHtmlCacheControl,
				Vary: 'Cookie, Accept',
			},
		})
	const origin = 'https://kody.codes'

	await run('first visit', new Request(`${origin}/pricing`), () => page('v1'))
	advance(30)
	await run('hit at 30 s', new Request(`${origin}/pricing`), () => page('v2'))
	advance(29)
	await run(
		'HEAD hit at 59 s',
		new Request(`${origin}/pricing`, { method: 'HEAD' }),
		() => page('v2'),
	)
	await run(
		'range and conditional request at 59 s',
		new Request(`${origin}/pricing`, {
			headers: { Range: 'bytes=0-9', 'If-None-Match': '"x"' },
		}),
		() => page('v2'),
	)
	await run(
		'signed-in visitor at 59 s',
		new Request(`${origin}/pricing`, {
			headers: { Cookie: 'kody_session=s' },
		}),
		() => page('signed-in'),
	)
	await run('another query string', new Request(`${origin}/pricing?a=1`), () =>
		page('query'),
	)
	advance(11)
	await run('expired at 70 s', new Request(`${origin}/pricing`), () =>
		page('v3'),
	)
	advance(70)
	await run(
		'HEAD after expiry is not stored',
		new Request(`${origin}/pricing`, { method: 'HEAD' }),
		() => page('v4'),
	)
	await run('error page after expiry', new Request(`${origin}/pricing`), () =>
		page('down', { status: 500 }),
	)
	await run('missing page', new Request(`${origin}/gone`), () =>
		page('gone', { status: 404 }),
	)
	await run(
		'redirect',
		new Request(`${origin}/old`),
		() =>
			new Response(null, {
				status: 302,
				headers: {
					Location: '/pricing',
					'Cache-Control': anonymousHtmlCacheControl,
				},
			}),
	)
	await run(
		'response that sets a cookie',
		new Request(`${origin}/login`),
		() => {
			const response = page('flash')
			response.headers.set('Set-Cookie', 'notice=saved; Path=/')
			return response
		},
	)
	const text = (body: string) =>
		new Response(body, {
			headers: {
				'Content-Type': 'text/plain; charset=utf-8',
				'Cache-Control': anonymousHtmlCacheControl,
				Vary: 'Cookie',
			},
		})
	await run('text index', new Request(`${origin}/llms.txt`), () => text('t1'))
	advance(45)
	await run('text index hit', new Request(`${origin}/llms.txt`), () =>
		text('t2'),
	)
	const profile = (body: string) => {
		const response = page(body)
		response.headers.set('Cache-Control', anonymousVisibilityGatedCacheControl)
		return response
	}
	await run(
		'profile',
		new Request(`${origin}/@someone`),
		() => profile('p1'),
		'visibility',
	)
	advance(59)
	await run(
		'profile hit at 59 s',
		new Request(`${origin}/@someone`),
		() => profile('p2'),
		'visibility',
	)
	advance(2)
	await run(
		'profile expired at 61 s',
		new Request(`${origin}/@someone`),
		() => profile('p3'),
		'visibility',
	)
	await run(
		'route without a policy',
		new Request(`${origin}/account`),
		() => page('account'),
		'none',
	)
	vi.useRealTimers()
	vi.unstubAllGlobals()
	return lines
}

const transcriptWithoutStaleWindow: Array<string> = [
	'first visit',
	'  match /__kody-anonymous-html/version-1/html/pricing -> nothing',
	'  put /__kody-anonymous-html/version-1/html/pricing 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Accept; x-kody-browser-vary=Cookie, Accept] <!DOCTYPE html><html><body>v1</body></html>',
	'  renders 1; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=MISS] <!DOCTYPE html><html><body>v1</body></html>',
	'hit at 30 s',
	'  match /__kody-anonymous-html/version-1/html/pricing -> found',
	'  renders 0; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=HIT] <!DOCTYPE html><html><body>v1</body></html>',
	'HEAD hit at 59 s',
	'  match /__kody-anonymous-html/version-1/html/pricing -> found',
	'  renders 0; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=HIT] ',
	'range and conditional request at 59 s',
	'  match /__kody-anonymous-html/version-1/html/pricing -> found',
	'  renders 0; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=HIT] <!DOCTYPE html><html><body>v1</body></html>',
	'signed-in visitor at 59 s',
	'  renders 1; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept] <!DOCTYPE html><html><body>signed-in</body></html>',
	'another query string',
	'  match /__kody-anonymous-html/version-1/html/pricing?a=1 -> nothing',
	'  put /__kody-anonymous-html/version-1/html/pricing?a=1 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Accept; x-kody-browser-vary=Cookie, Accept] <!DOCTYPE html><html><body>query</body></html>',
	'  renders 1; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=MISS] <!DOCTYPE html><html><body>query</body></html>',
	'expired at 70 s',
	'  match /__kody-anonymous-html/version-1/html/pricing -> nothing',
	'  put /__kody-anonymous-html/version-1/html/pricing 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Accept; x-kody-browser-vary=Cookie, Accept] <!DOCTYPE html><html><body>v3</body></html>',
	'  renders 1; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=MISS] <!DOCTYPE html><html><body>v3</body></html>',
	'HEAD after expiry is not stored',
	'  match /__kody-anonymous-html/version-1/html/pricing -> nothing',
	'  renders 1; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=MISS] ',
	'error page after expiry',
	'  match /__kody-anonymous-html/version-1/html/pricing -> nothing',
	'  renders 1; response 500 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=MISS] <!DOCTYPE html><html><body>down</body></html>',
	'missing page',
	'  match /__kody-anonymous-html/version-1/html/gone -> nothing',
	'  renders 1; response 404 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=MISS] <!DOCTYPE html><html><body>gone</body></html>',
	'redirect',
	'  match /__kody-anonymous-html/version-1/html/old -> nothing',
	'  renders 1; response 302 [cache-control=public, max-age=60, stale-while-revalidate=300; location=/pricing; x-kody-cache=MISS] ',
	'response that sets a cookie',
	'  match /__kody-anonymous-html/version-1/html/login -> nothing',
	'  renders 1; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; set-cookie=notice=saved; Path=/; vary=Cookie, Accept; x-kody-cache=MISS] <!DOCTYPE html><html><body>flash</body></html>',
	'text index',
	'  match /__kody-anonymous-html/version-1/html/llms.txt -> nothing',
	'  put /__kody-anonymous-html/version-1/html/llms.txt 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/plain; charset=utf-8; x-kody-browser-vary=Cookie] t1',
	'  renders 1; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/plain; charset=utf-8; vary=Cookie; x-kody-cache=MISS] t1',
	'text index hit',
	'  match /__kody-anonymous-html/version-1/html/llms.txt -> found',
	'  renders 0; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/plain; charset=utf-8; vary=Cookie; x-kody-cache=HIT] t1',
	'profile',
	'  match /__kody-anonymous-html/version-1/html/@someone -> nothing',
	'  put /__kody-anonymous-html/version-1/html/@someone 200 [cache-control=public, max-age=60; content-type=text/html; charset=utf-8; vary=Accept; x-kody-browser-vary=Cookie, Accept] <!DOCTYPE html><html><body>p1</body></html>',
	'  renders 1; response 200 [cache-control=public, max-age=60; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=MISS] <!DOCTYPE html><html><body>p1</body></html>',
	'profile hit at 59 s',
	'  match /__kody-anonymous-html/version-1/html/@someone -> found',
	'  renders 0; response 200 [cache-control=public, max-age=60; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=HIT] <!DOCTYPE html><html><body>p1</body></html>',
	'profile expired at 61 s',
	'  match /__kody-anonymous-html/version-1/html/@someone -> nothing',
	'  put /__kody-anonymous-html/version-1/html/@someone 200 [cache-control=public, max-age=60; content-type=text/html; charset=utf-8; vary=Accept; x-kody-browser-vary=Cookie, Accept] <!DOCTYPE html><html><body>p3</body></html>',
	'  renders 1; response 200 [cache-control=public, max-age=60; content-type=text/html; charset=utf-8; vary=Cookie, Accept; x-kody-cache=MISS] <!DOCTYPE html><html><body>p3</body></html>',
	'route without a policy',
	'  renders 1; response 200 [cache-control=public, max-age=60, stale-while-revalidate=300; content-type=text/html; charset=utf-8; vary=Cookie, Accept] <!DOCTYPE html><html><body>account</body></html>',
]

test('outside the stale window, every cache call and response is the one from before the window existed', async () => {
	expect(await transcriptOfFixedRun()).toEqual(transcriptWithoutStaleWindow)
})
