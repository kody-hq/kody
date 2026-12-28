import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	OpenApiError,
	assertApiOperationAllowed,
	formatOpenApiHttpDebugLine,
	type OpenApiHttpDebugEvent,
	buildOpenApiHttpRequest,
	callOpenApiOperation,
	clearOpenApiRouteCache,
	cliCredentialBootstrapRedeemOperationId,
	indexOpenApiOperations,
	loadOpenApiOperations,
	openApiRequest,
	searchWithApiToken,
	whoamiWithApiToken,
} from '../src/open-api-client.js'

test('openApiRequest tags connect-phase fetch failures with sent:false', async () => {
	const fetchFn = (async () => {
		throw new TypeError('fetch failed', {
			cause: Object.assign(new Error('connect'), {
				code: 'UND_ERR_CONNECT_TIMEOUT',
			}),
		})
	}) as typeof fetch
	await assert.rejects(
		() =>
			openApiRequest({
				token: 'tok',
				apiUrl: 'https://api.kody.codes',
				method: 'POST',
				path: 'v1/packages/pkg/publish',
				body: {},
				fetchFn,
			}),
		(error: unknown) => {
			assert.ok(error instanceof OpenApiError)
			assert.equal(error.sent, false)
			assert.match(error.message, /The request was not sent/)
			assert.doesNotMatch(error.message, /workflowRunList/)
			return true
		},
	)
})

test('openApiRequest tags post-connect fetch failures with sent:"unknown"', async () => {
	const fetchFn = (async () => {
		throw new TypeError('fetch failed', {
			cause: Object.assign(new Error('socket'), { code: 'UND_ERR_SOCKET' }),
		})
	}) as typeof fetch
	await assert.rejects(
		() =>
			openApiRequest({
				token: 'tok',
				apiUrl: 'https://api.kody.codes',
				method: 'POST',
				path: 'v1/packages/pkg/publish',
				body: {},
				fetchFn,
			}),
		(error: unknown) => {
			assert.ok(error instanceof OpenApiError)
			assert.equal(error.sent, 'unknown')
			assert.match(error.message, /outcome is unknown/)
			assert.match(error.message, /workflowRunList/)
			return true
		},
	)
})

test('searchWithApiToken posts /v1/search/tool with the bearer token', async () => {
	const fetchFn = (async (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const url = new URL(String(input))
		assert.equal(url.pathname, '/v1/search/tool')
		assert.equal(init?.method, 'POST')
		assert.deepEqual(JSON.parse(String(init?.body)), {
			query: 'email',
			domain: 'email',
			entity: 'capability:emailSend',
		})
		assert.equal(
			init?.headers && (init.headers as Record<string, string>).authorization,
			'Bearer tok',
		)
		return new Response(
			JSON.stringify({ matches: [{ id: 'emailSend' }], conversationId: 'c1' }),
			{
				status: 200,
				headers: { 'content-type': 'application/json' },
			},
		)
	}) as typeof fetch

	const result = await searchWithApiToken({
		token: 'tok',
		apiUrl: 'https://api.kody.codes',
		query: 'email',
		domain: 'email',
		entity: 'capability:emailSend',
		fetchFn,
	})
	assert.equal(result.isError, false)
	assert.match(result.content[0]?.text ?? '', /emailSend/)
})

test('searchWithApiToken maps insufficient_scope to a mint-token hint', async () => {
	const fetchFn = (async () =>
		new Response(
			JSON.stringify({
				error: {
					code: 'insufficient_scope',
					message: 'missing search:read',
					details: { required_scope: 'search:read' },
				},
			}),
			{ status: 403, headers: { 'content-type': 'application/json' } },
		)) as typeof fetch
	await assert.rejects(
		() =>
			searchWithApiToken({
				token: 'tok',
				apiUrl: 'https://api.kody.codes',
				query: 'x',
				fetchFn,
			}),
		(error: unknown) => {
			assert.ok(error instanceof OpenApiError)
			assert.equal(error.status, 403)
			assert.equal(error.code, 'insufficient_scope')
			assert.match(error.message, /insufficient_scope/)
			assert.match(error.message, /search:read/)
			assert.match(error.message, /cliCredentialBootstrap/)
			assert.match(error.message, /tokenCreate/)
			return true
		},
	)
})

