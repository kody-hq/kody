import { expect, test } from 'vitest'
import { consoleError } from '#worker/test-support/console-spies.ts'
import {
	handleApiEdgeRequest,
	maxApiRequestBodyBytes,
	maxPackageCheckUploadBytes,
	minimumPackageCheckCliVersion,
	maxGatewayFetchUploadBytes,
	type ApiWorkerEnv,
} from './edge.ts'

const token = `kody_at_${'a'.repeat(20)}_${'B'.repeat(43)}`

function createEnv(
	input: { ipAllowed?: boolean; tokenAllowed?: boolean } = {},
) {
	const forwarded: Array<Request> = []
	const limited: Array<string> = []
	const limiter = (allowed: boolean) => ({
		async limit({ key }: { key: string }) {
			limited.push(key)
			return { success: allowed }
		},
	})
	const env: ApiWorkerEnv = {
		KODY_API: {
			async fetch(request: Request) {
				forwarded.push(request)
				return Response.json(
					{ ok: true },
					{ headers: { 'Set-Cookie': 'leak=1', 'Cache-Control': 'no-store' } },
				)
			},
		} as unknown as Fetcher,
		API_IP_RATE_LIMITER: limiter(input.ipAllowed ?? true),
		API_TOKEN_RATE_LIMITER: limiter(input.tokenAllowed ?? true),
		APP_COMMIT_SHA: 'abc123',
	}
	return { env, forwarded, limited }
}

test('preview creation streams a tree larger than the generic JSON limit to origin', async () => {
	const { env, forwarded } = createEnv()
	const url = 'https://api.kody.test/v1/package-previews'
	const body = JSON.stringify({
		binaryContents: { 'asset.bin': 'AAAA'.repeat(1_400_000) },
	})
	const response = await handleApiEdgeRequest(
		new Request(url, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
			},
			body,
		}),
		env,
	)
	expect(response.status).toBe(200)
	expect(await forwarded[0]?.text()).toBe(body)
	expect(
		(
			await handleApiEdgeRequest(
				new Request(url, {
					method: 'POST',
					headers: {
						Authorization: `Bearer ${token}`,
						'Content-Length': String(maxPackageCheckUploadBytes + 1),
					},
					body: '{}',
				}),
				env,
			)
		).status,
	).toBe(413)
	expect(forwarded).toHaveLength(1)
})

test('preview updates stream package trees to origin', async () => {
	const { env, forwarded } = createEnv()
	const body = JSON.stringify({
		binaryContents: { 'asset.bin': 'AAAA'.repeat(1_400_000) },
	})
	const response = await handleApiEdgeRequest(
		new Request(`https://api.kody.test/v1/package-previews/${'a'.repeat(32)}`, {
			method: 'PUT',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
			},
			body,
		}),
		env,
	)
	expect(response.status).toBe(200)
	expect(forwarded[0]?.method).toBe('PUT')
	expect(await forwarded[0]?.text()).toBe(body)
})

test('health answers at the edge with the deployed commit', async () => {
	const { env, forwarded } = createEnv()
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/health'),
		env,
	)
	expect(await response.json()).toEqual({ ok: true, commit: 'abc123' })
	expect(forwarded).toHaveLength(0)
})

test('health identifies the serving Deploy attempt without caching or forwarding', async () => {
	const { env, forwarded } = createEnv()
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/health'),
		{ ...env, APP_DEPLOYMENT_ID: '602.2' },
	)
	expect(response.headers.get('cache-control')).toBe('no-store')
	expect(await response.json()).toEqual({
		ok: true,
		commit: 'abc123',
		deployment: '602.2',
	})
	expect(forwarded).toHaveLength(0)
})

