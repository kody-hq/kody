import { expect, test, vi } from 'vitest'

const { renderStart } = vi.hoisted(() => ({
	renderStart: vi.fn(
		async (
			request: Request,
			options: {
				context: {
					nonce: string
					env?: Env
				}
			},
		) => {
			// Yield so simultaneous requests overlap across the same Start handler.
			await new Promise<void>((resolve) =>
				setTimeout(resolve, request.url.endsWith('/pricing') ? 5 : 0),
			)
			return new Response(
				JSON.stringify({ url: request.url, nonce: options.context.nonce }),
				{ headers: { 'Content-Type': 'text/html' } },
			)
		},
	),
}))
vi.mock('@tanstack/react-start/server', () => ({
	createStartHandler: () => renderStart,
	defaultStreamHandler: vi.fn(),
	getResponseStatus: () => 200,
}))
vi.mock('../src/app/env.ts', () => ({ getEnv: (env: unknown) => env }))
vi.mock('../src/app/auth-session.ts', () => ({
	setAuthSessionSecret: vi.fn(),
}))

import { handleRequest } from './http-entry.ts'

test('Start creates a fresh matching nonce for overlapping requests', async () => {
	const env = {
		COOKIE_SECRET: 'test-only',
		WRANGLER_IS_LOCAL_DEV: 'true',
	} as Env
	const requests = ['/pricing', '/faq'].map(
		(path) => new Request(`https://kody.test${path}`),
	)
	const responses = await Promise.all(
		requests.map((request) => handleRequest(request, env)),
	)
	const bodies = await Promise.all(
		responses.map(
			(response) =>
				response.json() as Promise<{
					nonce: string
					url: string
				}>,
		),
	)
	expect(bodies[0]?.nonce).not.toBe(bodies[1]?.nonce)
	for (const [index, response] of responses.entries()) {
		expect(response.headers.get('Content-Security-Policy')).toContain(
			`'nonce-${bodies[index]?.nonce}'`,
		)
		expect(bodies[index]?.url).toBe(requests[index]?.url)
	}
})

test('Start preserves each provider binding object across overlapping requests', async () => {
	const bindings = ['first', 'second'].map(
		(provider) =>
			({
				COOKIE_SECRET: 'private-cookie-secret',
				WRANGLER_IS_LOCAL_DEV: 'true',
				OAUTH_PROVIDER: { provider },
			}) as unknown as Env,
	)
	const requests = ['/pricing', '/faq'].map(
		(path) => new Request(`https://kody.test${path}`),
	)
	renderStart.mockClear()
	await Promise.all(
		requests.map((request, index) => handleRequest(request, bindings[index]!)),
	)
	for (const [index, request] of requests.entries()) {
		const call = renderStart.mock.calls.find(([seen]) => seen === request)
		expect(call?.[1].context.env).toBe(bindings[index])
	}
})

test('documents report the ssr phase and loader phases in Server-Timing', async () => {
	const { recordServerTiming } = await import('../src/request-context.ts')
	renderStart.mockImplementationOnce(async (request: Request) => {
		await recordServerTiming('session', async () => null, request)
		return new Response('<html></html>', {
			headers: { 'Content-Type': 'text/html' },
		})
	})
	const response = await handleRequest(new Request('https://kody.test/'), {
		COOKIE_SECRET: 'test-only',
		WRANGLER_IS_LOCAL_DEV: 'true',
	} as Env)
	const names = (response.headers.get('Server-Timing') ?? '')
		.split(',')
		.map((entry) => entry.trim().split(';')[0])
	expect(names).toEqual(['session', 'ssr'])
})

test('not-found documents do not disclose request timing or binding traces', async () => {
	const { recordServerTiming } = await import('../src/request-context.ts')
	renderStart.mockImplementationOnce(async (request: Request) => {
		await recordServerTiming('resolve-source', async () => null, request)
		return new Response('<html></html>', {
			status: 404,
			headers: { 'Content-Type': 'text/html' },
		})
	})
	const response = await handleRequest(
		new Request('https://kody.test/@owner/pkg/tree/main'),
		{ COOKIE_SECRET: 'test-only', WRANGLER_IS_LOCAL_DEV: 'true' } as Env,
	)
	expect(response.status).toBe(404)
	expect(response.headers.get('Server-Timing')).toBeNull()
	const { roundTripTraceHeaderName } =
		await import('../src/binding-round-trip-timing.ts')
	expect(response.headers.get(roundTripTraceHeaderName)).toBeNull()
})
