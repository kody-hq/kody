import { expect, test, vi } from 'vitest'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'
import { encodeFetchResult } from '#worker/org-host/fetch-result.ts'

test('a buffered proxy response has the same HTTP envelope, errors and metering across the org host boundary', async () => {
	const usage: Array<{ blobs: Array<string | null | undefined> }> = []
	const api = await createOpenApiTestHarness({ captureUsage: usage })
	const token = await api.mint(['org:execute', 'package:execute'])
	const run = () =>
		api.call('POST', '/v1/capability-proxy/call', {
			token,
			body: {
				path: ['kody', 'gatewayFetch'],
				args: [{ request: { url: 'https://api.example.org/resource' } }],
			},
		})
	let body = new Uint8Array([0, 255, 1, 2])
	const hostEvents = vi.fn<AnalyticsEngineDataset['writeDataPoint']>()
	const serialize = vi.fn(async (orgId: string, response: Response) => {
		expect(orgId).toBe(api.userId)
		const result = await encodeFetchResult(response)
		return result ? Response.json({ result }) : null
	})
	try {
		vi.stubGlobal(
			'fetch',
			async () =>
				new Response(body, {
					status: 206,
					headers: {
						'content-type': 'application/octet-stream',
						'x-demo': 'upstream',
					},
				}),
		)
		const direct = await run()
		expect(direct.status).toBe(200)
		const expected = usage.splice(0)
		expect(expected.map((event) => event.blobs[1]).sort()).toEqual([
			'api_call',
			'outbound_fetch',
		])
		vi.stubGlobal('__KODY_ORG_HOST_SOURCE__', 'fixture')
		Object.assign(api.env, {
			PLATFORM_HOST_EVENTS: { writeDataPoint: hostEvents },
			LOADER: {
				get: () => ({
					getEntrypoint: () => ({ identity: () => api.userId, serialize }),
				}),
			},
		})
		const isolated = await run()
		expect(serialize).toHaveBeenCalledOnce()
		expect(isolated.body).toEqual(direct.body)
		expect(isolated.headers.get('cache-control')).toBe('no-store')
		expect(isolated.headers.get('x-demo')).toBeNull()
		expect(isolated.headers.get('server-timing')).toBeTruthy()
		expect(usage.map((e) => e.blobs.slice(0, 3))).toEqual(
			expected.map((e) => e.blobs.slice(0, 3)),
		)
		body = new Uint8Array(4194305)
		const tooLarge = await run()
		expect(tooLarge.status).toBe(400)
		expect(tooLarge.body.error?.message).toContain('4194304')
		expect(hostEvents.mock.calls.map(([point]) => point?.blobs)).toEqual([
			['org_host', 'identity', 'ok', 'none'],
			['org_host', 'serialize', 'ok', 'none'],
			['org_host', 'identity', 'ok', 'none'],
			['org_host', 'serialize', 'expected_control_flow', 'body_too_large'],
		])
	} finally {
		vi.unstubAllGlobals()
		api.sqlite.close()
	}
})
