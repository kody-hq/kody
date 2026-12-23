import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { expect, test, vi } from 'vitest'
import {
	d1OverloadHeaderValue,
	transientOverloadHeader,
} from '@kody-internal/shared/d1-retry.ts'
import {
	runPackageProbes,
	SavedPackageProbeError,
} from './deploy-package-probe.ts'

const config = {
	mcpOrigin: 'https://mcp.example.test',
	apiOrigin: 'https://api.example.test',
	mcpToken: 'fake-mcp-token',
	apiToken: 'fake-api-token',
	packageImport: 'kody:@synthetic/probe',
}

test('requires the saved package result on both lanes', async () => {
	const calls: Array<string> = []
	await expect(
		runPackageProbes(config, {
			async mcp(input, code) {
				expect(input.mcpOrigin).toBe(config.mcpOrigin)
				expect(code).toContain(JSON.stringify(config.packageImport))
				calls.push('mcp')
				return 'kody-deploy-probe-import-ok'
			},
			async api(input, code) {
				expect(input.apiOrigin).toBe(config.apiOrigin)
				expect(code).toContain(JSON.stringify(config.packageImport))
				calls.push('api')
				return 'kody-deploy-probe-import-ok'
			},
		}),
	).resolves.toBeUndefined()
	expect(calls).toEqual(['mcp', 'api'])
})

test('selects the synthetic org for a user-owned API token', async () => {
	const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
		const url = new URL(String(input))
		if (url.pathname === '/v1/execute') {
			expect(url.searchParams.get('org')).toBe('synthetic')
		}
		return new Response(null, { status: 401 })
	})
	vi.stubGlobal('fetch', fetch)
	try {
		await expect(
			runPackageProbes({ ...config, apiOrg: 'synthetic' }),
		).rejects.toThrow('Saved-package probe failed')
		expect(
			fetch.mock.calls.some(
				([url]) =>
					String(url) === 'https://api.example.test/v1/execute?org=synthetic',
			),
		).toBe(true)
	} finally {
		vi.unstubAllGlobals()
	}
})

test('fails closed without forwarding upstream errors or package names', async () => {
	let caught: unknown
	try {
		await runPackageProbes(config, {
			async mcp() {
				throw new Error(
					`${config.packageImport} ${config.mcpToken} secret-upstream-body`,
				)
			},
			async api() {
				return { inProgress: true }
			},
		})
	} catch (error) {
		caught = error
	}
	expect(caught).toBeInstanceOf(SavedPackageProbeError)
	const probeError = caught as SavedPackageProbeError
	expect(probeError.message).toBe(
		'Saved-package probe failed: MCP execute (transport_error); public API execute (unexpected_result, result=in_progress).',
	)
	expect(probeError.failures).toEqual([
		{
			lane: 'MCP execute',
			category: 'transport_error',
			transientD1Overload: false,
		},
		{
			lane: 'public API execute',
			category: 'unexpected_result',
			resultKind: 'in_progress',
			transientD1Overload: false,
		},
	])
	const serialized = JSON.stringify({
		message: probeError.message,
		failures: probeError.failures,
	})
	expect(serialized).not.toContain(config.packageImport)
	expect(serialized).not.toContain(config.mcpToken)
	expect(serialized).not.toContain('secret-upstream-body')
})

test('captures sanitized MCP HTTP phase, status, and correlation ID without leaking bodies', async () => {
	vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
		const path = new URL(String(input)).pathname
		if (path === '/mcp') {
			return new Response(
				`upstream body ${config.packageImport} ${config.mcpToken}`,
				{
					status: 502,
					headers: { 'cf-ray': '8f1234abcd567890-DEN' },
				},
			)
		}
		return Response.json({
			structuredContent: { result: 'kody-deploy-probe-import-ok' },
		})
	})
	try {
		let caught: unknown
		try {
			await runPackageProbes(config)
		} catch (error) {
			caught = error
		}
		expect(caught).toBeInstanceOf(SavedPackageProbeError)
		const probeError = caught as SavedPackageProbeError
		expect(probeError.message).toBe(
			'Saved-package probe failed: MCP execute (connect, http_error, status=502, correlationId=8f1234abcd567890-DEN).',
		)
		expect(probeError.failures).toEqual([
			{
				lane: 'MCP execute',
				category: 'http_error',
				phase: 'connect',
				httpStatus: 502,
				correlationId: '8f1234abcd567890-DEN',
				transientD1Overload: false,
			},
		])
		expect(probeError.message).not.toContain(config.packageImport)
		expect(probeError.message).not.toContain(config.mcpToken)
	} finally {
		vi.unstubAllGlobals()
	}
})

