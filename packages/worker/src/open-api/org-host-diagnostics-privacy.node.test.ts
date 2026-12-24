import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createTransport } from '@sentry/core'
import { apiRequestIdHeader } from '@kody-internal/shared/api-request-progress.ts'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'
import { encodeFetchResult } from '#worker/org-host/fetch-result.ts'
import { handleOpenApiRequest } from './http-handler.ts'
import { runWithApiRequestProgress } from './request-progress.ts'
import { buildSentryOptions } from '../sentry-options.ts'

// Load the real @sentry/cloudflare SDK (bypassing vitest.node-forks.config.ts's stub
// alias) so this test exercises the actual HttpServer integration, beforeSend
// pipeline, and wire-format Sentry envelope serializer against an in-memory
// transport with zero external network calls.
vi.mock('@sentry/cloudflare', async () => {
	const { createRequire } = await import('node:module')
	const { pathToFileURL } = await import('node:url')
	const req = createRequire(import.meta.url)
	return await import(pathToFileURL(req.resolve('@sentry/cloudflare')).href)
})

import * as Sentry from '@sentry/cloudflare'

const canaries = {
	reqBody: 'CANARY_REQ_BODY_7f9a2b',
	reqQuery: 'CANARY_REQ_QUERY_3c8e1d',
	reqHeader: 'CANARY_REQ_HEADER_9a4f6e',
	reqUrl: 'CANARY_UPSTREAM_URL_5b2d8a',
	errMsg: 'CANARY_ERR_MSG_4e1c9f',
	nestedCause: 'CANARY_NESTED_CAUSE_8d3a7b',
	nonErrorString: 'CANARY_NON_ERROR_STR_2f6c4a',
	nonErrorObject: 'CANARY_NON_ERROR_OBJ_6a9e1c',
	streamErr: 'CANARY_STREAM_ERR_1b7d3e',
	streamCause: 'CANARY_STREAM_CAUSE_5c4a8f',
	analyticsErr: 'CANARY_ANALYTICS_ERR_9e2b6d',
} as const

const allCanaryValues = Object.values(canaries)

function createInMemorySentryTransport() {
	const envelopes: Array<string> = []
	const transport = () =>
		createTransport({ recordDroppedEvent: () => {} }, async (request) => {
			envelopes.push(
				typeof request.body === 'string'
					? request.body
					: new TextDecoder().decode(request.body),
			)
			return { statusCode: 200 }
		})
	return { envelopes, transport }
}

function parseEnvelopeEvents(envelopes: ReadonlyArray<string>) {
	return envelopes.flatMap((raw) => {
		const lines = raw.split('\n').filter(Boolean)
		const events: Array<Record<string, unknown>> = []
		for (let i = 1; i + 1 < lines.length; i += 2) {
			const header = JSON.parse(lines[i]!) as { type?: string }
			if (header.type === 'event') {
				events.push(JSON.parse(lines[i + 1]!) as Record<string, unknown>)
			}
		}
		return events
	})
}

async function dispatchThroughSentry(input: {
	request: Request
	env: Env
	transport: ReturnType<typeof createInMemorySentryTransport>['transport']
}) {
	const pending: Array<Promise<unknown>> = []
	// Pass an empty env to Sentry.withSentry so @sentry/cloudflare does not wrap
	// node-sqlite's D1 test shim in its workerd-specific instrumentD1 Proxy;
	// buildSentryOptions still reads the real env and the real HTTP/Sentry
	// request lifecycle runs unmodified.
	const wrapped = Sentry.withSentry(
		() => ({
			...buildSentryOptions(input.env),
			dsn: 'https://public@example.invalid/1',
			environment: 'production',
			transport: input.transport,
		}),
		{
			async fetch(request: Request, _env: unknown, ctx: ExecutionContext) {
				return runWithApiRequestProgress(
					{
						env: input.env,
						requestId: request.headers.get(apiRequestIdHeader),
					},
					() =>
						handleOpenApiRequest({
							request,
							env: input.env,
							appOrigin: 'https://kody.test',
							waitUntil: (promise) => ctx.waitUntil(promise),
						}),
				)
			},
		},
	)
	const response = await wrapped.fetch(input.request, {}, {
		waitUntil: (promise: Promise<unknown>) => {
			pending.push(promise)
		},
		passThroughOnException: () => {},
		props: {},
	} as unknown as ExecutionContext)
	await Promise.allSettled(pending)
	return response
}

