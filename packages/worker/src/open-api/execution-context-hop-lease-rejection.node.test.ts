import type { ErrorEvent } from '@sentry/core'
import type * as Sentry from '@sentry/cloudflare'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DeadlineExceededError } from '@kody-internal/shared/with-deadline.ts'
import {
	ecpRunHeader,
	ecpSignatureHeader,
	formatEcpSignatureHeader,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	durableObjectCodeUpdatedResetMessage,
	durableObjectOverloadedRequestsQueuedTooLongMessage,
	filterSentryEvent,
} from '#worker/sentry-options.ts'
import { ApiError } from './errors.ts'
import { handleOpenApiRequest } from './http-handler.ts'
import {
	hopDiagnosticHeader,
	hopDiagnosticEventType,
	runIdFromHopDiagnosticId,
} from '#worker/execution-contexts/hop-diagnostic.ts'
import {
	consoleInfo,
	consoleWarn,
	silenceExpectedConsoleWarns,
} from '#worker/test-support/console-spies.ts'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'
import type { ExecutionContextLease } from '#worker/execution-contexts/session-do.ts'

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

vi.mock('@sentry/cloudflare', async (importOriginal) => ({
	...(await importOriginal<typeof Sentry>()),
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

vi.mock('#worker/execution-contexts/store.ts', async (importOriginal) => ({
	...(await importOriginal<
		typeof import('#worker/execution-contexts/store.ts')
	>()),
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
	signedAt?: number
	body?: unknown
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
				ts: input?.signedAt ?? Date.now(),
				n: 'nonce_1',
				s: 'c2ln',
			}),
		)
	}
	return new Request('https://api.kody.codes/v1/capability-proxy/call', {
		method: 'POST',
		headers,
		body: JSON.stringify(
			input?.body ?? { operation: 'packageStorageSql', input: {} },
		),
	})
}

const missingLeaseRun = {
	rowMissing: true,
	outcome: null,
	cancelReason: null,
	failureReason: null,
	endedAt: null,
	deadline: null,
	msSinceEndedAt: null,
}

beforeEach(() => {
	vi.clearAllMocks()
})

afterEach(() => {
	vi.clearAllMocks()
})

const storageResetMessage =
	'Internal error in Durable Object storage caused object to be reset; reference = abc123'

test.each([
	[storageResetMessage, 'session_error', 1],
	[storageResetMessage, 'session_error', 2],
	[
		'Internal error while starting up Durable Object storage caused object to be reset; reference = abc123',
		'session_error',
		1,
	],
	[durableObjectCodeUpdatedResetMessage, 'session_error', 1],
	[
		durableObjectOverloadedRequestsQueuedTooLongMessage,
		'session_overloaded',
		1,
	],
] as const)(
	'transient session failure (%s) returns 503 without reporting or retrying',
	async (message, reason, requests) => {
		for (let attempt = 0; attempt < requests; attempt++) {
			mocks.authorizeRunCall.mockRejectedValueOnce(new Error(message))
			const error = await authenticateApiRequest({
				...authBase,
				request: signedHopRequest(),
				allowExecutionContextLease: true,
			}).catch((thrown: unknown) => thrown)

			expect(error).toBeInstanceOf(ApiError)
			const apiError = error as ApiError
			expect(apiError.status).toBe(503)
			expect(apiError.code).toBe('execution_context_unavailable')
			expect(apiError.message).toContain(reason)
			expect(apiError.message).not.toContain('Internal error.')
			expect(mocks.authorizeRunCall).toHaveBeenCalledTimes(attempt + 1)
		}
		expect(mocks.captureException).not.toHaveBeenCalled()
	},
)

test('genuine session error returns an actionable 503 ApiError and reaches Sentry without being filtered', async () => {
	const sessionError = new Error('Invalid run lease data')
	mocks.authorizeRunCall.mockRejectedValueOnce(sessionError)

	const error = await authenticateApiRequest({
		...authBase,
		request: signedHopRequest(),
		allowExecutionContextLease: true,
	}).catch((thrown: unknown) => thrown)

	expect(error).toBeInstanceOf(ApiError)
	const apiError = error as ApiError
	expect(apiError.status).toBe(503)
	expect(apiError.code).toBe('execution_context_unavailable')
	expect(apiError.message).toContain('session_error')
	expect(apiError.message).not.toContain('Internal error.')

	expect(mocks.captureException).toHaveBeenCalledTimes(1)
	const captured = mocks.captureException.mock.calls[0]?.[0] as Error
	expect(captured).toBeInstanceOf(Error)
	expect(captured.name).toBe('ExecutionContextHopLeaseRejected')
	expect(captured.message).toContain('session_error')
	expect(captured.message).toContain(sessionError.message)
	expect(mocks.setTag).toHaveBeenCalledWith(
		'execution_context_hop_rejection',
		'session_error',
	)
	expect(mocks.setTag).toHaveBeenCalledWith('execution_context_id', 'ec_test_1')
	expect(mocks.setContext).toHaveBeenCalledWith(
		'execution_context_hop',
		expect.objectContaining({
			ecid: 'ec_test_1',
			runId: 'run_hop_1',
			path: '/v1/capability-proxy/call',
			reason: 'session_error',
		}),
	)

	const sentryEvent: ErrorEvent = {
		type: undefined,
		exception: {
			values: [
				{
					type: 'Error',
					value: sessionError.message,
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
		'bad_signature',
		'replay',
	] as const) {
		vi.clearAllMocks()
		mocks.authorizeRunCall.mockResolvedValueOnce({
			ok: false,
			code,
			...(code === 'lease_ended'
				? { normalCompletion: false, leaseRun: missingLeaseRun }
				: {}),
		})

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

test('ended leases log every rejection but report once per run in an isolate', async () => {
	const hops = [
		{ runId: 'run_ended_1', ecid: 'ec_test_1' },
		{ runId: 'run_ended_1', ecid: 'ec_test_2' },
		{ runId: 'run_ended_2', ecid: 'ec_test_1' },
	]
	for (const hop of hops) {
		mocks.authorizeRunCall.mockResolvedValueOnce({
			ok: false,
			code: 'lease_ended',
			normalCompletion: false,
			leaseRun: missingLeaseRun,
		})
		await expect(
			authenticateApiRequest({
				...authBase,
				request: signedHopRequest(hop),
				allowExecutionContextLease: true,
			}),
		).rejects.toMatchObject({ status: 401 })
	}
	expect(mocks.captureException).toHaveBeenCalledTimes(2)
	expect(mocks.setTag).toHaveBeenCalledWith(
		'execution_context_run_missing',
		true,
	)
	expect(mocks.setContext).toHaveBeenCalledWith(
		'execution_context_hop',
		expect.objectContaining({ runId: hops[0]?.runId, ...missingLeaseRun }),
	)
	expect(
		consoleInfo.mock.calls
			.map(([value]) => value)
			.filter((value) => value?.event === 'execution_context_hop_lease_ended'),
	).toEqual(
		hops.map(({ runId, ecid }) => ({
			event: 'execution_context_hop_lease_ended',
			runId,
			executionContextId: ecid,
			leaseRun: missingLeaseRun,
		})),
	)
})

test('an expired hop returns an actionable clock-skew 401 and logs its age without a Sentry error', async () => {
	consoleWarn.mockImplementation(() => {})
	mocks.authorizeRunCall.mockResolvedValueOnce({
		ok: false,
		code: 'clock_skew',
	})

	const response = await handleOpenApiRequest({
		...authBase,
		request: signedHopRequest({ signedAt: Date.now() - 67_000 }),
	})

	expect(response.status).toBe(401)
	await expect(response.json()).resolves.toEqual({
		error: {
			code: 'execution_context_lease_invalid',
			message: expect.stringContaining('sync the runner system clock'),
			details: { reason: 'clock_skew' },
		},
	})
	expect(consoleWarn).toHaveBeenCalledWith(
		'execution-context-hop-clock-skew',
		expect.objectContaining({
			path: '/v1/capability-proxy/call',
			signatureAgeAtRejectionMs: expect.any(Number),
		}),
	)
	expect(
		consoleWarn.mock.calls[0]?.[1].signatureAgeAtRejectionMs,
	).toBeGreaterThanOrEqual(67_000)
	expect(mocks.captureException).not.toHaveBeenCalled()
})

test('missing hop signature or disallowed route returns 401 without consuming Sentry quota', async () => {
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
	expect(mocks.captureException).not.toHaveBeenCalled()

	vi.clearAllMocks()
	const routeError = await authenticateApiRequest({
		...authBase,
		request: signedHopRequest(),
		allowExecutionContextLease: false,
	}).catch((thrown: unknown) => thrown)

	expect(routeError).toBeInstanceOf(ApiError)
	expect((routeError as ApiError).status).toBe(401)
	expect((routeError as ApiError).code).toBe('execution_context_lease_invalid')
	expect(mocks.captureException).not.toHaveBeenCalled()
})

async function setupActiveHop() {
	const api = await createOpenApiTestHarness()
	const lease = {
		runId: 'run_success',
		ecid: 'ec_success',
		orgId: api.userId,
		requester: { userId: api.userId, handle: null },
		callerScopes: null,
		runtime: { mode: 'all' },
		deadline: Date.now() + 60_000,
		sharedRun: false,
	} satisfies ExecutionContextLease
	api.sqlite
		.prepare(
			`INSERT INTO execution_contexts (
				id, org_id, operator_user_id, name, public_key_jwk, thumbprint, created_at
			) VALUES (?, ?, ?, 'test-box', '{}', 'test-thumbprint', ?)`,
		)
		.run(
			lease.ecid,
			lease.orgId,
			lease.requester.userId,
			new Date().toISOString(),
		)
	return { api, lease }
}

test('a delayed callback keeps the enablement revision recorded on the lease', async () => {
	const { api, lease } = await setupActiveHop()
	const runId = 'run_activation'
	mocks.authorizeRunCall.mockResolvedValueOnce({
		ok: true,
		lease: {
			...lease,
			runId,
			enablementId: 'trigger-1',
			enablementRevision: 8,
		},
		sessionMs: 1,
	})
	const callback = await authenticateApiRequest({
		...authBase,
		env: api.env,
		request: signedHopRequest({ runId, ecid: lease.ecid }),
		allowExecutionContextLease: true,
	})
	expect(callback.callerContext.request?.credential).toMatchObject({
		contextRunEnablementId: 'trigger-1',
		enablementRevision: 8,
	})
})

test('a successful authenticated hop returns its correlation id and emits one bound diagnostic', async () => {
	silenceExpectedConsoleWarns(['kody-first-capability-dispatch-slow'])
	const { api, lease } = await setupActiveHop()
	mocks.authorizeRunCall.mockResolvedValueOnce({
		ok: true,
		lease,
		sessionMs: 1,
	})
	const pending: Array<Promise<unknown>> = []
	const response = await handleOpenApiRequest({
		...authBase,
		env: api.env,
		request: signedHopRequest({
			runId: lease.runId,
			ecid: lease.ecid,
			body: { path: ['kody', 'metaGetCurrentUser'], args: [{}] },
		}),
		waitUntil: (promise) => pending.push(promise),
	})
	await Promise.all(pending)
	expect(response.status).toBe(200)
	await expect(response.json()).resolves.toEqual({ result: expect.any(Object) })
	const hopId = response.headers.get(hopDiagnosticHeader)
	expect(hopId && runIdFromHopDiagnosticId(hopId)).toBe(lease.runId)
	expect(
		consoleInfo.mock.calls
			.map(([value]) => value)
			.filter((value) => value?.diagnosticType === hopDiagnosticEventType),
	).toEqual([
		{
			diagnosticType: hopDiagnosticEventType,
			diagnosticRunId: lease.runId,
			diagnosticOrgId: lease.orgId,
			diagnosticRequesterId: lease.requester.userId,
			diagnosticProof: expect.any(String),
			hop_id: hopId,
			at: expect.any(String),
			status_code: 200,
			lease_rejection: null,
		},
	])
})

test.each([false, true])(
	'an ended lease keeps its response and diagnostic (normal completion: %s)',
	async (normalCompletion) => {
		const owner = {
			runId: 'run_bound',
			orgId: 'org_bound',
			requesterId: 'person_bound',
		}
		const leaseRun = {
			rowMissing: false,
			outcome: normalCompletion ? 'succeeded' : 'cancelled',
			cancelReason: normalCompletion ? null : 'caller_cancelled',
			failureReason: normalCompletion ? null : 'caller_cancelled',
			endedAt: '2026-01-01T00:00:00.000Z',
			deadline: '2026-01-01T00:01:00.000Z',
			msSinceEndedAt: 120,
		}
		mocks.authorizeRunCall.mockResolvedValueOnce({
			ok: false,
			code: 'lease_ended',
			normalCompletion,
			owner,
			leaseRun,
		})
		const pending: Array<Promise<unknown>> = []
		const response = await handleOpenApiRequest({
			...authBase,
			env: {
				...env,
				COOKIE_SECRET: 'local signing fixture, not a deployed credential',
			},
			request: signedHopRequest({ runId: owner.runId }),
			waitUntil: (promise) => pending.push(promise),
		})
		await Promise.all(pending)
		expect(response.status).toBe(401)
		expect(await response.json()).toMatchObject({
			error: {
				code: 'execution_context_lease_invalid',
				message: expect.stringContaining(
					'Retry the run if it ended unexpectedly.',
				),
			},
		})
		const hopId = response.headers.get(hopDiagnosticHeader)
		expect(hopId && runIdFromHopDiagnosticId(hopId)).toBe(owner.runId)
		const event = consoleInfo.mock.calls
			.map(([value]) => value)
			.find((value) => value?.diagnosticType === hopDiagnosticEventType)
		expect(event).toEqual({
			diagnosticType: hopDiagnosticEventType,
			diagnosticRunId: owner.runId,
			diagnosticOrgId: owner.orgId,
			diagnosticRequesterId: owner.requesterId,
			diagnosticProof: expect.any(String),
			hop_id: hopId,
			at: expect.any(String),
			status_code: 401,
			lease_rejection: 'lease_ended',
			leaseRun,
		})
		expect(mocks.captureException).toHaveBeenCalledTimes(
			normalCompletion ? 0 : 1,
		)
		if (!normalCompletion) {
			expect(mocks.setTag).toHaveBeenCalledWith(
				'execution_context_run_outcome',
				'cancelled',
			)
			expect(mocks.setContext).toHaveBeenCalledWith(
				'execution_context_hop',
				expect.objectContaining({ runId: owner.runId, ...leaseRun }),
			)
		}
	},
)

test('a spoofed run header without an authenticated binding earns no diagnostic', async () => {
	const response = await handleOpenApiRequest({
		...authBase,
		request: signedHopRequest({ runId: 'run_spoofed', omitSignature: true }),
	})
	expect(response.status).toBe(401)
	expect(response.headers.has(hopDiagnosticHeader)).toBe(false)
	expect(mocks.authorizeRunCall).not.toHaveBeenCalled()
	expect(
		consoleInfo.mock.calls.some(
			([value]) => value?.diagnosticType === hopDiagnosticEventType,
		),
	).toBe(false)
})

test('a lease verdict for another run cannot be used to correlate a hop', async () => {
	mocks.authorizeRunCall.mockResolvedValueOnce({
		ok: false,
		code: 'lease_ended',
		normalCompletion: false,
		owner: {
			runId: 'run_bound',
			orgId: 'org_bound',
			requesterId: 'person_bound',
		},
	})
	const response = await handleOpenApiRequest({
		...authBase,
		request: signedHopRequest({ runId: 'run_spoofed' }),
	})
	expect(response.status).toBe(401)
	expect(response.headers.has(hopDiagnosticHeader)).toBe(false)
	expect(
		consoleInfo.mock.calls.some(
			([value]) => value?.diagnosticType === hopDiagnosticEventType,
		),
	).toBe(false)
})
