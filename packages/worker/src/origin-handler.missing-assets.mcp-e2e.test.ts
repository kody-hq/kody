import { expect, test } from 'vitest'
import { getSharedMcpE2eServer } from '../../../tools/mcp-test-support.ts'

async function originFetch(
	pathnameWithSearch: string,
	init?: RequestInit,
): Promise<Response> {
	const server = await getSharedMcpE2eServer()
	return fetch(new URL(pathnameWithSearch, server.origin), {
		...init,
		redirect: 'manual',
	})
}

test('missing built /assets/ subresources return fast 404 without HTML rendering while navigation and ordinary 404 pages still render HTML', async () => {
	// Missing built script, stylesheet, sourcemap, query string, and HEAD
	const subresourceCases: Array<{
		path: string
		method: string
		headers: Record<string, string>
	}> = [
		{
			path: '/assets/lab-Qf9pZks8.js',
			method: 'GET',
			headers: {
				Accept: '*/*',
				'Sec-Fetch-Dest': 'script',
				'Sec-Fetch-Mode': 'cors',
			},
		},
		{
			path: '/assets/lab-Qf9pZks8.js?v=1',
			method: 'GET',
			headers: { Accept: '*/*' },
		},
		{
			path: '/assets/lab-Qf9pZks8.js.map',
			method: 'GET',
			headers: { Accept: '*/*' },
		},
		{
			path: '/assets/lab-Qf9pZks8.css',
			method: 'GET',
			headers: {
				Accept: 'text/css,*/*;q=0.1',
				'Sec-Fetch-Dest': 'style',
				'Sec-Fetch-Mode': 'no-cors',
			},
		},
		{
			path: '/assets/lab-Qf9pZks8.js',
			method: 'HEAD',
			headers: { Accept: '*/*' },
		},
	]
	for (const entry of subresourceCases) {
		const response = await originFetch(entry.path, {
			method: entry.method,
			headers: entry.headers,
		})
		expect(response.status).toBe(404)
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
		expect(response.headers.get('Content-Type')).toBe(
			'text/plain; charset=utf-8',
		)
		const body = await response.arrayBuffer()
		expect(body.byteLength).toBe(0)
	}

	// Browser navigation to a missing /assets/ path still renders the HTML 404 page
	const navResponse = await originFetch('/assets/lab-Qf9pZks8.js', {
		headers: {
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
			'Sec-Fetch-Mode': 'navigate',
			'Sec-Fetch-Dest': 'document',
		},
	})
	expect(navResponse.status).toBe(404)
	expect(navResponse.headers.get('Content-Type') ?? '').toMatch(/text\/html/i)
	const navBytes = (await navResponse.arrayBuffer()).byteLength
	expect(navBytes).toBeGreaterThan(10_000)

	// Noncanonical / nested /assets/ path still falls through to the app router
	const nestedResponse = await originFetch('/assets/nested/lab-Qf9pZks8.js', {
		headers: { Accept: '*/*' },
	})
	expect(nestedResponse.status).toBe(404)
	expect(nestedResponse.headers.get('Content-Type') ?? '').toMatch(
		/text\/html/i,
	)
	await nestedResponse.body?.cancel()

	// Ordinary missing page control still renders the full HTML 404 document
	const controlPage = await originFetch('/definitely-missing-page-control', {
		headers: { Accept: 'text/html' },
	})
	expect(controlPage.status).toBe(404)
	expect(controlPage.headers.get('Content-Type') ?? '').toMatch(/text\/html/i)
	const controlBytes = (await controlPage.arrayBuffer()).byteLength
	expect(controlBytes).toBeGreaterThan(10_000)

	// Reserved dynamic asset paths (/images/blog/, /og/) are untouched
	const blogImageMiss = await originFetch(
		'/images/blog/nonexistent-image.png',
		{
			headers: { Accept: '*/*' },
		},
	)
	expect(blogImageMiss.status).toBe(404)
	await blogImageMiss.body?.cancel()

	// Bounded burst of 20 missing built assets produces 0 rendered bytes
	const burstResponses = await Promise.all(
		Array.from({ length: 20 }, (_, i) =>
			originFetch(`/assets/lab-burst-${i}.${i % 2 === 0 ? 'js' : 'js.map'}`, {
				headers: { Accept: '*/*' },
			}),
		),
	)
	let burstTotalBytes = 0
	for (const response of burstResponses) {
		expect(response.status).toBe(404)
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
		burstTotalBytes += (await response.arrayBuffer()).byteLength
	}
	expect(burstTotalBytes).toBe(0)
})
