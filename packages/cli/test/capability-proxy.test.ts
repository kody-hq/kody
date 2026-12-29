import assert from 'node:assert/strict'
import {
	Agent as HttpAgent,
	createServer,
	request as httpRequest,
} from 'node:http'
import {
	connect,
	createServer as createTcpServer,
	getDefaultAutoSelectFamilyAttemptTimeout,
	setDefaultAutoSelectFamilyAttemptTimeout,
	Socket,
	type AddressInfo,
} from 'node:net'
import { test } from 'node:test'
import {
	assertTokenSafeApiUrl,
	callCapabilityProxy,
	capabilityProxyGatewayDeadlineMs,
	CapabilityProxyError,
	capabilityProxyHttpTimeoutMs,
	capabilityProxyTimeoutEnvVar,
	capabilityProxyTimeoutMs,
	capabilityProxyUrl,
	checkCredentialCallMap,
	createCapabilityProxyFetch,
	nodeAgentHonorsEnvProxy,
	nodeUsesEnvProxy,
	openCapabilityProxySession,
} from '../src/capability-proxy.js'

const token = 'kody_at_secret_value'

function respondWith(status: number, body: unknown) {
	const requests: Array<{
		url: string
		method: string
		headers: Headers
		body: string | null
	}> = []
	const fetchFn = (async (
		input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		requests.push({
			url: String(input),
			method: init?.method ?? 'GET',
			headers: new Headers(init?.headers),
			body: typeof init?.body === 'string' ? init.body : null,
		})
		return new Response(JSON.stringify(body), { status })
	}) as typeof fetch
	return { fetchFn, requests }
}

test('capabilityProxyUrl keeps an API base path prefix', () => {
	assert.equal(
		capabilityProxyUrl('https://api.kody.codes', 'v1/capability-proxy/call')
			.href,
		'https://api.kody.codes/v1/capability-proxy/call',
	)
	assert.equal(
		capabilityProxyUrl(
			'http://localhost:8787/api/',
			'v1/capability-proxy/session',
		).href,
		'http://localhost:8787/api/v1/capability-proxy/session',
	)
})

test('openCapabilityProxySession sends the bearer token and reads scopes + TTL', async () => {
	const { fetchFn, requests } = respondWith(200, {
		scopes: ['capability-proxy'],
		expiresAt: '2026-10-01T00:10:00Z',
		features: ['credential-call-map'],
	})
	const session = await openCapabilityProxySession({
		apiUrl: 'https://api.kody.codes',
		token,
		fetchFn,
	})
	assert.deepEqual(session, {
		scopes: ['capability-proxy'],
		expiresAt: '2026-10-01T00:10:00Z',
		features: ['credential-call-map'],
	})
	assert.equal(
		requests[0]?.url,
		'https://api.kody.codes/v1/capability-proxy/session',
	)
	assert.equal(requests[0]?.method, 'GET')
	assert.equal(requests[0]?.headers.get('authorization'), `Bearer ${token}`)
})

test('openCapabilityProxySession explains a rejected token without echoing it', async () => {
	const { fetchFn } = respondWith(401, {
		error: { code: 'invalid_token', message: 'expired' },
	})
	await assert.rejects(
		() =>
			openCapabilityProxySession({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn,
			}),
		(error: Error) => {
			assert.match(error.message, /rejected the API token/)
			assert.match(error.message, /cliCredentialBootstrap/)
			assert.match(error.message, /cli_command/)
			assert.match(error.message, /never ask a human to paste a token/)
			assert.match(error.message, /kody login/)
			assert.match(
				error.message,
				/unset or replace that rejected value before retrying/,
			)
			assert.equal(error.message.includes(token), false)
			return true
		},
	)
})

test('openCapabilityProxySession explains rejected login OAuth and names the platform gap', async () => {
	const oauth = 'oauth-access-from-login'
	const { fetchFn } = respondWith(401, {
		error: { code: 'unauthorized', message: 'Invalid API token.' },
	})
	await assert.rejects(
		() =>
			openCapabilityProxySession({
				apiUrl: 'https://api.kody.codes',
				token: oauth,
				fetchFn,
			}),
		(error: Error) => {
			assert.match(error.message, /kody login/)
			assert.match(error.message, /kody-hq\/kody\/issues\/2812/)
			assert.match(error.message, /kody_at_/)
			assert.equal(error.message.includes(oauth), false)
			return true
		},
	)
})

test('capability proxy session and call report edge 429 headers', async () => {
	const message = 'Too many requests for this API token (300 per 60s).'
	const policy = 'ip;q=600;w=60, token;q=300;w=60'
	const input = {
		apiUrl: 'https://api.kody.codes',
		token,
		fetchFn: async () =>
			Response.json(
				{ error: { code: 'rate_limited', message } },
				{
					status: 429,
					headers: { 'Retry-After': '60', 'RateLimit-Policy': policy },
				},
			),
	}
	const expected = {
		name: 'CapabilityProxyError',
		status: 429,
		code: 'rate_limited',
		message: `${message} (Retry-After: 60; RateLimit-Policy: ${policy})`,
		rateLimit: { retry_after_seconds: 60 },
	}
	await assert.rejects(openCapabilityProxySession(input), expected)
	await assert.rejects(
		callCapabilityProxy({ ...input, path: ['example'], args: [] }),
		expected,
	)
})