function assertNoCanaries(label: string, text: string) {
	for (const canary of allCanaryValues) {
		expect(text, `${label} leaked ${canary}`).not.toContain(canary)
	}
}

let mockFetchHandler: () => Promise<Response> = async () =>
	new Response('ok', { status: 200 })

beforeEach(() => {
	vi.stubGlobal('__KODY_ORG_HOST_SOURCE__', 'fixture')
	mockFetchHandler = async () => new Response('ok', { status: 200 })
	vi.stubGlobal('fetch', () => mockFetchHandler())
})

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

test('OrgHost failures sanitize HTTP envelopes, logs, analytics, and real Sentry envelopes across failure modes', async () => {
	const api = await createOpenApiTestHarness()
	const token = await api.mint(['org:execute', 'package:execute'])
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

	const supportRequestId = '0195f1a2-b3c4-7d5e-8f90-123456789abc'
	const makeRequest = () =>
		new Request(
			`https://api.kody.test/v1/capability-proxy/call?q=${canaries.reqQuery}`,
			{
				method: 'POST',
				headers: {
					authorization: `Bearer ${token}`,
					'content-type': 'application/json',
					'x-kody-request-id': supportRequestId,
					'x-customer-trace': canaries.reqHeader,
				},
				body: JSON.stringify({
					path: ['kody', 'gatewayFetch'],
					args: [
						{
							request: {
								url: `https://api.example.org/${canaries.reqUrl}`,
								method: 'POST',
								body: canaries.reqBody,
							},
						},
					],
				}),
			},
		)

	const cases: Array<{
		name: string
		expectedStage: string
		expectedKind: string
		analyticsMode: 'capture' | 'absent' | 'throwing'
		setupLoader: () => WorkerLoader
	}> = [
		{
			name: 'loader throws Error with nested cause',
			expectedStage: 'identity',
			expectedKind: 'loader_error',
			analyticsMode: 'capture',
			setupLoader: () =>
				({
					get: () => {
						throw new Error(canaries.errMsg, {
							cause: new Error(canaries.nestedCause),
						})
					},
				}) as unknown as WorkerLoader,
		},
		{
			name: 'identity mismatch',
			expectedStage: 'identity',
			expectedKind: 'identity_mismatch',
			analyticsMode: 'capture',
			setupLoader: () =>
				({
					get: () => ({
						getEntrypoint: () => ({
							identity: () => 'other-org',
						}),
					}),
				}) as unknown as WorkerLoader,
		},
		{
			name: 'serialize throws non-Error string with analytics absent',
			expectedStage: 'serialize',
			expectedKind: 'rpc_error',
			analyticsMode: 'absent',
			setupLoader: () =>
				({
					get: () => ({
						getEntrypoint: () => ({
							identity: () => api.userId,
							serialize: () => {
								throw canaries.nonErrorString
							},
						}),
					}),
				}) as unknown as WorkerLoader,
		},
		{
			name: 'serialize throws non-Error object with analytics throwing',
			expectedStage: 'serialize',
			expectedKind: 'rpc_error',
			analyticsMode: 'throwing',
			setupLoader: () =>
				({
					get: () => ({
						getEntrypoint: () => ({
							identity: () => api.userId,
							serialize: () => {
								throw { secret: canaries.nonErrorObject }
							},
						}),
					}),
				}) as unknown as WorkerLoader,
		},
		{
			name: 'upstream response stream errors during serialize body read',
			expectedStage: 'serialize',
			expectedKind: 'rpc_error',
			analyticsMode: 'capture',
			setupLoader: () =>
				({
					get: () => ({
						getEntrypoint: () => ({
							identity: () => api.userId,
							serialize: async (_orgId: string, response: Response) => {
								const result = await encodeFetchResult(response)
								return result ? Response.json({ result }) : null
							},
						}),
					}),
				}) as unknown as WorkerLoader,
		},
	]

	try {
		for (const testCase of cases) {
			consoleError.mockClear()
			const { envelopes, transport } = createInMemorySentryTransport()
			const hostEvents = vi.fn<AnalyticsEngineDataset['writeDataPoint']>()

			mockFetchHandler = async () => {
				if (testCase.name.includes('stream errors')) {
					const failingStream = new ReadableStream<Uint8Array>({
						pull(controller) {
							controller.error(
								new Error(canaries.streamErr, {
									cause: new Error(canaries.streamCause),
								}),
							)
						},
					})
					return new Response(failingStream, { status: 200 })
				}
				return new Response('ok', { status: 200 })
			}

			Object.assign(api.env, {
				LOADER: testCase.setupLoader(),
				PLATFORM_HOST_EVENTS:
					testCase.analyticsMode === 'capture'
						? { writeDataPoint: hostEvents }
						: testCase.analyticsMode === 'throwing'
							? {
									writeDataPoint: () => {
										throw new Error(canaries.analyticsErr)
									},
								}
							: undefined,
			})

			const response = await dispatchThroughSentry({
				request: makeRequest(),
				env: api.env,
				transport,
			})

			// 1. Observable HTTP envelope: safe 500 internal_error + request id, zero canaries.
			expect(response.status, testCase.name).toBe(500)
			expect(response.headers.get('cache-control')).toBe('no-store')
			const requestId = response.headers.get('x-kody-request-id')
			expect(requestId, testCase.name).toBe(supportRequestId)
			const responseText = await response.text()
			const parsedBody = JSON.parse(responseText) as {
				error?: { code?: string; message?: string }
			}
			expect(parsedBody.error?.code, testCase.name).toBe('internal_error')
			assertNoCanaries(`${testCase.name} HTTP body`, responseText)
			assertNoCanaries(
				`${testCase.name} HTTP headers`,
				JSON.stringify([...response.headers.entries()]),
			)

			// 2. Structured logs: single allowlisted line, no raw error object, zero canaries.
			expect(consoleError, testCase.name).toHaveBeenCalledTimes(1)
			expect(consoleError.mock.calls[0]).toHaveLength(1)
			const logLine = String(consoleError.mock.calls[0]![0])
			const parsedLog = JSON.parse(logLine) as Record<string, unknown>
			expect(parsedLog).toMatchObject({
				operationId: 'capabilityProxyCall',
				status: 500,
				code: 'internal_error',
				errorName: 'OrgHostError',
				orgHostStage: testCase.expectedStage,
				orgHostKind: testCase.expectedKind,
				requestId,
			})
			expect(parsedLog.path).toBeUndefined()
			assertNoCanaries(`${testCase.name} console.error`, logLine)

			// 3. Analytics: static allowlisted classifications only, zero canaries.
			if (testCase.analyticsMode === 'capture') {
				const points = hostEvents.mock.calls.map(([point]) => point?.blobs)
				expect(points).toContainEqual([
					'org_host',
					testCase.expectedStage,
					'infra_error',
					testCase.expectedKind,
				])
				assertNoCanaries(
					`${testCase.name} analytics`,
					JSON.stringify(hostEvents.mock.calls),
				)
			}

			// 4. Actual serialized Sentry SDK envelope: allowlisted, isolated, trace continuity intact, zero canaries.
			expect(envelopes.length, testCase.name).toBeGreaterThanOrEqual(1)
			const events = parseEnvelopeEvents(envelopes)
			expect(events.length, testCase.name).toBe(1)
			const event = events[0]!
			// Error event must contain zero canaries of any kind (no body, query,
			// header, upstream URL, raw error, nested cause, non-Error throw, or stream error).
			assertNoCanaries(
				`${testCase.name} Sentry error event`,
				JSON.stringify(event),
			)
			// Across ALL emitted envelopes (including http.server transaction
			// envelopes), inbound request body, upstream URL, and all error/cause
			// canaries must be absent. (Note: @sentry/cloudflare's transaction
			// wrapper still attaches non-sensitive inbound request headers/query
			// strings to http.server spans; documented as an independent SDK
			// exporter limitation.)
			const allEnvelopeText = envelopes.join('\n')
			for (const canary of [
				canaries.reqBody,
				canaries.reqUrl,
				canaries.errMsg,
				canaries.nestedCause,
				canaries.nonErrorString,
				canaries.nonErrorObject,
				canaries.streamErr,
				canaries.streamCause,
				canaries.analyticsErr,
			]) {
				expect(
					allEnvelopeText,
					`${testCase.name} Sentry envelopes leaked ${canary}`,
				).not.toContain(canary)
			}
			expect(event.request, testCase.name).toBeUndefined()
			expect(event.breadcrumbs, testCase.name).toBeUndefined()
			expect(event.user, testCase.name).toBeUndefined()
			expect(event.extra, testCase.name).toBeUndefined()
			expect(event.fingerprint, testCase.name).toEqual([
				'org-host',
				testCase.expectedStage,
				testCase.expectedKind,
			])
			expect(event.tags, testCase.name).toMatchObject({
				request_id: requestId,
				operation: 'capabilityProxyCall',
				'org_host.stage': testCase.expectedStage,
				'org_host.kind': testCase.expectedKind,
			})
			const contexts = event.contexts as Record<string, Record<string, unknown>>
			expect(contexts?.trace?.trace_id, testCase.name).toBeTruthy()
			expect(contexts?.org_host, testCase.name).toMatchObject({
				stage: testCase.expectedStage,
				kind: testCase.expectedKind,
				requestId,
				operationId: 'capabilityProxyCall',
				status: 500,
			})
		}
	} finally {
		api.sqlite.close()
	}
})

