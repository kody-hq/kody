import { beforeEach, expect, test, vi } from 'vitest'
import type { ApiInvocationContext } from './context.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'

const mockFns = vi.hoisted(() => ({
	buildKodyToolContext: vi.fn(),
	createCapabilityProxyPackageHostTools: vi.fn(),
}))

vi.mock('#mcp/run-kody-registry.ts', () => ({
	buildKodyToolContext: mockFns.buildKodyToolContext,
	createWorkflowTools: () => ({}),
}))

vi.mock('./capability-proxy-package-grants.ts', () => ({
	authorizeLocalExecutePackageBinding: vi.fn(),
	createCapabilityProxyPackageHostTools:
		mockFns.createCapabilityProxyPackageHostTools,
}))

import { runCapabilityProxyCall } from './capability-proxy.ts'

function fakeContext(serverTiming: Array<ServerTimingEntry>) {
	return {
		env: {} as Env,
		callerContext: {
			baseUrl: 'https://kody.codes',
			user: { userId: 'usr_1', email: 'a@example.com' },
		},
		principal: {
			kind: 'execution-context-run',
			ecid: 'ec_1',
			runId: 'run_1',
			requesterUserId: 'usr_1',
			orgId: 'org_1',
			byOperator: true,
			deadline: Date.now() + 60_000,
			runtime: { mode: 'all' },
			credentials: null,
			packages: null,
		},
		serverTiming,
	} as unknown as ApiInvocationContext
}

beforeEach(() => {
	mockFns.buildKodyToolContext.mockReset()
	mockFns.createCapabilityProxyPackageHostTools.mockReset()
})

test('packageStorageSql skips buildKodyToolContext and records pkg_host_tools and dispatch timing', async () => {
	const sqlSpy = vi.fn().mockResolvedValue({ rows: [{ n: 1 }] })
	mockFns.createCapabilityProxyPackageHostTools.mockResolvedValue({
		packageStorageSql: sqlSpy,
	})
	const serverTiming: Array<ServerTimingEntry> = []

	const out = await runCapabilityProxyCall({
		ctx: fakeContext(serverTiming),
		call: {
			path: ['kody', 'packageStorageSql'],
			args: [{ query: 'SELECT 1 AS n' }],
		},
	})

	expect(out).toEqual({ result: { rows: [{ n: 1 }] } })
	expect(sqlSpy).toHaveBeenCalledWith({ query: 'SELECT 1 AS n' })
	expect(mockFns.buildKodyToolContext).not.toHaveBeenCalled()
	expect(serverTiming.map((e) => e.name)).toEqual([
		'pkg_host_tools',
		'dispatch',
	])
})

test('packageStorageSqlBatch dispatches one host call for all statements', async () => {
	const results = [{ rows: [{ n: 1 }] }, { rows: [{ n: 2 }] }]
	const sqlBatch = vi.fn().mockResolvedValue(results)
	mockFns.createCapabilityProxyPackageHostTools.mockResolvedValue({
		packageStorageSqlBatch: sqlBatch,
	})
	const args = {
		packageId: 'package-binding',
		statements: [
			{ query: 'select ? as n', params: [1] },
			{ query: 'select ? as n', params: [2] },
		],
	}
	await expect(
		runCapabilityProxyCall({
			ctx: fakeContext([]),
			call: { path: ['kody', 'packageStorageSqlBatch'], args: [args] },
		}),
	).resolves.toEqual({ result: results })
	expect(sqlBatch).toHaveBeenCalledExactlyOnceWith(args)
	expect(mockFns.buildKodyToolContext).not.toHaveBeenCalled()
})

test('non-MCP kody capability passes singleCapabilityName to buildKodyToolContext and records tool_ctx and dispatch timing', async () => {
	const listSpy = vi.fn().mockResolvedValue({ contexts: [] })
	mockFns.buildKodyToolContext.mockResolvedValue({
		tools: { executionContextList: listSpy },
		mcpServers: [],
	})
	const serverTiming: Array<ServerTimingEntry> = []

	const out = await runCapabilityProxyCall({
		ctx: fakeContext(serverTiming),
		call: {
			path: ['kody', 'executionContextList'],
			args: [{}],
		},
	})

	expect(out).toEqual({ result: { contexts: [] } })
	expect(mockFns.buildKodyToolContext).toHaveBeenCalledWith(
		expect.anything(),
		expect.anything(),
		expect.objectContaining({
			singleCapabilityName: 'executionContextList',
			localExecuteHop: true,
		}),
	)
	expect(serverTiming.map((e) => e.name)).toEqual(['tool_ctx', 'dispatch'])
})
