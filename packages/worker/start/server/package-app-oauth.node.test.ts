import { beforeEach, expect, test, vi } from 'vitest'
const state = vi.hoisted(() => ({
	resolve: vi.fn(),
	capture: vi.fn(),
	processor: vi.fn(),
	limit: vi.fn(),
	host: vi.fn(),
	mutation: vi.fn(),
	header: vi.fn(),
	responseHeaders: new Headers(),
	request: new Request('https://kody.test/_serverFn/consent', {
		headers: { Origin: 'https://kody.test', Cookie: 'session=actor' },
	}),
	dedicatedHost: '',
}))
vi.mock('@tanstack/react-start', () => ({
	createServerFn: () => {
		let parse: { parse(input: unknown): unknown }
		const builder = {
			validator(value: typeof parse) {
				parse = value
				return builder
			},
			handler(run: (input: { data: unknown }) => Promise<unknown>) {
				return async (input: { data: unknown }) =>
					run({ data: parse.parse(input.data) })
			},
		}
		return builder
	},
}))
vi.mock('@tanstack/react-start/server', () => ({
	getRequest: () => state.request,
	getResponseHeaders: () => state.responseHeaders,
	setResponseHeader: state.header,
	setResponseStatus: vi.fn(),
}))
vi.mock('@sentry/cloudflare', () => ({
	captureException: state.capture,
	withScope: (run: (scope: unknown) => void) =>
		run({ addEventProcessor: state.processor }),
}))
vi.mock('@tanstack/react-router', () => ({
	isRedirect: (value: unknown) =>
		Boolean(value && typeof value === 'object' && 'redirect' in value),
	isNotFound: () => false,
	redirect: (options: unknown) => ({ redirect: options }),
}))
vi.mock('./request-env.ts', () => ({
	getStartRequestEnv: () => ({ COOKIE_SECRET: 'secret' }),
}))
vi.mock('./mutation-context.ts', () => ({
	withWebsiteMutation: async (
		options: unknown,
		run: (context: unknown) => Promise<unknown>,
	) => {
		state.mutation(options)
		return run({ request: state.request, env: {}, user: { id: 'actor' } })
	},
}))
vi.mock('../../src/app/package-app-oauth-authorize.ts', () => ({
	handlePackageAppOauthAuthorizeRequest: state.resolve,
}))
vi.mock('../../src/app/package-app-oauth-host-auth.ts', () => ({
	handlePackageAppOauthHostAuth: state.host,
}))
vi.mock('../../src/app-base-url.ts', () => ({
	getPackageAppBaseUrl: () => state.dedicatedHost,
}))
vi.mock('../../src/app/rate-limit.ts', () => ({
	checkAuthRateLimit: state.limit,
}))
vi.mock('../../src/audit-log.ts', () => ({
	getRequestIp: () => '198.51.100.2',
}))
import {
	loadPackageAppOauthConsent,
	decidePackageAppOauthConsent,
} from './package-app-oauth.ts'
import {
	packageAppOauthAuthorizeDocument,
	packageAppOauthAuthorizePost,
	packageAppOauthHostAuth,
} from './package-app-oauth-protocol.ts'
beforeEach(() => {
	vi.clearAllMocks()
	state.responseHeaders = new Headers()
	state.dedicatedHost = ''
	state.limit.mockReset().mockResolvedValue({ allowed: true })
	state.resolve.mockReset().mockResolvedValue({ consent: { ok: true } })
})

test('native consent reads cannot skip consent or mint a code, document dispatch alone can', async () => {
	await loadPackageAppOauthConsent({ data: '?client_id=owner%2Fapp&state=123' })
	expect(state.resolve).toHaveBeenLastCalledWith(
		expect.any(Request),
		expect.any(Object),
		{ allowConsentSkip: false },
	)
	const read = state.resolve.mock.calls.at(-1)![0] as Request
	expect(read.url).toBe(
		'https://kody.test/oauth/package-app/authorize?client_id=owner%2Fapp&state=123',
	)
	const response = new Response(null, {
		status: 302,
		headers: { Location: 'https://app.test/callback?code=one-time' },
	})
	state.resolve.mockResolvedValue(response)
	const next = vi.fn()
	expect(
		await packageAppOauthAuthorizeDocument({ request: state.request, next }),
	).toBe(response)
	expect(next).not.toHaveBeenCalled()
	expect(state.resolve).toHaveBeenLastCalledWith(
		state.request,
		expect.any(Object),
		{ allowConsentSkip: true },
	)
})

