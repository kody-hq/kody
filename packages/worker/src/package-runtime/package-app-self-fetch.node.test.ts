import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { afterEach, expect, test, vi } from 'vitest'
import type { FetchGatewayProps } from '#worker/fetch-gateway-props.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	isPackageAppSelfFetch,
	registerPackageAppSelfFetchHandler,
	type PackageAppSelfFetch,
} from './package-app-self-fetch.ts'

const { runKodyGatewayFetch } = await import('#mcp/fetch-gateway.ts')

const site: PackageAppSelfFetch = {
	origin: 'https://site.example',
	appBasePath: '',
}

/** D1 is overloaded for everything: the outbound quota read fails. */
function fixture() {
	const prepare = vi.fn(() => {
		throw new Error(
			'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
		)
	})
	const upstream = vi.fn(async () => new Response('from network'))
	vi.stubGlobal('fetch', upstream)
	const env = {
		APP_DB: { prepare },
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		SENTRY_ENVIRONMENT: 'test',
	} as unknown as Env
	const props: FetchGatewayProps = {
		baseUrl: 'https://kody.example',
		userId: ownerIdFromStored('owner'),
		email: null,
		request: null,
		storageContext: null,
		packageAppSelfFetch: site,
	}
	const handler = vi.fn(
		async (request: Request) =>
			new Response(`served ${new URL(request.url).pathname}`),
	)
	registerPackageAppSelfFetchHandler(handler)
	const gatewayFetch = (
		url: string,
		init?: RequestInit,
		overrides?: Partial<FetchGatewayProps>,
	) =>
		runKodyGatewayFetch({
			env,
			props: { ...props, ...overrides },
			request: new Request(url, init),
		})
	return { prepare, upstream, handler, gatewayFetch }
}

afterEach(() => {
	vi.unstubAllGlobals()
	registerPackageAppSelfFetchHandler(null)
})

test('matches only GET/HEAD reads of this mount’s own _assets on its own origin', () => {
	const match = (url: string, method = 'GET', self = site) =>
		isPackageAppSelfFetch(self, new Request(url, { method }))
	expect(match('https://site.example/_assets/index.html')).toBe(true)
	expect(match('https://site.example/_assets/blog/a.html', 'HEAD')).toBe(true)
	expect(match('https://site.example/_assets/x', 'POST')).toBe(false)
	expect(match('https://site.example/index.html')).toBe(false)
	expect(match('https://site.example/_assets/')).toBe(false)
	expect(match('https://other.example/_assets/index.html')).toBe(false)
	expect(match('http://site.example/_assets/index.html')).toBe(false)
	// The asset route cannot decode it, so it would not be served as an asset.
	expect(match('https://site.example/_assets/%ZZ')).toBe(false)
	// Credential instructions need the gateway's placement and refusals.
	expect(
		isPackageAppSelfFetch(
			site,
			new Request('https://site.example/_assets/a.json', {
				headers: { 'x-kody-credential-client': '{}' },
			}),
		),
	).toBe(false)
	expect(
		isPackageAppSelfFetch(
			site,
			new Request('https://site.example/_assets/a.json', {
				headers: { 'x-kody-oauth-grant': '1' },
			}),
		),
	).toBe(false)
	const mounted = { origin: 'https://acme.kody.run', appBasePath: '/website' }
	expect(
		match('https://acme.kody.run/website/_assets/a.css', 'GET', mounted),
	).toBe(true)
	expect(
		match('https://acme.kody.run/other/_assets/a.css', 'GET', mounted),
	).toBe(false)
	expect(match('https://acme.kody.run/_assets/a.css', 'GET', mounted)).toBe(
		false,
	)
})

test('an app reading its own assets goes to the HTTP handler in process, without quota reads or a network hop', async () => {
	const { prepare, upstream, handler, gatewayFetch } = fixture()
	const responses = await Promise.all(
		Array.from({ length: 50 }, (_, index) =>
			gatewayFetch(`https://site.example/_assets/page-${index % 5}.html`, {
				headers: {
					Accept: 'text/html',
					'X-Kody-Visit-Ticket': 'ticket',
				},
			}),
		),
	)
	expect(responses.map((response) => response.status)).toEqual(
		Array(50).fill(200),
	)
	await expect(responses[0]?.text()).resolves.toBe(
		'served /_assets/page-0.html',
	)
	expect(handler).toHaveBeenCalledTimes(50)
	const forwarded = handler.mock.calls[0]?.[0]
	// The handler sees what the app host would have received over the network.
	expect(forwarded?.headers.get('Accept')).toBe('text/html')
	expect(forwarded?.headers.has('X-Kody-Visit-Ticket')).toBe(false)
	expect(prepare).not.toHaveBeenCalled()
	expect(upstream).not.toHaveBeenCalled()
})

test('other hosts, writes, scripts without the handler and handler failures keep the outbound path', async () => {
	const { prepare, handler, gatewayFetch } = fixture()
	consoleWarn.mockImplementation(() => {})
	// The outbound path consumes the daily quota first, which fails here.
	expect(
		(await gatewayFetch('https://other.example/_assets/index.html')).status,
	).toBeGreaterThanOrEqual(400)
	expect(
		(
			await gatewayFetch('https://site.example/_assets/index.html', {
				method: 'POST',
			})
		).status,
	).toBeGreaterThanOrEqual(400)
	expect(
		(
			await gatewayFetch('https://site.example/_assets/index.html', undefined, {
				packageAppSelfFetch: null,
			})
		).status,
	).toBeGreaterThanOrEqual(400)
	expect(handler).not.toHaveBeenCalled()
	expect(prepare).toHaveBeenCalledTimes(3)

	handler.mockRejectedValueOnce(new Error('handler failed'))
	expect(
		(await gatewayFetch('https://site.example/_assets/index.html')).status,
	).toBeGreaterThanOrEqual(400)
	expect(consoleWarn).toHaveBeenCalledWith(
		'package-app-self-fetch-failed',
		expect.any(Error),
	)
	expect(prepare).toHaveBeenCalledTimes(4)

	// A redirect goes back through the outbound path, so the app's own
	// redirect mode decides whether it is followed.
	handler.mockResolvedValueOnce(
		new Response(null, {
			status: 308,
			headers: { Location: 'https://site.example/_assets/new.html' },
		}),
	)
	expect(
		(await gatewayFetch('https://site.example/_assets/index.html')).status,
	).toBeGreaterThanOrEqual(400)
	expect(prepare).toHaveBeenCalledTimes(5)

	registerPackageAppSelfFetchHandler(null)
	expect(
		(await gatewayFetch('https://site.example/_assets/index.html')).status,
	).toBeGreaterThanOrEqual(400)
	expect(prepare).toHaveBeenCalledTimes(6)
})
