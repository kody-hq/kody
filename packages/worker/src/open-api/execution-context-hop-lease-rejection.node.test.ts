import type { ErrorEvent } from '@sentry/core'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DeadlineExceededError } from '@kody-internal/shared/with-deadline.ts'
import {
	ecpRunHeader,
	ecpSignatureHeader,
	formatEcpSignatureHeader,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	durableObjectOverloadedRequestsQueuedTooLongMessage,
	filterSentryEvent,
} from '#worker/sentry-options.ts'
import { ApiError } from './errors.ts'

const mocks = vi.hoisted(() => {
	const authorizeRunCall = vi.fn()
	const captureException = vi.fn()
	const setTag = vi.fn()
	const setContext = vi.fn()
	return {
		authorizeRunCall,
		captureException,
		setTag,
		setContext,
	}
})

vi.mock('@sentry/cloudflare', () => ({
	withScope: (
		callback: (scope: {
			setTag: typeof mocks.setTag
			setContext: typeof mocks.setContext
		}) => void,
	) =>
		callback({
			setTag: mocks.setTag,
			setContext: mocks.setContext,
		}),
	captureException: mocks.captureException,
}))

vi.mock('#worker/execution-contexts/store.ts', () => ({
	sessionStub: () => ({
		authorizeRunCall: mocks.authorizeRunCall,
	}),
}))

const { authenticateApiRequest } = await import('./authenticate.ts')

const env = {} as Env
const authBase = {
	env,
	appOrigin: 'https://kody.codes',
	waitUntil: () => {},
}

function signedHopRequest(input?: {
	ecid?: string
	runId?: string
	omitSignature?: boolean
}) {
	const headers = new Headers({
		'content-type': 'application/json',
		[ecpRunHeader]: input?.runId ?? 'run_hop_1',
	})
	if (!input?.omitSignature) {
		headers.set(
			ecpSignatureHeader,
			formatEcpSignatureHeader({
				ec: input?.ecid ?? 'ec_test_1',
				ts: Date.now(),
				n: 'nonce_1',
				s: 'c2ln',
			}),
		)
	}
	return new Request('https://api.kody.codes/v1/capability-proxy/call', {
		method: 'POST',
		headers,
		body: JSON.stringify({ operation: 'packageStorageSql', input: {} }),
	})
}

beforeEach(() => {
	vi.clearAllMocks()
})

afterEach(() => {
	vi.clearAllMocks()
})

test('DO overload during authorizeRunCall returns an actionable 503 ApiError and reaches Sentry without being filtered', async () => {
	const overloadError = new Error(
		durableObjectOverloadedRequestsQueuedTooLongMessage,
	)
	mocks.authorizeRunCall.mockRejectedValueOnce(overloadError)

	const error = await authenticateApiRequest({
		...authBase,
		request: signedHopRequest(),
		allowExecutionContextLease: true,
	}).catch((thrown: unknown) => thrown)

	expect(error).toBeInstanceOf(ApiError)
	const apiError = error as ApiError
	expect(apiError.status).toBe(503)
	expect(apiError.code).toBe('execution_context_unavailable')
	expect(apiError.message).toContain('session_overloaded')
	expect(apiError.message).not.toContain('Internal error.')

	expect(mocks.captureException).toHaveBeenCalledTimes(1)
	const captured = mocks.captureException.mock.calls[0]?.[0] as Error
	expect(captured).toBeInstanceOf(Error)
	expect(captured.name).toBe('ExecutionContextHopLeaseRejected')
	expect(captured.message).toContain('session_overloaded')
	expect(captured.message).toContain(
		durableObjectOverloadedRequestsQueuedTooLongMessage,
	)
	expect(mocks.setTag).toHaveBeenCalledWith(
		'execution_context_hop_rejection',
		'session_overloaded',
	)
	expect(mocks.setTag).toHaveBeenCalledWith('execution_context_id', 'ec_test_1')
	expect(mocks.setContext).toHaveBeenCalledWith(
		'execution_context_hop',
		expect.objectContaining({
			ecid: 'ec_test_1',
			runId: 'run_hop_1',
			path: '/v1/capability-proxy/call',
			reason: 'session_overloaded',
		}),
	)

	const sentryEvent: ErrorEvent = {
		type: undefined,
		exception: {
			values: [
				{
					type: 'Error',
					value: durableObjectOverloadedRequestsQueuedTooLongMessage,
				},
				{
					type: captured.name,
					value: captured.message,
				},
			],
		},
	}
	expect(filterSentryEvent(sentryEvent, { originalException: captured })).toBe(
		sentryEvent,
	)
})

test('timeout during authorizeRunCall returns an actionable 503 ApiError and reports to Sentry', async () => {
	mocks.authorizeRunCall.mockRejectedValueOnce(
		new DeadlineExceededError('execution_context.authorize_run_call', 5_000),
	)

	const error = await authenticateApiRequest({
		...authBase,
		request: signedHopRequest(),
		allowExecutionContextLease: true,
	}).catch((thrown: unknown) => thrown)

	expect(error).toBeInstanceOf(ApiError)
	const apiError = error as ApiError
	expect(apiError.status).toBe(503)
	expect(apiError.code).toBe('execution_context_unavailable')
	expect(apiError.message).toContain('session_timeout')
	expect(mocks.captureException).toHaveBeenCalledTimes(1)
	expect(mocks.setTag).toHaveBeenCalledWith(
		'execution_context_hop_rejection',
		'session_timeout',
	)
})

test('explicit session verdict rejection returns an actionable 401 ApiError and reports to Sentry', async () => {
	for (const code of [
		'lease_ended',
		'revoked',
		'clock_skew',
		'bad_signature',
		'replay',
	] as const) {
		vi.clearAllMocks()
		mocks.authorizeRunCall.mockResolvedValueOnce({ ok: false, code })

		const error = await authenticateApiRequest({
			...authBase,
			request: signedHopRequest(),
			allowExecutionContextLease: true,
		}).catch((thrown: unknown) => thrown)

		expect(error).toBeInstanceOf(ApiError)
		const apiError = error as ApiError
		expect(apiError.status).toBe(401)
		expect(apiError.code).toBe('execution_context_lease_invalid')
		expect(apiError.message).toContain(code)
		expect(mocks.captureException).toHaveBeenCalledTimes(1)
		expect(mocks.setTag).toHaveBeenCalledWith(
			'execution_context_hop_rejection',
			code,
		)
	}
})

test('missing hop signature or disallowed route returns 401 and reports to Sentry', async () => {
	const missingSigError = await authenticateApiRequest({
		...authBase,
		request: signedHopRequest({ omitSignature: true }),
		allowExecutionContextLease: true,
	}).catch((thrown: unknown) => thrown)

	expect(missingSigError).toBeInstanceOf(ApiError)
	expect((missingSigError as ApiError).status).toBe(401)
	expect((missingSigError as ApiError).code).toBe(
		'execution_context_lease_invalid',
	)
	expect(mocks.setTag).toHaveBeenCalledWith(
		'execution_context_hop_rejection',
		'missing_signature',
	)

	vi.clearAllMocks()
	const routeError = await authenticateApiRequest({
		...authBase,
		request: signedHopRequest(),
		allowExecutionContextLease: false,
	}).catch((thrown: unknown) => thrown)

	expect(routeError).toBeInstanceOf(ApiError)
	expect((routeError as ApiError).status).toBe(401)
	expect((routeError as ApiError).code).toBe('execution_context_lease_invalid')
	expect(mocks.setTag).toHaveBeenCalledWith(
		'execution_context_hop_rejection',
		'route_not_allowed',
	)
})
