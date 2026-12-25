import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, expect, test, vi } from 'vitest'
import {
	anonymousHtmlCacheControl,
	anonymousVisibilityGatedCacheControl,
} from '#app/anonymous-html-cache.ts'
import {
	anonymousHtmlEdgeCacheHeader,
	deliverAnonymousDocument,
	buildAnonymousHtmlCacheKey,
	serveAnonymousHtmlFromCache as serveWithPolicy,
} from '#app/anonymous-html-edge-cache.ts'
import { silenceExpectedConsoleWarns } from '#worker/test-support/console-spies.ts'

async function serveAnonymousHtmlFromCache(
	...args: Parameters<typeof serveWithPolicy>
) {
	return deliverAnonymousDocument(
		args[0],
		await serveWithPolicy(args[0], args[1], args[2], args[3], {
			policy: 'marketing',
			...args[4],
		}),
	)
}

const env = {
	CF_VERSION_METADATA: { id: 'version-1' },
	APP_BASE_URL: 'https://test.kody.dev',
}

function defaultCache() {
	return (caches as CacheStorage & { default: Cache }).default
}
const completeDocument =
	'<!DOCTYPE html><html><body>ok</body></html><!-- rmx:flush document -->'

function storeableHtml(body: BodyInit) {
	return new Response(body, {
		status: 200,
		headers: {
			'Content-Type': 'text/html; charset=utf-8',
			'Cache-Control': anonymousHtmlCacheControl,
			Vary: 'Cookie',
		},
	})
}

async function serve(request: Request, upstream: () => Response) {
	const ctx = createExecutionContext()
	const response = await serveAnonymousHtmlFromCache(request, env, ctx, () =>
		Promise.resolve(upstream()),
	)
	const text = await response.text()
	await waitOnExecutionContext(ctx)
	return {
		response,
		text,
		cached: await defaultCache().match(
			buildAnonymousHtmlCacheKey(request, env),
		),
	}
}

test('anonymous auth pages are stored; cookie-bearing requests bypass the shared cache', async () => {
	for (const pathname of ['/login', '/signup'] as const) {
		const url = `https://test.kody.dev${pathname}?auth=${crypto.randomUUID()}`
		const miss = await serve(new Request(url), () =>
			storeableHtml(completeDocument),
		)
		expect(miss.response.headers.get(anonymousHtmlEdgeCacheHeader)).toBe('MISS')
		await expect(miss.cached?.text()).resolves.toBe(completeDocument)

		const hit = await serve(new Request(url), () => {
			throw new Error('upstream must not run on a HIT')
		})
		expect(hit.response.headers.get(anonymousHtmlEdgeCacheHeader)).toBe('HIT')
		expect(hit.text).toBe(completeDocument)

		const withCookie = await serve(
			new Request(url, { headers: { Cookie: 'kody_session=stale' } }),
			() =>
				new Response(completeDocument, {
					status: 200,
					headers: {
						'Content-Type': 'text/html; charset=utf-8',
						'Cache-Control': 'no-store',
					},
				}),
		)
		expect(
			withCookie.response.headers.get(anonymousHtmlEdgeCacheHeader),
		).toBeNull()
		expect(withCookie.response.headers.get('Cache-Control')).toBe('no-store')
	}
})

test('a 200 whose body stopped after the doctype is served once but never stored', async () => {
	silenceExpectedConsoleWarns(['anonymous-html-cache-skip-incomplete'])
	const url = `https://test.kody.dev/onboarding?truncated=${crypto.randomUUID()}`

	// An SSR render aborted by a Vite HMR re-evaluation used to end here: a
	// committed 200 with 15 bytes. Stored, it became a blank page for every
	// later anonymous visit.
	const truncated = await serve(new Request(url), () =>
		storeableHtml('<!DOCTYPE html>'),
	)
	expect(truncated.response.status).toBe(200)
	expect(truncated.text).toBe('<!DOCTYPE html>')
	expect(truncated.cached).toBeUndefined()

	const recovered = await serve(new Request(url), () =>
		storeableHtml(completeDocument),
	)
	expect(recovered.response.headers.get(anonymousHtmlEdgeCacheHeader)).toBe(
		'MISS',
	)
	expect(recovered.text).toBe(completeDocument)
	await expect(recovered.cached?.text()).resolves.toBe(completeDocument)
})

