import { afterEach, expect, test, vi } from 'vitest'
import type { ApiInvocationContext } from './context.ts'

const mocks = vi.hoisted(() => ({
	captureException: vi.fn(),
	firstBundleMissingDependencyIds: undefined as
		| { id: string; name: string }
		| undefined,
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
			entryPackageIds: ['package_1'],
			packageIds: ['package_1'],
			response: Response.json({
				modules: [],
				packageBindings: { package_1: 'binding_1' },
			}),
			firstBundleMissingDependencyIds: mocks.firstBundleMissingDependencyIds,
		}),
	}),
)

const { invokeApiOperation } = await import('./invoke.ts')

const storageResetMessage =
	'Internal error in Durable Object storage caused object to be reset; reference = abc123'

function setup() {
	const first = vi.fn().mockRejectedValue(new Error(storageResetMessage))
	const second = vi.fn()
	const get = vi
		.fn()
		.mockReturnValueOnce({ recordRunPackages: first })
		.mockReturnValueOnce({ recordRunPackages: second })
	const ctx = {
		env: {
			EXECUTION_CONTEXT_SESSION: {
				idFromName: (name: string) => name,
				get,
			},
		},
		callerContext: {
			user: { userId: 'user_1', personalOrgId: 'user_1' },
			request: {
				org: { id: 'user_1' },
				credential: { kind: 'api-token', id: null },
				attribution: { kind: 'user', userId: 'user_1' },
				actor: { userId: 'user_1' },
			},
		},
		principal: { kind: 'execution-context-run', ecid: 'ec_1', runId: 'run_1' },
	} as unknown as ApiInvocationContext
	return {
		first,
		second,
		get,
		call: async () => {
			const response = (await invokeApiOperation({
				ctx,
				operationId: 'localExecutePackageGraph',
				params: { code: 'export default () => 1' },
			})) as Response
			return await response.json()
		},
	}
}

afterEach(() => {
	vi.restoreAllMocks()
	mocks.captureException.mockClear()
	mocks.firstBundleMissingDependencyIds = undefined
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

test('package graph records missing bundle provenance without exposing it in the response', async () => {
	const bundle = { id: 'package_1', name: '@test/legacy' }
	mocks.firstBundleMissingDependencyIds = bundle
	const { call, second } = setup()
	second.mockResolvedValue({ ok: true })
	expect(await call()).not.toHaveProperty('firstBundleMissingDependencyIds')
	expect(second).toHaveBeenCalledWith({
		runId: 'run_1',
		entryPackageIds: ['package_1'],
		packageIds: ['package_1'],
		firstBundleMissingDependencyIds: bundle,
	})
})