test('forwards API routes with only safe headers and CORS on the response', async () => {
	const { env, forwarded, limited } = createEnv()
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/capability-proxy/call', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
				Cookie: 'kody_session=abc',
				'X-Kody-Internal': 'spoofed',
				'CF-Connecting-IP': '203.0.113.9',
				'If-None-Match': '"abc"',
				'Kody-Package-Wasm-Grant': 'kwg1.grant',
				'X-Kody-Client-Capabilities': 'esm-modules, wasm-modules',
				'X-Kody-Client': 'cli',
				'X-Kody-Client-Version': '3.68.9',
				'X-Kody-Client-Built-At': '2026-01-01T00:00:00.000Z',
				'X-Kody-Client-Platform': 'linux/x64/node26',
				'X-Kody-Client-Install-Id': '120b3425-b6ec-4466-b4f3-f194d9a1f112',
			},
			body: JSON.stringify({ path: ['kody', 'x'], args: [] }),
		}),
		env,
	)
	expect(response.status).toBe(200)
	expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
	expect(response.headers.get('Set-Cookie')).toBeNull()
	const [request] = forwarded
	expect(request?.url).toBe('https://api.kody.test/v1/capability-proxy/call')
	expect(request?.headers.get('Authorization')).toBe(`Bearer ${token}`)
	expect(request?.headers.get('Cookie')).toBeNull()
	expect(request?.headers.get('X-Kody-Internal')).toBeNull()
	expect(request?.headers.get('X-Kody-Client')).toBe('cli')
	expect(request?.headers.get('X-Kody-Client-Version')).toBe('3.68.9')
	expect(request?.headers.get('X-Kody-Client-Built-At')).toBe(
		'2026-01-01T00:00:00.000Z',
	)
	expect(request?.headers.get('X-Kody-Client-Platform')).toBe(
		'linux/x64/node26',
	)
	expect(request?.headers.get('X-Kody-Client-Install-Id')).toBe(
		'120b3425-b6ec-4466-b4f3-f194d9a1f112',
	)
	expect(request?.headers.get('If-None-Match')).toBe('"abc"')
	expect(request?.headers.get('Kody-Package-Wasm-Grant')).toBe('kwg1.grant')
	expect(request?.headers.get('X-Kody-Client-Capabilities')).toBe(
		'esm-modules, wasm-modules',
	)
	expect(response.headers.get('Access-Control-Expose-Headers')).toContain(
		'ETag',
	)
	expect(await request?.json()).toEqual({ path: ['kody', 'x'], args: [] })
	expect(limited).toEqual([`token:${'a'.repeat(20)}`])
	expect(limited.join()).not.toContain('B'.repeat(43))
})

test('forwards signed execution context requests with their ECP headers', async () => {
	const { env, forwarded } = createEnv()
	const signature = 'ec=ec_test, ts=1, n=nonce, s=sig'
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/execution-contexts', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
				'Kody-ECP-Signature': signature,
				'Kody-ECP-Run': 'run_1',
			},
			body: JSON.stringify({ name: 'my-machine' }),
		}),
		env,
	)
	expect(response.status).toBe(200)
	const [request] = forwarded
	expect(request?.headers.get('Kody-ECP-Signature')).toBe(signature)
	expect(request?.headers.get('Kody-ECP-Run')).toBe('run_1')
})

test('opaque OAuth bearers get a hashed per-credential rate-limit key', async () => {
	const oauth = 'cli-oauth-access-token-not-kody-at'
	const { env, forwarded, limited } = createEnv()
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/capability-proxy/session', {
			headers: {
				Authorization: `Bearer ${oauth}`,
				'CF-Connecting-IP': '203.0.113.9',
			},
		}),
		env,
	)
	expect(response.status).toBe(200)
	expect(forwarded).toHaveLength(1)
	expect(limited).toHaveLength(1)
	expect(limited[0]).toMatch(/^bearer:[0-9a-f]{32}$/)
	expect(limited.join()).not.toContain(oauth)

	const tokenLimited = createEnv({ tokenAllowed: false })
	const blocked = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/capability-proxy/session', {
			headers: { Authorization: `Bearer ${oauth}` },
		}),
		tokenLimited.env,
	)
	expect(blocked.status).toBe(429)
	expect(tokenLimited.forwarded).toHaveLength(0)
})