test('cached nonce documents get a fresh policy and matching trusted script nonce on every delivery', async () => {
	const url = `https://test.kody.dev/pricing?nonce=${crypto.randomUUID()}`
	const originalNonce = 'originalnonce0123456789'
	const originalHtml = `<!DOCTYPE html><html><head><meta property="csp-nonce" content="${originalNonce}"></head><body><script nonce="${originalNonce}">void 0</script><script>untrusted()</script><script nonce="wrong">untrusted()</script></body></html>`
	const miss = await serve(new Request(url), () => {
		const response = storeableHtml(originalHtml)
		response.headers.set(
			'Content-Security-Policy',
			`script-src 'self' 'nonce-${originalNonce}'`,
		)
		return response
	})
	const hit = await serve(new Request(url), () => {
		throw new Error('cached document should be reused')
	})
	const nonces = [miss, hit].map(({ response, text }) => {
		const nonce = response.headers
			.get('Content-Security-Policy')
			?.match(/'nonce-([^']+)'/)?.[1]
		expect(nonce).toBeTruthy()
		expect(text).toContain(`<script nonce="${nonce}">void 0</script>`)
		expect(text).toContain(`property="csp-nonce" content="${nonce}"`)
		expect(text).toContain('<script>untrusted()</script>')
		expect(text).toContain('<script nonce="wrong">untrusted()</script>')
		expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		return nonce
	})
	expect(nonces[0]).toBe(originalNonce)
	expect(nonces[1]).not.toBe(originalNonce)
	expect(nonces[0]).not.toBe(nonces[1])
	await expect(miss.cached?.text()).resolves.toBe(originalHtml)
	expect(hit.response.headers.get(anonymousHtmlEdgeCacheHeader)).toBe('HIT')
})

test('server function JSON is never parsed or rewritten as HTML', async () => {
	const request = new Request('https://test.kody.dev/_serverFn/test')
	const body = JSON.stringify({
		value: '<script nonce="known">literal text</script>',
	})
	const result = await serve(
		request,
		() =>
			new Response(body, {
				headers: {
					'Content-Type': 'application/json',
					'Cache-Control': 'private, no-store',
					'Content-Security-Policy': "script-src 'self' 'nonce-known'",
				},
			}),
	)
	expect(result.text).toBe(body)
	expect(result.cached).toBeUndefined()
})

test('a deployment cannot replay previous assets or accept a caller-selected version', async () => {
	const url = `https://test.kody.dev/pricing?campaign=${crypto.randomUUID()}`
	async function fetchVersion(id: string | undefined, requestUrl = url) {
		const ctx = createExecutionContext()
		const response = await serveAnonymousHtmlFromCache(
			new Request(requestUrl),
			{ ...env, CF_VERSION_METADATA: id ? { id } : undefined },
			ctx,
			async () =>
				storeableHtml(
					`<html><body><script src="/assets/${id ?? 'uncached'}.js"></script></body></html>`,
				),
		)
		const body = await response.text()
		await waitOnExecutionContext(ctx)
		return { body, lookup: response.headers.get(anonymousHtmlEdgeCacheHeader) }
	}
	expect((await fetchVersion('v1')).lookup).toBe('MISS')
	expect((await fetchVersion('v1')).lookup).toBe('HIT')
	const deployed = await fetchVersion('v2')
	expect(deployed.lookup).toBe('MISS')
	expect(deployed.body).toContain('/assets/v2.js')
	const forged = await fetchVersion(
		'v2',
		`${url}&__worker_version=v1&__worker_version=v1`,
	)
	expect(forged.lookup).toBe('MISS')
	expect(forged.body).toContain('/assets/v2.js')
	expect((await fetchVersion('v2', `${url}&content=different`)).lookup).toBe(
		'MISS',
	)
	const missing = await fetchVersion(undefined, `${url}&__worker_version=v1`)
	expect(missing.lookup).toBeNull()
	expect(missing.body).toContain('/assets/uncached.js')
	expect((await fetchVersion(undefined)).lookup).toBeNull()
})

