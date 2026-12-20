import { gzipSync } from 'node:zlib'
import { afterEach, expect, test, vi } from 'vitest'
import { runPayload, sampleDocument } from './payload.ts'

const origin = 'http://localhost:3742'
const url = new URL('/account', origin)

afterEach(() => vi.unstubAllGlobals())

function html(body: string, status = 200) {
	return new Response(body, {
		status,
		headers: { 'content-type': 'text/html; charset=UTF-8' },
	})
}

test('validates every path before reading a signed-in session', async () => {
	const readCookie = vi.fn(async () => 'test=1')
	await expect(
		runPayload(['--signed-in', '/account', '//elsewhere.test/docs'], {
			origin,
			readCookie,
		}),
	).rejects.toThrow('same-origin')
	expect(readCookie).not.toHaveBeenCalled()
})

test('reports the actual median document by gzip size with its own style count', async () => {
	const bodies = [
		'<p>Hi</p>',
		'<div class="title">Longer content</div>',
		'<style>h1{font-size:2em}</style>',
		'<style></style><style></style>',
		'<h1>Hello</h1>',
	]
	const fetchDocument = vi.fn()
	for (const body of bodies) fetchDocument.mockResolvedValueOnce(html(body))
	vi.stubGlobal('fetch', fetchDocument)
	const result = await sampleDocument(url, 'test=1')
	const sizes = bodies.map((body) => gzipSync(body, { level: 6 }).length)
	const sorted = [...sizes].sort((a, b) => a - b)
	const median = bodies[sizes.indexOf(sorted[2]!)]!
	expect(result.samplesGzip).toEqual(sorted)
	expect(result.html.gzip).toBe(sorted[2])
	expect(result.html.bytes).toBe(Buffer.byteLength(median))
	expect(result.styleTags).toBe(median.split('<style>').length - 1)
	expect(fetchDocument).toHaveBeenCalledTimes(5)
	expect(fetchDocument).toHaveBeenCalledWith(url, {
		headers: { accept: 'text/html', cookie: 'test=1' },
		redirect: 'error',
	})
})

test('accepts a stable HTML 404 and omits cookies on a public request', async () => {
	const fetchDocument = vi.fn(async () => html('Missing', 404))
	vi.stubGlobal('fetch', fetchDocument)
	const sample = await sampleDocument(url)
	expect(sample.status).toBe(404)
	expect(fetchDocument).toHaveBeenCalledWith(url, {
		headers: { accept: 'text/html' },
		redirect: 'error',
	})
})

test.each([
	['a server error', html('Failed', 500)],
	['a redirect', html('Moved', 302)],
	['a non-HTML response', Response.json({})],
	['a different HTTP status', html('Missing', 404)],
])('rejects %s during document sampling', async (_name, response) => {
	vi.stubGlobal(
		'fetch',
		vi
			.fn()
			.mockResolvedValueOnce(html('First'))
			.mockResolvedValueOnce(response),
	)
	await expect(sampleDocument(url)).rejects.toThrow(
		'Unexpected document for /account',
	)
})
