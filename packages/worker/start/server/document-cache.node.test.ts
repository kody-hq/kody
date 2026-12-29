import type * as StartServer from '@tanstack/react-start/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
const state = vi.hoisted(() => ({
	context: {
		nonce: 'requestnonce',
		documentFailure: undefined as { status: 403 | 404 | 500 } | undefined,
	},
	headers: new Headers(),
	policy: 'marketing' as 'marketing' | 'visibility' | undefined,
	/** `false`: the matched route opted out of the stale window. */
	staleWindow: undefined as false | undefined,
	pending: [] as Array<Promise<unknown>>,
}))
vi.mock('@tanstack/react-start', () => ({
	getGlobalStartContext: () => state.context,
	getRouterInstance: async () => {
		const route = {
			options: {
				staticData: {
					anonymousDocumentCache: state.policy,
					anonymousDocumentStaleWindow: state.staleWindow,
				},
			},
		}
		return { getMatchedRoutes: () => [[route], {}, route] }
	},
}))
vi.mock('@tanstack/react-start/server', async (importOriginal) => {
	const original = await importOriginal<typeof StartServer>()
	return {
		...original,
		getResponseHeaders: () => state.headers,
		transferResponseBodyOwnership: vi.fn(
			original.transferResponseBodyOwnership,
		),
	}
})
vi.mock('./request-env.ts', () => ({
	getStartRequestEnv: () => ({
		APP_BASE_URL: 'https://kody.test',
		CF_VERSION_METADATA: { id: 'test-version' },
	}),
}))
vi.mock('../../src/deferred-work.ts', () => ({
	deferWork: (_label: string, work: () => Promise<unknown>) => {
		const promise = work()
		state.pending.push(promise)
		return promise
	},
}))
const handleRequest = vi.hoisted(() =>
	vi.fn<(request: Request, env: unknown) => Promise<Response>>(),
)
vi.mock('../http-entry.ts', () => ({ handleRequest }))
import { serveNativeDocument } from './document-cache.ts'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { transferResponseBodyOwnership } from '@tanstack/react-start/server'
const stored = new Map<string, Response>()
beforeEach(() => {
	stored.clear()
	vi.mocked(transferResponseBodyOwnership).mockClear()
	state.headers = new Headers()
	state.policy = 'marketing'
	state.staleWindow = undefined
	state.context = { nonce: 'requestnonce', documentFailure: undefined }
	state.pending = []
	resetIsolateState()
	vi.stubGlobal('caches', {
		default: {
			match: async (key: Request) => stored.get(key.url)?.clone(),
			put: async (key: Request, response: Response) => {
				stored.set(key.url, response.clone())
			},
			delete: async (key: Request) => stored.delete(key.url),
		},
	})
})
afterEach(() => vi.unstubAllGlobals())
const document = () =>
	new Response('index', { headers: { 'Content-Type': 'text/plain' } })
