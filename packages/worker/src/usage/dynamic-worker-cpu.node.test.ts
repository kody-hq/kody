import {
	ownerIdFromStored,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'

const recordUsage = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('./record-usage.ts', () => ({ recordUsage }))

const recordPackageAppCpuSampleRpc = vi.hoisted(() =>
	vi.fn(async (_sample: unknown) => undefined),
)
const runLogRpc = vi.hoisted(() =>
	vi.fn((_input: unknown) => ({
		recordPackageAppCpuSample: recordPackageAppCpuSampleRpc,
	})),
)

vi.mock('#worker/run-records/service.ts', () => ({ runLogRpc }))

import {
	packageAppCpuSampleChannel,
	packageAppCpuSampleFromTrace,
	recordDynamicWorkerCpu,
	recordDynamicWorkerTrace,
	recordPackageAppCpuSample,
} from './dynamic-worker-cpu.ts'

const props = {
	userId: ownerIdFromStored('user-1'),
	workerId: 'dw_abc',
	sandbox: { packageId: null },
}
const usageEnv = { USAGE_EVENTS: { writeDataPoint() {} } }

test('an org-scoped platform tail cannot opt into billing with a trace alone', async () => {
	await recordDynamicWorkerCpu({
		env: usageEnv as never,
		props: { userId: props.userId, workerId: 'org-host' },
		event: {
			cpuTime: 8,
			wallTime: 9,
			outcome: 'ok',
			event: { rpcMethod: 'evaluate' },
		},
	})
	expect(recordUsage).not.toHaveBeenCalled()
})

test('records the platform cpuTime, with wall time only as duration', async () => {
	await recordDynamicWorkerCpu({
		env: usageEnv as never,
		props,
		event: { cpuTime: 12.6, wallTime: 830.2, outcome: 'ok' },
	})
	expect(recordUsage).toHaveBeenCalledWith(usageEnv, {
		userId: ownerIdFromStored('user-1'),
		eventType: 'dynamic_worker_cpu',
		surface: 'sandbox',
		entityId: 'dw_abc',
		cpuMs: 12.6,
		durationMs: 830,
		outcome: 'success',
	})
})

test('failed invocations record as errors and zero CPU still counts delivery', async () => {
	await recordDynamicWorkerCpu({
		env: usageEnv as never,
		props: { ...props, sandbox: { packageId: 'pkg-2' } },
		event: { cpuTime: 0, wallTime: 5, outcome: 'exceededCpu' },
	})
	expect(recordUsage).toHaveBeenCalledWith(
		usageEnv,
		expect.objectContaining({ cpuMs: 0, outcome: 'error', packageId: 'pkg-2' }),
	)
})

test('missing users, non-numeric CPU, and no Analytics Engine are skipped', async () => {
	await recordDynamicWorkerCpu({
		env: {} as never,
		props,
		event: { cpuTime: 4, wallTime: 5, outcome: 'ok' },
	})
	await recordDynamicWorkerCpu({
		env: usageEnv as never,
		props: { ...props, userId: '' as OwnerId },
		event: { cpuTime: 4, wallTime: 5, outcome: 'ok' },
	})
	await recordDynamicWorkerCpu({
		env: usageEnv as never,
		props,
		event: { cpuTime: Number.NaN, wallTime: 5, outcome: 'ok' },
	})
	expect(recordUsage).not.toHaveBeenCalled()
})

const packageAppProps = {
	userId: ownerIdFromStored('user-1'),
	workerId: 'pa_abc',
	packageApp: { packageId: 'pkg-1', packageName: 'my-app' },
}
const requestId = '0b6f2c1e-7a4d-4c3b-9e1f-2a3b4c5d6e7f'

function packageAppTrace(input: {
	marker?: { cold: boolean; requestId: string } | null
}) {
	return {
		cpuTime: 7.25,
		wallTime: 412.5,
		outcome: 'ok',
		eventTimestamp: Date.parse('2026-11-07T12:00:00.000Z'),
		event: {
			request: {
				url: 'https://app.example/dashboard?secret=1',
				method: 'GET',
				headers: {},
			},
			response: { status: 200 },
		},
		diagnosticsChannelEvents: input.marker
			? [
					{
						channel: packageAppCpuSampleChannel,
						message: input.marker,
						timestamp: 0,
					},
				]
			: [],
	} as never
}

test('package-app trace with a sample marker becomes a sample, path without query', () => {
	expect(
		packageAppCpuSampleFromTrace({
			props: packageAppProps,
			event: packageAppTrace({ marker: { cold: true, requestId } }),
		}),
	).toEqual({
		requestId,
		occurredAt: '2026-11-07T12:00:00.000Z',
		packageId: 'pkg-1',
		packageName: 'my-app',
		cold: true,
		cpuMs: 7.25,
		wallMs: 412.5,
		path: '/dashboard',
		status: 200,
		outcome: 'ok',
	})
})

test('unsampled or malformed package-app traces are skipped', () => {
	expect(
		packageAppCpuSampleFromTrace({
			props: packageAppProps,
			event: packageAppTrace({ marker: null }),
		}),
	).toBeNull()
	expect(
		packageAppCpuSampleFromTrace({
			props: packageAppProps,
			event: packageAppTrace({ marker: { cold: false, requestId: 'nope' } }),
		}),
	).toBeNull()
	expect(
		packageAppCpuSampleFromTrace({
			props,
			event: packageAppTrace({ marker: { cold: true, requestId } }),
		}),
	).toBeNull()
})

test('package-app samples go to the RunLog and never to usage metering', async () => {
	recordUsage.mockClear()
	await recordPackageAppCpuSample({
		env: usageEnv as never,
		props: packageAppProps,
		event: packageAppTrace({ marker: { cold: false, requestId } }),
	})
	expect(recordUsage).not.toHaveBeenCalled()
	expect(runLogRpc).toHaveBeenCalledWith({
		env: usageEnv,
		userId: ownerIdFromStored('user-1'),
	})
	expect(recordPackageAppCpuSampleRpc).toHaveBeenCalledWith(
		expect.objectContaining({ requestId, cold: false, cpuMs: 7.25 }),
	)
})

test.each([false, true])(
	'app fetch CPU is recorded once regardless of Activity sampling (%s)',
	async (sampled) => {
		recordUsage.mockClear()
		recordPackageAppCpuSampleRpc.mockClear()
		await recordDynamicWorkerTrace({
			env: usageEnv as never,
			props: packageAppProps,
			event: packageAppTrace({
				marker: sampled ? { cold: false, requestId } : null,
			}),
		})
		expect(recordUsage).toHaveBeenCalledTimes(1)
		expect(recordUsage).toHaveBeenCalledWith(
			usageEnv,
			expect.objectContaining({
				userId: props.userId,
				surface: 'app_fetch',
				packageId: 'pkg-1',
				cpuMs: 7.25,
			}),
		)
		expect(recordPackageAppCpuSampleRpc).toHaveBeenCalledTimes(sampled ? 1 : 0)
	},
)

test('only the app realtime handler is a metered RPC, including zero CPU', async () => {
	recordUsage.mockClear()
	for (const rpcMethod of [
		'prewarm',
		'invokePreview',
		'other',
		'handleRealtimeEvent',
	]) {
		await recordDynamicWorkerCpu({
			env: usageEnv as never,
			props: packageAppProps,
			event: { cpuTime: 0, wallTime: 12, outcome: 'ok', event: { rpcMethod } },
		})
	}
	expect(recordUsage).toHaveBeenCalledTimes(1)
	expect(recordUsage).toHaveBeenCalledWith(
		usageEnv,
		expect.objectContaining({
			surface: 'app_realtime',
			packageId: 'pkg-1',
			cpuMs: 0,
		}),
	)
})

test.each(['kvt1', 'kva1', 'kva1.l'])(
	'an invalid %s visit ticket never attributes CPU to a wallet, even with an Activity marker',
	async (prefix) => {
		recordUsage.mockClear()
		const event = packageAppTrace({
			marker: { cold: false, requestId },
		}) as TraceItem
		const request = (event.event as TraceItemFetchEventInfo).request
		request.headers['x-kody-visit-ticket'] = prefix + '.invalid.invalid'
		await recordDynamicWorkerTrace({
			env: usageEnv as never,
			props: packageAppProps,
			event,
		})
		expect(recordUsage).toHaveBeenCalledWith(
			usageEnv,
			expect.objectContaining({
				surface: null,
				cpuMs: 7.25,
				userId: props.userId,
			}),
		)
	},
)

test('sandbox CPU uses the member or automation budget on the trusted tail', async () => {
	for (const subject of [
		{ actorUserId: 'member' },
		{ automationSource: 'event' },
	] as const) {
		await recordDynamicWorkerCpu({
			env: usageEnv as never,
			props: { ...props, sandbox: { packageId: 'shared', ...subject } },
			event: { cpuTime: 30, wallTime: 80, outcome: 'ok' },
		})
		expect(recordUsage).toHaveBeenLastCalledWith(
			usageEnv,
			expect.objectContaining({
				...subject,
				userId: props.userId,
				surface: 'sandbox',
				cpuMs: 30,
				packageId: 'shared',
			}),
		)
	}
})
