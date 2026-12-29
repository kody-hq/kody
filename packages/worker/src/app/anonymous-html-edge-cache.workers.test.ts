import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { afterEach, expect, test, vi } from 'vitest'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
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

		const device = await serve(
			new Request(url, {
				headers: { Cookie: '__Host-kody_account_device_signed_out=previous' },
			}),
			() =>
				new Response('Recover sign-in', {
					headers: { 'Cache-Control': 'no-store' },
				}),
		)
		expect(device.text).toBe('Recover sign-in')
		expect(device.response.headers.get(anonymousHtmlEdgeCacheHeader)).toBeNull()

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
	// Refreshes one case left running or backing off do not hold slots in the next.
	resetIsolateState()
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
		'public, max-age=120',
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

test('turning the flag off ends stale serving at once, also for copies stored while it was on', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?rollback=${crypto.randomUUID()}`
	const on = await visit(new Request(url), () => htmlFor('marketing', 'v1'))
	expect((await on.entry())?.headers.get('X-Kody-Rendered-At')).toBeTruthy()
	advance(30)
	// Off: a copy stored for the window is still a hit inside its fresh minute,
	// delivered with the declared policy and no storage header.
	const fresh = await visit(new Request(url), neverRendered, { refresh: false })
	expect(fresh.lookup).toBe('HIT')
	// Whatever `Age` the Cache API reports passes through; the module adds none.
	expect(fresh.age).not.toBe('30')
	expect(fresh.response.headers.get('X-Kody-Rendered-At')).toBeNull()
	expect(fresh.response.headers.get('X-Kody-Browser-Cache-Control')).toBeNull()
	advance(40)
	// Past the minute it is a miss, although the cache still holds it.
	const off = await visit(new Request(url), () => htmlFor('marketing', 'v2'), {
		refresh: false,
	})
	expect(off.lookup).toBe('MISS')
	expect(off.text).toContain('v2')
	expect(off.refreshRequests).toHaveLength(0)
	// The copy it stored is the plain one from before the window existed.
	const plain = await off.entry()
	expect(plain?.headers.get('X-Kody-Rendered-At')).toBeNull()
	expect(plain?.headers.get('Cache-Control')).toBe(anonymousHtmlCacheControl)
	// Turned on again, a plain copy is served as it always was: a hit for as
	// long as the cache returns it, never stale, never refreshed.
	advance(30)
	const plainHit = await visit(new Request(url), neverRendered)
	expect(plainHit.lookup).toBe('HIT')
	expect(plainHit.text).toContain('v2')
	expect(plainHit.refreshRequests).toHaveLength(0)
})

test('a refresh that finishes without a storeable page removes the stale copy, and nothing it returned is stored', async () => {
	silenceExpectedConsoleWarns(['anonymous-html-cache-skip-incomplete'])
	const withStatus = (status: number) => () => {
		const response = htmlFor('marketing', `status ${status}`)
		return new Response(response.body, { status, headers: response.headers })
	}
	const rejected: Record<string, () => Response> = {
		'server error': withStatus(500),
		'bad gateway': withStatus(502),
		'not found': withStatus(404),
		forbidden: withStatus(403),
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
	const outcomes: Record<string, unknown> = {}
	for (const [name, refreshed] of Object.entries(rejected)) {
		const advance = freezeClock()
		const url = `https://test.kody.dev/pricing?rejected=${crypto.randomUUID()}`
		const first = await visit(new Request(url), () =>
			htmlFor('marketing', 'old'),
		)
		advance(70)
		// The visitor who triggers the refresh still gets the good copy.
		const stale = await visit(new Request(url), refreshed)
		// The page may have changed for good, so the old copy is gone and the
		// next visitor gets a render of their own, as without the window.
		const kept = await first.entry()
		const next = await visit(new Request(url), () =>
			htmlFor('marketing', 'new'),
		)
		outcomes[name] = {
			triggering: [stale.lookup, stale.response.status],
			servedOldCopy: stale.text.includes('old'),
			refreshes: stale.refreshRequests.length,
			copyKept: kept !== undefined,
			next: next.lookup,
			nextIsNewRender: next.text.includes('new'),
		}
		vi.useRealTimers()
	}
	expect(outcomes).toEqual(
		Object.fromEntries(
			Object.keys(rejected).map((name) => [
				name,
				{
					triggering: ['STALE', 200],
					servedOldCopy: true,
					refreshes: 1,
					copyKept: false,
					next: 'MISS',
					nextIsNewRender: true,
				},
			]),
		),
	)
})