test.each([
	['POST', '/v1/local-execute/package-graph'],
	['GET', `/v1/local-execute/package-wasm/${'a'.repeat(64)}`],
	['POST', '/v1/local-execute/runs'],
	['POST', '/v1/local-execute/runs/heartbeat'],
	['POST', '/v1/local-execute//runs/finish/'],
	['GET', '/v1/capability-proxy/session'],
	['POST', '/v1/capability-proxy/call'],
	['POST', '/v1/capability-proxy/gateway-fetch'],
])(
	'skips the shared IP bucket for credentialed %s %s',
	async (method, path) => {
		const { env, forwarded, limited } = createEnv({ ipAllowed: false })
		for (const credential of [
			{ Authorization: `Bearer ${token}` },
			{ 'Kody-ECP-Signature': 'test-signature', 'Kody-ECP-Run': 'test-run' },
		]) {
			const headers = new Headers()
			headers.set('CF-Connecting-IP', '203.0.113.9')
			for (const [name, value] of Object.entries(credential)) {
				headers.set(name, value)
			}
			const response = await handleApiEdgeRequest(
				new Request(`https://api.kody.test${path}`, { method, headers }),
				env,
			)
			expect(response.status).toBe(200)
		}
		expect(forwarded).toHaveLength(2)
		expect(limited).toEqual([`token:${'a'.repeat(20)}`])
	},
)

test.each([
	['POST', '/v1/local-execute/package-graph', {}],
	['POST', '/v1/capability-proxy/call', {}],
	[
		'GET',
		`/v1/local-execute/package-wasm/${'a'.repeat(64)}`,
		{ 'Kody-Package-Wasm-Grant': '' },
	],
	[
		'POST',
		`/v1/local-execute/package-wasm/${'a'.repeat(64)}`,
		{ 'Kody-Package-Wasm-Grant': 'test-grant' },
	],
	[
		'GET',
		'/v1/local-execute/package-wasm/not-a-hash',
		{ 'Kody-Package-Wasm-Grant': 'test-grant' },
	],
	[
		'POST',
		'/v1/local-execute/package-graph',
		{ 'Kody-Package-Wasm-Grant': 'test-grant' },
	],
	[
		'POST',
		'/v1/capability-proxy/call',
		{ 'Kody-ECP-Signature': 'test-signature' },
	],
	[
		'POST',
		'/v1/capability-proxy/call',
		{ 'Kody-ECP-Run': 'test-run', 'Kody-ECP-Signature': '' },
	],
	[
		'GET',
		'/v1/local-execute/package-graph',
		{ Authorization: `Bearer ${token}` },
	],
	[
		'GET',
		'/v1/local-execute/package-wasm/not-a-hash',
		{ Authorization: `Bearer ${token}` },
	],
	[
		'POST',
		'/v1/capability-proxy/call/extra',
		{ Authorization: `Bearer ${token}` },
	],
	['POST', '/v1/execute', { Authorization: `Bearer ${token}` }],
	['GET', '/v1/me', { Authorization: `Bearer ${token}` }],
] satisfies Array<[string, string, HeadersInit]>)(
	'keeps the shared IP bucket for nonexempt %s %s',
	async (method, path, credential) => {
		const { env, forwarded, limited } = createEnv({ ipAllowed: false })
		const headers = new Headers(credential)
		headers.set('CF-Connecting-IP', '203.0.113.9')
		const response = await handleApiEdgeRequest(
			new Request(`https://api.kody.test${path}`, { method, headers }),
			env,
		)
		expect(response.status).toBe(429)
		expect(forwarded).toHaveLength(0)
		expect(limited).toEqual(['ip:203.0.113.9'])
	},
)