test('native decisions use the website write boundary and preserve protocol fields and redirect', async () => {
	const destination =
		'https://app.test/callback?code=code&state=literal%2Bstate'
	state.resolve.mockResolvedValue(
		new Response(null, { status: 302, headers: { Location: destination } }),
	)
	await expect(
		decidePackageAppOauthConsent({
			data: {
				fields: {
					client_id: 'owner/app',
					state: 'literal+state',
					decision: 'deny',
				},
				decision: 'approve',
			},
		}),
	).rejects.toEqual({ redirect: { href: destination, reloadDocument: true } })
	expect(state.mutation).toHaveBeenCalledWith({})
	const request = state.resolve.mock.calls.at(-1)![0] as Request
	expect(request.method).toBe('POST')
	expect(request.headers.get('Origin')).toBe('https://kody.test')
	expect(request.headers.get('Cookie')).toBe('session=actor')
	const form = await request.formData()
	expect(form.get('state')).toBe('literal+state')
	expect(form.get('decision')).toBe('approve')
	state.resolve.mockResolvedValue(
		new Response('Cross-origin consent posts are not allowed.', {
			status: 403,
		}),
	)
	await expect(
		decidePackageAppOauthConsent({ data: { fields: {}, decision: 'deny' } }),
	).rejects.toThrow('Cross-origin')
})

test.each(['approve', 'deny'] as const)(
	'a device decision keeps the completion cookie alongside a session renewal (%s)',
	async (decision) => {
		const location =
			'/device?result=' +
			(decision === 'approve' ? 'approved' : 'denied') +
			'&kind=package_app'
		const renewal = 'kody_renewal=renewed; Path=/; HttpOnly'
		const completion = 'kody_flow_done=done; Path=/; HttpOnly'
		state.responseHeaders.append('Set-Cookie', renewal)
		state.resolve.mockResolvedValue(
			new Response(null, {
				status: 303,
				headers: { Location: location, 'Set-Cookie': completion },
			}),
		)
		await expect(
			decidePackageAppOauthConsent({ data: { fields: {}, decision } }),
		).rejects.toEqual({ redirect: { href: location, reloadDocument: true } })
		expect(state.responseHeaders.getSetCookie()).toEqual([renewal, completion])
	},
)

test('a plain consent POST that lands on the app host continues with a page', async () => {
	state.resolve.mockResolvedValue(
		new Response(null, {
			status: 302,
			headers: {
				Location: 'https://owner.kody.run/-/auth/callback?code=c&state=s',
				'Set-Cookie': 'kody_example=1; Path=/',
			},
		}),
	)
	const response = await packageAppOauthAuthorizePost({
		request: state.request,
	})
	expect(response.status).toBe(200)
	expect(response.headers.get('Refresh')).toBe(
		'0; url=https://owner.kody.run/-/auth/callback?code=c&state=s',
	)
	expect(response.headers.getSetCookie()).toEqual(['kody_example=1; Path=/'])
	expect(await response.text()).toContain(
		'href="https://owner.kody.run/-/auth/callback?code=c&amp;state=s"',
	)
})

test('real protocol POST remains a response and host-auth fallback runs only without a dedicated host', async () => {
	const response = new Response(null, { status: 302 })
	state.resolve.mockResolvedValue(response)
	expect(await packageAppOauthAuthorizePost({ request: state.request })).toBe(
		response,
	)
	state.host.mockResolvedValue(response)
	expect(await packageAppOauthHostAuth({ request: state.request })).toBe(
		response,
	)
	state.dedicatedHost = 'https://packages.test'
	expect(
		(await packageAppOauthHostAuth({ request: state.request })).status,
	).toBe(404)
	expect(state.host).toHaveBeenCalledOnce()
})

test('native decisions share the protocol auth rate limit before issuing a code', async () => {
	state.limit.mockResolvedValue({ allowed: false, retryAfterSeconds: 15 })
	await expect(
		decidePackageAppOauthConsent({ data: { fields: {}, decision: 'approve' } }),
	).rejects.toThrow('Too many requests')
	expect(state.limit).toHaveBeenCalledWith(
		expect.any(Object),
		'auth:ip:198.51.100.2',
	)
	expect(state.resolve).not.toHaveBeenCalled()
	expect(state.header).toHaveBeenCalledWith('Retry-After', '15')
})

