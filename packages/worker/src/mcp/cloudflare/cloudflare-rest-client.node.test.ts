import { expect, test, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { createMswNodeServer } from '#worker/test-support/msw-node-server.ts'
import {
	assertSafeCloudflareApiV4Path,
	CloudflareApiError,
	CloudflareApiUnreachableError,
	createCloudflareRestClient,
	CloudflareRestClient,
	isCloudflareApiUnavailableError,
} from './cloudflare-rest-client.ts'

type RecordedRequest = Pick<Request, 'method' | 'headers' | 'text'>

test('Cloudflare REST client requires HTTPS except for loopback mock hosts', () => {
	expect(
		() =>
			new CloudflareRestClient({
				apiToken: 'token',
				baseUrl: 'http://api.cloudflare.com',
			}),
	).toThrow(/must use HTTPS/)
	expect(
		() =>
			new CloudflareRestClient({
				apiToken: 'token',
				baseUrl: 'http://proxy.example.com',
			}),
	).toThrow(/must use HTTPS/)
	expect(
		() =>
			new CloudflareRestClient({
				apiToken: 'token',
				baseUrl: 'https://api.cloudflare.com',
			}),
	).not.toThrow()
	expect(
		() =>
			new CloudflareRestClient({
				apiToken: 'token',
				baseUrl: 'http://127.0.0.1:9028',
			}),
	).not.toThrow()
	expect(
		() =>
			new CloudflareRestClient({
				apiToken: 'token',
				baseUrl: 'http://localhost:9028',
			}),
	).not.toThrow()
})

test('Cloudflare REST clients read mock responses, enforce API paths, and send JSON bodies', async () => {
	const token = 'cloudflare-client-env-token'
	const baseUrl = 'https://api.cloudflare.test'
	let accountsRequest = null as RecordedRequest | null
	let verifyRequest = null as RecordedRequest | null
	let patchRequest = null as RecordedRequest | null

	using _server = createMswNodeServer([
		http.get(`${baseUrl}/client/v4/accounts`, ({ request }) => {
			accountsRequest = request.clone()
			return HttpResponse.json(
				{
					success: true,
					result: [{ id: 'cf_account_mock_123' }],
				},
				{ headers: { 'cf-ray': 'accounts-ray-1' } },
			)
		}),
		http.get(`${baseUrl}/client/v4/user/tokens/verify`, ({ request }) => {
			verifyRequest = request.clone()
			return HttpResponse.json({
				success: true,
				result: { id: 'token_mock_123', status: 'active' },
			})
		}),
		http.patch(
			`${baseUrl}/client/v4/zones/example-zone-id/settings/always_online`,
			async ({ request }) => {
				patchRequest = request.clone()
				return HttpResponse.json({ success: true, result: null })
			},
		),
	])

	const directClient = new CloudflareRestClient({
		apiToken: token,
		baseUrl,
	})
	const accountsResponse = await directClient.rawRequest({
		method: 'GET',
		path: '/client/v4/accounts',
	})
	expect(accountsResponse.status).toBe(200)
	expect(accountsResponse.cfRay).toBe('accounts-ray-1')
	const accountsBody = accountsResponse.body as {
		success?: boolean
		result?: Array<{ id?: string }>
	}
	expect(accountsBody.success).toBe(true)
	expect(
		accountsBody.result?.some(
			(account) => account.id === 'cf_account_mock_123',
		),
	).toBe(true)
	expect(accountsRequest?.headers.get('authorization')).toBe(`Bearer ${token}`)

	const envClient = createCloudflareRestClient({
		CLOUDFLARE_API_TOKEN: token,
		CLOUDFLARE_API_BASE_URL: baseUrl,
	} as Pick<Env, 'CLOUDFLARE_API_TOKEN' | 'CLOUDFLARE_API_BASE_URL'>)
	const verifyResponse = await envClient.rawRequest({
		method: 'GET',
		path: '/client/v4/user/tokens/verify',
	})
	expect(verifyResponse.status).toBe(200)
	expect(verifyRequest?.headers.get('authorization')).toBe(`Bearer ${token}`)
	await expect(
		envClient.rawRequest({
			method: 'GET',
			path: '/zones',
		}),
	).rejects.toThrow('path must start with `/client/v4/`')

	const patchClient = new CloudflareRestClient({
		apiToken: 'patch-token',
		baseUrl,
	})
	const patchResponse = await patchClient.rawRequest({
		method: 'PATCH',
		path: '/client/v4/zones/example-zone-id/settings/always_online',
		body: { value: 'on' },
	})

	expect(patchResponse.status).toBe(200)
	expect(patchRequest).not.toBeNull()
	expect(patchRequest?.method).toBe('PATCH')
	expect(patchRequest?.headers.get('authorization')).toBe('Bearer patch-token')
	expect(patchRequest?.headers.get('content-type')).toBe('application/json')
	expect(await patchRequest?.text()).toBe('{"value":"on"}')
})

test('Cloudflare API v4 path guard rejects dot segments, not dots in values', () => {
	expect(() =>
		assertSafeCloudflareApiV4Path('/client/v4/accounts/../user/tokens'),
	).toThrow(/segments/)
	expect(() =>
		assertSafeCloudflareApiV4Path('/client/v4/accounts/%2e%2e/user/tokens'),
	).toThrow(/segments/)
	expect(() =>
		assertSafeCloudflareApiV4Path('/client/v4/zones?name=a..b.example'),
	).not.toThrow()
})

function clientWithFetch(fetch: Fetcher['fetch']) {
	return new CloudflareRestClient({
		apiToken: 'token',
		baseUrl: 'https://api.cloudflare.test',
		fetcher: { fetch } as Fetcher,
	})
}

test('a Cloudflare request with no response is a typed unavailable error', async () => {
	const transport = await clientWithFetch(async () => {
		throw new TypeError('Network connection lost.')
	})
		.rawRequest({ method: 'GET', path: '/client/v4/accounts' })
		.catch((error: unknown) => error)
	expect(transport).toBeInstanceOf(CloudflareApiUnreachableError)
	expect(transport).toMatchObject({ reason: 'transport' })
	expect(isCloudflareApiUnavailableError(transport)).toBe(true)

	vi.useFakeTimers()
	try {
		const hung = clientWithFetch(
			(_input, init) =>
				new Promise((_, reject) => {
					init?.signal?.addEventListener('abort', () =>
						reject(init.signal?.reason),
					)
				}),
		)
			.rawRequest({ method: 'GET', path: '/client/v4/accounts' })
			.catch((error: unknown) => error)
		await vi.advanceTimersByTimeAsync(30_000)
		const expired = await hung
		expect(expired).toBeInstanceOf(CloudflareApiUnreachableError)
		expect(expired).toMatchObject({
			reason: 'deadline_exceeded',
			message: 'cloudflare_api.request exceeded its 30000ms deadline',
		})
		expect(isCloudflareApiUnavailableError(expired)).toBe(true)
	} finally {
		vi.useRealTimers()
	}

	expect(
		isCloudflareApiUnavailableError(
			new CloudflareApiError('rate limited', { status: 429 }),
		),
	).toBe(true)
	expect(
		isCloudflareApiUnavailableError(
			new CloudflareApiError('forbidden', { status: 403 }),
		),
	).toBe(false)
	expect(isCloudflareApiUnavailableError(new Error('parser bug'))).toBe(false)
})

test('list query values are sent as repeated parameters', async () => {
	let search = ''
	await clientWithFetch(async (input) => {
		search = new URL(String(input)).search
		return Response.json({ success: true, result: [] })
	}).rawRequest({
		method: 'GET',
		path: '/client/v4/accounts/account-1/queues',
		query: { name: ['queue-a', 'queue-b'], per_page: '100' },
	})
	expect(search).toBe('?name=queue-a&name=queue-b&per_page=100')
})