test('native middleware secures its response and serves GET/HEAD hits before loaders', async () => {
	const request = new Request('https://kody.test/llms.txt')
	const source = document()
	const next = vi.fn(async () => source)
	const miss = await serveNativeDocument(request, next)
	expect(transferResponseBodyOwnership).toHaveBeenCalledExactlyOnceWith(
		source,
		miss,
	)
	expect(miss.headers.get('X-Kody-Cache')).toBe('MISS')
	expect(miss.headers.get('Content-Security-Policy')).toContain(
		"'nonce-requestnonce'",
	)
	expect(await miss.text()).toBe('index')
	await Promise.all(state.pending)
	state.context.nonce = 'nextrequestnonce'
	const hit = await serveNativeDocument(request, next)
	expect(hit.headers.get('X-Kody-Cache')).toBe('HIT')
	expect(await hit.text()).toBe('index')
	const head = await serveNativeDocument(
		new Request(request.url, { method: 'HEAD' }),
		next,
	)
	expect(head.headers.get('X-Kody-Cache')).toBe('HIT')
	expect(await head.text()).toBe('')
	expect(next).toHaveBeenCalledTimes(1)
	// Cache hits never acquire an SSR stream and HEAD never claims a null body.
	expect(transferResponseBodyOwnership).toHaveBeenCalledTimes(1)
})
test('native middleware never stores pending Start cookies or error pages', async () => {
	const response = await serveNativeDocument(
		new Request('https://kody.test/login'),
		async () => {
			// Start merges event cookies after route middleware, so storage must see them now.
			state.headers.append('Set-Cookie', 'kody_session=secret')
			return new Response('index', {
				headers: {
					'Content-Type': 'text/plain',
					'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
				},
			})
		},
	)
	expect(response.headers.get('Cache-Control')).toBe('no-store')
	await Promise.all(state.pending)
	expect(stored.size).toBe(0)
	state.headers = new Headers()
	const missing = await serveNativeDocument(
		new Request('https://kody.test/missing'),
		async () =>
			new Response('missing', {
				status: 404,
				headers: { 'Content-Type': 'text/html' },
			}),
	)
	expect(missing.status).toBe(404)
	await Promise.all(state.pending)
	expect(stored.size).toBe(0)
})
test('cached profile facets retain the Start indexing policy without affecting the clean URL', async () => {
	state.policy = 'visibility'
	const clean = new Request('https://kody.test/@owner')
	const facet = new Request(`${clean.url}?listing=unpublished`)
	const next = vi.fn(async () => {
		state.headers.set('X-Robots-Tag', 'noindex, follow')
		return new Response('<html></html>', {
			headers: { 'Content-Type': 'text/html' },
		})
	})
	const miss = await serveNativeDocument(facet, next)
	expect(miss.headers.get('X-Robots-Tag')).toBe('noindex, follow')
	await Promise.all(state.pending)
	state.headers = new Headers()
	const hit = await serveNativeDocument(
		new Request(facet, { method: 'HEAD' }),
		next,
	)
	expect(hit.headers.get('X-Kody-Cache')).toBe('HIT')
	expect(hit.headers.get('X-Robots-Tag')).toBe('noindex, follow')
	expect(next).toHaveBeenCalledTimes(1)
	const cleanResponse = await serveNativeDocument(clean, async () => document())
	expect(cleanResponse.headers.get('X-Robots-Tag')).toBeNull()
})
test('routes without explicit public policy and session requests always run the loader', async () => {
	const next = vi.fn(async () => document())
	state.policy = undefined
	await serveNativeDocument(new Request('https://kody.test/verify-email'), next)
	state.policy = 'marketing'
	await serveNativeDocument(
		new Request('https://kody.test/login', {
			headers: { Cookie: 'kody_session=secret' },
		}),
		next,
	)
	expect(next).toHaveBeenCalledTimes(2)
	await Promise.all(state.pending)
	expect(stored.size).toBe(0)
})

test("a stale document is replaced through the HTTP boundary by a request with none of the visitor's headers", async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const url = 'https://kody.test/llms.txt'
		const next = vi.fn(async () => document())
		await (await serveNativeDocument(new Request(url), next)).text()
		await Promise.all(state.pending)
		vi.setSystemTime(Date.now() + 70_000)

		// The background render runs the middleware again for the clean request.
		handleRequest.mockImplementation(async (request) => {
			const response = await serveNativeDocument(
				request,
				async () =>
					new Response('index v2', {
						headers: { 'Content-Type': 'text/plain' },
					}),
			)
			return response
		})
		const stale = await serveNativeDocument(
			new Request(url, {
				headers: {
					Cookie: 'theme=dark',
					'Accept-Language': 'fr',
					'X-Visitor': 'private',
				},
			}),
			next,
		)
		expect(stale.headers.get('X-Kody-Cache')).toBe('STALE')
		expect(stale.headers.get('Age')).toBe('70')
		expect(stale.headers.get('Cache-Control')).toBe('private, no-store')
		expect(await stale.text()).toBe('index')
		expect(next).toHaveBeenCalledTimes(1)
		await vi.waitFor(() => expect(handleRequest).toHaveBeenCalledTimes(1))
		await Promise.all(state.pending)
		const refreshRequest = handleRequest.mock.calls[0]![0]
		expect(refreshRequest.url).toBe(url)
		expect(refreshRequest.method).toBe('GET')
		expect([...refreshRequest.headers.keys()]).toEqual(['accept'])

		const hit = await serveNativeDocument(new Request(url), next)
		expect(hit.headers.get('X-Kody-Cache')).toBe('HIT')
		expect(await hit.text()).toBe('index v2')
		expect(next).toHaveBeenCalledTimes(1)
	} finally {
		vi.useRealTimers()
		handleRequest.mockReset()
	}
})

