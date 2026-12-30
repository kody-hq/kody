import { apiRequestIdHeader } from '@kody-internal/shared/api-request-progress.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { AuthorizationUnavailableError } from '#worker/authorization/authorization-unavailable.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { buildRepoDiffTooLargeMessage } from '#worker/repo/large-file-policy.ts'

const sentry = vi.hoisted(() => ({
	captureException: vi.fn(),
	captureInfraHiccup: vi.fn(),
	tags: {} as Record<string, string>,
	fingerprint: null as Array<string> | null,
}))

vi.mock('#worker/infra-hiccup-sentry.ts', () => ({
	captureInfraHiccup: sentry.captureInfraHiccup,
}))

vi.mock('@sentry/cloudflare', () => ({
	withScope: (callback: (scope: unknown) => void) =>
		callback({
			setTag: (key: string, value: string) => {
				sentry.tags[key] = value
			},
			setFingerprint: (fingerprint: Array<string>) => {
				sentry.fingerprint = fingerprint
			},
			setContext: () => {},
		}),
	captureException: (...args: Array<unknown>) =>
		sentry.captureException(...args),
}))

const { OrgHostError } = await import('#worker/org-host/error.ts')
const { ApiError, toApiError } = await import('./errors.ts')
const { CommunityForkInProgressError } =
	await import('#worker/community/errors.ts')
const { runWithApiRequestProgress } = await import('./request-progress.ts')
const { reportApiServerError } = await import('./report-server-error.ts')

const requestId = 'req-0123456789abcdef'
const env = {} as Env

afterEach(() => {
	vi.restoreAllMocks()
	sentry.captureException.mockReset()
	sentry.captureInfraHiccup.mockReset()
	sentry.tags = {}
	sentry.fingerprint = null
})

function loggedEvents(spy: { mock: { calls: Array<Array<unknown>> } }) {
	return spy.mock.calls.map(
		(call) => JSON.parse(String(call[0])) as Record<string, unknown>,
	)
}

test('an unexpected 500 logs one line and one Sentry event with the request id, and returns the id', async () => {
	const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
	const error = new Error('publish blew up')
	const apiError = toApiError(error, { operation: 'packagePublish' })
	await runWithApiRequestProgress({ env, requestId }, async () => {
		reportApiServerError({
			label: 'open-api-operation-failed',
			apiError,
			error,
			operationId: 'packagePublish',
		})
		// The request-level catch sees the same failure again.
		reportApiServerError({
			label: 'open-api-request-failed',
			apiError,
			error: apiError,
			path: '/v1/operations/packagePublish',
		})
	})
	expect(apiError.status).toBe(500)
	expect(loggedEvents(spy)).toEqual([
		expect.objectContaining({
			event: 'open-api-operation-failed',
			requestId,
			operationId: 'packagePublish',
			status: 500,
			errorMessage: 'publish blew up',
		}),
	])
	expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith(error)
	expect(sentry.tags).toEqual({
		request_id: requestId,
		operation: 'packagePublish',
	})
	expect(apiError.headers[apiRequestIdHeader]).toBe(requestId)
})

const overloadMessage =
	'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.'

test.each([
	{
		name: 'authorization failure from transient D1 overload',
		error: new AuthorizationUnavailableError({
			cause: new Error(overloadMessage),
		}),
		code: 'authorization_unavailable',
		retryAfter: '30',
		transient: true,
	},
	{
		name: 'bare transient D1 overload',
		error: new Error(overloadMessage),
		code: 'internal_error',
		retryAfter: '5',
		transient: true,
	},
	{
		name: 'authorization failure from unexpected D1 error',
		error: new AuthorizationUnavailableError({
			cause: new Error('D1_ERROR: no such column'),
		}),
		code: 'authorization_unavailable',
		retryAfter: '30',
		transient: false,
	},
	{
		name: 'authorization failure with caller text resembling D1 overload',
		error: new AuthorizationUnavailableError({
			cause: new McpCallerError(overloadMessage),
		}),
		code: 'authorization_unavailable',
		retryAfter: '30',
		transient: false,
	},
])(
	'reports $name once at the appropriate severity',
	async ({ error, code, retryAfter, transient }) => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
		const operationId = 'capabilityProxyCall'
		const apiError = toApiError(error, { operation: operationId })
		await runWithApiRequestProgress({ env, requestId }, async () => {
			reportApiServerError({
				label: 'open-api-operation-failed',
				apiError,
				error,
				operationId,
			})
			reportApiServerError({
				label: 'open-api-request-failed',
				apiError,
				error: apiError,
			})
		})
		expect(apiError).toMatchObject({ status: 503, code })
		expect(apiError.headers['Retry-After']).toBe(retryAfter)
		expect(apiError.headers[apiRequestIdHeader]).toBe(requestId)
		expect(loggedEvents(spy)).toEqual([
			expect.objectContaining({ requestId, operationId, code, status: 503 }),
		])
		if (transient) {
			expect(sentry.captureInfraHiccup).toHaveBeenCalledExactlyOnceWith({
				kind: 'd1_transient',
				operation: operationId,
				attempts: null,
				errorClass: 'overloaded',
			})
			expect(sentry.captureException).not.toHaveBeenCalled()
		} else {
			expect(sentry.captureInfraHiccup).not.toHaveBeenCalled()
			expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith(error)
		}
	},
)