test('an exact Wasm download with only a grant skips the shared IP bucket', async () => {
	const { env, forwarded, limited } = createEnv({ ipAllowed: false })
	const response = await handleApiEdgeRequest(
		new Request(
			`https://api.kody.test/v1/local-execute/package-wasm/${'a'.repeat(64)}`,
			{
				headers: {
					'CF-Connecting-IP': '203.0.113.9',
					'Kody-Package-Wasm-Grant': 'test-grant',
				},
			},
		),
		env,
	)
	expect(response.status).toBe(200)
	expect(forwarded).toHaveLength(1)
	expect(forwarded[0]?.headers.get('Kody-Package-Wasm-Grant')).toBe(
		'test-grant',
	)
	expect(limited).toEqual([])
})

test('an IP refusal does not consume token quota', async () => {
	const { env, forwarded, limited } = createEnv({
		ipAllowed: false,
		tokenAllowed: false,
	})
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/me', {
			headers: {
				Authorization: `Bearer ${token}`,
				'CF-Connecting-IP': '203.0.113.9',
			},
		}),
		env,
	)
	await expectRateLimit(response, 'ip', 600, 'this IP')
	expect(limited).toEqual(['ip:203.0.113.9'])
	expect(forwarded).toHaveLength(0)
})

async function expectRateLimit(
	response: Response,
	scope: string,
	limit: number,
	subject: string,
) {
	const policy = 'ip;q=600;w=60, token;q=300;w=60'
	expect(response.status).toBe(429)
	expect(response.headers.get('Retry-After')).toBe('60')
	expect(response.headers.get('RateLimit-Policy')).toBe(policy)
	expect(await response.json()).toEqual({
		error: {
			code: 'rate_limited',
			message: `Too many requests for ${subject} (${limit} per 60s). Retry after 60s.`,
			details: {
				limit,
				scope,
				window_seconds: 60,
				retry_after_seconds: 60,
				policy,
			},
		},
	})
}

test('answers CORS preflight without forwarding', async () => {
	const { env, forwarded } = createEnv()
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/me', { method: 'OPTIONS' }),
		env,
	)
	expect(response.status).toBe(204)
	expect(response.headers.get('Access-Control-Allow-Headers')).toContain(
		'Authorization',
	)
	expect(response.headers.get('Access-Control-Allow-Headers')).toContain(
		'X-Kody-Client-Install-Id',
	)
	expect(forwarded).toHaveLength(0)
})

test('rejects unknown paths, oversize bodies, and rate-limited callers', async () => {
	const { env, forwarded } = createEnv()
	const unknown = await handleApiEdgeRequest(
		new Request('https://api.kody.test/login'),
		env,
	)
	expect(unknown.status).toBe(404)
	expect(await unknown.json()).toMatchObject({ error: { code: 'not_found' } })

	const oversize = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/memories', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: 'x'.repeat(maxApiRequestBodyBytes + 1),
		}),
		env,
	)
	expect(oversize.status).toBe(413)
	expect(forwarded).toHaveLength(0)

	const ipLimited = createEnv({ ipAllowed: false })
	const ipResponse = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/me', {
			headers: { 'CF-Connecting-IP': '203.0.113.9' },
		}),
		ipLimited.env,
	)
	await expectRateLimit(ipResponse, 'ip', 600, 'this IP')

	const tokenLimited = createEnv({ ipAllowed: false, tokenAllowed: false })
	const tokenResponse = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/capability-proxy/call', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'CF-Connecting-IP': '203.0.113.9',
			},
		}),
		tokenLimited.env,
	)
	await expectRateLimit(tokenResponse, 'token', 300, 'this API token')
	expect(tokenLimited.forwarded).toHaveLength(0)
})