test('callCapabilityProxy preserves actionable EC hop lease rejection and session overload errors', async () => {
	const leaseRejected = respondWith(401, {
		error: {
			code: 'execution_context_lease_invalid',
			message:
				'This run lease has ended on the execution context session, so it can no longer call Kody (lease_ended).',
		},
	})
	await assert.rejects(
		() =>
			callCapabilityProxy({
				apiUrl: 'https://api.kody.codes',
				token,
				path: ['packageStorageSql'],
				args: [],
				fetchFn: leaseRejected.fetchFn,
			}),
		(error: Error) => {
			assert.match(error.message, /lease_ended/)
			assert.doesNotMatch(error.message, /kody login/)
			assert.doesNotMatch(error.message, /API token/)
			return true
		},
	)

	const overloaded = respondWith(503, {
		error: {
			code: 'execution_context_unavailable',
			message:
				'The execution context session is temporarily overloaded and could not validate this hop (session_overloaded).',
		},
	})
	await assert.rejects(
		() =>
			callCapabilityProxy({
				apiUrl: 'https://api.kody.codes',
				token,
				path: ['packageStorageSql'],
				args: [],
				fetchFn: overloaded.fetchFn,
			}),
		(error: Error) => {
			assert.match(error.message, /session_overloaded/)
			assert.doesNotMatch(error.message, /Internal error/)
			return true
		},
	)
})

test('openCapabilityProxySession explains a refused token in one line plus a fix command', async () => {
	const { fetchFn } = respondWith(403, {
		error: { code: 'forbidden', message: 'token cannot execute' },
	})
	await assert.rejects(
		() =>
			openCapabilityProxySession({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn,
			}),
		(error: Error) => {
			const lines = error.message.split('\n')
			assert.equal(lines.length, 2)
			assert.equal(
				lines[0],
				'The API token is not allowed to use CapabilityProxy (forbidden): token cannot execute.',
			)
			assert.match(lines[1] ?? '', /^Fix: /)
			assert.match(lines[1] ?? '', /cliCredentialBootstrap/)
			assert.match(lines[1] ?? '', /cli_command/)
			assert.match(lines[1] ?? '', /never ask a human to paste a token/)
			assert.match(lines[1] ?? '', /kody login/)
			assert.match(lines[1] ?? '', /KODY_API_TOKEN/)
			return true
		},
	)
})

test('proxy session refusals explain how to fix the reported problem without disclosing the token', async () => {
	for (const [status, body, guidance] of [
		[
			403,
			{ error: { code: 'feature_disabled', message: 'local-execute is off' } },
			/feature_disabled[\s\S]*feature flag `local-execute`/,
		],
		[
			403,
			{
				error: {
					code: 'insufficient_scope',
					message: 'need local-execute',
					details: { required_scope: 'local-execute' },
				},
			},
			/insufficient_scope[\s\S]*local-execute[\s\S]*cliCredentialBootstrap[\s\S]*tokenCreate[\s\S]*KODY_API_TOKEN/,
		],
		[
			404,
			null,
			/CapabilityProxy was not found at https:\/\/api\.kody\.codes\/v1\/capability-proxy\/session/,
		],
	] as const) {
		const { fetchFn } = respondWith(status, body)
		await assert.rejects(
			() =>
				openCapabilityProxySession({
					apiUrl: 'https://api.kody.codes',
					token,
					fetchFn,
				}),
			(error: Error) => {
				assert.match(error.message, guidance)
				assert.equal(error.message.includes(token), false)
				return true
			},
		)
	}
})

test('openCapabilityProxySession reports unreachable APIs with the network cause', async () => {
	const fetchFn = (async () => {
		throw new TypeError('fetch failed', {
			cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
		})
	}) as typeof fetch
	await assert.rejects(
		() =>
			openCapabilityProxySession({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn,
			}),
		/Could not reach the Kody API at https:\/\/api\.kody\.codes \(fetch failed: ECONNREFUSED\)\. The request was not sent/,
	)
})

test('assertTokenSafeApiUrl allows https and loopback http only', () => {
	assert.doesNotThrow(() => assertTokenSafeApiUrl('https://api.kody.codes'))
	assert.doesNotThrow(() => assertTokenSafeApiUrl('http://localhost:8787'))
	assert.doesNotThrow(() => assertTokenSafeApiUrl('http://127.0.0.1:8787/api'))
	assert.doesNotThrow(() => assertTokenSafeApiUrl('http://[::1]:8787'))
	assert.throws(
		() => assertTokenSafeApiUrl('http://api.kody.codes'),
		/Refusing to send the API token/,
	)
	assert.throws(
		() => assertTokenSafeApiUrl('not a url'),
		/Invalid Kody API URL/,
	)
})

