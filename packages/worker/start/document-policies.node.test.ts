import { beforeEach, expect, test, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ lease: vi.fn(), env: {} }))
vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	get env() {
		return mocks.env
	},
}))
vi.mock('#app/env.ts', () => ({ getEnv: () => mocks.env }))
vi.mock('#app/account-write-lease-middleware.ts', () => ({
	withProtocolAccountWriteLease: mocks.lease,
}))
vi.mock('#start/server/document-actor', () => ({
	verifyBrowserDocument: vi.fn(),
	markRpcResponsePrivate: vi.fn(),
}))
import { startInstance } from './start.ts'
const middleware = (await startInstance.getOptions()).requestMiddleware![2]!
const server = middleware.options.server!
beforeEach(() => {
	mocks.lease
		.mockReset()
		.mockImplementation(
			async (_request: Request, _env: unknown, next: () => Promise<unknown>) =>
				next(),
		)
})
async function run(
	path: string,
	handlerType: 'router' | 'serverFn' = 'router',
	method = 'GET',
	response = new Response('native document'),
) {
	const request = new Request(`https://kody.test${path}`, { method })
	const next = vi.fn((options?: { context?: unknown }) => ({
		request,
		pathname: new URL(request.url).pathname,
		context: options?.context ?? {},
		response,
	}))
	const result = await server({
		request,
		pathname: new URL(request.url).pathname,
		context: { nonce: '' },
		handlerType,
		next: next as Parameters<typeof server>[0]['next'],
	})
	return { result, next, response }
}
test.each([
	'/@outsider/-/secrets',
	'/account/memories-export.json?org=outsider',
])(
	'organization access for %s belongs to the native route or protocol',
	async (path) => {
		const { next, result, response } = await run(path)
		if (result instanceof Response)
			throw new Error('Expected native middleware result')
		expect(result.response).toBe(response)
		expect(result.response.headers.getSetCookie()).toEqual([])
		expect(next).toHaveBeenCalledWith()
	},
)
test('RPC bypasses document org policy and outer write lease', async () => {
	const { next } = await run('/_serverFn/write', 'serverFn', 'POST')
	expect(next).toHaveBeenCalledOnce()
	expect(mocks.lease).not.toHaveBeenCalled()
})
test('native middleware preserves result context and appends referral to final cookies', async () => {
	const { result } = await run(
		'/signup?ref=Ada',
		'router',
		'GET',
		new Response('redirecting', {
			status: 302,
			headers: {
				Location: '/account',
				'Set-Cookie': 'session=existing; HttpOnly',
				'Cache-Control': 'public, max-age=60',
			},
		}),
	)
	if (result instanceof Response)
		throw new Error('Expected native middleware result')
	expect(result.response.status).toBe(302)
	expect(result.response.headers.get('Location')).toBe('/account')
	expect(await result.response.text()).toBe('redirecting')
	expect(result.response.headers.getSetCookie()).toEqual([
		'session=existing; HttpOnly',
		'kody_ref=ada; Path=/; Max-Age=604800; SameSite=Lax; Secure',
	])
	expect(result.response.headers.get('Cache-Control')).toBe('no-store')
	expect(result.context).toEqual({})
	expect(mocks.lease).toHaveBeenCalledOnce()
})
