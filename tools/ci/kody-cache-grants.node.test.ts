import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { build } from 'esbuild'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { expect, test, vi } from 'vitest'
import {
	grantPath,
	issueCacheGrants,
	maxGrants,
	verifyCacheGrant,
	type CacheGrantRequest,
} from '../../packages/nx-cache/grants.ts'
import {
	defaultNxRemoteCacheServer,
	nxRemoteCacheServerEnv,
	nxRemoteCacheTokenEnv,
	readProbeHash,
	writeProbeHash,
} from '../nx-remote-cache-probe.ts'
import { startAgentCache } from './agent-cache.ts'
import { cacheGrants } from './kody-cache-grants.ts'

const writer = 'fixture-writer'
const reader = 'fixture-reader'
const endpoint = defaultNxRemoteCacheServer + grantPath
const get = { method: 'GET', hash: '1234' } as const

async function sign(requests: ReadonlyArray<CacheGrantRequest>) {
	const request = new Request(endpoint, {
		method: 'POST',
		body: JSON.stringify(requests),
	})
	return (await issueCacheGrants(request, writer)).json() as Promise<
		Array<string>
	>
}

test('parallel lookups share bounded exchanges with a separate grant per key', async () => {
	const exchange = vi.fn(sign)
	const broker = cacheGrants(exchange)
	const hashes = Array.from({ length: maxGrants + 1 }, (_, i) => String(i + 1))
	const tokens = await Promise.all(
		['1', ...hashes].map((hash) => broker.read(hash)),
	)
	expect(tokens[0]).toBe(tokens[1])
	expect(new Set(tokens).size).toBe(hashes.length)
	expect(exchange.mock.calls.map(([batch]) => batch.length)).toEqual([
		maxGrants,
		1,
	])
	expect(await broker.read('../')).toBeUndefined()
	expect(exchange).toHaveBeenCalledTimes(2)
})

test('a failed or unexpected exchange disables sharing without exposing its output', async () => {
	const [wrong] = await sign([{ ...get, hash: '9' }])
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	try {
		for (const result of [
			404,
			429,
			null,
			[wrong],
			[writer],
			[],
			[writer, writer],
			new Error('private output'),
		]) {
			const exchange = vi.fn(async () => {
				if (result instanceof Error) throw result
				return result
			})
			const broker = cacheGrants(exchange)
			expect((await broker.batch([get])).size).toBe(0)
			expect(await broker.read(get.hash)).toBeUndefined()
			expect(exchange).toHaveBeenCalledTimes(1)
		}
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining('does not support grants'),
		)
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining('limit was reached'),
		)
		expect(JSON.stringify(warn.mock.calls)).not.toMatch(
			/private output|fixture-writer|nx1\./,
		)
	} finally {
		warn.mockRestore()
	}
})

test('a failed or truncated download becomes a miss and the next read can still hit', async () => {
	const responses = [
		new ReadableStream({
			start(controller) {
				controller.error(new Error('lost connection'))
			},
		}),
		'short',
		'complete',
	]
	const agent = await startAgentCache(
		sign,
		async () =>
			new Response(responses.shift(), { headers: { 'content-length': '8' } }),
	)
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
	try {
		const read = () =>
			fetch(agent.env[nxRemoteCacheServerEnv] + '/v1/cache/1234', {
				headers: {
					authorization: 'Bearer ' + agent.env[nxRemoteCacheTokenEnv],
				},
			})
		expect((await read()).status).toBe(404)
		expect((await read()).status).toBe(404)
		expect(await (await read()).text()).toBe('complete')
		expect(warn).toHaveBeenCalledTimes(2)
	} finally {
		warn.mockRestore()
		await agent.close()
	}
})

test('a slow upload queue renews only the grants it still needs', async () => {
	const tasks = Array.from({ length: 13 }, (_, i) => ({
		hash: String(i + 1),
		taskId: 'package' + i + ':typecheck',
		status: 0,
		cacheStatus: 'cache-miss' as const,
		startTime: '',
		endTime: '',
	}))
	const exchange = vi.fn(sign)
	let now = Date.now()
	const accepted: Array<string> = []
	const agent = await startAgentCache(exchange, async (url, options) => {
		const hash = String(url).split('/').at(-1)!
		const token = new Headers(options?.headers).get('authorization')!.slice(7)
		const verified = await verifyCacheGrant(token, writer, 'PUT', hash)
		if (!verified) return new Response(null, { status: 401 })
		accepted.push(hash)
		if (accepted.length % 3 === 0) now += 29_000
		return new Response(null)
	})
	const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
	try {
		for (const { hash } of tasks) {
			const response = await fetch(
				agent.env[nxRemoteCacheServerEnv] + '/v1/cache/' + hash,
				{
					method: 'PUT',
					headers: {
						authorization: 'Bearer ' + agent.env[nxRemoteCacheTokenEnv],
					},
					body: hash,
				},
			)
			expect(response.status).toBe(200)
		}
		const uploads = await agent.publish(tasks)
		expect(
			Object.values(uploads).filter((row) => row.result === 'uploaded'),
		).toHaveLength(13)
		expect(
			exchange.mock.calls.map(([batch]) => batch.map((item) => item.hash)),
		).toEqual([tasks.map((task) => task.hash), ['10', '11', '12', '13']])
	} finally {
		clock.mockRestore()
		await agent.close()
	}
})