test('raw query aliases never share an entry the router would render differently', async () => {
	const id = crypto.randomUUID()
	const base = `https://test.kody.dev/blog?ck=${id}`
	const attacker = await serve(
		new Request(
			`${base}&x=redteam%7E${id}&__worker_version=version-1&__accept=html`,
		),
		() => storeableHtml(`<html><body>attacker-${id}</body></html>`),
	)
	expect(attacker.response.headers.get(anonymousHtmlEdgeCacheHeader)).toBe(
		'MISS',
	)
	for (const victimUrl of [
		`${base}&x=redteam~${id}`,
		`${base}&x=redteam%7E${id}`,
		`${base}&x=redteam%7E${id}&__worker_version=version-1`,
	]) {
		const victim = await serve(new Request(victimUrl), () =>
			storeableHtml(`<html><body>victim</body></html>`),
		)
		expect(victim.response.headers.get(anonymousHtmlEdgeCacheHeader)).toBe(
			'MISS',
		)
		expect(victim.text).not.toContain(`attacker-${id}`)
	}
})

test('personalized and referral requests bypass a populated native cache', async () => {
	const url = `https://test.kody.dev/pricing?personalization=${crypto.randomUUID()}`
	await serve(new Request(url), () => storeableHtml('<html>anonymous</html>'))
	for (const request of [
		new Request(url, { headers: { Cookie: 'kody_session=private' } }),
		new Request(url, { headers: { Authorization: 'Bearer private' } }),
		new Request(`${url}&ref=alice`),
	]) {
		const result = await serve(request, () =>
			storeableHtml('<html>fresh</html>'),
		)
		expect(result.text).toContain('fresh')
		expect(result.response.headers.get('X-Kody-Cache')).toBeNull()
	}
})

// Stale serving. The Workers Cache API has no stale-while-revalidate, so the
// module ages entries by their own render time; the tests move the clock.

type Policy = 'marketing' | 'visibility'

function htmlFor(policy: Policy, body: string) {
	return new Response(`<!DOCTYPE html><html><body>${body}</body></html>`, {
		status: 200,
		headers: {
			'Content-Type': 'text/html; charset=utf-8',
			'Cache-Control':
				policy === 'marketing'
					? anonymousHtmlCacheControl
					: anonymousVisibilityGatedCacheControl,
			Vary: 'Cookie',
		},
	})
}

/**
 * One request through the cache the way the document middleware wires it:
 * a stale entry is refreshed by serving the refresh request again.
 */
async function visit(
	request: Request,
	upstream: (request: Request) => Response | Promise<Response>,
	options: {
		policy?: Policy
		versionId?: string
		refresh?: false
		settle?: boolean
	} = {},
) {
	const policy = options.policy ?? 'marketing'
	const requestEnv = {
		...env,
		CF_VERSION_METADATA: { id: options.versionId ?? 'version-1' },
	}
	const ctx = createExecutionContext()
	const refreshRequests: Array<Request> = []
	const serveOnce = (current: Request): Promise<Response> =>
		serveWithPolicy(current, requestEnv, ctx, async () => upstream(current), {
			policy,
			refresh:
				options.refresh === false
					? undefined
					: async (refreshRequest) => {
							refreshRequests.push(refreshRequest)
							await serveOnce(refreshRequest)
						},
		})
	const response = await deliverAnonymousDocument(
		request,
		await serveOnce(request),
	)
	const text = await response.text()
	const settled = waitOnExecutionContext(ctx)
	if (options.settle !== false) await settled
	return {
		response,
		text,
		lookup: response.headers.get(anonymousHtmlEdgeCacheHeader),
		age: response.headers.get('Age'),
		refreshRequests,
		settled,
		entry: () =>
			defaultCache().match(buildAnonymousHtmlCacheKey(request, requestEnv)),
	}
}