test('reports origin failures with the error envelope', async () => {
	consoleError.mockImplementation(() => {})
	const env: ApiWorkerEnv = {
		KODY_API: {
			async fetch() {
				throw new Error('binding down')
			},
		} as unknown as Fetcher,
	}
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/openapi.json'),
		env,
	)
	expect(response.status).toBe(503)
	const requestId = response.headers.get('X-Kody-Request-Id')
	expect(requestId).toBeTruthy()
	expect(response.headers.get('Retry-After')).toBe('5')
	expect(await response.json()).toMatchObject({
		error: {
			code: 'internal_error',
			message: expect.stringContaining(`request id ${requestId}`),
			details: { reason: 'origin_unreachable', request_id: requestId },
		},
	})
	expect(consoleError).toHaveBeenCalledWith(
		'api-worker-forward-failed',
		expect.any(Error),
		expect.objectContaining({ requestId, reason: 'origin_unreachable' }),
	)
})

test('names an origin memory or CPU limit and echoes the ray id as the request id', async () => {
	consoleError.mockImplementation(() => {})
	const env: ApiWorkerEnv = {
		KODY_API: {
			async fetch() {
				throw new Error('Worker exceeded memory limit.')
			},
		} as unknown as Fetcher,
	}
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/memories', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
				'CF-Ray': '8f00aa11bb22cc33-SJC',
			},
			body: JSON.stringify({ subject: 'x' }),
		}),
		env,
	)
	expect(response.status).toBe(503)
	expect(response.headers.get('X-Kody-Request-Id')).toBe('8f00aa11bb22cc33-SJC')
	expect(response.headers.get('Retry-After')).toBeNull()
	const body = (await response.json()) as {
		error: { code: string; message: string; details: unknown }
	}
	expect(body.error.code).toBe('internal_error')
	expect(body.error.details).toEqual({
		reason: 'origin_resource_limit',
		request_id: '8f00aa11bb22cc33-SJC',
	})
	expect(body.error.message).toMatch(/ran out of server memory or CPU time/)
	expect(body.error.message).toContain('a retry can pass')
	expect(body.error.message).not.toMatch(/temporarily unavailable/)
	expect(body.error.message).not.toContain('kody execute')
})

test.each(['/v1/execute', '/v1/execute/'])(
	'a resource limit on %s without run progress suggests smaller runs or a different runner',
	async (path) => {
		consoleError.mockImplementation(() => {})
		const env: ApiWorkerEnv = {
			KODY_API: {
				async fetch() {
					throw new Error('Worker exceeded CPU time limit.')
				},
			} as unknown as Fetcher,
		}
		const response = await handleApiEdgeRequest(
			new Request(`https://api.kody.test${path}`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ code: 'export default () => 1' }),
			}),
			env,
		)
		expect(response.status).toBe(503)
		expect(response.headers.get('Retry-After')).toBeNull()
		const body = (await response.json()) as { error: { message: string } }
		expect(body.error.message).toContain('Batch or paginate reads')
		expect(body.error.message).toContain('split the work across separate runs')
		expect(body.error.message).toContain(
			'https://kody.codes/docs/execution-contexts',
		)
		expect(body.error.message).toContain('kody execute')
		expect(body.error.message).toContain(
			'https://kody.codes/docs/local-execute',
		)
		expect(body.error.message).not.toContain('a retry can pass')
	},
)

/** An R2 bucket that drains what it is given and records it. */
function createBucket(options: { fail?: boolean } = {}) {
	const stored = new Map<string, string>()
	const bucket = {
		async put(key: string, body: ReadableStream<Uint8Array>) {
			const text = await new Response(body).text()
			if (options.fail) throw new Error('R2 put failed')
			stored.set(key, text)
			return {}
		},
	} as unknown as R2Bucket
	return { bucket, stored }
}

