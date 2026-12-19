import { expect, test } from 'vitest'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { mintPersonId } from '@kody-internal/shared/owner-person-ids.ts'
import { createAuthCookie, setAuthSessionSecret } from '#app/auth-session.ts'
import { originWorkerHandler } from './origin-handler.ts'
import { requestSkipsAssetProbe } from './static-asset-probe.ts'

function trackAssetFetches(base: Env) {
	const pathnames: Array<string> = []
	const tracked = new Proxy(base, {
		get(target, property, receiver) {
			if (property === 'ASSETS') {
				return {
					fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
						const url =
							typeof input === 'string'
								? input
								: input instanceof URL
									? input.href
									: input.url
						pathnames.push(new URL(url).pathname)
						return target.ASSETS.fetch(input, init)
					},
					connect: target.ASSETS.connect.bind(target.ASSETS),
				}
			}
			const value = Reflect.get(target, property, receiver)
			if (typeof value === 'function') {
				return value.bind(target)
			}
			return value
		},
	}) as Env
	return { env: tracked, pathnames }
}

async function workerFetch(request: Request, workerEnv: Env) {
	const handleFetch = originWorkerHandler.fetch
	if (!handleFetch) throw new Error('Expected the origin fetch handler.')
	const ctx = createExecutionContext()
	const response = await handleFetch(request, workerEnv, ctx)
	await waitOnExecutionContext(ctx)
	return response
}

test('a public file is served from ASSETS and a dynamic prefix never fetches that path', async () => {
	const tracked = trackAssetFetches(env)
	const assetResponse = await workerFetch(
		new Request('https://test.kody.dev/favicon.ico'),
		tracked.env,
	)
	expect(assetResponse.status).toBe(200)
	expect(assetResponse.headers.get('Content-Type') ?? '').toMatch(/image|icon/i)
	const assetBytes = await assetResponse.arrayBuffer()
	expect(assetBytes.byteLength).toBeGreaterThan(0)
	expect(tracked.pathnames).toContain('/favicon.ico')

	expect(requestSkipsAssetProbe('/account')).toBe(true)
	expect(requestSkipsAssetProbe('/@acme/-/jobs')).toBe(true)
	// Document and Start protocol dispatch require the compiled MCP test server.
	expect(requestSkipsAssetProbe('/account/memories-export.json')).toBe(true)

	const beforeOrg = tracked.pathnames.length
	const orgResponse = await workerFetch(
		new Request('https://test.kody.dev/@acme/connectors/home', {
			headers: { Accept: 'application/json' },
		}),
		tracked.env,
	)
	await orgResponse.body?.cancel()
	const orgFetches = tracked.pathnames.slice(beforeOrg)
	expect(
		orgFetches.some(
			(pathname) => pathname === '/@acme/-/jobs' || pathname.startsWith('/@'),
		),
	).toBe(false)
})

test('desktop assets with a session cookie do not trigger telemetry auth', async () => {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const cookie = await createAuthCookie(
		{
			stableUserId: mintPersonId(),
			email: 'desktop-asset@example.com',
			rememberMe: false,
		},
		true,
	)
	const installId = '120b3425-b6ec-4466-b4f3-f194d9a1f112'
	let batches = 0
	const queries: Array<string> = []
	const testEnv = Object.create(env, {
		APP_DB: {
			value: {
				prepare: (query: string) => {
					queries.push(query)
					return env.APP_DB.prepare(query)
				},
				batch: (statements: Array<D1PreparedStatement>) => {
					batches++
					return env.APP_DB.batch(statements)
				},
			},
		},
	}) as Env
	const response = await workerFetch(
		new Request('https://test.kody.dev/favicon.ico', {
			headers: {
				Cookie: cookie.split(';', 1)[0]!,
				'x-kody-client': 'desktop',
				'x-kody-client-version': '3.68.9',
				'x-kody-client-install-id': installId,
			},
		}),
		testEnv,
	)
	expect(response.status).toBe(200)
	await response.body?.cancel()
	expect(batches).toBe(0)
	expect(queries.some((query) => query.includes('client_installs'))).toBe(false)
})