function freezeClock() {
	vi.useFakeTimers({ toFake: ['Date'] })
	vi.setSystemTime(new Date('2026-06-01T00:00:00Z'))
	return (seconds: number) => {
		vi.setSystemTime(Date.now() + seconds * 1000)
	}
}

afterEach(() => {
	vi.useRealTimers()
})

/** The background render starts a turn after the stale response is returned. */
function renderStarted() {
	return new Promise((resolve) => setTimeout(resolve, 20))
}

function neverRendered(): Response {
	throw new Error('the visitor must not wait for a render')
}

test('a marketing page past its fresh minute is served at once and replaced by one clean background render', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?stale=${crypto.randomUUID()}`
	const first = await visit(new Request(url), () => htmlFor('marketing', 'v1'))
	expect(first.lookup).toBe('MISS')
	expect(first.age).toBeNull()
	// The stored copy states the whole lifetime, which is all the Cache API reads.
	expect((await first.entry())?.headers.get('Cache-Control')).toBe(
		'public, max-age=360',
	)

	advance(59)
	const hit = await visit(new Request(url), neverRendered)
	expect(hit.lookup).toBe('HIT')
	expect(hit.age).toBe('59')
	expect(hit.refreshRequests).toHaveLength(0)

	advance(11)
	const visitor = new Request(url, {
		headers: {
			Cookie: 'theme=dark; kody_locale=fr',
			'Accept-Language': 'fr',
			'User-Agent': 'visitor-agent',
			'CF-Connecting-IP': '203.0.113.9',
			'X-Visitor': 'private',
		},
	})
	const stale = await visit(visitor, (request) => {
		if (request === visitor) return neverRendered()
		return htmlFor('marketing', 'v2')
	})
	expect(stale.lookup).toBe('STALE')
	expect(stale.age).toBe('70')
	expect(stale.text).toContain('v1')
	expect(stale.response.headers.get('X-Kody-Rendered-At')).toBeNull()
	expect(stale.response.headers.get('X-Kody-Browser-Cache-Control')).toBeNull()
	expect(stale.response.headers.get('X-Kody-Browser-Vary')).toBeNull()
	expect(stale.response.headers.get('Vary')).toBe('Cookie')

	// The refresh carries the URL and a fixed Accept, nothing of the visitor's.
	expect(stale.refreshRequests).toHaveLength(1)
	const refreshRequest = stale.refreshRequests[0]!
	expect(refreshRequest.url).toBe(url)
	expect(refreshRequest.method).toBe('GET')
	expect([...refreshRequest.headers.keys()]).toEqual(['accept'])

	const next = await visit(new Request(url), neverRendered)
	expect(next.lookup).toBe('HIT')
	expect(next.age).toBe('0')
	expect(next.text).toContain('v2')
})

test('visibility-gated pages keep their hard minute and are never served stale', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/@someone?gated=${crypto.randomUUID()}`
	const first = await visit(
		new Request(url),
		() => htmlFor('visibility', 'public'),
		{
			policy: 'visibility',
		},
	)
	expect(first.lookup).toBe('MISS')
	expect((await first.entry())?.headers.get('Cache-Control')).toBe(
		'public, max-age=60',
	)
	advance(59)
	expect(
		(await visit(new Request(url), neverRendered, { policy: 'visibility' }))
			.lookup,
	).toBe('HIT')
	advance(2)
	const after = await visit(
		new Request(url),
		() => htmlFor('visibility', 'now-private'),
		{ policy: 'visibility' },
	)
	expect(after.lookup).toBe('MISS')
	expect(after.text).toContain('now-private')
	expect(after.refreshRequests).toHaveLength(0)

	// A marketing-lifetime copy under a route that is now visibility-gated is
	// not served stale either: the route's policy has to agree.
	const mixedUrl = `https://test.kody.dev/@someone?mixed=${crypto.randomUUID()}`
	await visit(new Request(mixedUrl), () => htmlFor('marketing', 'old'))
	advance(61)
	const mixed = await visit(
		new Request(mixedUrl),
		() => htmlFor('visibility', 'fresh'),
		{ policy: 'visibility' },
	)
	expect(mixed.lookup).toBe('MISS')
	expect(mixed.text).toContain('fresh')
})