test("Kody's own 5xx ApiError is logged with the request id but not sent to Sentry", async () => {
	const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
	const apiError = new ApiError({
		status: 502,
		code: 'internal_error',
		message: 'Upstream failed.',
	})
	await runWithApiRequestProgress({ env, requestId }, async () => {
		reportApiServerError({
			label: 'open-api-request-failed',
			apiError,
			error: apiError,
			path: '/v1/publish/builds',
		})
	})
	expect(loggedEvents(spy)).toEqual([
		expect.objectContaining({
			event: 'open-api-request-failed',
			requestId,
			path: '/v1/publish/builds',
			status: 502,
			code: 'internal_error',
		}),
	])
	expect(sentry.captureException).not.toHaveBeenCalled()
})

test('a 4xx is not reported', () => {
	const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
	const apiError = new ApiError({
		status: 404,
		code: 'not_found',
		message: 'Nope.',
	})
	reportApiServerError({
		label: 'open-api-request-failed',
		apiError,
		error: apiError,
	})
	expect(spy).not.toHaveBeenCalled()
	expect(apiError.headers[apiRequestIdHeader]).toBeUndefined()
})

test('a retry of an in-progress community fork is a 409 and is not reported', () => {
	const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
	const error = new CommunityForkInProgressError(null)
	const apiError = toApiError(error, { operation: 'communityFork' })
	reportApiServerError({
		label: 'open-api-operation-failed',
		apiError,
		error,
		operationId: 'communityFork',
	})
	expect(apiError).toMatchObject({ status: 409, code: 'conflict' })
	expect(spy).not.toHaveBeenCalled()
	expect(sentry.captureException).not.toHaveBeenCalled()
})

test('an OrgHostError logs only allowlisted static fields without path or raw error object', async () => {
	const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
	const error = new OrgHostError({ stage: 'serialize', kind: 'rpc_error' })
	const apiError = toApiError(error, { operation: 'capabilityProxyCall' })
	await runWithApiRequestProgress({ env, requestId }, async () => {
		reportApiServerError({
			label: 'open-api-operation-failed',
			apiError,
			error,
			operationId: 'capabilityProxyCall',
			path: '/v1/capability-proxy/CANARY_DYNAMIC_PATH',
		})
	})
	expect(spy).toHaveBeenCalledTimes(1)
	expect(spy.mock.calls[0]).toHaveLength(1)
	const [entry] = loggedEvents(spy)
	expect(entry).toEqual({
		event: 'open-api-operation-failed',
		requestId,
		operationId: 'capabilityProxyCall',
		status: 500,
		code: 'internal_error',
		errorName: 'OrgHostError',
		errorMessage: 'Org host serialize failed (rpc_error).',
		orgHostStage: 'serialize',
		orgHostKind: 'rpc_error',
	})
	expect(String(spy.mock.calls[0]![0])).not.toContain('CANARY_DYNAMIC_PATH')
	expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith(error)
	expect(sentry.fingerprint).toEqual(['org-host', 'serialize', 'rpc_error'])
	expect(sentry.tags).toEqual({
		request_id: requestId,
		operation: 'capabilityProxyCall',
		'org_host.stage': 'serialize',
		'org_host.kind': 'rpc_error',
	})
})

test('RPC-rebuilt repo diff line-limit McpCallerError returns 400 and is not sent to Sentry', () => {
	const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
	const message = buildRepoDiffTooLargeMessage({
		path: 'public/index.html',
		lineCount: 12_294,
	})
	// Durable Object RPC rebuilds McpCallerError as a plain Error keeping name.
	const rpcRebuilt = Object.assign(new Error(message), {
		name: 'McpCallerError',
	})
	const apiError = toApiError(rpcRebuilt, { operation: 'packageSave' })
	reportApiServerError({
		label: 'open-api-operation-failed',
		apiError,
		error: rpcRebuilt,
		operationId: 'packageSave',
	})
	expect(apiError).toMatchObject({
		status: 400,
		code: 'invalid_request',
		message,
	})
	expect(spy).not.toHaveBeenCalled()
	expect(sentry.captureException).not.toHaveBeenCalled()
})

test('a proxy overload keeps its classification after redaction without logging the underlying error', () => {
	const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
	const apiError = toApiError(new Error(overloadMessage), {
		operation: 'capability:kody.gatewayFetch',
	})
	reportApiServerError({
		label: 'open-api-operation-failed',
		apiError,
		error: apiError,
		operationId: 'capabilityProxyCall',
	})
	expect(loggedEvents(spy)).toEqual([
		expect.objectContaining({
			status: 503,
			code: 'internal_error',
			errorClass: 'overloaded',
			errorMessage: apiError.message,
		}),
	])
	expect(JSON.stringify(loggedEvents(spy))).not.toContain('D1_ERROR')
	expect(sentry.captureException).not.toHaveBeenCalled()
})

test('a generic storage 503 without the D1 overload marker has no overload classification', () => {
	const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
	const apiError = toApiError(new Error('D1_ERROR: database is locked'))
	expect(apiError.status).toBe(503)
	reportApiServerError({
		label: 'open-api-request-failed',
		apiError,
		error: apiError,
	})
	expect(loggedEvents(spy)).toHaveLength(1)
	expect(loggedEvents(spy)[0]).not.toHaveProperty('errorClass')
})