test('callCapabilityProxy posts the runtime path, args, and conversation id', async () => {
	const { fetchFn, requests } = respondWith(200, { result: { sent: true } })
	const result = await callCapabilityProxy({
		apiUrl: 'https://api.kody.codes',
		token,
		fetchFn,
		path: ['kody', 'mcp', 'home', 'lights_on'],
		args: [{ room: 'office' }],
		conversationId: 'conv-1',
	})
	assert.deepEqual(result, { sent: true })
	assert.equal(requests[0]?.method, 'POST')
	assert.equal(
		requests[0]?.url,
		'https://api.kody.codes/v1/capability-proxy/call',
	)
	assert.equal(requests[0]?.headers.get('authorization'), `Bearer ${token}`)
	assert.deepEqual(JSON.parse(requests[0]?.body ?? ''), {
		path: ['kody', 'mcp', 'home', 'lights_on'],
		args: [{ room: 'office' }],
		conversationId: 'conv-1',
	})
})

test('callCapabilityProxy sends credentials as a top-level field outside args', async () => {
	const { fetchFn, requests } = respondWith(200, { result: { ok: true } })
	await callCapabilityProxy({
		apiUrl: 'https://api.kody.codes',
		token,
		fetchFn,
		path: ['kody', 'credentialClientOpen'],
		args: [{ key: 'github' }],
		credentials: { github: 'work' },
	})
	assert.deepEqual(JSON.parse(requests[0]?.body ?? ''), {
		path: ['kody', 'credentialClientOpen'],
		args: [{ key: 'github' }],
		credentials: { github: 'work' },
	})
})

test('checkCredentialCallMap preflights picks and surfaces structured failures', async () => {
	const ok = respondWith(200, {
		result: { ok: true, value: { warnings: ['unknown key'] } },
	})
	assert.deepEqual(
		await checkCredentialCallMap({
			apiUrl: 'https://api.kody.codes',
			token,
			fetchFn: ok.fetchFn,
			credentials: { github: 'work' },
		}),
		{ warnings: ['unknown key'] },
	)
	assert.deepEqual(JSON.parse(ok.requests[0]?.body ?? ''), {
		path: ['kody', 'credentialClientCheck'],
		args: [{}],
		credentials: { github: 'work' },
	})

	const fail = respondWith(200, {
		result: {
			ok: false,
			error: { code: 'credential_not_found', message: 'No match.' },
		},
	})
	await assert.rejects(
		() =>
			checkCredentialCallMap({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn: fail.fetchFn,
				credentials: { github: 'missing' },
			}),
		(error: Error & { code?: string | null }) => {
			assert.match(error.message, /^credential_not_found: No match\./)
			assert.equal(error.code, 'credential_not_found')
			return true
		},
	)

	const withRetry = respondWith(200, {
		result: {
			ok: false,
			error: {
				code: 'credential_ambiguous',
				message: 'Several match.',
				retryWith: [
					{ credentials: { github: { name: 'work', scope: 'org' } } },
				],
			},
		},
	})
	await assert.rejects(
		() =>
			checkCredentialCallMap({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn: withRetry.fetchFn,
				credentials: { github: 'a' },
			}),
		/credential_ambiguous: Several match\.[\s\S]*retry: --credential github=org:work/,
	)
})

test('checkCredentialCallMap checks picks in the selected org', async () => {
	const ok = respondWith(200, { result: { ok: true, value: {} } })
	await checkCredentialCallMap({
		apiUrl: 'https://api.kody.codes',
		token,
		fetchFn: ok.fetchFn,
		org: 'team',
		credentials: { youtube: 'channel' },
	})
	assert.equal(
		new URL(ok.requests[0]?.url ?? '').searchParams.get('org'),
		'team',
	)
})

test('callCapabilityProxy reports the operation and UTF-8 request bytes on a payload rejection', async () => {
	const { fetchFn, requests } = respondWith(413, {
		error: {
			code: 'payload_too_large',
			message: 'Request body exceeds 5242880 bytes.',
		},
	})
	await assert.rejects(
		() =>
			callCapabilityProxy({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn,
				path: ['kody', 'packageStorageSet'],
				args: [{ value: 'é🙂' }],
				conversationId: 'conversation',
			}),
		(error: unknown) => {
			assert.ok(error instanceof CapabilityProxyError)
			const body = requests[0]?.body ?? ''
			assert.ok(Buffer.byteLength(body) > body.length)
			assert.equal(error.status, 413)
			assert.equal(error.code, 'payload_too_large')
			assert.equal(
				error.message,
				`kody.packageStorageSet sent a ${Buffer.byteLength(body)}-byte request. Request body exceeds 5242880 bytes.`,
			)
			return true
		},
	)
})