function withCustomAssetsAndDbSpy(
	base: Env,
	onAssetsFetch: (request: Request) => Promise<Response> | Response,
	overrides: Record<string, unknown> = {},
) {
	const dbQueries: Array<string> = []
	let dbBatches = 0
	const assetPaths: Array<string> = []
	const wrapped = Object.create(base, {
		ASSETS: {
			value: {
				fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
					const request =
						input instanceof Request ? input : new Request(input, init)
					assetPaths.push(new URL(request.url).pathname)
					return onAssetsFetch(request)
				},
				connect: base.ASSETS.connect.bind(base.ASSETS),
			},
		},
		APP_DB: {
			value: {
				prepare: (query: string) => {
					dbQueries.push(query)
					return base.APP_DB.prepare(query)
				},
				batch: (statements: Array<D1PreparedStatement>) => {
					dbBatches++
					return base.APP_DB.batch(statements)
				},
			},
		},
		...Object.fromEntries(
			Object.entries(overrides).map(([key, value]) => [key, { value }]),
		),
	}) as Env
	return {
		env: wrapped,
		assetPaths,
		dbQueries,
		getDbBatches: () => dbBatches,
	}
}

test('missing built /assets/ subresources short-circuit after ASSETS 404 without app work and cancel unused bodies', async () => {
	let cancelledBodies = 0
	const fixture = withCustomAssetsAndDbSpy(env, () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new TextEncoder().encode('assets-404-body'))
			},
			cancel() {
				cancelledBodies++
			},
		})
		return new Response(stream, { status: 404 })
	})

	const cases = [
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: {
				Accept: '*/*',
				'Sec-Fetch-Dest': 'script',
				'Sec-Fetch-Mode': 'cors',
			},
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js?v=2', {
			headers: { Accept: '*/*' },
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js.map', {
			headers: { Accept: '*/*' },
		}),
		new Request('https://test.kody.dev/assets/styles-abc123.css', {
			headers: {
				Accept: 'text/css,*/*;q=0.1',
				'Sec-Fetch-Dest': 'style',
				'Sec-Fetch-Mode': 'no-cors',
			},
		}),
		new Request('https://test.kody.dev/assets/lab-Qf9pZks8.js', {
			method: 'HEAD',
			headers: {
				Accept: '*/*',
				'x-kody-client': 'desktop',
				'x-kody-client-version': '3.68.9',
			},
		}),
	]

	for (const request of cases) {
		const response = await workerFetch(request, fixture.env)
		expect(response.status).toBe(404)
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
		expect(response.headers.get('Content-Type')).toBe(
			'text/plain; charset=utf-8',
		)
		const text = await response.text()
		expect(text).toBe('')
		expect(text).not.toContain('lab-Qf9pZks8')
	}

	expect(fixture.assetPaths).toEqual([
		'/assets/lab-Qf9pZks8.js',
		'/assets/lab-Qf9pZks8.js',
		'/assets/lab-Qf9pZks8.js.map',
		'/assets/styles-abc123.css',
		'/assets/lab-Qf9pZks8.js',
	])
	expect(cancelledBodies).toBe(cases.length)
	expect(fixture.dbQueries).toEqual([])
	expect(fixture.getDbBatches()).toBe(0)
})

test('preserves authoritative ASSETS non-404 responses including 200, 304, 3xx, 206, and 5xx', async () => {
	const statuses: Array<{
		path: string
		headers?: Record<string, string>
		response: () => Response
		expectedStatus: number
		expectedHeader?: [string, string]
	}> = [
		{
			path: '/assets/known-abc123.js',
			response: () =>
				new Response('export const ok = 1;', {
					status: 200,
					headers: {
						'Content-Type': 'application/javascript; charset=utf-8',
						'Cache-Control': 'public, max-age=31536000, immutable',
						ETag: '"abc123"',
					},
				}),
			expectedStatus: 200,
			expectedHeader: ['Cache-Control', 'public, max-age=31536000, immutable'],
		},
		{
			path: '/assets/known-abc123.js',
			headers: { 'If-None-Match': '"abc123"', Accept: '*/*' },
			response: () =>
				new Response(null, {
					status: 304,
					headers: { ETag: '"abc123"' },
				}),
			expectedStatus: 304,
			expectedHeader: ['ETag', '"abc123"'],
		},
		{
			path: '/assets/redirect-abc123.js',
			response: () =>
				new Response(null, {
					status: 308,
					headers: { Location: '/assets/known-abc123.js' },
				}),
			expectedStatus: 308,
			expectedHeader: ['Location', '/assets/known-abc123.js'],
		},
		{
			path: '/assets/known-abc123.js',
			headers: { Range: 'bytes=0-5', Accept: '*/*' },
			response: () =>
				new Response('export', {
					status: 206,
					headers: { 'Content-Range': 'bytes 0-5/20' },
				}),
			expectedStatus: 206,
			expectedHeader: ['Content-Range', 'bytes 0-5/20'],
		},
		{
			path: '/assets/failing-abc123.js',
			response: () => new Response('upstream error', { status: 503 }),
			expectedStatus: 503,
		},
	]

	for (const entry of statuses) {
		const fixture = withCustomAssetsAndDbSpy(env, () => entry.response())
		const response = await workerFetch(
			new Request(`https://test.kody.dev${entry.path}`, {
				headers: entry.headers ?? { Accept: '*/*' },
			}),
			fixture.env,
		)
		expect(response.status).toBe(entry.expectedStatus)
		if (entry.expectedHeader) {
			expect(response.headers.get(entry.expectedHeader[0])).toBe(
				entry.expectedHeader[1],
			)
		}
		await response.body?.cancel()
		expect(fixture.assetPaths).toEqual([entry.path])
	}
})

