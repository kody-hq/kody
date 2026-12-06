import {
	createExecutionContext,
	env,
	waitOnExecutionContext,
} from 'cloudflare:test'
import { expect, test } from 'vitest'
import { withPackageHostHttps } from '#app/package-host-https.ts'
import runtimeWorker from '#worker/runtime-worker.ts'

const runtimeEnv = {
	...env,
	APP_BASE_URL: 'https://kody.codes',
	PACKAGE_APP_BASE_URL: 'https://kody.run',
	SENTRY_ENVIRONMENT: 'production',
} as Env
const hsts = 'Strict-Transport-Security'

async function runtimeFetch(url: string, workerEnv: Env = runtimeEnv) {
	const ctx = createExecutionContext()
	const response = await runtimeWorker.fetch!(
		new Request(url, { redirect: 'manual' }) as Request<
			unknown,
			IncomingRequestCfProperties
		>,
		workerEnv,
		ctx,
	)
	await waitOnExecutionContext(ctx)
	return response
}

test.each([
	'kody.run/__runtime/health',
	'app.kody.run/a%2Fb?x=%2B&x=%20',
	'domains.kody.run/',
])('redirects HTTP on %s before dispatch', async (address) => {
	const response = await runtimeFetch(`http://${address}`)
	expect(response.status).toBe(301)
	expect(response.headers.get('Location')).toBe(`https://${address}`)
	expect(response.headers.get(hsts)).toBeNull()
})

test.each(['acme-challenge', 'pki-validation'])(
	'lets HTTP %s probes reach the existing handler',
	async (validation) => {
		const response = await runtimeFetch(
			`http://app.kody.run/.well-known/${validation}/token`,
		)
		expect(response.status).toBe(404)
		expect(response.headers.get('Location')).toBeNull()
		expect(response.headers.get(hsts)).toBeNull()
	},
)

test.each([
	['https://kody.run/__runtime/health', 200],
	['https://kody.run/', 302],
	['https://invalid.label.kody.run/path', 404],
])('adds HSTS to %s with status %s', async (url, status) => {
	const response = await runtimeFetch(url)
	expect(response.status).toBe(status)
	expect(response.headers.get(hsts)).toBe('max-age=604800')
})

test('adds HSTS to a runtime origin configuration error', async () => {
	const response = await runtimeFetch('https://kody.run/', {
		...runtimeEnv,
		APP_BASE_URL: 'https://app.kody.run',
	})
	expect(response.status).toBe(500)
	expect(response.headers.get(hsts)).toBe('max-age=604800')
})

test('preview runtime health and local HTTP health do not get the package policy', async () => {
	for (const [url, workerEnv] of [
		[
			'https://preview.example.workers.dev/__runtime/health',
			{
				...runtimeEnv,
				PACKAGE_APP_BASE_URL: undefined,
				SENTRY_ENVIRONMENT: 'preview',
			},
		],
		[
			'http://packages.localhost:8788/__runtime/health',
			{
				...runtimeEnv,
				PACKAGE_APP_BASE_URL: 'http://packages.localhost:8788',
				WRANGLER_IS_LOCAL_DEV: 'true',
			},
		],
		[
			'http://localhost:8788/__runtime/health',
			{
				...runtimeEnv,
				PACKAGE_APP_BASE_URL: 'http://packages.localhost:8788',
				WRANGLER_IS_LOCAL_DEV: 'true',
			},
		],
	] as const) {
		const response = await runtimeFetch(url, workerEnv as unknown as Env)
		expect(response.status).toBe(200)
		expect(response.headers.get(hsts)).toBeNull()
	}
})

test('the HSTS response preserves a workerd WebSocket upgrade and separate cookies', async () => {
	const { 0: client } = new WebSocketPair()
	const response = await withPackageHostHttps({
		request: new Request('https://app.kody.run/socket', {
			headers: { Upgrade: 'websocket' },
		}),
		env: runtimeEnv,
		isVerifiedCustomHostname: async () => false,
		serve: async () => {
			const upstream = new Response(null, {
				status: 101,
				webSocket: client,
				headers: { [hsts]: 'max-age=0' },
			})
			upstream.headers.append('Set-Cookie', 'one=1; Path=/')
			upstream.headers.append('Set-Cookie', 'two=2; Path=/')
			return upstream
		},
	})
	expect(response.status).toBe(101)
	expect(response.webSocket).toBe(client)
	expect(response.headers.get(hsts)).toBe('max-age=604800')
	expect(response.headers.getSetCookie()).toEqual([
		'one=1; Path=/',
		'two=2; Path=/',
	])
})