test('callCapabilityProxy surfaces capability errors from string or object bodies', async () => {
	for (const body of [
		{ error: 'Unknown capability' },
		{ error: { code: 'x', message: 'Unknown capability' } },
	]) {
		const { fetchFn } = respondWith(200, body)
		await assert.rejects(
			() =>
				callCapabilityProxy({
					apiUrl: 'https://api.kody.codes',
					token,
					fetchFn,
					path: ['kody', 'nope'],
					args: [],
				}),
			/Unknown capability/,
		)
	}
	const forbidden = respondWith(403, {
		error: {
			code: 'capability_denied',
			message: 'emailSend needs a verified destination',
		},
	})
	await assert.rejects(
		() =>
			callCapabilityProxy({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn: forbidden.fetchFn,
				path: ['kody', 'emailSend'],
				args: [{}],
			}),
		(error: Error) =>
			error.message === 'emailSend needs a verified destination',
	)
	const missingScope = respondWith(403, {
		error: {
			code: 'insufficient_scope',
			message: 'emailSend is not granted',
			details: { required_scopes: ['email:send'] },
		},
	})
	await assert.rejects(
		() =>
			callCapabilityProxy({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn: missingScope.fetchFn,
				path: ['kody', 'emailSend'],
				args: [{}],
			}),
		/insufficient_scope[\s\S]*email:send[\s\S]*cliCredentialBootstrap[\s\S]*tokenCreate/,
	)
	const { fetchFn } = respondWith(422, {
		error: { code: 'invalid_args', message: 'to is required' },
	})
	await assert.rejects(
		() =>
			callCapabilityProxy({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn,
				path: ['kody', 'emailSend'],
				args: [{}],
			}),
		/to is required/,
	)
})