test.each([
	[
		'a marketing page that opted out of the stale window',
		{ policy: 'marketing', staleWindow: false },
		'public, max-age=60, stale-while-revalidate=300',
	],
	[
		'a visibility page',
		{ policy: 'visibility', staleWindow: undefined },
		'public, max-age=60',
	],
] as const)(
	'%s is never served stale or rendered in the background',
	async (_, page, cacheControl) => {
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			const url = 'https://kody.test/community'
			const visit = async (body: string) => {
				const response = await serveNativeDocument(
					new Request(url),
					async () =>
						new Response(body, { headers: { 'Content-Type': 'text/plain' } }),
				)
				const seen = {
					lookup: response.headers.get('X-Kody-Cache'),
					cacheControl: response.headers.get('Cache-Control'),
					age: response.headers.get('Age'),
					body: await response.text(),
				}
				await Promise.all(state.pending)
				state.pending = []
				return seen
			}
			const storedEntry = () => {
				const [entry] = [...stored.values()]
				return {
					cacheControl: entry?.headers.get('Cache-Control'),
					renderedAt: entry?.headers.get('X-Kody-Rendered-At'),
				}
			}
			/** A render, then the same URL 30 and 70 seconds later. */
			const run = async () => {
				stored.clear()
				const miss = await visit('with a listing')
				const entry = storedEntry()
				vi.setSystemTime(Date.now() + 30_000)
				const fresh = await visit('never rendered')
				// The Cache API drops the plain copy at its declared 60 seconds.
				vi.setSystemTime(Date.now() + 40_000)
				if (entry.cacheControl?.includes('max-age=60')) stored.clear()
				const later = await visit('listing delisted')
				return { miss, entry, fresh, later }
			}
			state.policy = page.policy
			state.staleWindow = page.staleWindow
			const outside = await run()
			// No render time is stored, so there is nothing to serve stale from:
			// at 70 seconds the visitor gets a render that reflects the delisting.
			expect(outside.entry).toEqual({ cacheControl, renderedAt: null })
			expect(outside.fresh).toMatchObject({
				lookup: 'HIT',
				age: null,
				body: 'with a listing',
			})
			expect(outside.later).toMatchObject({
				lookup: 'MISS',
				body: 'listing delisted',
			})
			expect(handleRequest).not.toHaveBeenCalled()

			// The same visits on a page inside the window are served stale.
			state.policy = 'marketing'
			state.staleWindow = undefined
			handleRequest.mockResolvedValue(new Response(null, { status: 204 }))
			const admitted = await run()
			expect(admitted.later).toMatchObject({
				lookup: 'STALE',
				body: 'with a listing',
			})
		} finally {
			vi.useRealTimers()
			handleRequest.mockReset()
		}
	},
)

test('a request with a cookie pending on its response, or a signed-in visitor, never receives a stale copy', async () => {
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const url = 'https://kody.test/login'
		const page = (body: string) =>
			new Response(body, { headers: { 'Content-Type': 'text/plain' } })
		await (
			await serveNativeDocument(new Request(url), async () => page('anonymous'))
		).text()
		await Promise.all(state.pending)
		vi.setSystemTime(Date.now() + 70_000)

		// A one-time notice travels as a cookie the response sets or clears.
		state.headers.append('Set-Cookie', 'notice=; Max-Age=0')
		const withNotice = await serveNativeDocument(new Request(url), async () =>
			page('with notice'),
		)
		expect(withNotice.headers.get('X-Kody-Cache')).toBeNull()
		expect(withNotice.headers.get('Cache-Control')).toBe('no-store')
		expect(await withNotice.text()).toBe('with notice')
		state.headers = new Headers()

		const signedIn = await serveNativeDocument(
			new Request(url, { headers: { Cookie: 'kody_session=secret' } }),
			async () => page('signed in'),
		)
		expect(signedIn.headers.get('X-Kody-Cache')).toBeNull()
		expect(await signedIn.text()).toBe('signed in')
		await Promise.all(state.pending)
		expect(handleRequest).not.toHaveBeenCalled()

		// Neither replaced the shared copy: an anonymous visitor still gets it.
		handleRequest.mockResolvedValue(new Response(null, { status: 204 }))
		const anonymous = await serveNativeDocument(new Request(url), async () =>
			page('rendered'),
		)
		expect(anonymous.headers.get('X-Kody-Cache')).toBe('STALE')
		expect(await anonymous.text()).toBe('anonymous')
		await Promise.all(state.pending)
	} finally {
		vi.useRealTimers()
		handleRequest.mockReset()
	}
})
