import { expect, test } from 'vitest'
import { secureNativeResponse } from './native-response-envelope.ts'
const env = { APP_BASE_URL: 'https://kody.test' } as Env
function missing(method = 'GET', accept = 'text/markdown') {
	return secureNativeResponse(
		new Request('https://kody.test/missing', {
			method,
			headers: { Accept: accept },
		}),
		new Response('<!doctype html><title>Not found</title>', {
			status: 404,
			headers: {
				'Content-Type': 'text/html',
				Vary: 'Cookie',
				'Cache-Control': 'private, no-store',
			},
		}),
		env,
		'request-nonce',
	)
}
test('native generic markdown 404 preserves status, privacy, security and negotiation', async () => {
	const response = missing()
	expect(response.status).toBe(404)
	expect(response.headers.get('Content-Type')).toContain('text/markdown')
	expect(response.headers.get('Vary')).toMatch(/Cookie.*Accept/)
	expect(response.headers.get('Cache-Control')).toBe('no-store')
	expect(response.headers.get('Content-Security-Policy')).toContain(
		"'nonce-request-nonce'",
	)
	expect(await response.text()).toContain('https://kody.test')
	expect(await missing('HEAD').text()).toBe('')
})
test('HTML stays default and protocol JSON errors never turn into markdown', async () => {
	const html = missing('GET', 'text/html, text/markdown;q=0.5')
	expect(html.headers.get('Content-Type')).toBe('text/html')
	expect(html.headers.get('Vary')).toMatch(/Accept/)
	expect(await html.text()).toContain('<title>Not found</title>')
	const json = secureNativeResponse(
		new Request('https://kody.test/api/missing', {
			headers: { Accept: 'text/markdown' },
		}),
		Response.json({ error: 'missing' }, { status: 404 }),
		env,
		'nonce',
	)
	expect(json.headers.get('Content-Type')).toContain('application/json')
	expect(await json.json()).toEqual({ error: 'missing' })
})

test('HTML advertises desktop navigation, without advertising it on JSON or markdown', () => {
	const response = secureNativeResponse(
		new Request('https://kody.test/login', { method: 'HEAD' }),
		new Response('<!doctype html>', {
			headers: { 'Content-Type': 'text/html' },
		}),
		env,
		'nonce',
	)
	expect(response.headers.get('X-Kody-Desktop-Navigation')).toBe('1')
	expect(missing().headers.has('X-Kody-Desktop-Navigation')).toBe(false)
	const json = secureNativeResponse(
		new Request('https://kody.test/api'),
		Response.json({}),
		env,
		'nonce',
	)
	expect(json.headers.has('X-Kody-Desktop-Navigation')).toBe(false)
})

test('only the preview protocol gets its isolated document policy', () => {
	for (const [path, method, marked, isolated] of [
		['/html-preview/jane', 'GET', true, true],
		['/html-preview/jane', 'POST', true, false],
		['/html-preview/jane', 'GET', false, false],
		['/account', 'GET', true, false],
	] as const) {
		const response = secureNativeResponse(
			new Request(`https://kody.test${path}`, { method }),
			new Response('preview', {
				headers: marked ? { 'X-Kody-Isolated-Preview': '1' } : {},
			}),
			env,
			'nonce',
		)
		const csp = response.headers.get('Content-Security-Policy')!
		expect(csp.includes('sandbox allow-scripts')).toBe(isolated)
		expect(csp.includes("script-src 'unsafe-inline'")).toBe(isolated)
		if (isolated) {
			expect(response.headers.get('X-Frame-Options')).toBeNull()
			expect(response.headers.get('Cache-Control')).toBe('private, no-store')
			expect(response.headers.get('Permissions-Policy')).toContain('camera=()')
		}
	}
})

test('Office previews keep their opaque sandbox and permit only the selected renderer script', () => {
	const script = '/office-viewers/docx-123456789abc.js'
	const response = secureNativeResponse(
		new Request(
			'https://kody.test/office-preview/jane/docx?script=' +
				encodeURIComponent(script),
		),
		new Response('wrapper', {
			headers: { 'Content-Type': 'text/html', 'X-Kody-Office-Preview': '1' },
		}),
		env,
		'nonce',
	)
	expect(response.headers.get('Content-Security-Policy')).toContain(
		'script-src https://kody.test' + script,
	)
	expect(response.headers.get('Content-Security-Policy')).toContain(
		'sandbox allow-scripts',
	)
	expect(response.headers.get('Content-Security-Policy')).not.toContain(
		'allow-same-origin',
	)
	expect(response.headers.get('Content-Security-Policy')).not.toContain(
		"script-src 'unsafe-inline'",
	)
	expect(response.headers.get('Cache-Control')).toBe('private, no-store')
})
test('private asset envelopes preserve streaming ranges while keeping SVG scripts disabled', () => {
	const request = new Request(
		'https://kody.test/file-assets/jane/00000000-0000-4000-8000-000000000001',
	)
	const response = secureNativeResponse(
		request,
		new Response('part', {
			status: 206,
			headers: {
				'X-Kody-File-Asset': '1',
				'Content-Type': 'image/svg+xml',
				'Content-Range': 'bytes 0-3/100',
				'Content-Disposition': 'inline',
			},
		}),
		env,
		'nonce',
	)
	expect(response.status).toBe(206)
	expect(response.headers.get('Content-Range')).toBe('bytes 0-3/100')
	expect(response.headers.get('Content-Security-Policy')).toContain('sandbox')
	expect(response.headers.get('X-Frame-Options')).toBe('SAMEORIGIN')
	expect(response.headers.get('Cache-Control')).toBe('private, no-store')
})

