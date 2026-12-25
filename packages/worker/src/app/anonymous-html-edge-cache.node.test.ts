import { expect, test } from 'vitest'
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