function uploadEnv(
	reservation: Response,
	bucketOptions: { fail?: boolean } = {},
) {
	const forwarded: Array<{ request: Request; body: string }> = []
	const { bucket, stored } = createBucket(bucketOptions)
	const env: ApiWorkerEnv = {
		KODY_API: {
			async fetch(request: Request) {
				forwarded.push({ request, body: await request.clone().text() })
				return reservation
			},
		} as unknown as Fetcher,
		REPO_SESSION_BLOBS: bucket,
	}
	return { env, forwarded, stored }
}

function uploadRequest(body: string, headers: Record<string, string> = {}) {
	return new Request('https://api.kody.test/v1/packages/check-uploads', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
			'Content-Length': String(new TextEncoder().encode(body).byteLength),
			...headers,
		},
		body,
	})
}

test('a package check upload streams to staging and origin never receives the tree', async () => {
	const tree = JSON.stringify({
		files: { 'package.json': '{}', 'src/big.ts': 'x'.repeat(6 * 1024 * 1024) },
	})
	expect(tree.length).toBeGreaterThan(maxApiRequestBodyBytes)
	const { env, forwarded, stored } = uploadEnv(
		Response.json({
			upload_id: 'pcu_1',
			object_key: 'package-runs/uploads/user-1/pcu_1.json',
			max_bytes: maxPackageCheckUploadBytes,
		}),
	)
	const response = await handleApiEdgeRequest(uploadRequest(tree), env)
	expect(response.status).toBe(201)
	expect(await response.json()).toEqual({ upload_id: 'pcu_1' })
	expect(stored.get('package-runs/uploads/user-1/pcu_1.json')).toBe(tree)
	// Origin authenticated the caller and reserved the key, with an empty body.
	expect(forwarded).toHaveLength(1)
	expect(forwarded[0]?.body).toBe('{}')
	expect(forwarded[0]?.request.headers.get('Authorization')).toBe(
		`Bearer ${token}`,
	)
})

test('a package check upload is refused before staging when origin refuses the caller or the size is wrong', async () => {
	const denied = uploadEnv(
		Response.json({ error: { code: 'unauthorized' } }, { status: 401 }),
	)
	const unauthorized = await handleApiEdgeRequest(
		uploadRequest('{"files":{}}'),
		denied.env,
	)
	expect(unauthorized.status).toBe(401)
	expect(denied.stored.size).toBe(0)

	const sized = uploadEnv(Response.json({ upload_id: 'x', object_key: 'k' }))
	const tooLarge = await handleApiEdgeRequest(
		uploadRequest('{}', {
			'Content-Length': String(maxPackageCheckUploadBytes + 1),
		}),
		sized.env,
	)
	expect(tooLarge.status).toBe(413)
	const noLength = new Request(
		'https://api.kody.test/v1/packages/check-uploads',
		{ method: 'POST', headers: { Authorization: `Bearer ${token}` } },
	)
	expect((await handleApiEdgeRequest(noLength, sized.env)).status).toBe(411)
	expect(sized.forwarded).toHaveLength(0)
	expect(sized.stored.size).toBe(0)
})

test('a package check upload that does not arrive in full is reported, not acknowledged', async () => {
	consoleError.mockImplementation(() => {})
	const { env } = uploadEnv(
		Response.json({ upload_id: 'pcu_1', object_key: 'k' }),
		{ fail: true },
	)
	const response = await handleApiEdgeRequest(
		uploadRequest('{"files":{}}'),
		env,
	)
	expect(response.status).toBe(400)
	expect(await response.json()).toMatchObject({
		error: { code: 'invalid_request' },
	})
})

test('an older CLI sending the tree to packageCheck gets upgrade_required without reaching origin', async () => {
	const { env, forwarded } = createEnv()
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/packages/check', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				files: { 'package.json': '{}', 'src/a.ts': 'x'.repeat(200 * 1024) },
			}),
		}),
		env,
	)
	expect(response.status).toBe(426)
	const body = (await response.json()) as {
		error: { code: string; message: string; details: unknown }
	}
	expect(body.error.code).toBe('upgrade_required')
	expect(body.error.details).toEqual({
		minimum_cli_version: minimumPackageCheckCliVersion,
	})
	expect(body.error.message).toContain(minimumPackageCheckCliVersion)
	expect(body.error.message).not.toContain('\u2014')
	expect(forwarded).toHaveLength(0)

	// The new call shape is small and goes through.
	const dispatched = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/packages/check', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ upload_id: 'pcu_1' }),
		}),
		env,
	)
	expect(dispatched.status).toBe(200)
	expect(forwarded).toHaveLength(1)
})

