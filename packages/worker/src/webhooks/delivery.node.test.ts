import { beforeEach, expect, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	boundedResponseJson,
	parseStoredResponse,
} from '#worker/package-invocations/repo.ts'
import { resolveExistingInvocation } from '#worker/package-invocations/idempotency.ts'
import {
	describeWebhookDeliveryFailure,
	dispatchWebhookInvocation,
	recordWebhookDelivery,
} from './delivery.ts'

const mocks = vi.hoisted(() => ({
	recordRunRecord: vi.fn(),
	planEnablementRuns: vi.fn(),
	resolveBackgroundMcpUser: vi.fn(),
	invokePackageExport: vi.fn(),
}))

vi.mock('#worker/enablements/run-gate.ts', () => ({
	planEnablementRuns: mocks.planEnablementRuns,
}))
vi.mock('#worker/identity/background-mcp-user.ts', () => ({
	resolveBackgroundMcpUser: mocks.resolveBackgroundMcpUser,
}))
vi.mock('#worker/package-invocations/service.ts', () => ({
	invokePackageExport: mocks.invokePackageExport,
}))

vi.mock('#worker/run-records/service.ts', () => ({
	recordRunRecord: (...args: Array<unknown>) => mocks.recordRunRecord(...args),
}))

beforeEach(() => {
	mocks.planEnablementRuns.mockResolvedValue({ runs: [], skipped: [] })
	mocks.recordRunRecord.mockReset()
	mocks.recordRunRecord.mockResolvedValue({ id: 'run-1' })
})

const endpoint = {
	id: 'endpoint-1',
	userId: ownerIdFromStored('user-1'),
	packageId: 'package-1',
	webhookName: 'github',
}

test('a webhook changed while the request was being built does not dispatch', async () => {
	let active = true
	const enabler = { userId: 'user-1', username: 'owner' }
	mocks.planEnablementRuns.mockResolvedValueOnce({
		runs: [{ id: 'webhook-rule', enabler, role: 'owner', revision: 1 }],
		skipped: [],
		isCurrent: async () => active,
	})
	mocks.resolveBackgroundMcpUser.mockImplementationOnce(async () => {
		active = false
		return enabler
	})
	const result = await dispatchWebhookInvocation({
		env: {} as Env,
		baseUrl: 'https://kody.test',
		endpoint,
		packageKodyId: 'demo',
		exportName: 'incoming',
		params: {},
		idempotencyKey: 'webhook-test-1',
	})
	expect(result).toMatchObject({
		status: 409,
		request: null,
		body: { error: { code: 'enablement_not_on' } },
	})
	expect(mocks.invokePackageExport).not.toHaveBeenCalled()
})

const typecheckFailure =
	"src/index.ts Argument of type '(params: { name: string; }) => Promise<string>' is not assignable to parameter of type '(params?: Record<string, unknown>) => unknown'."

test('a failed webhook run carries the export error message, not only the HTTP status', async () => {
	await recordWebhookDelivery({
		env: {} as Env,
		endpoint,
		kodyId: 'example-package',
		outcome: 'failed',
		httpStatus: 502,
		error: 'invocation_status_500',
		payloadBytes: 10,
		invocationId: 'delivery-1',
		startedAt: '2026-10-23T19:03:00.000Z',
		invocationErrorCode: 'invocation_failed',
		invocationBody: {
			ok: false,
			error: { code: 'invocation_failed', message: typecheckFailure },
		},
		logs: [
			{
				level: 'error',
				message: 'Webhook export invocation failed with HTTP 500.',
			},
		],
	})
	expect(mocks.recordRunRecord).toHaveBeenCalledWith(
		expect.objectContaining({
			status: 'error',
			error: {
				name: 'invocation_status_500',
				message: `invocation_status_500: ${typecheckFailure}`,
			},
			logs: [
				{
					level: 'error',
					message: 'Webhook export invocation failed with HTTP 500.',
				},
				{
					level: 'error',
					message: `Export error: ${typecheckFailure}`,
					fields: { code: 'invocation_failed' },
				},
			],
		}),
	)
})

test('the copied export error is sanitized', () => {
	const leaked = `ghp_${'x9'.repeat(18)}`
	const failure = describeWebhookDeliveryFailure({
		error: 'invocation_status_500',
		invocationBody: {
			error: {
				code: 'invocation_failed',
				message: `GitHub rejected Authorization: Bearer ${leaked}`,
			},
		},
	})
	expect(failure?.error.name).toBe('invocation_status_500')
	expect(failure?.error.message).toBe(
		'invocation_status_500: GitHub rejected Authorization: Bearer [redacted]',
	)
	expect(JSON.stringify(failure)).not.toContain(leaked)
})

