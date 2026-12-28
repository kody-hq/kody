import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { expect, test, vi } from 'vitest'
import {
	grantPath,
	matchesGrant,
	maxGrants,
	type CacheGrantRequest,
} from './grants.ts'
import { handleNxCacheRequest } from './handle-request.ts'
import { createMemoryCacheStore } from './memory-store.ts'

const writer = 'fixture-nx-writer'
const reader = 'fixture-nx-reader'
const allow: RateLimit = { limit: async () => ({ success: true }) }
const path = '/v1/cache/1234'
const read = { method: 'GET', hash: '1234' } as const
const artifact = 'tested-output'
const upload = {
	method: 'PUT',
	hash: '1234',
	sha256: await sha256Hex(artifact),
} as const

function fixture() {
	const store = createMemoryCacheStore()
	async function send(
		method: string,
		route: string,
		token: string,
		body?: string,
		grants = true,
	) {
		const headers = new Headers({ authorization: 'Bearer ' + token })
		if (body !== undefined)
			headers.set('content-length', String(Buffer.byteLength(body)))
		const request = new Request('https://nx-cache.kody.codes' + route, {
			method,
			headers,
			body,
		})
		return handleNxCacheRequest(
			request,
			{ CACHE_ACCESS_TOKEN: writer, CACHE_READ_TOKEN: reader },
			store,
			grants ? allow : undefined,
		)
	}
	async function issue(spec: CacheGrantRequest) {
		const response = await send(
			'POST',
			grantPath,
			writer,
			JSON.stringify([spec]),
		)
		expect(response.status).toBe(200)
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		const [token] = (await response.json()) as Array<string>
		expect(matchesGrant(token, spec)).toBe(true)
		return token!
	}
	return { send, issue, store }
}

test('rate limits apply before grant authorization and leave artifact transfers alone', async () => {
	const store = createMemoryCacheStore()
	const env = { CACHE_ACCESS_TOKEN: writer }
	const limiter = {
		limit: vi.fn(async (_input: { key: string }) => ({ success: false })),
	}
	const request = (method: string, route: string, token: string) =>
		handleNxCacheRequest(
			new Request('https://nx-cache.kody.codes' + route, {
				method,
				headers: {
					'cf-connecting-ip': '192.0.2.1',
					authorization: 'Bearer ' + token,
				},
			}),
			env,
			store,
			limiter,
		)
	const rejected = await request('POST', grantPath, 'unknown')
	expect(rejected.status).toBe(429)
	expect(rejected.headers.get('retry-after')).toBe('60')
	expect(limiter.limit).toHaveBeenCalledWith({ key: 'auth:ip:192.0.2.1' })
	limiter.limit.mockRejectedValueOnce(new Error('unavailable'))
	expect((await request('POST', grantPath, writer)).status).toBe(503)
	expect((await request('GET', path, writer)).status).toBe(404)
	expect(limiter.limit).toHaveBeenCalledTimes(2)
})

test('only the configured writer can exchange, and only on the remote cache', async () => {
	const { send, issue } = fixture()
	const body = JSON.stringify([read])
	expect((await send('POST', grantPath, writer, body, false)).status).toBe(404)
	expect((await send('GET', grantPath, writer)).status).toBe(405)
	expect((await send('POST', grantPath, reader, body)).status).toBe(403)
	for (const token of ['unknown', await issue(read), await issue(upload)]) {
		expect((await send('POST', grantPath, token, body)).status).toBe(401)
	}
})

test('a grant is tied to the hash, verb, original bytes and current writer', async () => {
	const { send, issue, store } = fixture()
	const get = await issue(read)
	const put = await issue(upload)
	expect(matchesGrant(writer, read)).toBe(false)
	expect(matchesGrant(put, read)).toBe(false)
	expect((await send('GET', path, put)).status).toBe(401)
	expect((await send('PUT', path, get, artifact)).status).toBe(401)
	expect((await send('GET', path.replace('1234', '9876'), get)).status).toBe(
		401,
	)
	expect((await send('GET', path, get + '.extra')).status).toBe(401)
	expect(
		(await send('GET', '/v1/cache/9876', get.replace('.1234.', '.9876.')))
			.status,
	).toBe(401)
	expect((await send('GET', path, get, undefined, false)).status).toBe(401)
	expect((await send('PUT', path, put, 'other')).status).toBe(400)
	expect(await store.get(read.hash)).toBeNull()
	expect((await send('PUT', path, put, artifact)).status).toBe(200)
	expect((await send('PUT', path, put, artifact)).status).toBe(409)
	expect(await (await send('GET', path, get)).text()).toBe(artifact)
	expect(await (await send('GET', path, reader)).text()).toBe(artifact)
	const rotated = await handleNxCacheRequest(
		new Request('https://nx-cache.kody.codes' + path, {
			headers: { authorization: 'Bearer ' + get },
		}),
		{ CACHE_ACCESS_TOKEN: 'replacement' },
		store,
		allow,
	)
	expect(rotated.status).toBe(401)
})

test('the server expires grants after 90 seconds, including an unused upload', async () => {
	const { send, issue } = fixture()
	const clock = vi.spyOn(Date, 'now')
	const now = Date.now()
	try {
		clock.mockReturnValue(now)
		const get = await issue(read)
		const put = await issue(upload)
		clock.mockReturnValue(now - 1)
		expect((await send('GET', path, get)).status).toBe(401)
		clock.mockReturnValue(now + 89_999)
		expect((await send('GET', path, get)).status).toBe(404)
		clock.mockReturnValue(now + 90_000)
		expect((await send('GET', path, get)).status).toBe(401)
		expect((await send('PUT', path, put, artifact)).status).toBe(401)
	} finally {
		clock.mockRestore()
	}
})

test('an invalid batch cannot issue a partial or broader grant', async () => {
	const { send } = fixture()
	const all = Array.from({ length: maxGrants }, (_, i) => ({
		...read,
		hash: String(i + 1),
	}))
	const request = (value: unknown) =>
		send('POST', grantPath, writer, JSON.stringify(value))
	for (const value of [
		null,
		[],
		[read, read],
		[...all, read],
		[{ ...read, expires: 1 }],
		[{ ...read, hash: '*' }],
		[{ ...read, hash: 1234 }],
		[{ ...read, method: 'POST' }],
		[{ method: 'PUT', hash: '1234' }],
		[{ ...upload, sha256: 'bad' }],
		['x'.repeat(8200)],
	]) {
		expect((await request(value)).status).toBe(400)
	}
	expect((await send('POST', grantPath, writer, '[')).status).toBe(400)
	const tokens = (await (await request(all)).json()) as Array<string>
	expect(tokens.length).toBe(maxGrants)
	expect(tokens.every((token, i) => matchesGrant(token, all[i]!))).toBe(true)
})