test('names the execute run that had started when origin died, instead of inviting a retry', async () => {
	consoleError.mockImplementation(() => {})
	const runId = 'd882cc5a-beb8-4682-ba06-7a26ccff8864'
	const call = async (failure: string, idempotencyKey: string | null) => {
		const env: ApiWorkerEnv = {
			KODY_API: {
				async fetch() {
					throw new Error(failure)
				},
				async readRequestProgress() {
					return { step: 'execute_run', runId, idempotencyKey }
				},
			} as unknown as ApiWorkerEnv['KODY_API'],
		}
		const response = await handleApiEdgeRequest(
			new Request('https://api.kody.test/v1/execute', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
					'CF-Ray': 'a59bd2a6b99f24b9',
				},
				body: JSON.stringify({ code: 'export default () => 1' }),
			}),
			env,
		)
		const body = (await response.json()) as {
			error: { message: string; details: Record<string, unknown> }
		}
		return { response, ...body.error }
	}

	const keyed = await call('Worker exceeded memory limit.', 'daily-run-1')
	expect(keyed.response.status).toBe(503)
	expect(keyed.details).toEqual({
		reason: 'origin_resource_limit',
		request_id: 'a59bd2a6b99f24b9',
		step: 'execute_run',
		run_id: runId,
		idempotency_key: 'daily-run-1',
	})
	expect(keyed.message).toContain(`Execute had already started run ${runId}`)
	expect(keyed.message).toContain(`GET /v1/runs/${runId}`)
	expect(keyed.message).toContain('idempotencyKey "daily-run-1"')
	expect(keyed.message).toContain('For future runs: Batch or paginate reads')
	expect(keyed.message).toContain('https://kody.codes/docs/local-execute')
	expect(keyed.message).not.toContain('a retry can pass')
	expect(keyed.message).not.toContain('\u2014')

	const unkeyed = await call('binding down', null)
	expect(unkeyed.response.headers.get('Retry-After')).toBeNull()
	expect(unkeyed.details).toEqual({
		reason: 'origin_unreachable',
		request_id: 'a59bd2a6b99f24b9',
		step: 'execute_run',
		run_id: runId,
	})
	expect(unkeyed.message).toContain(
		'Do not start it again until runGet shows it ended.',
	)
	expect(unkeyed.message).not.toMatch(/Retry in a few seconds/)
})

test('gateway-fetch streams the body past the JSON cap and forwards hop headers', async () => {
	const { env, forwarded } = createEnv()
	const body = 'x'.repeat(maxApiRequestBodyBytes + 1)
	const response = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/capability-proxy/gateway-fetch', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'text/plain',
				'X-Kody-Gateway-Url': 'https://example.com/upload',
				'X-Kody-Gateway-Method': 'POST',
				'X-Kody-Gateway-Package-Id': 'pkg-1',
				'X-Kody-Gateway-Headers': JSON.stringify({
					authorization: 'Bearer {{secret:demo}}',
				}),
				'x-kody-secret-resolution': 'headers-only',
				Cookie: 'kody_session=abc',
				'X-Kody-Internal': 'spoofed',
			},
			body,
		}),
		env,
	)
	expect(response.status).toBe(200)
	const [request] = forwarded
	expect(request?.url).toBe(
		'https://api.kody.test/v1/capability-proxy/gateway-fetch',
	)
	expect(request?.headers.get('Authorization')).toBe(`Bearer ${token}`)
	expect(request?.headers.get('X-Kody-Gateway-Url')).toBe(
		'https://example.com/upload',
	)
	expect(request?.headers.get('X-Kody-Gateway-Method')).toBe('POST')
	expect(request?.headers.get('X-Kody-Gateway-Package-Id')).toBe('pkg-1')
	expect(request?.headers.get('X-Kody-Gateway-Headers')).toContain('demo')
	expect(request?.headers.get('x-kody-secret-resolution')).toBe('headers-only')
	expect(request?.headers.get('Cookie')).toBeNull()
	expect(request?.headers.get('X-Kody-Internal')).toBeNull()
	expect(await request?.text()).toBe(body)
})