test('successful deliveries and failures without an export message keep the old shape', async () => {
	expect(
		describeWebhookDeliveryFailure({
			error: 'invocation_status_502',
			invocationBody: { ok: false },
		}),
	).toBeNull()
	await recordWebhookDelivery({
		env: {} as Env,
		endpoint,
		kodyId: 'example-package',
		outcome: 'delivered',
		httpStatus: 202,
		payloadBytes: 10,
		startedAt: '2026-10-23T19:03:00.000Z',
		invocationBody: { ok: true, result: { ok: true } },
	})
	expect(mocks.recordRunRecord).toHaveBeenLastCalledWith(
		expect.objectContaining({ status: 'success', error: undefined }),
	)
	await recordWebhookDelivery({
		env: {} as Env,
		endpoint,
		kodyId: 'example-package',
		outcome: 'failed',
		httpStatus: 502,
		error: 'invocation_status_502',
		payloadBytes: 10,
		startedAt: '2026-10-23T19:03:00.000Z',
	})
	expect(mocks.recordRunRecord).toHaveBeenLastCalledWith(
		expect.objectContaining({
			status: 'error',
			error: 'invocation_status_502',
		}),
	)
})

test('recordWebhookDelivery stores executionContext metadata from the bound export run', async () => {
	const executionContext = {
		id: 'ec_studio',
		name: 'Studio Mac',
		attempts: [
			{ target: 'ec_studio', name: 'Studio Mac', outcome: 'ran' as const },
		],
		fellBackToCloud: false,
	}
	await recordWebhookDelivery({
		env: {} as Env,
		endpoint,
		kodyId: 'example-package',
		outcome: 'delivered',
		httpStatus: 200,
		payloadBytes: 12,
		invocationId: 'delivery-ec-1',
		startedAt: '2026-10-23T19:03:00.000Z',
		executionContext,
	})
	expect(mocks.recordRunRecord).toHaveBeenLastCalledWith(
		expect.objectContaining({
			status: 'success',
			context: expect.objectContaining({
				surface: 'webhook',
				metadata: expect.objectContaining({
					executionContext,
				}),
			}),
		}),
	)
})

test('dispatchWebhookInvocation forwards onExecutionContextUpdate and returns executionContext', async () => {
	const enabler = { userId: 'user-1', username: 'owner' }
	const executionContext = {
		id: 'ec_studio',
		name: 'Studio Mac',
		attempts: [
			{ target: 'ec_studio', name: 'Studio Mac', outcome: 'ran' as const },
		],
		fellBackToCloud: false,
	}
	mocks.planEnablementRuns.mockResolvedValueOnce({
		runs: [{ id: 'webhook-rule', enabler, role: 'owner', revision: 1 }],
		skipped: [],
		isCurrent: async () => true,
	})
	mocks.resolveBackgroundMcpUser.mockResolvedValueOnce(enabler)
	mocks.invokePackageExport.mockResolvedValueOnce({
		status: 200,
		body: { ok: true, result: { handled: true } },
		executionContext,
	})
	const onExecutionContextUpdate = vi.fn()
	const result = await dispatchWebhookInvocation({
		env: {} as Env,
		baseUrl: 'https://kody.test',
		endpoint,
		packageKodyId: 'demo',
		exportName: 'incoming',
		params: {},
		idempotencyKey: 'webhook-ec-test-1',
		onExecutionContextUpdate,
	})
	expect(result.executionContext).toEqual(executionContext)
	expect(mocks.invokePackageExport).toHaveBeenCalledWith(
		expect.objectContaining({
			onExecutionContextUpdate,
		}),
	)
})

test('stored invocation responses preserve executionContext across idempotency replay', () => {
	const executionContext = {
		id: 'ec_studio',
		name: 'Studio Mac',
		attempts: [
			{ target: 'ec_studio', name: 'Studio Mac', outcome: 'ran' as const },
		],
		fellBackToCloud: false,
	}
	const serialized = boundedResponseJson({
		status: 200,
		body: { ok: true, idempotency: { key: 'k1', replayed: false } },
		executionContext,
	})
	const parsed = parseStoredResponse(serialized)
	expect(parsed?.executionContext).toEqual(executionContext)
	const replayed = resolveExistingInvocation({
		record: {
			requestHash: 'hash-1',
			status: 'completed',
			storedResponse: parsed,
		},
		requestHash: 'hash-1',
		idempotencyKey: 'k1',
	})
	expect(replayed.executionContext).toEqual(executionContext)
})

test('recordWebhookDelivery omits queued executionContext metadata on terminal delivery rows', async () => {
	mocks.recordRunRecord.mockClear()
	await recordWebhookDelivery({
		env: {} as Env,
		endpoint: {
			id: 'wh_2',
			userId: ownerIdFromStored('user-1'),
			packageId: 'pkg_1',
			exportName: 'handleHook',
			name: 'deploy',
		},
		kodyId: 'kody_pkg_1',
		outcome: 'delivered',
		httpStatus: 202,
		payloadBytes: 42,
		startedAt: '2026-12-25T00:00:00.000Z',
		executionContext: {
			id: 'ec_studio',
			name: 'Studio Mac',
			attempts: [
				{ target: 'ec_studio', name: 'Studio Mac', outcome: 'offline' },
				{ target: 'ec_studio', name: 'Studio Mac', outcome: 'queued' },
			],
			fellBackToCloud: false,
		},
	})

	expect(mocks.recordRunRecord).toHaveBeenCalledTimes(1)
	const call = mocks.recordRunRecord.mock.calls[0]?.[0] as {
		context: { metadata?: Record<string, unknown> }
	}
	expect(call.context.metadata?.['executionContext']).toBeUndefined()
})