test('post-RPC stream error on serialized Response body is sanitized when consumed', async () => {
	const api = await createOpenApiTestHarness()
	const token = await api.mint(['org:execute', 'package:execute'])
	const { transport } = createInMemorySentryTransport()
	try {
		mockFetchHandler = async () => new Response('ok', { status: 200 })
		Object.assign(api.env, {
			LOADER: {
				get: () => ({
					getEntrypoint: () => ({
						identity: () => api.userId,
						serialize: async (_orgId: string, upstream: Response) => {
							await upstream.body?.cancel().catch(() => {})
							return new Response(
								new ReadableStream<Uint8Array>({
									pull(controller) {
										controller.error(
											new Error(canaries.streamErr, {
												cause: new Error(canaries.streamCause),
											}),
										)
									},
								}),
								{ status: 200 },
							)
						},
					}),
				}),
			},
		})
		const response = await dispatchThroughSentry({
			request: new Request('https://api.kody.test/v1/capability-proxy/call', {
				method: 'POST',
				headers: {
					authorization: `Bearer ${token}`,
					'content-type': 'application/json',
				},
				body: JSON.stringify({
					path: ['kody', 'gatewayFetch'],
					args: [{ request: { url: 'https://api.example.org/resource' } }],
				}),
			}),
			env: api.env,
			transport,
		})
		const readError = await response.text().catch((error) => error)
		expect(readError).toBeInstanceOf(Error)
		expect(readError.name).toBe('OrgHostError')
		expect(readError.message).toBe('Org host serialize failed (rpc_error).')
		expect(readError.cause).toBeUndefined()
		assertNoCanaries('post-RPC stream error', String(readError))
	} finally {
		api.sqlite.close()
	}
})

