import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi, type MockInstance } from 'vitest'
import { createPackageStaticCallMeterTools } from './package-static-call-usage.ts'

async function withRecordUsageSpy(
	run: (recordUsageSpy: MockInstance) => Promise<void>,
) {
	const usageModule = await import('#worker/usage/record-usage.ts')
	const recordUsageSpy = vi
		.spyOn(usageModule, 'recordUsage')
		.mockReturnValue(Effect.succeed(undefined))
	try {
		await run(recordUsageSpy)
	} finally {
		recordUsageSpy.mockRestore()
	}
}

test('records only granted, valid, sanitized package_static_call events', async () => {
	await withRecordUsageSpy(async (recordUsageSpy) => {
		const env = {} as Env
		const tools = createPackageStaticCallMeterTools({
			env,
			userId: ownerIdFromStored('user-1'),
			grantedPackageIds: new Set(['pkg-callee']),
		})
		expect(tools).toBeDefined()

		await runEdge(
			tools?.record({
				events: [
					{ packageId: 'pkg-callee', durationMs: 42, outcome: 'success' },
					{ packageId: 'pkg-callee', durationMs: 7, outcome: 'error' },
					{
						packageId: 'pkg-other-users-package',
						durationMs: 1,
						outcome: 'success',
					},
					{ packageId: '', durationMs: 1, outcome: 'success' },
					{ durationMs: 1, outcome: 'success' },
					{ packageId: 42, durationMs: 1, outcome: 'success' },
					'not-an-object',
					{ packageId: 'pkg-callee', durationMs: 1, outcome: 'made-up' },
				],
			}) ?? Effect.void,
		)
		expect(recordUsageSpy).not.toHaveBeenCalled()
		await runEdge(tools?.finalize({ runFailed: true }) ?? Effect.void)
		expect(recordUsageSpy).toHaveBeenCalledTimes(2)
		expect(recordUsageSpy).toHaveBeenNthCalledWith(1, env, {
			userId: ownerIdFromStored('user-1'),
			eventType: 'package_static_call',
			entityId: 'pkg-callee',
			durationMs: 42,
			outcome: 'success',
		})
		expect(recordUsageSpy).toHaveBeenNthCalledWith(
			2,
			env,
			expect.objectContaining({
				entityId: 'pkg-callee',
				outcome: 'error',
				durationMs: 7,
			}),
		)
		expect(recordUsageSpy.mock.calls[1]?.[1]).not.toHaveProperty('errorName')

		recordUsageSpy.mockClear()
		const nextTools = createPackageStaticCallMeterTools({
			env,
			userId: ownerIdFromStored('user-1'),
			grantedPackageIds: new Set(['pkg-callee']),
		})
		await runEdge(
			nextTools?.record({
				events: [
					{ packageId: 'pkg-callee', durationMs: -5, outcome: 'success' },
					{
						packageId: 'pkg-callee',
						durationMs: 'not-a-number',
						outcome: 'success',
					},
				],
			}) ?? Effect.void,
		)
		await runEdge(nextTools?.finalize({ runFailed: false }) ?? Effect.void)
		expect(recordUsageSpy).toHaveBeenCalledTimes(2)
		for (const call of recordUsageSpy.mock.calls) {
			expect(call[1]).toEqual(expect.objectContaining({ durationMs: null }))
		}
	})
})

test('records sanitized errorName on static-call errors and caught throws', async () => {
	await withRecordUsageSpy(async (recordUsageSpy) => {
		const tools = createPackageStaticCallMeterTools({
			env: {} as Env,
			userId: ownerIdFromStored('user-1'),
			grantedPackageIds: new Set(['pkg-callee']),
		})
		await runEdge(
			tools?.record({
				events: [
					{
						packageId: 'pkg-callee',
						durationMs: 2,
						outcome: 'error',
						errorName: 'credential_need_undeclared',
					},
					{
						packageId: 'pkg-callee',
						durationMs: 3,
						outcome: 'error',
						errorName: 'not a code!!',
					},
				],
			}) ?? Effect.void,
		)
		await runEdge(tools?.finalize({ runFailed: false }) ?? Effect.void)
		expect(recordUsageSpy).toHaveBeenCalledTimes(2)
		expect(recordUsageSpy.mock.calls[0]?.[1]).toEqual(
			expect.objectContaining({
				outcome: 'caught',
				errorName: 'credential_need_undeclared',
			}),
		)
		expect(recordUsageSpy.mock.calls[1]?.[1]).toEqual(
			expect.objectContaining({
				outcome: 'caught',
			}),
		)
		expect(recordUsageSpy.mock.calls[1]?.[1]).not.toHaveProperty('errorName')
	})
})

test('falls back to fallbackPackageId when innermost id is not granted', async () => {
	await withRecordUsageSpy(async (recordUsageSpy) => {
		const tools = createPackageStaticCallMeterTools({
			env: {} as Env,
			userId: ownerIdFromStored('user-1'),
			grantedPackageIds: new Set(['pkg-outer']),
		})
		await runEdge(
			tools?.record({
				events: [
					{
						packageId: 'pkg-inner-not-listed',
						fallbackPackageId: 'pkg-outer',
						durationMs: 4,
						outcome: 'error',
						errorName: 'InnerBoomError',
					},
				],
			}) ?? Effect.void,
		)
		await runEdge(tools?.finalize({ runFailed: false }) ?? Effect.void)
		expect(recordUsageSpy).toHaveBeenCalledOnce()
		expect(recordUsageSpy.mock.calls[0]?.[1]).toEqual(
			expect.objectContaining({
				entityId: 'pkg-outer',
				outcome: 'caught',
				errorName: 'InnerBoomError',
			}),
		)
	})
})