test('package-app tenant origin and custom hosts stay isolated from first-party ASSETS fast-404', async () => {
	const runtimeUrls: Array<string> = []
	const runtimeWorker = {
		fetch: async (input: RequestInfo | URL) => {
			runtimeUrls.push(new Request(input).url)
			return new Response('runtime-owned', {
				status: 404,
				headers: { 'X-Test-Lane': 'runtime' },
			})
		},
	} as unknown as Env['RUNTIME_WORKER']
	const fixture = withCustomAssetsAndDbSpy(
		env,
		() => new Response('first-party-assets-404', { status: 404 }),
		{
			APP_BASE_URL: 'https://test.kody.dev',
			PACKAGE_APP_BASE_URL: 'https://apps.test.kody.dev',
			RUNTIME_WORKER: runtimeWorker,
		},
	)
	const tenantResponse = await workerFetch(
		new Request('https://demo.apps.test.kody.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: '*/*' },
		}),
		fixture.env,
	)
	expect(tenantResponse.status).toBe(404)
	expect(tenantResponse.headers.get('X-Test-Lane')).toBe('runtime')
	await tenantResponse.body?.cancel()
	expect(runtimeUrls).toEqual([
		'https://demo.apps.test.kody.dev/assets/lab-Qf9pZks8.js',
	])
	expect(fixture.assetPaths).toEqual([])

	// An unverified non-canonical *.workers.dev host is refused before ASSETS.
	const nonCanonicalFixture = withCustomAssetsAndDbSpy(
		env,
		() => new Response('first-party-assets-404', { status: 404 }),
		{
			APP_BASE_URL: 'https://kody.codes',
			SENTRY_ENVIRONMENT: 'production',
		},
	)
	const refused = await workerFetch(
		new Request('https://kody.example.workers.dev/assets/lab-Qf9pZks8.js', {
			headers: { Accept: '*/*' },
		}),
		nonCanonicalFixture.env,
	)
	expect(refused.status).toBe(404)
	await refused.body?.cancel()
	expect(nonCanonicalFixture.assetPaths).toEqual([])
})

test('bounded burst of missing /assets/ scripts and maps stays zero-byte with zero DB work', async () => {
	let cancelled = 0
	const fixture = withCustomAssetsAndDbSpy(env, () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3]))
			},
			cancel() {
				cancelled++
			},
		})
		return new Response(stream, { status: 404 })
	})

	const burst = Array.from(
		{ length: 20 },
		(_, i) =>
			new Request(
				`https://test.kody.dev/assets/burst-${i}.${i % 2 === 0 ? 'js' : 'js.map'}`,
				{ headers: { Accept: '*/*' } },
			),
	)
	const responses = await Promise.all(
		burst.map((request) => workerFetch(request, fixture.env)),
	)
	let totalBytes = 0
	for (const response of responses) {
		expect(response.status).toBe(404)
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
		totalBytes += (await response.arrayBuffer()).byteLength
	}
	expect(totalBytes).toBe(0)
	expect(fixture.assetPaths).toHaveLength(20)
	expect(cancelled).toBe(20)
	expect(fixture.dbQueries).toEqual([])
	expect(fixture.getDbBatches()).toBe(0)
})