async function withDelayedHeadersServer(
	delayMs: number,
	run: (
		apiUrl: string,
		seen: Array<{ url: string; authorization: string | null }>,
	) => Promise<void>,
) {
	const seen: Array<{ url: string; authorization: string | null }> = []
	const server = createServer((request, response) => {
		seen.push({
			url: request.url ?? '',
			authorization: request.headers.authorization ?? null,
		})
		request.resume()
		setTimeout(() => {
			response.writeHead(200, { 'content-type': 'application/json' })
			response.end(JSON.stringify({ result: { ok: true } }))
		}, delayMs)
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	try {
		await run(`http://127.0.0.1:${port}`, seen)
	} finally {
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	}
}

test('CapabilityProxy HTTP timeouts outlast the 5-minute gateway deadline plus overhead', () => {
	// Node's global fetch defaults headersTimeout to 300s, the same as the deadline.
	assert.ok(
		capabilityProxyHttpTimeoutMs >= capabilityProxyGatewayDeadlineMs + 60_000,
	)
})

test('KODY_CAPABILITY_PROXY_TIMEOUT_MS overrides the CapabilityProxy idle limit', () => {
	assert.equal(capabilityProxyTimeoutMs({}), capabilityProxyHttpTimeoutMs)
	assert.equal(
		capabilityProxyTimeoutMs({ [capabilityProxyTimeoutEnvVar]: ' ' }),
		capabilityProxyHttpTimeoutMs,
	)
	assert.equal(
		capabilityProxyTimeoutMs({ [capabilityProxyTimeoutEnvVar]: '1800000' }),
		1_800_000,
	)
	for (const bad of ['0', '-5', '1.5', 'ten']) {
		assert.throws(
			() => capabilityProxyTimeoutMs({ [capabilityProxyTimeoutEnvVar]: bad }),
			/KODY_CAPABILITY_PROXY_TIMEOUT_MS must be a whole number/,
		)
	}
})

test('createCapabilityProxyFetch reads KODY_CAPABILITY_PROXY_TIMEOUT_MS', async () => {
	const previous = process.env[capabilityProxyTimeoutEnvVar]
	process.env[capabilityProxyTimeoutEnvVar] = '1000'
	try {
		await withDelayedHeadersServer(2_500, async (apiUrl) => {
			await assert.rejects(
				() =>
					callCapabilityProxy({
						apiUrl,
						token,
						fetchFn: createCapabilityProxyFetch({ useEnvProxy: false }),
						path: ['kody', 'emailSend'],
						args: [{}],
					}),
				/sent nothing for 1000ms/,
			)
		})
	} finally {
		if (previous === undefined) delete process.env[capabilityProxyTimeoutEnvVar]
		else process.env[capabilityProxyTimeoutEnvVar] = previous
	}
})

test('the CapabilityProxy sender governs how long a call waits for headers', async () => {
	await withDelayedHeadersServer(2_500, async (apiUrl) => {
		const call = (timeoutMs: number) =>
			callCapabilityProxy({
				apiUrl,
				token,
				fetchFn: createCapabilityProxyFetch({ timeoutMs, useEnvProxy: false }),
				path: ['kody', 'emailSend'],
				args: [{}],
			})
		await assert.rejects(
			() => call(1_000),
			(error: unknown) => {
				assert.ok(error instanceof CapabilityProxyError)
				assert.equal(error.code, 'capability_proxy_timeout')
				assert.equal(error.sent, 'unknown')
				assert.doesNotMatch(error.message, /Could not reach/)
				assert.match(error.message, /sent nothing for 1000ms/)
				assert.match(error.message, /may still be running/)
				assert.match(error.message, /KODY_CAPABILITY_PROXY_TIMEOUT_MS=<ms>/)
				return true
			},
		)
		assert.deepEqual(await call(10_000), { ok: true })
	})
})

test('CapabilityProxy connect timeout fails closed before the idle timer', async (t) => {
	// Return a local pending socket that never finishes connecting so the connect
	// timer fires deterministically without host routing or external traffic.
	const pendingSockets: Array<Socket> = []
	t.mock.method(HttpAgent.prototype, 'createConnection', () => {
		const socket = new Socket()
		Object.defineProperty(socket, 'connecting', {
			configurable: true,
			writable: true,
			value: true,
		})
		pendingSockets.push(socket)
		return socket
	})
	try {
		await assert.rejects(
			() =>
				callCapabilityProxy({
					apiUrl: 'http://127.0.0.1:9',
					token,
					fetchFn: createCapabilityProxyFetch({
						timeoutMs: 60_000,
						connectTimeoutMs: 200,
						useEnvProxy: false,
					}),
					path: ['kody', 'emailSend'],
					args: [{}],
				}),
			/Could not reach the Kody API[\s\S]*did not connect within 200ms/,
		)
		assert.equal(pendingSockets.length, 1)
		assert.equal(pendingSockets[0]?.destroyed, true)
	} finally {
		for (const socket of pendingSockets) socket.destroy()
	}
})

test('CapabilityProxy HTTPS connect timeout covers TLS, not only TCP', async () => {
	// Accept TCP then never complete the handshake so secureConnect never fires.
	const accepted: Array<ReturnType<typeof connect>> = []
	const server = createTcpServer((socket) => {
		accepted.push(socket)
		socket.on('error', () => {})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	try {
		await assert.rejects(
			() =>
				callCapabilityProxy({
					apiUrl: `https://127.0.0.1:${port}`,
					token,
					fetchFn: createCapabilityProxyFetch({
						timeoutMs: 60_000,
						connectTimeoutMs: 300,
						useEnvProxy: false,
					}),
					path: ['kody', 'emailSend'],
					args: [{}],
				}),
			/Could not reach the Kody API[\s\S]*did not connect within 300ms/,
		)
	} finally {
		for (const socket of accepted) socket.destroy()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	}
})

test('the CapabilityProxy sender reuses one connection across session and calls', async () => {
	const sockets = new Set<string>()
	const server = createServer((request, response) => {
		sockets.add(`${request.socket.remoteAddress}:${request.socket.remotePort}`)
		request.resume()
		response.writeHead(200, { 'content-type': 'application/json' })
		response.end(JSON.stringify({ result: { ok: true } }))
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	try {
		const client = {
			apiUrl: `http://127.0.0.1:${port}`,
			token,
			fetchFn: createCapabilityProxyFetch({ useEnvProxy: false }),
		}
		await openCapabilityProxySession(client)
		await callCapabilityProxy({
			...client,
			path: ['kody', 'emailSend'],
			args: [{}],
		})
		await callCapabilityProxy({
			...client,
			path: ['kody', 'emailSend'],
			args: [{}],
		})
		assert.equal(sockets.size, 1)
	} finally {
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	}
})

test('the CapabilityProxy sender honors an AbortSignal', async () => {
	await withDelayedHeadersServer(5_000, async (apiUrl) => {
		const controller = new AbortController()
		setTimeout(() => controller.abort(), 50)
		await assert.rejects(
			() =>
				callCapabilityProxy({
					apiUrl,
					token,
					fetchFn: createCapabilityProxyFetch({ useEnvProxy: false }),
					signal: controller.signal,
					path: ['kody', 'emailSend'],
					args: [{}],
				}),
			/Could not reach the Kody API[\s\S]*aborted/,
		)
	})
})

test('callCapabilityProxy reaches a real server through the default node:http sender', async () => {
	await withProxyEnv({}, async () => {
		await withDelayedHeadersServer(0, async (apiUrl, seen) => {
			const result = await callCapabilityProxy({
				apiUrl,
				token,
				path: ['kody', 'emailSend'],
				args: [{}],
			})
			assert.deepEqual(result, { ok: true })
			assert.equal(seen[0]?.url, '/v1/capability-proxy/call')
			assert.equal(seen[0]?.authorization, `Bearer ${token}`)
		})
	})
})

test("nodeUsesEnvProxy mirrors Node's NODE_USE_ENV_PROXY / --use-env-proxy opt-in", async () => {
	assert.equal(nodeUsesEnvProxy({}, []), false)
	assert.equal(
		nodeUsesEnvProxy({ HTTPS_PROXY: 'http://proxy.test:8080' }, []),
		false,
	)
	assert.equal(nodeUsesEnvProxy({ NODE_USE_ENV_PROXY: '1' }, []), true)
	assert.equal(nodeUsesEnvProxy({}, ['--use-env-proxy']), true)
	assert.equal(
		nodeUsesEnvProxy(
			{ NODE_OPTIONS: '--max-old-space-size=4096 --use-env-proxy' },
			[],
		),
		true,
	)
})

test('nodeAgentHonorsEnvProxy names the Node releases that ship http.Agent proxyEnv', () => {
	assert.equal(nodeAgentHonorsEnvProxy('22.20.0'), false)
	assert.equal(nodeAgentHonorsEnvProxy('22.21.0'), true)
	assert.equal(nodeAgentHonorsEnvProxy('24.4.1'), false)
	assert.equal(nodeAgentHonorsEnvProxy('24.5.0'), true)
	assert.equal(nodeAgentHonorsEnvProxy('23.11.0'), false)
	assert.equal(nodeAgentHonorsEnvProxy('26.0.0'), true)
	assert.equal(
		nodeAgentHonorsEnvProxy(),
		nodeAgentHonorsEnvProxy(process.versions.node),
	)
})

test('with env proxy enabled on older Node, createCapabilityProxyFetch fails closed', () => {
	if (nodeAgentHonorsEnvProxy()) return
	assert.throws(
		() => createCapabilityProxyFetch({ useEnvProxy: true }),
		/Upgrade Node or unset NODE_USE_ENV_PROXY/i,
	)
})

const proxyEnvKeys = [
	'HTTP_PROXY',
	'http_proxy',
	'HTTPS_PROXY',
	'https_proxy',
	'NO_PROXY',
	'no_proxy',
] as const

type ProxyEnvKey = (typeof proxyEnvKeys)[number]

async function withProxyEnv(
	overrides: Partial<Record<ProxyEnvKey, string | undefined>>,
	run: () => Promise<void>,
): Promise<void> {
	const previous = new Map<ProxyEnvKey, string | undefined>(
		proxyEnvKeys.map((key) => [key, process.env[key]]),
	)
	try {
		for (const key of proxyEnvKeys) {
			delete process.env[key]
		}
		for (const [key, value] of Object.entries(overrides)) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
		await run()
	} finally {
		for (const [key, value] of previous) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
	}
}

async function withLocalHttpProxy(
	apiUrl: string,
	run: (input: { proxyUrl: string; proxied: Array<string> }) => Promise<void>,
): Promise<void> {
	const proxied: Array<string> = []
	const proxy = createServer((request, response) => {
		proxied.push(`${request.method} ${request.url}`)
		// Node's env-proxy Agent forwards plain-http targets as absolute-URI requests.
		const target = new URL(request.url ?? '', 'http://invalid')
		if (target.origin !== apiUrl) {
			response.writeHead(502).end()
			return
		}
		const upstream = httpRequest(
			target,
			{ agent: false, method: request.method, headers: request.headers },
			(res) => {
				response.writeHead(res.statusCode ?? 502, res.headers)
				res.pipe(response)
			},
		)
		upstream.on('error', () => response.writeHead(502).end())
		request.pipe(upstream)
	})
	proxy.on('connect', (request, clientSocket, head) => {
		proxied.push(`CONNECT ${request.url}`)
		const { hostname: host, port, host: expected } = new URL(apiUrl)
		if (request.url !== expected) {
			clientSocket.destroy()
			return
		}
		const upstream = connect(Number(port), host, () => {
			clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
			upstream.write(head)
			upstream.pipe(clientSocket)
			clientSocket.pipe(upstream)
		})
		upstream.on('error', () => clientSocket.destroy())
		clientSocket.on('error', () => upstream.destroy())
	})
	await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
	const { port } = proxy.address() as AddressInfo
	try {
		await run({ proxyUrl: `http://127.0.0.1:${port}`, proxied })
	} finally {
		proxy.closeAllConnections()
		await new Promise<void>((resolve) => proxy.close(() => resolve()))
	}
}

test('with env proxy enabled, CapabilityProxy calls go through HTTP_PROXY', async () => {
	if (!nodeAgentHonorsEnvProxy()) return
	await withDelayedHeadersServer(0, async (apiUrl, seen) => {
		await withLocalHttpProxy(apiUrl, async ({ proxyUrl, proxied }) => {
			await withProxyEnv({ HTTP_PROXY: proxyUrl }, async () => {
				const fetchFn = createCapabilityProxyFetch({
					timeoutMs: 5_000,
					useEnvProxy: true,
				})
				const result = await callCapabilityProxy({
					apiUrl,
					token,
					fetchFn,
					path: ['kody', 'emailSend'],
					args: [{}],
				})
				assert.deepEqual(result, { ok: true })
				assert.equal(proxied.length, 1)
				assert.match(
					proxied[0] ?? '',
					new RegExp(
						`^(CONNECT ${new URL(apiUrl).host}|POST ${apiUrl}/v1/capability-proxy/call)$`,
					),
				)
				assert.equal(seen[0]?.url, '/v1/capability-proxy/call')
			})
		})
	})
})

test('env proxy test isolation clears and restores both uppercase and lowercase proxy variables', async () => {
	if (!nodeAgentHonorsEnvProxy()) return
	const inherited: Record<ProxyEnvKey, string> = {
		HTTP_PROXY: 'http://127.0.0.1:1',
		http_proxy: 'http://127.0.0.1:2',
		HTTPS_PROXY: 'http://127.0.0.1:3',
		https_proxy: 'http://127.0.0.1:4',
		NO_PROXY: '127.0.0.1,localhost',
		no_proxy: '127.0.0.1,localhost',
	}
	await withProxyEnv(inherited, async () => {
		await withDelayedHeadersServer(0, async (apiUrl, seen) => {
			await withLocalHttpProxy(apiUrl, async ({ proxyUrl, proxied }) => {
				await withProxyEnv({ HTTP_PROXY: proxyUrl }, async () => {
					for (const key of proxyEnvKeys) {
						if (key === 'HTTP_PROXY') assert.equal(process.env[key], proxyUrl)
						else assert.equal(process.env[key], undefined)
					}
					const fetchFn = createCapabilityProxyFetch({
						timeoutMs: 5_000,
						useEnvProxy: true,
					})
					const result = await callCapabilityProxy({
						apiUrl,
						token,
						fetchFn,
						path: ['kody', 'emailSend'],
						args: [{}],
					})
					assert.deepEqual(result, { ok: true })
					assert.equal(proxied.length, 1)
					assert.equal(seen[0]?.url, '/v1/capability-proxy/call')
				})
			})
		})
		for (const key of proxyEnvKeys) {
			assert.equal(process.env[key], inherited[key])
		}

		await assert.rejects(
			withProxyEnv({ http_proxy: 'http://127.0.0.1:9' }, async () => {
				throw new Error('simulated proxy test failure')
			}),
			/simulated proxy test failure/,
		)
		for (const key of proxyEnvKeys) {
			assert.equal(process.env[key], inherited[key])
		}
	})
})

test('callCapabilityProxy reports a profile denial without a re-mint hint', async () => {
	const serverMessage =
		'Profile "helper" was not granted secret:use on credential "notes-api-key".'
	for (const error of [
		{
			code: 'profile_grant',
			message: serverMessage,
			details: { required_permission: 'secret:use', denial: 'profile_grant' },
		},
		// Older servers sent profile denials as insufficient_scope.
		{
			code: 'insufficient_scope',
			message: serverMessage,
			details: { required_permission: 'secret:use', denial: 'profile_grant' },
		},
	]) {
		const { fetchFn } = respondWith(403, { error })
		await assert.rejects(
			() =>
				callCapabilityProxy({
					apiUrl: 'https://api.kody.codes',
					token,
					fetchFn,
					path: ['kody', 'secretUse'],
					args: [{}],
				}),
			(thrown: Error) => {
				assert.match(thrown.message, /^Kody returned profile_grant: /)
				assert.match(thrown.message, /Profile "helper" was not granted/)
				assert.match(thrown.message, /credential "notes-api-key"/)
				assert.doesNotMatch(thrown.message, /token is missing/)
				assert.doesNotMatch(thrown.message, /cliCredentialBootstrap/)
				return true
			},
		)
	}
})

test('callCapabilityProxy does not suggest a grant for an inactive profile', async () => {
	const { fetchFn } = respondWith(403, {
		error: {
			code: 'profile_inactive',
			message: 'Profile "helper" is revoked, so it cannot use secret:use.',
			details: {
				required_permission: 'secret:use',
				denial: 'profile_inactive',
			},
		},
	})
	await assert.rejects(
		() =>
			callCapabilityProxy({
				apiUrl: 'https://api.kody.codes',
				token,
				fetchFn,
				path: ['kody', 'secretUse'],
				args: [{}],
			}),
		(thrown: Error) => {
			assert.match(thrown.message, /^Kody returned profile_inactive: /)
			assert.match(thrown.message, /active profile/)
			assert.doesNotMatch(thrown.message, /has to grant it/)
			return true
		},
	)
})

test('autoSelectFamily attempt timeout survives a 650ms stall on the first address with a dead second address for both CapabilityProxy and global fetch', async (t) => {
	const server = createServer((request, response) => {
		request.resume()
		response.writeHead(200, { 'content-type': 'application/json' })
		response.end(JSON.stringify({ result: { ok: true } }))
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	const previousAttemptTimeout = getDefaultAutoSelectFamilyAttemptTimeout()
	const originalSocketConnect = Socket.prototype.connect

	const stallOnce = () => {
		let stalled = false
		return (socket: Socket) => {
			socket.on('connectionAttempt', () => {
				if (stalled) return
				stalled = true
				// Block after connectionAttempt so Node's per-address timer is already armed.
				process.nextTick(() => {
					const until = Date.now() + 650
					while (Date.now() < until) {}
				})
			})
		}
	}

	let attachStall = stallOnce()
	Socket.prototype.connect = function patchedConnect(...args: Array<unknown>) {
		const opts = (Array.isArray(args[0]) ? args[0][0] : args[0]) as Record<
			string,
			unknown
		> | null
		if (
			opts &&
			typeof opts === 'object' &&
			opts.host === 'kody-autoselect.test'
		) {
			opts.lookup = (
				_host: string,
				lookupOpts: unknown,
				cb?: (...cbArgs: Array<unknown>) => void,
			) => {
				const callback =
					typeof lookupOpts === 'function'
						? (lookupOpts as (...cbArgs: Array<unknown>) => void)
						: cb!
				setImmediate(() => {
					callback(null, [
						{ address: '127.0.0.1', family: 4 },
						{ address: '192.0.2.1', family: 4 },
					])
				})
			}
			attachStall(this)
		}
		return originalSocketConnect.apply(
			this,
			args as Parameters<typeof originalSocketConnect>,
		)
	}

	t.after(async () => {
		Socket.prototype.connect = originalSocketConnect
		setDefaultAutoSelectFamilyAttemptTimeout(previousAttemptTimeout)
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	})

	// 1. Reproduce the failing case with Node's default 500ms per-attempt cap.
	setDefaultAutoSelectFamilyAttemptTimeout(500)
	attachStall = stallOnce()
	await assert.rejects(
		() =>
			new Promise<void>((resolve, reject) => {
				const agent = new HttpAgent({ keepAlive: true })
				const req = httpRequest(
					{
						hostname: 'kody-autoselect.test',
						port,
						path: '/v1/local-execute/package-graph',
						agent,
					},
					(res) => {
						res.resume()
						res.on('end', () => {
							clearTimeout(timer)
							agent.destroy()
							resolve()
						})
					},
				)
				const timer = setTimeout(() => {
					req.destroy(new Error('did not connect within 1200ms'))
				}, 1_200)
				req.on('error', (error) => {
					clearTimeout(timer)
					agent.destroy()
					reject(error)
				})
				req.end()
			}),
		/did not connect within 1200ms/,
	)

	// 2. CapabilityProxy raises the shared default to 2500ms, so the same 650ms stall succeeds.
	setDefaultAutoSelectFamilyAttemptTimeout(500)
	attachStall = stallOnce()
	const proxyFetch = createCapabilityProxyFetch({
		connectTimeoutMs: 2_000,
		useEnvProxy: false,
	})
	const proxyResult = await callCapabilityProxy({
		apiUrl: `http://kody-autoselect.test:${port}`,
		token,
		fetchFn: proxyFetch,
		path: ['kody', 'ping'],
		args: [],
	})
	assert.deepEqual(proxyResult, { ok: true })
	assert.equal(getDefaultAutoSelectFamilyAttemptTimeout(), 2_500)

	// 3. Global fetch (undici) inherits the same shared default and also succeeds.
	attachStall = stallOnce()
	const globalRes = await fetch(`http://kody-autoselect.test:${port}/ping`, {
		signal: AbortSignal.timeout(2_000),
	})
	assert.equal(globalRes.status, 200)
	await globalRes.text()
})

test('CapabilityProxy connect timeout names tried IPv4 and IPv6 addresses and gives IPv6/IPv4 advice', async (t) => {
	const pendingSockets: Array<Socket> = []
	t.mock.method(HttpAgent.prototype, 'createConnection', () => {
		const socket = new Socket()
		Object.defineProperty(socket, 'connecting', {
			configurable: true,
			writable: true,
			value: true,
		})
		setImmediate(() => {
			socket.emit('connectionAttempt', '192.0.2.1', 443, 4)
			socket.emit('connectionAttempt', '2001:db8::1', 443, 6)
		})
		pendingSockets.push(socket)
		return socket
	})
	try {
		await assert.rejects(
			() =>
				callCapabilityProxy({
					apiUrl: 'http://127.0.0.1:9',
					token,
					fetchFn: createCapabilityProxyFetch({
						timeoutMs: 60_000,
						connectTimeoutMs: 200,
						useEnvProxy: false,
					}),
					path: ['kody', 'emailSend'],
					args: [{}],
				}),
			(error: Error) => {
				assert.match(error.message, /did not connect within 200ms/)
				assert.match(
					error.message,
					/tried 192\.0\.2\.1 \(IPv4\), 2001:db8::1 \(IPv6\)/,
				)
				assert.match(error.message, /Both IPv4 and IPv6 addresses were tried/)
				assert.match(error.message, /The request was not sent/)
				return true
			},
		)
	} finally {
		for (const socket of pendingSockets) socket.destroy()
	}
})