test('classifies MCP error codes, timeouts, and rejects unsafe correlation headers', async () => {
	await expect(
		runPackageProbes(config, {
			async mcp() {
				throw new McpError(
					ErrorCode.RequestTimeout,
					`timed out on ${config.packageImport}`,
				)
			},
			async api() {
				throw new McpError(ErrorCode.InternalError, 'internal detail')
			},
		}),
	).rejects.toMatchObject({
		message:
			'Saved-package probe failed: MCP execute (timeout, mcpCode=-32001); public API execute (mcp_error, mcpCode=-32603).',
		failures: [
			{
				lane: 'MCP execute',
				category: 'timeout',
				mcpErrorCode: ErrorCode.RequestTimeout,
				transientD1Overload: false,
			},
			{
				lane: 'public API execute',
				category: 'mcp_error',
				mcpErrorCode: ErrorCode.InternalError,
				transientD1Overload: false,
			},
		],
	})

	vi.stubGlobal('fetch', async () => {
		return new Response('private body', {
			status: 500,
			headers: { 'x-request-id': 'unsafe header with spaces' },
		})
	})
	try {
		await expect(runPackageProbes(config)).rejects.toMatchObject({
			failures: [
				{
					lane: 'MCP execute',
					category: 'http_error',
					phase: 'connect',
					httpStatus: 500,
					correlationId: undefined,
					transientD1Overload: false,
				},
				{
					lane: 'public API execute',
					category: 'http_error',
					phase: 'request',
					httpStatus: 500,
					correlationId: undefined,
					transientD1Overload: false,
				},
			],
		})
	} finally {
		vi.unstubAllGlobals()
	}
})

test.each([
	{
		status: 503,
		marker: d1OverloadHeaderValue,
		category: 'transient_d1_overload',
		transientD1Overload: true,
		retryAfterSeconds: 15,
	},
	{
		status: 503,
		marker: null,
		category: 'http_error',
		transientD1Overload: false,
		retryAfterSeconds: undefined,
	},
	{
		status: 500,
		marker: d1OverloadHeaderValue,
		category: 'http_error',
		transientD1Overload: false,
		retryAfterSeconds: undefined,
	},
])(
	'classifies API probe failure only for a marked 503: %j',
	async ({
		status,
		marker,
		category,
		transientD1Overload,
		retryAfterSeconds,
	}) => {
		const headers = new Headers({ 'Retry-After': '300' })
		if (marker) headers.set(transientOverloadHeader, marker)
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
			new URL(String(input)).pathname === '/mcp'
				? new Response('private upstream detail', {
						status: 503,
						headers: {
							[transientOverloadHeader]: d1OverloadHeaderValue,
							'Retry-After': '5',
						},
					})
				: new Response('private upstream detail', { status, headers }),
		)
		try {
			await expect(runPackageProbes(config)).rejects.toMatchObject({
				message: `Saved-package probe failed: MCP execute (connect, transient_d1_overload, status=503); public API execute (request, ${category}, status=${status}).`,
				failures: [
					{
						lane: 'MCP execute',
						category: 'transient_d1_overload',
						phase: 'connect',
						httpStatus: 503,
						transientD1Overload: true,
						retryAfterSeconds: 5,
					},
					{
						lane: 'public API execute',
						category,
						phase: 'request',
						httpStatus: status,
						transientD1Overload,
						...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
					},
				],
			})
		} finally {
			vi.unstubAllGlobals()
		}
	},
)

test('classifies MCP HTML content-type sentinel and malformed JSON during connect as invalid_response', async () => {
	const cases = [
		{
			name: 'HTML 200 response',
			response: () =>
				new Response('<html><body>error page</body></html>', {
					status: 200,
					headers: {
						'content-type': 'text/html',
						'x-request-id': 'req-html-1',
					},
				}),
			correlationId: 'req-html-1',
		},
		{
			name: 'malformed JSON 200 response',
			response: () =>
				new Response('{', {
					status: 200,
					headers: {
						'content-type': 'application/json',
						'x-request-id': 'req-badjson-1',
					},
				}),
			correlationId: 'req-badjson-1',
		},
	] as const

	for (const testCase of cases) {
		vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
			new URL(String(input)).pathname === '/mcp'
				? testCase.response()
				: new Response(
						JSON.stringify({
							structuredContent: { result: 'kody-deploy-probe-import-ok' },
						}),
						{
							status: 200,
							headers: { 'content-type': 'application/json' },
						},
					),
		)
		try {
			await expect(runPackageProbes(config)).rejects.toMatchObject({
				message: `Saved-package probe failed: MCP execute (connect, invalid_response, correlationId=${testCase.correlationId}).`,
				failures: [
					{
						lane: 'MCP execute',
						category: 'invalid_response',
						phase: 'connect',
						correlationId: testCase.correlationId,
						transientD1Overload: false,
					},
				],
			})
		} finally {
			vi.unstubAllGlobals()
		}
	}
})