test('positive control: unrelated unexpected server errors remain observable in Sentry without capturing inbound request bodies', async () => {
	const api = await createOpenApiTestHarness()
	const { envelopes, transport } = createInMemorySentryTransport()
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
	const positiveMarker = 'POSITIVE_CONTROL_PLATFORM_BOOM'
	try {
		const pending: Array<Promise<unknown>> = []
		const wrapped = Sentry.withSentry(
			(env: Env) => ({
				...buildSentryOptions(env),
				dsn: 'https://public@example.invalid/1',
				environment: 'production',
				transport,
			}),
			{
				async fetch(_request: Request, _env: Env, _ctx: ExecutionContext) {
					Sentry.captureException(new Error(positiveMarker))
					return new Response('ok', { status: 500 })
				},
			},
		)
		const response = await wrapped.fetch(
			new Request('https://api.kody.test/v1/capability-proxy/call', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ customerPayload: canaries.reqBody }),
			}),
			api.env,
			{
				waitUntil: (promise: Promise<unknown>) => {
					pending.push(promise)
				},
				passThroughOnException: () => {},
				props: {},
			} as unknown as ExecutionContext,
		)
		await Promise.allSettled(pending)
		expect(response.status).toBe(500)
		expect(envelopes.length).toBe(1)
		const envelopeText = envelopes[0]!
		// Positive observability remains intact:
		expect(envelopeText).toContain(positiveMarker)
		const events = parseEnvelopeEvents(envelopes)
		expect(events).toHaveLength(1)
		const contexts = events[0]!.contexts as Record<
			string,
			Record<string, unknown>
		>
		expect(contexts?.trace?.trace_id).toBeTruthy()
		// Implicit inbound request body capture is disabled at the SDK source:
		expect(envelopeText).not.toContain(canaries.reqBody)
		const requestField = events[0]!.request as
			| Record<string, unknown>
			| undefined
		expect(requestField?.data).toBeUndefined()
	} finally {
		consoleError.mockRestore()
		api.sqlite.close()
	}
})