test('keeps static-call errorName when the run failed', async () => {
	await withRecordUsageSpy(async (recordUsageSpy) => {
		const tools = createPackageStaticCallMeterTools({
			env: {} as Env,
			userId: ownerIdFromStored('user-1'),
			grantedPackageIds: new Set(['pkg-callee']),
		})
		await runEdge(
			tools?.record({
				events: [
					{
						packageId: 'pkg-callee',
						durationMs: 2,
						outcome: 'error',
						errorName: 'credential_need_undeclared',
					},
				],
			}) ?? Effect.void,
		)
		await runEdge(tools?.finalize({ runFailed: true }) ?? Effect.void)
		expect(recordUsageSpy).toHaveBeenCalledOnce()
		expect(recordUsageSpy.mock.calls[0]?.[1]).toEqual(
			expect.objectContaining({
				outcome: 'error',
				errorName: 'credential_need_undeclared',
			}),
		)
	})
})

test('rewrites thrown static calls to caught when the run succeeded', async () => {
	await withRecordUsageSpy(async (recordUsageSpy) => {
		const tools = createPackageStaticCallMeterTools({
			env: {} as Env,
			userId: ownerIdFromStored('user-1'),
			grantedPackageIds: new Set(['pkg-callee']),
		})
		await runEdge(
			tools?.record({
				events: [
					{ packageId: 'pkg-callee', durationMs: 3, outcome: 'success' },
					{ packageId: 'pkg-callee', durationMs: 4, outcome: 'error' },
					{ packageId: 'pkg-callee', durationMs: 5, outcome: 'error' },
				],
			}) ?? Effect.void,
		)
		await runEdge(tools?.finalize({ runFailed: false }) ?? Effect.void)
		expect(recordUsageSpy).toHaveBeenCalledTimes(3)
		expect(recordUsageSpy.mock.calls.map((call) => call[1].outcome)).toEqual([
			'success',
			'caught',
			'caught',
		])
	})
})

test('caps recorded events per run, cumulatively across batches', async () => {
	await withRecordUsageSpy(async (recordUsageSpy) => {
		const tools = createPackageStaticCallMeterTools({
			env: {} as Env,
			userId: ownerIdFromStored('user-1'),
			grantedPackageIds: new Set(['pkg-callee']),
		})
		const grantedEvent = {
			packageId: 'pkg-callee',
			durationMs: 1,
			outcome: 'success',
		}
		await runEdge(
			tools?.record({
				events: Array.from({ length: 500 }, () => grantedEvent),
			}) ?? Effect.void,
		)
		await runEdge(
			tools?.record({
				events: Array.from({ length: 50 }, () => grantedEvent),
			}) ?? Effect.void,
		)
		await runEdge(tools?.finalize({ runFailed: false }) ?? Effect.void)
		expect(recordUsageSpy).toHaveBeenCalledTimes(200)

		recordUsageSpy.mockClear()
		const freshTools = createPackageStaticCallMeterTools({
			env: {} as Env,
			userId: ownerIdFromStored('user-1'),
			grantedPackageIds: new Set(['pkg-callee']),
		})
		await runEdge(
			freshTools?.record({
				events: Array.from({ length: 150 }, () => grantedEvent),
			}) ?? Effect.void,
		)
		await runEdge(
			freshTools?.record({
				events: Array.from({ length: 150 }, () => grantedEvent),
			}) ?? Effect.void,
		)
		await runEdge(freshTools?.finalize({ runFailed: false }) ?? Effect.void)
		expect(recordUsageSpy).toHaveBeenCalledTimes(200)
	})
})

test('requires a calling user and never throws into the call path', async () => {
	expect(
		createPackageStaticCallMeterTools({
			env: {} as Env,
			userId: null,
			grantedPackageIds: new Set(['pkg-callee']),
		}),
	).toBeUndefined()
	expect(
		createPackageStaticCallMeterTools({
			env: {} as Env,
			userId: '   ' as OwnerId,
			grantedPackageIds: new Set(['pkg-callee']),
		}),
	).toBeUndefined()

	const usageModule = await import('#worker/usage/record-usage.ts')
	const recordUsageSpy = vi
		.spyOn(usageModule, 'recordUsage')
		.mockImplementation(() => {
			throw new Error('sink exploded')
		})
	try {
		const tools = createPackageStaticCallMeterTools({
			env: {} as Env,
			userId: ownerIdFromStored('user-1'),
			grantedPackageIds: new Set(['pkg-callee']),
		})
		await expect(
			runEdge(
				tools?.record({
					events: [
						{ packageId: 'pkg-callee', durationMs: 1, outcome: 'success' },
					],
				}) ?? Effect.void,
			),
		).resolves.toBeUndefined()
		await expect(
			runEdge(tools?.record({ events: 'not-an-array' }) ?? Effect.void),
		).resolves.toBeUndefined()
		await expect(
			runEdge(tools?.record({}) ?? Effect.void),
		).resolves.toBeUndefined()
		await expect(
			runEdge(tools?.finalize({ runFailed: false }) ?? Effect.void),
		).resolves.toBeUndefined()
	} finally {
		recordUsageSpy.mockRestore()
	}
})