test('does not retain initialize correlation ID when a subsequent MCP execute request fails without one', async () => {
	let mcpCalls = 0
	vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
		if (new URL(String(input)).pathname !== '/mcp') {
			return new Response(
				JSON.stringify({
					structuredContent: { result: 'kody-deploy-probe-import-ok' },
				}),
				{
					status: 200,
					headers: { 'content-type': 'application/json' },
				},
			)
		}
		mcpCalls += 1
		if (mcpCalls === 1) {
			return new Response(
				JSON.stringify({
					jsonrpc: '2.0',
					id: 0,
					result: {
						protocolVersion: '2025-03-26',
						capabilities: {},
						serverInfo: { name: 'test', version: '1.0.0' },
					},
				}),
				{
					status: 200,
					headers: {
						'content-type': 'application/json',
						'x-request-id': 'init-123',
					},
				},
			)
		}
		if (mcpCalls === 2) {
			// notifications/initialized
			return new Response(null, { status: 202 })
		}
		return new Response('bad gateway', { status: 502 })
	})
	try {
		const error = await runPackageProbes(config).catch((caught) => caught)
		expect(error).toBeInstanceOf(SavedPackageProbeError)
		expect(error.message).toBe(
			'Saved-package probe failed: MCP execute (call, http_error, status=502).',
		)
		expect(error.failures).toEqual([
			{
				lane: 'MCP execute',
				category: 'http_error',
				phase: 'call',
				httpStatus: 502,
				transientD1Overload: false,
			},
		])
	} finally {
		vi.unstubAllGlobals()
	}
})

test('does not let an optional SSE GET overwrite execute POST correlation ID', async () => {
	let postCalls = 0
	let resolveGet!: (response: Response) => void
	const getResponsePromise = new Promise<Response>((resolve) => {
		resolveGet = resolve
	})
	vi.stubGlobal(
		'fetch',
		async (input: RequestInfo | URL, init?: RequestInit) => {
			if (new URL(String(input)).pathname !== '/mcp') {
				return new Response(
					JSON.stringify({
						structuredContent: { result: 'kody-deploy-probe-import-ok' },
					}),
					{
						status: 200,
						headers: { 'content-type': 'application/json' },
					},
				)
			}
			if ((init?.method ?? 'GET').toUpperCase() === 'GET') {
				return await getResponsePromise
			}
			postCalls += 1
			if (postCalls === 1) {
				return new Response(
					JSON.stringify({
						jsonrpc: '2.0',
						id: 0,
						result: {
							protocolVersion: '2025-03-26',
							capabilities: {},
							serverInfo: { name: 'test', version: '1.0.0' },
						},
					}),
					{
						status: 200,
						headers: {
							'content-type': 'application/json',
							'x-request-id': 'init-123',
						},
					},
				)
			}
			if (postCalls === 2) {
				return new Response(null, { status: 202 })
			}
			const response = new Response('bad gateway', {
				status: 502,
				headers: { 'x-request-id': 'execute-502' },
			})
			const origText = response.text.bind(response)
			response.text = async () => {
				resolveGet(
					new Response('method not allowed', {
						status: 405,
						headers: { 'x-request-id': 'stream-405' },
					}),
				)
				await new Promise((resolve) => setTimeout(resolve, 10))
				return await origText()
			}
			return response
		},
	)
	try {
		const error = await runPackageProbes(config).catch((caught) => caught)
		expect(error).toBeInstanceOf(SavedPackageProbeError)
		expect(error.message).toBe(
			'Saved-package probe failed: MCP execute (call, http_error, status=502, correlationId=execute-502).',
		)
		expect(error.failures).toEqual([
			{
				lane: 'MCP execute',
				category: 'http_error',
				phase: 'call',
				httpStatus: 502,
				correlationId: 'execute-502',
				transientD1Overload: false,
			},
		])
	} finally {
		vi.unstubAllGlobals()
	}
})
