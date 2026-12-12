import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { gatewayErrorHeaderName } from '#mcp/sandbox-rpc-outcome.ts'
import { fetchPackagePreviewMock } from './mock-outbound.ts'

test('sealed preview mocks run without credentials or network fallback', async () => {
	const input = {
		loader: env.APP_LOADER,
		preview: { id: crypto.randomUUID(), artifactDigest: 'sealed' },
		mocks: {
			mainModule: 'mock.js',
			modules: {
				'mock.js': `
export default {
	async fetch(request) {
		const { pathname } = new URL(request.url);
		if (pathname === '/redirect') return Response.redirect('https://outside.example/');
		if (pathname === '/conditional') return new Response(null, { status: 304, headers: { ETag: '"preview"' } });
		if (pathname === '/network') {
			try {
				await fetch('https://outside.example/');
				return new Response('network available');
			} catch {
				return new Response('network blocked');
			}
		}
		return Response.json([...request.headers]);
	}
};`,
			},
		},
	}
	const fixture = await fetchPackagePreviewMock({
		...input,
		request: new Request('https://upstream.example/fixture', {
			headers: {
				Authorization: 'Bearer fixture',
				Cookie: 'session=fixture',
				'X-Kody-Visit-Ticket': 'fixture',
				'X-Fixture': 'forwarded',
			},
		}),
	})
	expect(await fixture.json()).toEqual([['x-fixture', 'forwarded']])
	const network = await fetchPackagePreviewMock({
		...input,
		request: new Request('https://upstream.example/network'),
	})
	expect(await network.text()).toBe('network blocked')
	const conditional = await fetchPackagePreviewMock({
		...input,
		request: new Request('https://upstream.example/conditional'),
	})
	expect(conditional.status).toBe(304)
	expect(conditional.headers.get('ETag')).toBe('"preview"')
	const request = new Request('https://upstream.example/redirect')
	for (const mocks of [input.mocks, undefined]) {
		const refused = await fetchPackagePreviewMock({ ...input, mocks, request })
		expect(refused.headers.get(gatewayErrorHeaderName)).toBe('1')
		expect(await refused.json()).toMatchObject({
			message: 'No mock matched this preview request.',
		})
	}
})
