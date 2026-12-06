import { afterEach, expect, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { storageRunnerDurableObjectName } from '#worker/user-scoped-durable-object-name.ts'
import type { ApiInvocationContext } from './context.ts'

const mocks = vi.hoisted(() => ({
	captureException: vi.fn(),
	packageBindings: { package_1: 'binding_1' } as Record<string, string>,
}))

vi.mock('@sentry/cloudflare', async (original) => ({
	...(await original<object>()),
	captureException: mocks.captureException,
	captureMessage: vi.fn(),
}))

vi.mock('#worker/authorization/authorize.ts', async (original) => ({
	...(await original<object>()),
	authorizeSurface: async () => {},
	runWithRequestPermissions: (_context: unknown, run: () => unknown) => run(),
}))

vi.mock('#worker/usage/record-usage.ts', async (original) => ({
	...(await original<object>()),
	recordUsage: async () => {},
}))

vi.mock(
	'#worker/package-runtime/isolated-local-execute-package-graph.ts',
	() => ({
		serveLocalExecutePackageGraph: async () => ({
			entryPackageIds: Object.keys(mocks.packageBindings),
			modules: [],
			packageBindings: mocks.packageBindings,
		}),
	}),
)

const { invokeApiOperation } = await import('./invoke.ts')
const { localExecutePackageGraphOperationDefinitions } =
	await import('./local-execute-package-graph.ts')

const storageResetMessage =
	'Internal error in Durable Object storage caused object to be reset; reference = abc123'

function setup() {
	const first = vi.fn().mockRejectedValue(new Error(storageResetMessage))
	const second = vi.fn()
	const get = vi
		.fn()
		.mockReturnValueOnce({ recordRunPackages: first })
		.mockReturnValueOnce({ recordRunPackages: second })
	const prewarm = vi.fn()
	const getStorage = vi.fn(() => ({ prewarm }))
	const waitUntil = vi.fn((_work: Promise<unknown>) => {})
	const ctx = {
		env: {
			EXECUTION_CONTEXT_SESSION: {
				idFromName: (name: string) => name,
				get,
			},
			STORAGE_RUNNER: {
				idFromName: (name: string) => name,
				get: getStorage,
			},
		},
		callerContext: { user: { userId: 'user_1' } },
		principal: { kind: 'execution-context-run', ecid: 'ec_1', runId: 'run_1' },
	} as unknown as ApiInvocationContext
	return {
		first,
		second,
		get,
		prewarm,
		getStorage,
		waitUntil,
		callGraph: () =>
			localExecutePackageGraphOperationDefinitions.localExecutePackageGraph.handler(
				{ code: 'export default () => 1' },
				{
					...ctx,
					callerContext: {
						...ctx.callerContext,
						request: {
							org: { id: ownerIdFromStored('org_1') },
						} as ApiInvocationContext['callerContext']['request'],
					},
					waitUntil,
				},
			),
		call: () =>
			invokeApiOperation({
				ctx,
				operationId: 'localExecutePackageGraph',
				params: { code: 'export default () => 1' },
			}),
	}
}

afterEach(() => {
	vi.restoreAllMocks()
	mocks.captureException.mockClear()
	mocks.packageBindings = { package_1: 'binding_1' }
})

test('the startup graph returns while the owner/package storage wake is still pending', async () => {
	const { callGraph, first, prewarm, getStorage, waitUntil } = setup()
	first.mockResolvedValue({ ok: true, prewarmPackageId: 'package_1' })
	const wake = Promise.withResolvers<void>()
	prewarm.mockReturnValue(wake.promise)

	await expect(callGraph()).resolves.toMatchObject({
		packageBindings: { package_1: 'binding_1' },
	})
	expect(getStorage).toHaveBeenCalledExactlyOnceWith(
		storageRunnerDurableObjectName(
			ownerIdFromStored('org_1'),
			'package:package_1',
		),
	)
	expect(prewarm).toHaveBeenCalledTimes(1)
	expect(prewarm).toHaveBeenCalledWith('run_1')
	expect(waitUntil).toHaveBeenCalledTimes(1)
	wake.resolve()
	await waitUntil.mock.calls[0]![0]
})

test('a rejected storage wake is logged without failing the graph', async () => {
	const { callGraph, first, prewarm, waitUntil } = setup()
	const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
	const failure = new Error('wake failed')
	first.mockResolvedValue({ ok: true, prewarmPackageId: 'package_1' })
	prewarm.mockRejectedValue(failure)

	await expect(callGraph()).resolves.toMatchObject({
		packageBindings: { package_1: 'binding_1' },
	})
	await expect(waitUntil.mock.calls[0]![0]).resolves.toBeUndefined()
	expect(warning).toHaveBeenCalledWith(
		'execution-context-storage-prewarm-failed',
		failure,
	)
})

test('an empty startup graph neither records packages nor wakes storage', async () => {
	mocks.packageBindings = {}
	const { callGraph, get, getStorage, waitUntil } = setup()

	await expect(callGraph()).resolves.toMatchObject({ packageBindings: {} })
	expect(get).not.toHaveBeenCalled()
	expect(getStorage).not.toHaveBeenCalled()
	expect(waitUntil).not.toHaveBeenCalled()
})

test('package graph records packages on a fresh stub after a transient session reset', async () => {
	const { call, first, second, get } = setup()
	second.mockResolvedValue({ ok: true })

	await expect(call()).resolves.toMatchObject({
		packageBindings: { package_1: 'binding_1' },
	})
	expect(get.mock.calls).toEqual([['ec_1'], ['ec_1']])
	expect(second).toHaveBeenCalledExactlyOnceWith({
		runId: 'run_1',
		entryPackageIds: ['package_1'],
		packageIds: ['package_1'],
	})
	expect(first.mock.calls).toEqual(second.mock.calls)
	expect(mocks.captureException).not.toHaveBeenCalled()
})

test('package graph preserves its error response after two session resets without a Sentry exception', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {})
	const { call, first, second, get } = setup()
	second.mockRejectedValue(new Error(storageResetMessage))

	await expect(call()).rejects.toMatchObject({
		status: 503,
		code: 'internal_error',
		headers: { 'Retry-After': '5' },
	})
	expect(get).toHaveBeenCalledTimes(2)
	expect(first).toHaveBeenCalledTimes(1)
	expect(second).toHaveBeenCalledTimes(1)
	expect(mocks.captureException).not.toHaveBeenCalled()
})