test('gateway-fetch rejects a declared body over the Worker upload limit', async () => {
	const { env, forwarded } = createEnv()
	const oversize = await handleApiEdgeRequest(
		new Request('https://api.kody.test/v1/capability-proxy/gateway-fetch', {
			method: 'POST',
			headers: {
				'Content-Type': 'text/plain',
				'Content-Length': String(maxGatewayFetchUploadBytes + 1),
			},
			body: new ReadableStream({
				start(controller) {
					controller.enqueue(new Uint8Array([0x78]))
					controller.close()
				},
			}),
			duplex: 'half',
		} as RequestInit),
		env,
	)
	expect(oversize.status).toBe(413)
	expect(await oversize.json()).toMatchObject({
		error: {
			code: 'payload_too_large',
			message: expect.stringMatching(/100 MiB/),
		},
	})
	expect(forwarded).toHaveLength(0)
})

test('execution context connect forwards the WebSocket upgrade to origin', async () => {
	const { env, forwarded, limited } = createEnv()
	const response = await handleApiEdgeRequest(
		new Request(
			'https://api.kody.test/v1/execution-contexts/connect?ticket=ec_test.abc',
			{
				headers: {
					Upgrade: 'websocket',
					Connection: 'Upgrade',
					'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
					'Sec-WebSocket-Version': '13',
					'CF-Connecting-IP': '203.0.113.9',
					Cookie: 'leak=1',
				},
			},
		),
		env,
	)
	expect(response.status).toBe(200)
	expect(forwarded).toHaveLength(1)
	const [request] = forwarded
	expect(new URL(request!.url).searchParams.get('ticket')).toBe('ec_test.abc')
	expect(request!.headers.get('Upgrade')).toBe('websocket')
	expect(request!.headers.get('Sec-WebSocket-Key')).toBe(
		'dGhlIHNhbXBsZSBub25jZQ==',
	)
	expect(request!.headers.get('Cookie')).toBeNull()
	expect(limited).toEqual(['ecp-connect:ec_test:203.0.113.9'])
})

test('execution context connect is rate limited per context and IP', async () => {
	const { env, forwarded } = createEnv({ ipAllowed: false })
	const response = await handleApiEdgeRequest(
		new Request(
			'https://api.kody.test/v1/execution-contexts/connect?ticket=ec_test.abc',
			{ headers: { Upgrade: 'websocket' } },
		),
		env,
	)
	await expectRateLimit(
		response,
		'execution_context_ip',
		600,
		'this execution context and IP',
	)
	expect(forwarded).toHaveLength(0)
})

test('asset PUT streams past the JSON limit only on a ticket upload route', async () => {
	const { env, forwarded } = createEnv()
	const request = new Request(
		'https://api.kody.codes/v1/publish-builds/pb_' +
			'a'.repeat(24) +
			'/assets/' +
			'b'.repeat(64),
		{
			method: 'PUT',
			headers: { authorization: 'Bearer ' + token },
			body: new Uint8Array(maxApiRequestBodyBytes + 1),
		},
	)
	const response = await handleApiEdgeRequest(request, env)
	expect(response.status).toBe(200)
	expect(forwarded[0]?.bodyUsed).toBe(false)
})
