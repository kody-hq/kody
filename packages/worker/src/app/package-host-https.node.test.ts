import { expect, test, vi } from 'vitest'
import { withPackageHostHttps } from './package-host-https.ts'

const env = { PACKAGE_APP_BASE_URL: 'https://kody.run' }
const hsts = 'Strict-Transport-Security'
const expectedHsts = 'max-age=604800'

test.each([
	['http://customer.example/', 'https://customer.example/', 'GET'],
	[
		'http://customer.example/path?one=1',
		'https://customer.example/path?one=1',
		'HEAD',
	],
	[
		'http://customer.example/a%2Fb?x=%2B&x=%20',
		'https://customer.example/a%2Fb?x=%2B&x=%20',
		'POST',
	],
	['http://kody.run/', 'https://kody.run/', 'GET'],
	['http://APP.KODY.RUN/a?b=1', 'https://app.kody.run/a?b=1', 'GET'],
	['http://domains.kody.run/', 'https://domains.kody.run/', 'GET'],
])(
	'redirects %s without invoking the handler',
	async (url, location, method) => {
		const serve = vi.fn(async () => new Response('unexpected'))
		const response = await withPackageHostHttps({
			request: new Request(url, { method }),
			env,
			isVerifiedCustomHostname: async () =>
				url.startsWith('http://customer.example/'),
			serve,
		})
		expect(response.status).toBe(301)
		expect(response.headers.get('Location')).toBe(location)
		expect(response.headers.get(hsts)).toBeNull()
		expect(serve).not.toHaveBeenCalled()
	},
)

test.each([
	['http://unknown.example/', env, false],
	['https://unknown.example/', env, false],
	['http://notkody.run/', env, false],
	['https://kody.run.example/', env, false],
	['http://kody.run/.well-known/acme-challenge/token', env, false],
	['http://customer.example/.well-known/pki-validation/token', env, true],
	['http://localhost:8788/', env, true],
	['http://127.0.0.1:8788/', env, true],
	['http://[::1]:8788/', env, true],
	[
		'http://packages.localhost:8788/',
		{ PACKAGE_APP_BASE_URL: 'https://packages.localhost:8788' },
		true,
	],
	['https://example.workers.dev/__runtime/health', env, true],
	['http://example.workers.dev/', env, true],
	[
		'http://customer.example/',
		{ PACKAGE_APP_BASE_URL: 'http://packages.localhost:8788' },
		true,
	],
	['https://customer.example/', {}, true],
	[
		'https://customer.example/',
		{ PACKAGE_APP_BASE_URL: 'mailto:owner@example.com' },
		true,
	],
])(
	'leaves %s untouched when outside the policy',
	async (url, config, verified) => {
		const upstream = new Response('unchanged')
		const response = await withPackageHostHttps({
			request: new Request(url),
			env: config,
			isVerifiedCustomHostname: async () => verified,
			serve: async () => upstream,
		})
		expect(response).toBe(upstream)
		expect(response.headers.get(hsts)).toBeNull()
	},
)

test.each([
	['https://customer.example/', 200, 'max-age=0'],
	[
		'https://customer.example/',
		302,
		'max-age=31536000; includeSubDomains; preload',
	],
	['https://customer.example/', 404, 'max-age=0'],
	['https://customer.example/', 500, 'max-age=0'],
	['https://app.kody.run/', 200, 'max-age=0'],
	['https://app.kody.run/', 404, 'max-age=0'],
	['https://kody.run/', 302, 'max-age=31536000; includeSubDomains; preload'],
	['https://kody.run/', 500, 'max-age=0'],
])(
	'enforces one HSTS value on %s with status %s',
	async (url, status, packageHsts) => {
		const upstream = new Response('app output', {
			status,
			headers: {
				[hsts]: packageHsts,
				...(status === 302 ? { Location: '/next' } : {}),
			},
		})
		upstream.headers.append(hsts, 'max-age=42')
		const response = await withPackageHostHttps({
			request: new Request(url),
			env,
			isVerifiedCustomHostname: async () => true,
			serve: async () => upstream,
		})
		expect(response.status).toBe(status)
		expect(response.headers.get(hsts)).toBe(expectedHsts)
		expect(response.headers.get('Location')).toBe(
			upstream.headers.get('Location'),
		)
		await expect(response.text()).resolves.toBe('app output')
	},
)

test('preserves a streaming body and separate cookies', async () => {
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('chunk'))
			controller.close()
		},
	})
	const upstream = new Response(stream)
	upstream.headers.append('Set-Cookie', 'one=1; Path=/')
	upstream.headers.append('Set-Cookie', 'two=2; Path=/')
	const response = await withPackageHostHttps({
		request: new Request('https://app.kody.run/'),
		env,
		isVerifiedCustomHostname: async () => false,
		serve: async () => upstream,
	})
	expect(response.body).toBe(stream)
	expect(response.headers.getSetCookie()).toEqual([
		'one=1; Path=/',
		'two=2; Path=/',
	])
	await expect(response.text()).resolves.toBe('chunk')
})

test('enforces HSTS on a recovered error response', async () => {
	const response = await withPackageHostHttps({
		request: new Request('https://kody.run/'),
		env,
		isVerifiedCustomHostname: async () => false,
		serve: async () => {
			throw new Error('storage unavailable')
		},
		run: (serve) => serve().catch(() => new Response(null, { status: 503 })),
	})
	expect(response.status).toBe(503)
	expect(response.headers.get(hsts)).toBe(expectedHsts)
})