test('the bundled cache Worker enforces the grant checksum in R2 and preserves GitHub access', async () => {
	const built = await build({
		entryPoints: ['packages/nx-cache/worker.ts'],
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'esm',
		external: ['node:*'],
	})
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			workers: [
				{
					name: 'cache',
					modules: true,
					compatibilityDate: '2026-07-22',
					compatibilityFlags: ['nodejs_compat'],
					script: built.outputFiles[0]!.text,
					bindings: { CACHE_ACCESS_TOKEN: writer, CACHE_READ_TOKEN: reader },
					ratelimits: {
						CACHE_GRANT_RATE_LIMITER: {
							namespace_id: '1019',
							simple: { limit: 120, period: 60 },
						},
					},
					r2Buckets: { CACHE_BUCKET: 'nx-grants-test' },
				},
			],
		}),
	)
	const url = defaultNxRemoteCacheServer + '/v1/cache/' + get.hash
	const auth = (token: string) => ({ Authorization: 'Bearer ' + token })
	const exchange = vi.fn(async (specs: ReadonlyArray<CacheGrantRequest>) => {
		const response = await mf.dispatchFetch(endpoint, {
			method: 'POST',
			headers: auth(writer),
			body: JSON.stringify(specs),
		})
		return (await response.json()) as Array<string>
	})
	const requests: Array<{
		method: string
		redirect?: string
		auth: string | null
	}> = []
	const send: typeof fetch = async (input, init) => {
		const headers = new Headers(init?.headers)
		const method = init?.method ?? 'GET'
		requests.push({
			method,
			redirect: init?.redirect,
			auth: headers.get('authorization'),
		})
		const response = await mf.dispatchFetch(String(input), {
			method,
			headers: Object.fromEntries(headers),
			body: init?.body as ArrayBuffer | undefined,
		})
		return new Response(await response.arrayBuffer(), {
			status: response.status,
			headers: Object.fromEntries(response.headers),
		})
	}
	const body = 'fixture bytes'
	const upload = {
		method: 'PUT',
		hash: get.hash,
		sha256: await sha256Hex(body),
	} as const
	const local = (
		env: Record<string, string>,
		method: string,
		hash: string,
		content?: string,
	) =>
		fetch(env[nxRemoteCacheServerEnv] + '/v1/cache/' + hash, {
			method,
			headers: auth(env[nxRemoteCacheTokenEnv]!),
			body: content,
		})
	try {
		const [put] = await exchange([upload])
		const rejected = await mf.dispatchFetch(url, {
			method: 'PUT',
			headers: auth(put!),
			body: 'changed bytes',
		})
		expect(rejected.status).toBe(400)
		expect(
			(await mf.dispatchFetch(url, { headers: auth(reader) })).status,
		).toBe(404)
		exchange.mockClear()
		const agent = await startAgentCache(exchange, send)
		try {
			expect((await local(agent.env, 'GET', readProbeHash)).status).toBe(404)
			expect(
				(await local(agent.env, 'PUT', writeProbeHash, 'probe')).status,
			).toBe(200)
			expect(exchange).not.toHaveBeenCalled()
			expect((await local(agent.env, 'GET', get.hash)).status).toBe(404)
			expect((await local(agent.env, 'PUT', get.hash, body)).status).toBe(200)
			expect(exchange.mock.calls).toEqual([[[get]]])
			const report = await agent.publish([
				{
					hash: get.hash,
					status: 0,
					taskId: 'tools:typecheck',
					cacheStatus: 'cache-miss',
					startTime: '',
					endTime: '',
				},
			])
			expect(report[get.hash]?.result).toBe('uploaded')
			expect(exchange.mock.calls).toEqual([[[get]], [[upload]]])
			expect(JSON.stringify([agent.env, report])).not.toMatch(
				/fixture-writer|nx1\./,
			)
		} finally {
			await agent.close()
		}
		const other = await startAgentCache(exchange, send)
		try {
			expect(await (await local(other.env, 'GET', get.hash)).text()).toBe(body)
		} finally {
			await other.close()
		}
		expect(requests.map((r) => r.method)).toEqual(['GET', 'PUT', 'GET'])
		expect(
			requests.every(
				(r) => r.redirect === 'error' && r.auth?.startsWith('Bearer nx1.'),
			),
		).toBe(true)
		expect(
			await (await mf.dispatchFetch(url, { headers: auth(reader) })).text(),
		).toBe(body)
		expect(
			(
				await mf.dispatchFetch(url, {
					method: 'PUT',
					headers: auth(reader),
					body,
				})
			).status,
		).toBe(403)
		expect(
			(
				await mf.dispatchFetch(url, {
					method: 'PUT',
					headers: auth(writer),
					body,
				})
			).status,
		).toBe(409)
	} finally {
		await mf.dispose()
	}
})