test('requests that are not cache-eligible never receive a stale copy and never start a refresh', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?ineligible=${crypto.randomUUID()}`
	await visit(new Request(url), () => htmlFor('marketing', 'shared'))
	advance(70)
	for (const request of [
		new Request(url, { headers: { Cookie: 'kody_session=private' } }),
		new Request(url, { headers: { Cookie: '__Host-kody_accounts=private' } }),
		new Request(url, { headers: { Authorization: 'Bearer private' } }),
		new Request(url, { headers: { 'Cache-Control': 'no-cache' } }),
		new Request(url, { headers: { Accept: 'text/markdown' } }),
		new Request(`${url}&ref=alice`),
		new Request(`${url}&authuser=1`),
		new Request(url, { method: 'POST' }),
	]) {
		const result = await visit(request, () => htmlFor('marketing', 'rendered'))
		expect(result.text).toContain('rendered')
		expect(result.text).not.toContain('shared')
		expect(result.lookup).not.toBe('STALE')
		expect(result.lookup).not.toBe('HIT')
		expect(result.refreshRequests).toHaveLength(0)
	}
	// None of them replaced or extended the shared copy.
	const still = await visit(new Request(url), () =>
		htmlFor('marketing', 'refreshed'),
	)
	expect(still.lookup).toBe('STALE')
	expect(still.age).toBe('70')
	expect(still.text).toContain('shared')
})

test('a stale copy is a miss when no refresh can run, so nothing is served stale without being replaced', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?norefresh=${crypto.randomUUID()}`
	await visit(new Request(url), () => htmlFor('marketing', 'v1'))
	advance(70)
	const result = await visit(
		new Request(url),
		() => htmlFor('marketing', 'v2'),
		{ refresh: false },
	)
	expect(result.lookup).toBe('MISS')
	expect(result.text).toContain('v2')
})