test('whoamiWithApiToken uses tokens/current and optional /me', async () => {
	const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
		const url = new URL(String(input))
		if (url.pathname === '/v1/tokens/current') {
			return new Response(
				JSON.stringify({
					id: 'tok_1',
					name: 'cli',
					scopes: ['search:read', 'local-execute'],
					expires_at: '2026-10-01T12:00:00.000Z',
					max_expires_at: '2026-10-02T00:00:00.000Z',
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		if (url.pathname === '/v1/me') {
			return new Response(
				JSON.stringify({
					user_id: 'u1',
					email: 'me@example.com',
					display_name: 'Me',
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		return new Response('nope', { status: 404 })
	}) as typeof fetch

	const identity = await whoamiWithApiToken({
		token: 'tok',
		apiUrl: 'https://api.kody.codes',
		fetchFn,
	})
	assert.equal(identity.token.id, 'tok_1')
	assert.deepEqual(identity.token.scopes, ['search:read', 'local-execute'])
	assert.equal(identity.user?.email, 'me@example.com')
})

test('whoamiWithApiToken keeps org kind unset when /me only returns slug', async () => {
	const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
		const url = new URL(String(input))
		if (url.pathname === '/v1/tokens/current') {
			return new Response(
				JSON.stringify({ id: 'tok_1', name: 'cli', scopes: ['account:read'] }),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		if (url.pathname === '/v1/me') {
			return new Response(
				JSON.stringify({
					user_id: 'u1',
					email: 'me@example.com',
					display_name: 'Me',
					org: { slug: 'jane' },
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		return new Response('nope', { status: 404 })
	}) as typeof fetch

	const identity = await whoamiWithApiToken({
		token: 'tok',
		apiUrl: 'https://api.kody.codes',
		fetchFn,
	})
	assert.deepEqual(identity.org, { slug: 'jane' })
})

test('whoamiWithApiToken tolerates missing account:read on /me', async () => {
	const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
		const url = new URL(String(input))
		if (url.pathname === '/v1/tokens/current') {
			return new Response(
				JSON.stringify({ id: 'tok_1', name: 'cli', scopes: ['local-execute'] }),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		return new Response(
			JSON.stringify({
				error: {
					code: 'insufficient_scope',
					message: 'need account:read',
					details: { required_scope: 'account:read' },
				},
			}),
			{ status: 403, headers: { 'content-type': 'application/json' } },
		)
	}) as typeof fetch

	const identity = await whoamiWithApiToken({
		token: 'tok',
		apiUrl: 'https://api.kody.codes',
		fetchFn,
	})
	assert.equal(identity.user, null)
	assert.equal(identity.token.id, 'tok_1')
})

test('indexOpenApiOperations maps operationId to method and path params', () => {
	const ops = indexOpenApiOperations({
		paths: {
			'/v1/account/usage': {
				get: { operationId: 'usageGet' },
			},
			'/v1/secrets/{scope}/{name}': {
				put: { operationId: 'secretSet' },
			},
			'/v1/search': {
				get: { operationId: 'search' },
			},
		},
	})
	assert.deepEqual(ops.get('usageGet'), {
		operationId: 'usageGet',
		method: 'GET',
		pathTemplate: '/v1/account/usage',
		pathParamNames: [],
	})
	assert.deepEqual(ops.get('secretSet'), {
		operationId: 'secretSet',
		method: 'PUT',
		pathTemplate: '/v1/secrets/{scope}/{name}',
		pathParamNames: ['scope', 'name'],
	})
})

test('buildOpenApiHttpRequest splits path / query / body like MCP api params', () => {
	assert.deepEqual(
		buildOpenApiHttpRequest({
			route: {
				operationId: 'usageGet',
				method: 'GET',
				pathTemplate: '/v1/account/usage',
				pathParamNames: [],
			},
			params: {},
		}),
		{ method: 'GET', path: '/v1/account/usage' },
	)
	assert.deepEqual(
		buildOpenApiHttpRequest({
			route: {
				operationId: 'search',
				method: 'GET',
				pathTemplate: '/v1/search',
				pathParamNames: [],
			},
			params: { query: 'email', limit: 5 },
		}),
		{ method: 'GET', path: '/v1/search', query: { query: 'email', limit: 5 } },
	)
	assert.deepEqual(
		buildOpenApiHttpRequest({
			route: {
				operationId: 'secretSet',
				method: 'PUT',
				pathTemplate: '/v1/secrets/{scope}/{name}',
				pathParamNames: ['scope', 'name'],
			},
			params: { scope: 'user', name: 'api-key', value: 'secret' },
		}),
		{
			method: 'PUT',
			path: '/v1/secrets/user/api-key',
			body: { value: 'secret' },
		},
	)
	assert.throws(
		() =>
			buildOpenApiHttpRequest({
				route: {
					operationId: 'secretSet',
					method: 'PUT',
					pathTemplate: '/v1/secrets/{scope}/{name}',
					pathParamNames: ['scope', 'name'],
				},
				params: { name: 'only-name' },
			}),
		/Missing required path parameter "scope"/,
	)
})

test('jobRunNow uses the job id in the path and preserves wait: false in the body', () => {
	assert.deepEqual(
		buildOpenApiHttpRequest({
			route: {
				operationId: 'jobRunNow',
				method: 'POST',
				pathTemplate: '/v1/jobs/{id}/run',
				pathParamNames: ['id'],
			},
			params: { id: 'job-123', wait: false },
		}),
		{ method: 'POST', path: '/v1/jobs/job-123/run', body: { wait: false } },
	)
})

test('assertApiOperationAllowed refuses bootstrap redeem', () => {
	assert.throws(
		() => assertApiOperationAllowed(cliCredentialBootstrapRedeemOperationId),
		/auth bootstrap --code/,
	)
})

test('callOpenApiOperation loads openapi.json then calls the route', async () => {
	clearOpenApiRouteCache()
	const calls: Array<string> = []
	const fetchFn = (async (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const url = new URL(String(input))
		calls.push(
			`${(init?.method ?? 'GET').toUpperCase()} ${url.pathname}${url.search}`,
		)
		if (url.pathname === '/openapi.json') {
			return new Response(
				JSON.stringify({
					paths: {
						'/v1/account/usage': { get: { operationId: 'usageGet' } },
						'/v1/tokens': { post: { operationId: 'tokenCreate' } },
					},
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			)
		}
		if (url.pathname === '/v1/account/usage') {
			assert.equal(
				init?.headers && (init.headers as Record<string, string>).authorization,
				'Bearer tok',
			)
			return new Response(JSON.stringify({ plan: 'pro', resources: [] }), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			})
		}
		return new Response('nope', { status: 404 })
	}) as typeof fetch

	const result = await callOpenApiOperation({
		token: 'tok',
		apiUrl: 'https://api.kody.codes',
		operationId: 'usageGet',
		params: {},
		fetchFn,
	})
	assert.deepEqual(result, { plan: 'pro', resources: [] })
	assert.deepEqual(calls, ['GET /openapi.json', 'GET /v1/account/usage'])
})

test('callOpenApiOperation errors on unknown operationId', async () => {
	await assert.rejects(
		() =>
			callOpenApiOperation({
				token: 'tok',
				apiUrl: 'https://api.kody.codes',
				operationId: 'notARealOp',
				operations: new Map([
					[
						'usageGet',
						{
							operationId: 'usageGet',
							method: 'GET',
							pathTemplate: '/v1/account/usage',
							pathParamNames: [],
						},
					],
				]),
			}),
		/Unknown operationId "notARealOp"/,
	)
})

test('callOpenApiOperation refuses cliCredentialBootstrapRedeem', async () => {
	await assert.rejects(
		() =>
			callOpenApiOperation({
				token: 'tok',
				operationId: cliCredentialBootstrapRedeemOperationId,
				params: { code: 'kody_bc_x' },
				operations: new Map(),
			}),
		/auth bootstrap --code/,
	)
})

test('callOpenApiOperation POSTs body params for write ops', async () => {
	const fetchFn = (async (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const url = new URL(String(input))
		assert.equal(url.pathname, '/v1/tokens')
		assert.equal(init?.method, 'POST')
		assert.equal(
			init?.body,
			JSON.stringify({ name: 'cli', scopes: ['search:read'] }),
		)
		return new Response(JSON.stringify({ id: 'tok_1', name: 'cli' }), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		})
	}) as typeof fetch

	const result = await callOpenApiOperation({
		token: 'tok',
		apiUrl: 'https://api.kody.codes',
		operationId: 'tokenCreate',
		params: { name: 'cli', scopes: ['search:read'] },
		operations: new Map([
			[
				'tokenCreate',
				{
					operationId: 'tokenCreate',
					method: 'POST',
					pathTemplate: '/v1/tokens',
					pathParamNames: [],
				},
			],
		]),
		fetchFn,
	})
	assert.deepEqual(result, { id: 'tok_1', name: 'cli' })
})

test('loadOpenApiOperations keeps the parsed route map on disk by content hash and revalidates with If-None-Match', async () => {
	const previousCacheDir = process.env.KODY_CACHE_DIR
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-openapi-cache-'))
	process.env.KODY_CACHE_DIR = cacheDir
	const apiUrl = 'https://api.openapi-cache.test'
	const document = (path: string) => ({
		paths: { [path]: { get: { operationId: 'usageGet' } } },
	})
	let serve: { etag: string; path: string } = {
		etag: '"hash-a"',
		path: '/v1/account/usage',
	}
	const conditionals: Array<string | null> = []
	const statuses: Array<number> = []
	const fetchFn = (async (
		_input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		const ifNoneMatch = new Headers(init?.headers).get('if-none-match')
		conditionals.push(ifNoneMatch)
		const status = ifNoneMatch === serve.etag ? 304 : 200
		statuses.push(status)
		if (status === 304)
			return new Response(null, { status, headers: { etag: serve.etag } })
		return new Response(JSON.stringify(document(serve.path)), {
			status,
			headers: { 'content-type': 'application/json', etag: serve.etag },
		})
	}) as typeof fetch
	const files = () => readdirSync(join(cacheDir, 'openapi')).sort()
	const load = async () => {
		clearOpenApiRouteCache()
		const operations = await loadOpenApiOperations({ apiUrl, fetchFn })
		return operations.get('usageGet')?.pathTemplate
	}
	try {
		assert.equal(await load(), '/v1/account/usage')
		assert.deepEqual(conditionals, [null])
		assert.equal(files().length, 2)
		const pointer = files().find((name) => name.endsWith('.etag'))
		const routeMap = files().find((name) => name.endsWith('.json'))
		assert.ok(pointer && routeMap)

		assert.equal(await load(), '/v1/account/usage')
		assert.deepEqual(conditionals.at(-1), '"hash-a"')
		assert.deepEqual(statuses, [200, 304])
		assert.deepEqual(files(), [pointer, routeMap].sort())

		serve = { etag: '"hash-b"', path: '/v1/account/usage-v2' }
		assert.equal(await load(), '/v1/account/usage-v2')
		assert.deepEqual(conditionals.at(-1), '"hash-a"')
		assert.deepEqual(statuses.at(-1), 200)
		const after = files()
		assert.equal(after.length, 2)
		assert.ok(after.includes(pointer ?? ''))
		assert.ok(!after.includes(routeMap ?? ''))

		const newRouteMap = after.find((name) => name.endsWith('.json')) ?? ''
		writeFileSync(join(cacheDir, 'openapi', newRouteMap), '{not json')
		assert.equal(await load(), '/v1/account/usage-v2')
		assert.deepEqual(conditionals.at(-1), null)
		assert.deepEqual(statuses.at(-1), 200)
		assert.deepEqual(files(), after)
	} finally {
		clearOpenApiRouteCache()
		if (previousCacheDir === undefined) delete process.env.KODY_CACHE_DIR
		else process.env.KODY_CACHE_DIR = previousCacheDir
	}
})

test('loadOpenApiOperations falls back to the persisted route map when the API is down and fails on a cold cache', async () => {
	const previousCacheDir = process.env.KODY_CACHE_DIR
	process.env.KODY_CACHE_DIR = mkdtempSync(join(tmpdir(), 'kody-openapi-down-'))
	const apiUrl = 'https://api.openapi-down.test'
	let mode: 'up' | 'unreachable' | 'error' = 'unreachable'
	const fetchFn = (async () => {
		if (mode === 'unreachable') throw new TypeError('fetch failed')
		if (mode === 'error') return new Response('down', { status: 503 })
		return new Response(
			JSON.stringify({
				paths: { '/v1/account/usage': { get: { operationId: 'usageGet' } } },
			}),
			{ status: 200, headers: { etag: '"hash-a"' } },
		)
	}) as typeof fetch
	const notices: Array<string> = []
	const load = async () => {
		clearOpenApiRouteCache()
		const operations = await loadOpenApiOperations({
			apiUrl,
			fetchFn,
			notice: (text) => notices.push(text),
		})
		return operations.get('usageGet')?.pathTemplate
	}
	try {
		await assert.rejects(load(), (error: unknown) => {
			assert.ok(error instanceof OpenApiError)
			assert.match(error.message, /Could not load OpenAPI/)
			return true
		})
		mode = 'up'
		assert.equal(await load(), '/v1/account/usage')
		assert.deepEqual(notices, [])
		mode = 'unreachable'
		assert.equal(await load(), '/v1/account/usage')
		mode = 'error'
		assert.equal(await load(), '/v1/account/usage')
		assert.equal(notices.length, 2)
		assert.match(
			notices[0] ?? '',
			/\(unreachable\).*Newer API routes may be missing/,
		)
		assert.match(notices[1] ?? '', /\(HTTP 503\)/)
		clearOpenApiRouteCache()
		await assert.rejects(
			loadOpenApiOperations({
				apiUrl: `${apiUrl}/other-base`,
				fetchFn,
				notice: () => {},
			}),
			OpenApiError,
		)
	} finally {
		clearOpenApiRouteCache()
		if (previousCacheDir === undefined) delete process.env.KODY_CACHE_DIR
		else process.env.KODY_CACHE_DIR = previousCacheDir
	}
})

test('callOpenApiOperation uses persisted routes on a schema 429 and revalidates on the next call', async (t) => {
	const previousCacheDir = process.env.KODY_CACHE_DIR
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-openapi-rate-limit-'))
	process.env.KODY_CACHE_DIR = cacheDir
	t.after(() => {
		clearOpenApiRouteCache()
		if (previousCacheDir === undefined) delete process.env.KODY_CACHE_DIR
		else process.env.KODY_CACHE_DIR = previousCacheDir
		rmSync(cacheDir, { recursive: true, force: true })
	})
	const etag = '"rate-limit-schema"'
	const conditionals: Array<string | null> = []
	let cancelled = false
	let operationCalls = 0
	const fetchFn = (async (input, init) => {
		const path = new URL(String(input)).pathname
		if (path === '/openapi.json') {
			conditionals.push(new Headers(init?.headers).get('if-none-match'))
			if (conditionals.length === 1) {
				return Response.json(
					{
						paths: {
							'/v1/account/usage': { get: { operationId: 'usageGet' } },
						},
					},
					{ headers: { etag } },
				)
			}
			if (conditionals.length === 2) {
				return new Response(
					new ReadableStream({
						start: (controller) => controller.enqueue(new Uint8Array()),
						pull: (controller) => controller.close(),
						cancel: () => {
							cancelled = true
						},
					}),
					{
						status: 429,
						headers: { 'retry-after': '1' },
					},
				)
			}
			return new Response(null, { status: 304 })
		}
		assert.equal(path, '/v1/account/usage')
		assert.equal(init?.method, 'GET')
		operationCalls++
		return Response.json({ ok: true })
	}) satisfies typeof fetch
	const call = () =>
		callOpenApiOperation({
			apiUrl: 'https://api.openapi-rate-limit.test',
			token: 'tok',
			operationId: 'usageGet',
			fetchFn,
		})
	const stderr = t.mock.method(process.stderr, 'write', () => true)
	assert.deepEqual(await call(), { ok: true })
	clearOpenApiRouteCache()
	assert.deepEqual(await call(), { ok: true })
	assert.equal(cancelled, true)
	assert.deepEqual(await call(), { ok: true })
	assert.deepEqual(conditionals, [null, etag, etag])
	assert.equal(operationCalls, 3)
	assert.equal(stderr.mock.callCount(), 1)
	assert.match(
		String(stderr.mock.calls[0]?.arguments[0]),
		/HTTP 429; retry after 1s.*using the route map cached from an earlier run/,
	)
})

test('a schema 429 with a cold cache reports only valid Retry-After intervals', async (t) => {
	t.mock.method(Date, 'now', () => Date.parse('2026-01-01T00:00:00Z'))
	const baseMessage =
		'Could not load OpenAPI from https://api.openapi-cold-rate-limit.test/openapi.json'
	for (const [retryAfter, expected] of [
		['12', `${baseMessage} (HTTP 429; retry after 12s).`],
		[
			'Thu, 01 Jan 2026 00:00:25 GMT',
			`${baseMessage} (HTTP 429; retry after 25s).`,
		],
		[
			'Thursday, 01-Jan-26 00:00:25 GMT',
			`${baseMessage} (HTTP 429; retry after 25s).`,
		],
		['Thu Jan  1 00:00:25 2026', `${baseMessage} (HTTP 429; retry after 25s).`],
		[
			'Wed, 31 Dec 2025 23:59:59 GMT',
			`${baseMessage} (HTTP 429; retry after 0s).`,
		],
		[null, `${baseMessage} (HTTP 429).`],
		['not a date', `${baseMessage} (HTTP 429).`],
		['-1', `${baseMessage} (HTTP 429).`],
		['Thu, 01 Jan 2026', `${baseMessage} (HTTP 429).`],
		['Thu, 01 Jan 2026 junk', `${baseMessage} (HTTP 429).`],
		['Tue, 31 Feb 2026 00:00:00 GMT', `${baseMessage} (HTTP 429).`],
	] as const) {
		const fetchFn = (async (input) => {
			assert.equal(new URL(String(input)).pathname, '/openapi.json')
			return new Response('rate limited', {
				status: 429,
				headers: retryAfter === null ? {} : { 'retry-after': retryAfter },
			})
		}) satisfies typeof fetch
		await assert.rejects(
			callOpenApiOperation({
				apiUrl: 'https://api.openapi-cold-rate-limit.test',
				token: 'tok',
				operationId: 'usageGet',
				fetchFn,
			}),
			(error: unknown) => {
				assert.ok(error instanceof OpenApiError)
				assert.equal(error.status, 429)
				assert.equal(error.message, expected)
				return true
			},
		)
	}
})

test('callOpenApiOperation preserves rate limit errors from the operation itself', async () => {
	const calls: Array<string> = []
	const fetchFn = (async (input) => {
		const path = new URL(String(input)).pathname
		calls.push(path)
		if (path === '/openapi.json') {
			return Response.json({
				paths: { '/v1/account/usage': { get: { operationId: 'usageGet' } } },
			})
		}
		return Response.json(
			{
				error: {
					code: 'rate_limited',
					message: 'Operation rate limit exceeded.',
				},
			},
			{ status: 429, headers: { 'retry-after': '12' } },
		)
	}) satisfies typeof fetch
	await assert.rejects(
		callOpenApiOperation({
			apiUrl: 'https://api.openapi-operation-rate-limit.test',
			token: 'tok',
			operationId: 'usageGet',
			fetchFn,
		}),
		(error: unknown) => {
			assert.ok(error instanceof OpenApiError)
			assert.equal(error.status, 429)
			assert.equal(error.code, 'rate_limited')
			assert.equal(error.message, 'Operation rate limit exceeded.')
			return true
		},
	)
	assert.deepEqual(calls, ['/openapi.json', '/v1/account/usage'])
})

test('Open API operation and schema edge refusals report the 429 policy and retry interval', async () => {
	const message = 'Too many requests for this IP (600 per 60s).'
	const policy = 'ip;q=600;w=60, token;q=300;w=60'
	const apiUrl = 'https://api.openapi-edge-refusal.test'
	const fetchFn = async () =>
		Response.json(
			{ error: { code: 'rate_limited', message } },
			{
				status: 429,
				headers: { 'Retry-After': '60', 'RateLimit-Policy': policy },
			},
		)
	const diagnostics = `(Retry-After: 60; RateLimit-Policy: ${policy})`
	await assert.rejects(
		openApiRequest({
			token: 'tok',
			apiUrl,
			method: 'GET',
			path: 'v1/me',
			fetchFn,
		}),
		{
			status: 429,
			code: 'rate_limited',
			retryAfterSeconds: 60,
			message: `${message} ${diagnostics}`,
		},
	)
	await assert.rejects(
		loadOpenApiOperations({ apiUrl, fetchFn, bustCache: true }),
		{
			status: 429,
			retryAfterSeconds: 60,
			message: `Could not load OpenAPI from ${apiUrl}/openapi.json (HTTP 429 ${diagnostics}).`,
		},
	)
})

test('openApiRequest keeps the status, error code, reason and request id of a server failure', async () => {
	const events: Array<OpenApiHttpDebugEvent> = []
	const fetchFn = (async () =>
		Response.json(
			{
				error: {
					code: 'internal_error',
					message: 'Origin failed.',
					details: { reason: 'origin_unreachable' },
				},
			},
			{ status: 503, headers: { 'X-Kody-Request-Id': 'ray-42' } },
		)) as typeof fetch
	await assert.rejects(
		() =>
			openApiRequest({
				token: 'tok',
				apiUrl: 'https://api.kody.codes',
				method: 'POST',
				path: 'v1/packages/check',
				body: { files: { 'package.json': '{}' } },
				fetchFn,
				onHttpDebug: (event) => events.push(event),
			}),
		(error: unknown) => {
			assert.ok(error instanceof OpenApiError)
			assert.equal(error.status, 503)
			assert.equal(error.code, 'internal_error')
			assert.equal(error.reason, 'origin_unreachable')
			assert.equal(error.requestId, 'ray-42')
			assert.equal(error.message, 'Origin failed. (request id ray-42)')
			return true
		},
	)
	assert.equal(events.length, 1)
	assert.equal(events[0]!.status, 503)
	assert.equal(events[0]!.requestId, 'ray-42')
	assert.ok(events[0]!.requestBytes > 0)
	const line = formatOpenApiHttpDebugLine(events[0]!)
	assert.match(
		line,
		/^debug: POST https:\/\/api\.kody\.codes\/v1\/packages\/check -> HTTP 503, code internal_error, reason origin_unreachable, request id ray-42, /,
	)
})

test('openApiRequest keeps the run id and idempotency key of an execute whose answer failed', async () => {
	const fetchFn = (async () =>
		Response.json(
			{
				error: {
					code: 'internal_error',
					message: 'Execute had already started run run-7.',
					details: {
						reason: 'origin_resource_limit',
						step: 'execute_run',
						run_id: 'run-7',
						idempotency_key: 'key-7',
					},
				},
			},
			{ status: 503, headers: { 'X-Kody-Request-Id': 'ray-7' } },
		)) as typeof fetch
	await assert.rejects(
		() =>
			openApiRequest({
				token: 'tok',
				apiUrl: 'https://api.kody.codes',
				method: 'POST',
				path: 'v1/execute',
				body: { code: 'export default () => 1' },
				fetchFn,
			}),
		(error: unknown) => {
			assert.ok(error instanceof OpenApiError)
			assert.equal(error.runId, 'run-7')
			assert.equal(error.idempotencyKey, 'key-7')
			return true
		},
	)
})

test('searchWithApiToken reports profile_grant without a mint-token hint', async () => {
	const fetchFn = (async () =>
		new Response(
			JSON.stringify({
				error: {
					code: 'profile_grant',
					message:
						'Profile "helper" was not granted secret:use on credential "notes-api-key".',
					details: {
						required_permission: 'secret:use',
						denial: 'profile_grant',
					},
				},
			}),
			{ status: 403, headers: { 'content-type': 'application/json' } },
		)) as typeof fetch
	await assert.rejects(
		() =>
			searchWithApiToken({
				token: 'tok',
				apiUrl: 'https://api.kody.codes',
				query: 'x',
				fetchFn,
			}),
		(error: unknown) => {
			assert.ok(error instanceof OpenApiError)
			assert.equal(error.status, 403)
			assert.equal(error.code, 'profile_grant')
			assert.match(
				error.message,
				/Kody returned profile_grant: Profile "helper"/,
			)
			assert.doesNotMatch(error.message, /cliCredentialBootstrap/)
			return true
		},
	)
})

test('openApiRequest and loadOpenApiOperations fall back to x-request-id and cf-ray headers', async () => {
	for (const [header, value] of [
		['x-request-id', 'req-123'],
		['cf-ray', '8f00aa11bb22cc33-SJC'],
	] as const) {
		const fetchFn = (async () =>
			new Response('Bad Gateway', {
				status: 502,
				headers: { [header]: value },
			})) as typeof fetch
		await assert.rejects(
			() =>
				openApiRequest({
					token: 'tok',
					apiUrl: 'https://api.kody.codes',
					method: 'POST',
					path: 'v1/packages/check',
					body: {},
					fetchFn,
				}),
			(error: unknown) => {
				assert.ok(error instanceof OpenApiError)
				assert.equal(error.status, 502)
				assert.equal(error.requestId, value)
				return true
			},
		)
		await assert.rejects(
			() =>
				loadOpenApiOperations({
					apiUrl: 'https://api.kody.codes',
					fetchFn,
					bustCache: true,
				}),
			(error: unknown) => {
				assert.ok(error instanceof OpenApiError)
				assert.equal(error.status, 502)
				assert.equal(error.requestId, value)
				return true
			},
		)
	}
})