test('a refresh that finishes without a storeable page leaves a newer copy stored meanwhile', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?newer=${crypto.randomUUID()}`
	const first = await visit(new Request(url), () => htmlFor('marketing', 'old'))
	const oldRenderedAt = (await first.entry())?.headers.get('X-Kody-Rendered-At')

	// The last second of the stale window: a visitor gets the old copy and a
	// background render starts, which is slow and ends in an error page.
	advance(119)
	let finishRefresh = () => {}
	const refreshHeld = new Promise<void>((resolve) => {
		finishRefresh = resolve
	})
	const stale = await visit(
		new Request(url),
		async () => {
			await refreshHeld
			return new Response('<html>down</html>', {
				status: 500,
				headers: { 'Content-Type': 'text/html; charset=utf-8' },
			})
		},
		{ settle: false },
	)
	expect(stale.lookup).toBe('STALE')
	await renderStarted()
	expect(stale.refreshRequests).toHaveLength(1)

	// The window ends while it renders: the next visitor waits for a render
	// of their own, and that one is stored.
	advance(2)
	const miss = await visit(new Request(url), () =>
		htmlFor('marketing', 'newer'),
	)
	expect(miss.lookup).toBe('MISS')
	const newerRenderedAt = (await first.entry())?.headers.get(
		'X-Kody-Rendered-At',
	)
	expect(newerRenderedAt).toBeTruthy()
	expect(newerRenderedAt).not.toBe(oldRenderedAt)

	// The refresh fails only now. It set out to replace the old copy, so the
	// newer one stays and the next visitor does not wait.
	finishRefresh()
	await stale.settled
	const kept = await first.entry()
	expect(kept?.headers.get('X-Kody-Rendered-At')).toBe(newerRenderedAt)
	await kept?.body?.cancel()
	const next = await visit(new Request(url), neverRendered)
	expect(next.lookup).toBe('HIT')
	expect(next.text).toContain('newer')
})

test('a refresh that finishes with a good page leaves a newer copy stored meanwhile', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?superseded=${crypto.randomUUID()}`
	const first = await visit(new Request(url), () => htmlFor('marketing', 'old'))
	const oldRenderedAt = (await first.entry())?.headers.get('X-Kody-Rendered-At')

	// The last second of the stale window: a visitor gets the old copy and a
	// background render starts. It reads its data at once and answers late.
	advance(119)
	let finishRefresh = () => {}
	const refreshHeld = new Promise<void>((resolve) => {
		finishRefresh = resolve
	})
	const stale = await visit(
		new Request(url),
		async () => {
			await refreshHeld
			return htmlFor('marketing', 'rendered by the refresh')
		},
		{ settle: false },
	)
	expect(stale.lookup).toBe('STALE')
	await renderStarted()
	expect(stale.refreshRequests).toHaveLength(1)

	// The window ends while it renders: the next visitor waits for a render
	// of their own, and that one is stored.
	advance(2)
	const miss = await visit(new Request(url), () =>
		htmlFor('marketing', 'newer'),
	)
	expect(miss.lookup).toBe('MISS')
	const newerRenderedAt = (await first.entry())?.headers.get(
		'X-Kody-Rendered-At',
	)
	expect(newerRenderedAt).toBeTruthy()
	expect(newerRenderedAt).not.toBe(oldRenderedAt)

	// The refresh finishes only now, with a storeable page. It set out to
	// replace the old copy, so the newer one and its render time stay.
	advance(5)
	finishRefresh()
	await stale.settled
	const kept = await first.entry()
	expect(kept?.headers.get('X-Kody-Rendered-At')).toBe(newerRenderedAt)
	await expect(kept?.text()).resolves.toContain('newer')
	const next = await visit(new Request(url), neverRendered)
	expect(next.lookup).toBe('HIT')
	expect(next.text).toContain('newer')
	expect(next.age).toBe('5')

	// Nothing is held against the page: its next stale copy is refreshed.
	advance(60)
	const again = await visit(new Request(url), () =>
		htmlFor('marketing', 'second refresh'),
	)
	expect(again.lookup).toBe('STALE')
	expect(again.refreshRequests).toHaveLength(1)
	const after = await visit(new Request(url), neverRendered)
	expect(after.lookup).toBe('HIT')
	expect(after.text).toContain('second refresh')
})