test('a refresh that fails or is not storeable leaves the old copy to expire on its original schedule', async () => {
	silenceExpectedConsoleWarns(['anonymous-html-cache-skip-incomplete'])
	// A failure names its case through the body it expected.
	const rejected: Record<string, () => Response> = {
		throws: () => {
			throw new Error('render failed')
		},
		'server error': () => {
			const response = htmlFor('marketing', 'error')
			return new Response(response.body, {
				status: 500,
				headers: response.headers,
			})
		},
		redirect: () =>
			new Response(null, {
				status: 302,
				headers: {
					Location: '/login',
					'Cache-Control': anonymousHtmlCacheControl,
				},
			}),
		'sets a cookie': () => {
			const response = htmlFor('marketing', 'cookie')
			response.headers.set('Set-Cookie', 'kody_session=poison; Path=/')
			return response
		},
		'no-store': () => {
			const response = htmlFor('marketing', 'private')
			response.headers.set('Cache-Control', 'no-store')
			return response
		},
		truncated: () => storeableHtml('<!DOCTYPE html>'),
		json: () =>
			new Response('{}', {
				headers: {
					'Content-Type': 'application/json',
					'Cache-Control': anonymousHtmlCacheControl,
				},
			}),
	}
	for (const refreshed of Object.values(rejected)) {
		const advance = freezeClock()
		const url = `https://test.kody.dev/pricing?rejected=${crypto.randomUUID()}`
		const visitor = () => new Request(url)
		const first = await visit(visitor(), () => htmlFor('marketing', 'old'))
		const renderedAt = (await first.entry())?.headers.get('X-Kody-Rendered-At')
		expect(renderedAt).toBeTruthy()

		advance(70)
		const stale = await visit(visitor(), refreshed)
		expect(stale.lookup).toBe('STALE')
		expect(stale.text).toContain('old')
		expect(stale.refreshRequests).toHaveLength(1)
		const kept = await first.entry()
		expect(kept?.headers.get('X-Kody-Rendered-At')).toBe(renderedAt)
		await expect(kept?.text()).resolves.toContain('old')

		// Still inside the window: stale again, age counted from the first render.
		advance(289)
		const late = await visit(visitor(), refreshed)
		expect(late.lookup).toBe('STALE')
		expect(late.age).toBe('359')

		// One second later the window is over, whatever the refreshes did.
		advance(1)
		const expired = await visit(visitor(), () => htmlFor('marketing', 'new'))
		expect(expired.lookup).toBe('MISS')
		expect(expired.text).toContain('new')
		vi.useRealTimers()
	}
})

test('concurrent requests for one stale copy start one refresh, and a failed one is not retried at once', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?concurrent=${crypto.randomUUID()}`
	await visit(new Request(url), () => htmlFor('marketing', 'old'))
	advance(70)

	let renders = 0
	let finish: (response: Response) => void = () => {}
	const slow = () => {
		renders += 1
		return new Promise<Response>((resolve) => {
			finish = resolve
		})
	}
	const waiting = await Promise.all(
		Array.from({ length: 6 }, () =>
			visit(new Request(url), slow, { settle: false }),
		),
	)
	expect(waiting.map((result) => result.lookup)).toEqual(
		Array.from({ length: 6 }, () => 'STALE'),
	)
	// While the render is slow, more requests arrive and none starts another.
	advance(20)
	const during = await visit(new Request(url), slow, { settle: false })
	expect(during.lookup).toBe('STALE')
	await renderStarted()
	expect(renders).toBe(1)

	// It fails: the next requests are still served stale, without a new render
	// until the short backoff has passed.
	const failed = htmlFor('marketing', 'failed')
	finish(new Response(failed.body, { status: 500, headers: failed.headers }))
	await Promise.all([...waiting, during].map((result) => result.settled))
	const backedOff = await visit(new Request(url), slow, { settle: false })
	expect(backedOff.lookup).toBe('STALE')
	await renderStarted()
	expect(renders).toBe(1)

	advance(11)
	const retried = await visit(new Request(url), slow, { settle: false })
	expect(retried.lookup).toBe('STALE')
	await renderStarted()
	expect(renders).toBe(2)
	finish(htmlFor('marketing', 'new'))
	await retried.settled
	const replaced = await visit(new Request(url), neverRendered)
	expect(replaced.lookup).toBe('HIT')
	expect(replaced.text).toContain('new')
})

test('a refresh that never settles is given up on, and slow refreshes across pages are capped', async () => {
	const advance = freezeClock()
	const id = crypto.randomUUID()
	const urls = Array.from(
		{ length: 10 },
		(_, index) => `https://test.kody.dev/pricing?pile=${id}-${index}`,
	)
	for (const url of urls) {
		await visit(new Request(url), () => htmlFor('marketing', 'old'))
	}
	advance(70)
	let renders = 0
	const hang = () => {
		renders += 1
		return new Promise<Response>(() => {})
	}
	for (const url of urls) {
		const result = await visit(new Request(url), hang, { settle: false })
		// Every visitor is still answered from the stale copy.
		expect(result.lookup).toBe('STALE')
	}
	await renderStarted()
	expect(renders).toBe(8)

	// The hung renders hold their slots only until they are presumed dropped.
	advance(31)
	const again = await visit(new Request(urls[0]!), hang, { settle: false })
	expect(again.lookup).toBe('STALE')
	await renderStarted()
	expect(renders).toBe(9)
	// Let later tests in this file start refreshes again.
	advance(31)
})

