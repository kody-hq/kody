import { afterEach, expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	capabilityProxyCpuBudgetKey,
	resetCapabilityProxyCpuBudgetIsolateState,
} from '#worker/open-api/capability-proxy-cpu-budget.ts'
import {
	capabilityProxyCpuChannel,
	capabilityProxyCpuEventType,
	handleCapabilityProxyCpuTail,
	publishCapabilityProxyCpuMarker,
	readCapabilityProxyCpuMarker,
	recordCapabilityProxyCpu,
} from './capability-proxy-cpu.ts'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'

afterEach(() => {
	resetCapabilityProxyCpuBudgetIsolateState()
	vi.restoreAllMocks()
})

function createUsageDataset() {
	const points: Array<AnalyticsEngineDataPoint> = []
	return {
		points,
		dataset: {
			writeDataPoint(point: AnalyticsEngineDataPoint) {
				points.push(point)
			},
		} as unknown as AnalyticsEngineDataset,
	}
}

function createFakeKv() {
	const store = new Map<string, string>()
	return {
		store,
		kv: {
			async get(key: string, type?: string) {
				const raw = store.get(key)
				if (raw === undefined) return null
				return type === 'json' ? JSON.parse(raw) : raw
			},
			async put(key: string, value: string) {
				store.set(key, value)
			},
			async delete(key: string) {
				store.delete(key)
			},
		} as unknown as KVNamespace,
	}
}

function createFakeUserMeter(
	recordImpl: (input: {
		nowMs: number
		cpuMs: number
		limitMs?: number
		windowMs?: number
	}) => Promise<{
		exceeded: boolean
		cpuMsInWindow: number
		limitMs: number
		windowMs: number
		retryAfterMs: number
	}>,
) {
	const calls: Array<{ orgId: string; cpuMs: number; nowMs: number }> = []
	return {
		calls,
		namespace: {
			idFromName(name: string) {
				return name as unknown as DurableObjectId
			},
			get(id: DurableObjectId) {
				return {
					async recordCapabilityProxyCpu(input: {
						nowMs: number
						cpuMs: number
						limitMs?: number
						windowMs?: number
					}) {
						calls.push({
							orgId: String(id),
							cpuMs: input.cpuMs,
							nowMs: input.nowMs,
						})
						return recordImpl(input)
					},
				}
			},
		} as unknown as Env['USER_METER'],
	}
}

test('publishCapabilityProxyCpuMarker emits on kody:capability-proxy-cpu', () => {
	const received: Array<unknown> = []
	const handler = (message: unknown) => {
		received.push(message)
	}
	subscribe(capabilityProxyCpuChannel, handler)
	try {
		publishCapabilityProxyCpuMarker({
			orgId: 'org-noah',
			route: 'capability_proxy_call',
		})
	} finally {
		unsubscribe(capabilityProxyCpuChannel, handler)
	}
	expect(received).toEqual([
		{ orgId: 'org-noah', route: 'capability_proxy_call' },
	])
})

test('handleCapabilityProxyCpuTail skips unmarked events and attributes marked proxy events', async () => {
	const { points, dataset } = createUsageDataset()
	const { store, kv } = createFakeKv()
	const meter = createFakeUserMeter(async ({ cpuMs }) => ({
		exceeded: cpuMs >= 5_000,
		cpuMsInWindow: cpuMs,
		limitMs: 5_000,
		windowMs: 60_000,
		retryAfterMs: cpuMs >= 5_000 ? 15_000 : 0,
	}))

	await handleCapabilityProxyCpuTail(
		[
			{
				cpuTime: 120,
				wallTime: 200,
				outcome: 'ok',
				diagnosticsChannelEvents: [],
			},
			{
				cpuTime: 5_200,
				wallTime: 6_100,
				outcome: 'ok',
				diagnosticsChannelEvents: [
					{
						channel: capabilityProxyCpuChannel,
						timestamp: 1,
						message: { orgId: 'org-noah', route: 'capability_proxy_call' },
					},
				],
			},
			{
				cpuTime: 0,
				wallTime: 12,
				outcome: 'ok',
				diagnosticsChannelEvents: [
					{
						channel: capabilityProxyCpuChannel,
						timestamp: 2,
						message: { orgId: 'org-calm', route: 'app_fetch' },
					},
				],
			},
		],
		{
			USAGE_EVENTS: dataset,
			USER_METER: meter.namespace,
			BUNDLE_ARTIFACTS_KV: kv,
		},
		{ now: 1_700_000_000_000 },
	)

	// Two marked events recorded in Analytics Engine (including the 0-CPU trace).
	expect(points).toHaveLength(2)
	expect(points[0]?.blobs?.[0]).toBe('org-noah')
	expect(points[0]?.blobs?.[1]).toBe(capabilityProxyCpuEventType)
	expect(points[0]?.blobs?.[2]).toBe('capability_proxy_call')
	expect(points[0]?.blobs?.[3]).toBe('success')
	expect(points[0]?.doubles?.[1]).toBe(5_200)
	expect(points[1]?.blobs?.[0]).toBe('org-calm')
	expect(points[1]?.blobs?.[2]).toBe('app_fetch')
	expect(points[1]?.blobs?.[3]).toBe('success')
	expect(points[1]?.doubles?.[1]).toBe(0)

	// Only cpuMs > 0 hits UserMeter, and exceeding 5s opens the KV deny entry.
	expect(meter.calls).toEqual([
		{ orgId: 'org-noah', cpuMs: 5_200, nowMs: 1_700_000_000_000 },
	])
	expect(store.has(capabilityProxyCpuBudgetKey('org-noah'))).toBe(true)
	expect(store.has(capabilityProxyCpuBudgetKey('org-calm'))).toBe(false)
})

test('recordCapabilityProxyCpu fails open when UserMeter throws', async () => {
	consoleWarn.mockImplementation(() => {})
	const { points, dataset } = createUsageDataset()
	const meter = createFakeUserMeter(async () => {
		throw new Error('UserMeter unavailable')
	})

	await expect(
		recordCapabilityProxyCpu({
			env: { USAGE_EVENTS: dataset, USER_METER: meter.namespace },
			orgId: 'org-noah',
			route: 'org_host',
			event: { cpuTime: 250, wallTime: 400, outcome: 'ok' },
			now: 1_700_000_000_000,
		}),
	).resolves.toBeUndefined()

	expect(points).toHaveLength(1)
	expect(consoleWarn).toHaveBeenCalledWith(
		'capability-proxy-cpu-meter-record-failed',
		expect.objectContaining({ orgId: 'org-noah', route: 'org_host' }),
	)
})

test('readCapabilityProxyCpuMarker rejects invalid routes', () => {
	expect(
		readCapabilityProxyCpuMarker({
			diagnosticsChannelEvents: [
				{
					channel: capabilityProxyCpuChannel,
					timestamp: 1,
					message: { orgId: 'org-1', route: 'unknown_route' },
				},
			],
		}),
	).toBeNull()
})