test('a refresh stores its page when the stale copy is gone by the time it finishes', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?gone=${crypto.randomUUID()}`
	const first = await visit(new Request(url), () => htmlFor('marketing', 'old'))
	advance(70)
	let finishRefresh = () => {}
	const refreshHeld = new Promise<void>((resolve) => {
		finishRefresh = resolve
	})
	const stale = await visit(
		new Request(url),
		async () => {
			await refreshHeld
			return htmlFor('marketing', 'rendered by the refresh')
		},
		{ settle: false },
	)
	expect(stale.lookup).toBe('STALE')
	await renderStarted()
	// The entry is evicted while the refresh renders; nothing replaced it.
	await defaultCache().delete(
		buildAnonymousHtmlCacheKey(new Request(url), {
			...env,
			CF_VERSION_METADATA: { id: 'version-1' },
		}),
	)
	expect(await first.entry()).toBeUndefined()
	finishRefresh()
	await stale.settled
	const next = await visit(new Request(url), neverRendered)
	expect(next.lookup).toBe('HIT')
	expect(next.text).toContain('rendered by the refresh')
})

test('a refresh that throws leaves the old copy to expire on its original schedule', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?threw=${crypto.randomUUID()}`
	const failing = () => {
		throw new Error('render failed')
	}
	const first = await visit(new Request(url), () => htmlFor('marketing', 'old'))
	const renderedAt = (await first.entry())?.headers.get('X-Kody-Rendered-At')
	expect(renderedAt).toBeTruthy()

	advance(70)
	const stale = await visit(new Request(url), failing)
	expect(stale.lookup).toBe('STALE')
	expect(stale.text).toContain('old')
	expect(stale.refreshRequests).toHaveLength(1)
	const kept = await first.entry()
	expect(kept?.headers.get('X-Kody-Rendered-At')).toBe(renderedAt)
	await expect(kept?.text()).resolves.toContain('old')

	// Still inside the window: stale again, age counted from the first render.
	advance(49)
	const late = await visit(new Request(url), failing)
	expect(late.lookup).toBe('STALE')
	expect(late.age).toBe('119')

	// One second later the window is over, whatever the refreshes did.
	advance(1)
	const expired = await visit(new Request(url), () =>
		htmlFor('marketing', 'new'),
	)
	expect(expired.lookup).toBe('MISS')
	expect(expired.text).toContain('new')
})

test('concurrent requests for one stale copy start one refresh, and a failed one is not retried at once', async () => {
	const advance = freezeClock()
	const url = `https://test.kody.dev/pricing?concurrent=${crypto.randomUUID()}`
	await visit(new Request(url), () => htmlFor('marketing', 'old'))
	advance(70)

	let renders = 0
	let finish: (response: Response) => void = () => {}
	let fail: (error: Error) => void = () => {}
	const slow = () => {
		renders += 1
		return new Promise<Response>((resolve, reject) => {
			finish = resolve
			fail = reject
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
	fail(new Error('render failed'))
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
	advance(50)
	const head = await visit(new Request(url, { method: 'HEAD' }), () =>
		text('index v2'),
	)
	expect(head.lookup).toBe('STALE')
	expect(head.text).toBe('')
	expect(head.response.headers.get('Cache-Control')).toBe('private, no-store')
	expect(head.age).toBe('80')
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
	advance(50)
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

test('range and conditional requests get the whole copy, and each query string has its own', async () => {
	const advance = freezeClock()
	const id = crypto.randomUUID()
	const url = `https://test.kody.dev/pricing?plan=team&case=${id}`
	await visit(new Request(url), () => htmlFor('marketing', 'team v1'))
	const partial = () =>
		new Request(url, {
			headers: {
				Range: 'bytes=0-9',
				'If-None-Match': '"anything"',
				'If-Modified-Since': 'Mon, 01 Jun 2026 00:00:00 GMT',
			},
		})
	advance(30)
	const hit = await visit(partial(), neverRendered)
	expect(hit.lookup).toBe('HIT')
	expect(hit.response.status).toBe(200)
	expect(hit.text).toContain('team v1')
	expect(hit.response.headers.get('Content-Range')).toBeNull()

	advance(40)
	const stale = await visit(partial(), () => htmlFor('marketing', 'team v2'))
	expect(stale.lookup).toBe('STALE')
	expect(stale.response.status).toBe(200)
	expect(stale.text).toContain('team v1')
	expect(stale.response.headers.get('Content-Range')).toBeNull()
	// The refresh asks for the whole page at the same query string.
	expect(stale.refreshRequests.map((request) => request.url)).toEqual([url])
	expect([...stale.refreshRequests[0]!.headers.keys()]).toEqual(['accept'])

	// Another query string is another page: it never gets this stale copy.
	const otherUrl = `https://test.kody.dev/pricing?plan=free&case=${id}`
	const other = await visit(new Request(otherUrl), () =>
		htmlFor('marketing', 'free'),
	)
	expect(other.lookup).toBe('MISS')
	expect(other.text).toContain('free')
	expect(other.refreshRequests).toHaveLength(0)
})

test('an isolate never tracks more than a fixed number of pages whose refresh failed', async () => {
	const advance = freezeClock()
	const id = crypto.randomUUID()
	const urls = Array.from(
		{ length: 260 },
		(_, index) => `https://test.kody.dev/pricing?marks=${id}-${index}`,
	)
	for (const url of urls) {
		await visit(new Request(url), () => htmlFor('marketing', 'old'))
	}
	advance(70)
	let renders = 0
	for (const url of urls) {
		const result = await visit(new Request(url), () => {
			renders += 1
			throw new Error('render failed')
		})
		expect(result.lookup).toBe('STALE')
	}
	// Each failure is remembered for its short backoff; past the cap a stale
	// copy is still served, without a render, until a slot frees.
	expect(renders).toBe(256)
})