test('a new deploy never serves the previous build stale', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?deploy=${crypto.randomUUID()}`
	await visit(new Request(url), () => htmlFor('marketing', '/assets/v1.js'), {
		versionId: 'v1',
	})
	advance(70)
	const deployed = await visit(
		new Request(url),
		() => htmlFor('marketing', '/assets/v2.js'),
		{ versionId: 'v2' },
	)
	expect(deployed.lookup).toBe('MISS')
	expect(deployed.text).toContain('/assets/v2.js')
	expect(deployed.refreshRequests).toHaveLength(0)
	// The old version, still draining, refreshes only its own entry.
	const draining = await visit(
		new Request(url),
		() => htmlFor('marketing', '/assets/v1.js refreshed'),
		{ versionId: 'v1' },
	)
	expect(draining.lookup).toBe('STALE')
	const current = await visit(new Request(url), neverRendered, {
		versionId: 'v2',
	})
	expect(current.lookup).toBe('HIT')
	expect(current.text).toContain('/assets/v2.js')
})

test('downstream never receives a longer lifetime than the render declared', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/llms.txt?downstream=${crypto.randomUUID()}`
	const text = (body: string) =>
		new Response(body, {
			headers: {
				'Content-Type': 'text/plain; charset=utf-8',
				'Cache-Control': anonymousHtmlCacheControl,
				Vary: 'Cookie',
			},
		})
	const miss = await visit(new Request(url), () => text('index v1'))
	expect(miss.response.headers.get('Cache-Control')).toBe(
		anonymousHtmlCacheControl,
	)
	advance(30)
	// A hit restores the declared policy, not the store lifetime, and states
	// its age so a downstream cache subtracts it.
	const hit = await visit(new Request(url), neverRendered)
	expect(hit.lookup).toBe('HIT')
	expect(hit.response.headers.get('Cache-Control')).toBe(
		anonymousHtmlCacheControl,
	)
	expect(hit.age).toBe('30')
	advance(100)
	const head = await visit(new Request(url, { method: 'HEAD' }), () =>
		text('index v2'),
	)
	expect(head.lookup).toBe('STALE')
	expect(head.text).toBe('')
	expect(head.response.headers.get('Cache-Control')).toBe('private, no-store')
	expect(head.age).toBe('130')
	// The HEAD request's refresh is a GET, so the copy is replaced.
	expect(head.refreshRequests.map((request) => request.method)).toEqual(['GET'])
	const next = await visit(new Request(url), neverRendered)
	expect(next.lookup).toBe('HIT')
	expect(next.text).toBe('index v2')

	// HTML carries a nonce, so every delivery of it stays uncacheable.
	const htmlUrl = `https://test.kody.dev/pricing?downstream=${crypto.randomUUID()}`
	const withNonce = () => {
		const response = htmlFor('marketing', '<script nonce="n0">void 0</script>')
		response.headers.set(
			'Content-Security-Policy',
			"script-src 'self' 'nonce-n0'",
		)
		return response
	}
	const rendered = await visit(new Request(htmlUrl), withNonce)
	advance(30)
	const htmlHit = await visit(new Request(htmlUrl), neverRendered)
	advance(100)
	const htmlStale = await visit(new Request(htmlUrl), withNonce)
	expect(htmlStale.lookup).toBe('STALE')
	for (const result of [rendered, htmlHit, htmlStale]) {
		expect(result.response.headers.get('Cache-Control')).toBe(
			'private, no-store',
		)
	}
	// A stale delivery still gets a nonce of its own.
	expect(htmlStale.text).not.toContain('nonce="n0"')
})