const authorizeUrl = 'https://kody.test/oauth/package-app/authorize'
const authorizeParams = {
	client_id: 'owner/app',
	state: 'private+state&"><script>',
	redirect_uri: 'https://untrusted.test/-/auth/callback',
	code_challenge: 'private-pkce',
	code_challenge_method: 'S256',
	response_type: 'code',
	scope: 'profile email',
}

test.each(['GET', 'POST'])(
	'%s returns a private retry document on storage failure without replaying authorization',
	async (method) => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		try {
			const error = new Error('private-pkce', {
				cause: new Error(
					'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
				),
			})
			error.stack = 'Error: private-pkce\n    at lookup (worker.js:12:34)'
			state.resolve.mockRejectedValue(error)
			const response: Response =
				method === 'POST'
					? await packageAppOauthAuthorizePost({
							request: new Request(authorizeUrl, {
								method: 'POST',
								body: new URLSearchParams({
									...authorizeParams,
									decision: 'approve',
									credential_need: 'private-choice',
								}),
							}),
						})
					: await packageAppOauthAuthorizeDocument({
							request: new Request(
								authorizeUrl + '?' + new URLSearchParams(authorizeParams),
							),
							next: vi.fn(),
						})
			expect(state.resolve).toHaveBeenCalledOnce()
			expect(response.status).toBe(503)
			expect(response.headers.get('Retry-After')).toBe('10')
			expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
			expect(response.headers.get('Cache-Control')).toContain('no-store')
			expect(response.headers.get('Content-Type')).toContain('text/html')
			expect(response.headers.has('Location')).toBe(false)
			const body = await response.text()
			expect(body).not.toMatch(/D1_ERROR|private-choice|<script>|<form/)
			const link = body.match(/href="([^"]+)"/)?.[1]
			const retry = new URL(link!.replaceAll('&amp;', '&'), authorizeUrl)
			expect(retry.origin + retry.pathname).toBe(authorizeUrl)
			expect(Object.fromEntries(retry.searchParams)).toEqual({
				...authorizeParams,
				prompt: 'consent',
			})
			expect(log.mock.calls).toEqual([
				[
					'Package app authorization failed',
					{
						method,
						cause: 'overloaded',
						attempts: null,
						stack: expect.stringContaining('at lookup (worker.js:12:34)'),
					},
				],
			])
		} finally {
			log.mockRestore()
		}
	},
)

test('unexpected failures stay local and HEAD omits the body', async () => {
	const log = vi.spyOn(console, 'error').mockImplementation(() => {})
	try {
		const failure = new TypeError('private-detail')
		failure.stack =
			'TypeError: private-detail\n    at authorize (worker.js:12:34)'
		state.resolve.mockRejectedValue(failure)
		for (const method of ['GET', 'HEAD']) {
			const response: Response = await packageAppOauthAuthorizeDocument({
				request: new Request(authorizeUrl, { method }),
				next: vi.fn(),
			})
			expect(response.status).toBe(500)
			const captured = state.capture.mock.lastCall?.[0] as Error
			expect(captured.stack).toContain('at authorize (worker.js:12:34)')
			expect(captured.stack).not.toContain('private-detail')
			expect(JSON.stringify(log.mock.calls)).not.toContain('private-detail')
			const scrub = state.processor.mock.lastCall?.[0]
			expect(
				scrub({ request: { url: 'private' }, breadcrumbs: ['private'] }),
			).toEqual({})
			expect(response.headers.has('Retry-After')).toBe(false)
			const body = await response.text()
			expect(body).not.toContain('private-detail')
			if (method === 'GET') expect(body).toContain('Try again')
			else expect(body).toBe('')
		}
	} finally {
		log.mockRestore()
	}
})

test('expected validation responses pass through', async () => {
	const response = new Response('invalid_request', { status: 400 })
	state.resolve.mockResolvedValue(response)
	expect(
		await packageAppOauthAuthorizeDocument({
			request: new Request(authorizeUrl),
			next: vi.fn(),
		}),
	).toBe(response)
})

test('preserves control flow thrown by the document renderer', async () => {
	for (const signal of [
		new Response(null, { status: 302, headers: { Location: '/login' } }),
		{ redirect: { href: '/login' } },
	]) {
		await expect(
			packageAppOauthAuthorizeDocument({
				request: new Request(authorizeUrl),
				next: async () => {
					throw signal
				},
			}),
		).rejects.toBe(signal)
	}
	expect(state.capture).not.toHaveBeenCalled()
})