test('private asset envelopes preserve private no-cache and 304 responses when ETag is present', () => {
	const request = new Request(
		'https://kody.test/file-assets/jane/00000000-0000-4000-8000-000000000001',
	)
	const ok = secureNativeResponse(
		request,
		new Response('{"ok":true}', {
			status: 200,
			headers: {
				'X-Kody-File-Asset': '1',
				'Content-Type': 'application/json',
				'Cache-Control': 'private, no-cache',
				ETag: '"sha256-1"',
			},
		}),
		env,
		'nonce',
	)
	expect(ok.status).toBe(200)
	expect(ok.headers.get('Cache-Control')).toBe('private, no-cache')
	expect(ok.headers.get('ETag')).toBe('"sha256-1"')

	const notModified = secureNativeResponse(
		request,
		new Response(null, {
			status: 304,
			headers: {
				'X-Kody-File-Asset': '1',
				'Content-Type': 'application/json',
				'Cache-Control': 'private, no-cache',
				ETag: '"sha256-1"',
			},
		}),
		env,
		'nonce',
	)
	expect(notModified.status).toBe(304)
	expect(notModified.headers.get('Cache-Control')).toBe('private, no-cache')
	expect(notModified.headers.get('ETag')).toBe('"sha256-1"')
	expect(notModified.headers.get('Content-Security-Policy')).toContain(
		"default-src 'none'",
	)
})

test('README SVG responses retain an isolated policy instead of the app document policy', () => {
	const response = secureNativeResponse(
		new Request('https://kody.test/@team/example/assets/diagram.svg'),
		new Response('<svg/>', {
			headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' },
		}),
		env,
		'nonce',
	)
	expect(response.headers.get('Content-Security-Policy')).toBe(
		"default-src 'none'; sandbox",
	)
})

test('WebSocket upgrades retain the original connection response', () => {
	const upgrade = { status: 101 } as Response
	expect(
		secureNativeResponse(
			new Request('https://kody.test/file-session/jane/file'),
			upgrade,
			env,
			'nonce',
		),
	).toBe(upgrade)
})

test('the HyperFrames presenter wrapper can embed its opaque host without broadening app CSP', () => {
	for (const path of [
		'/html-preview/jane?mode=hyperframes-presenter',
		'/html-preview/jane',
		'/account?mode=hyperframes-presenter',
	]) {
		const response = secureNativeResponse(
			new Request(`https://kody.test${path}`),
			new Response('wrapper', {
				headers: {
					'Content-Type': 'text/html',
					'X-Kody-Isolated-Preview': 'hyperframes-presenter',
				},
			}),
			env,
			'nonce',
		)
		const allowed = path === '/html-preview/jane?mode=hyperframes-presenter'
		const policy = response.headers.get('Content-Security-Policy')!
		expect(policy.includes('frame-src about: blob: data:')).toBe(allowed)
		if (allowed) {
			expect(policy).toContain("frame-ancestors 'self'")
			expect(policy).toContain("default-src 'none'")
			expect(response.headers.get('Cache-Control')).toBe('private, no-store')
		}
	}
})

test('first-party documents allow only the reviewed scripts and this request nonce', () => {
	const policy = missing('GET', 'text/html').headers.get(
		'Content-Security-Policy',
	)
	const directives = policy?.split(';').map((d) => d.trim().split(/\s+/))
	expect(
		directives?.filter(
			(d) =>
				d[0] === 'script-src' ||
				d[0] === 'script-src-elem' ||
				d[0] === 'script-src-attr',
		),
	).toEqual([
		[
			'script-src',
			"'self'",
			"'nonce-request-nonce'",
			'https://cdn.usefathom.com',
			'https://static.cloudflareinsights.com',
			'https://challenges.cloudflare.com',
		],
	])
})

test('authorize errors keep OAuth parameters out of same-origin referrers', () => {
	const response = secureNativeResponse(
		new Request('https://kody.test/oauth/package-app/authorize?state=private'),
		new Response(null, {
			status: 503,
			headers: {
				'Content-Type': 'text/html',
				'Referrer-Policy': 'no-referrer',
				'Retry-After': '10',
			},
		}),
		env,
		'nonce',
	)
	expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
	expect(response.headers.get('Retry-After')).toBe('10')
})

test('consent documents keep the browser Origin on form submissions', () => {
	const response = secureNativeResponse(
		new Request('https://kody.test/oauth/package-app/authorize'),
		new Response(null, {
			headers: {
				'Content-Type': 'text/html',
				'Referrer-Policy': 'no-referrer',
			},
		}),
		env,
		'nonce',
	)
	expect(response.headers.get('Referrer-Policy')).toBe(
		'strict-origin-when-cross-origin',
	)
})
