import { afterEach, expect, test, vi } from 'vitest'
import { CapabilityProxyCpuWindow } from '#worker/entitlements/capability-proxy-cpu-window.ts'
import type { UserMeterRpc } from '#worker/entitlements/user-meter-client.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	capabilityProxyCpuBudgetKey,
	gateCapabilityProxyCpuBudget,
	openCapabilityProxyCpuBudgetBreaker,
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
import {
	DynamicWorkerUsageTail,
	type DynamicWorkerUsageTailProps,
} from './dynamic-worker-cpu.ts'
import { usageRollupMetric } from '#universal/usage-event-types.ts'
import { creditAttributionMeterFromRollup } from '#universal/credit-attribution.ts'

afterEach(() => {
	vi.useRealTimers()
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
	recordImpl: UserMeterRpc['recordCapabilityProxyCpu'],
	checkImpl?: UserMeterRpc['checkCapabilityProxyCpuBudget'],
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
					checkCapabilityProxyCpuBudget: checkImpl,
					async recordCapabilityProxyCpu(
						input: Parameters<typeof recordImpl>[0],
					) {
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

test('separates proxy and org host CPU from billable sandbox and app CPU', async () => {
	const { dataset, points } = createUsageDataset()
	const meter = createFakeUserMeter(async ({ cpuMs }) => ({
		exceeded: false,
		cpuMsInWindow: cpuMs,
		limitMs: 5000,
		windowMs: 60000,
		retryAfterMs: 0,
	}))
	const env = { USAGE_EVENTS: dataset, USER_METER: meter.namespace } as Env
	const orgId = 'org-test'
	const event = {
		outcome: 'ok' as const,
		wallTime: 105,
		eventTimestamp: 1,
		event: { rpcMethod: 'inspectBatchQueries' },
	}
	await handleCapabilityProxyCpuTail(
		[
			{
				...event,
				cpuTime: 11,
				diagnosticsChannelEvents: [
					{
						channel: capabilityProxyCpuChannel,
						timestamp: 1,
						message: { orgId, route: 'app_fetch' },
					},
				],
			},
		],
		env,
	)
	const deliver = async (
		props: DynamicWorkerUsageTailProps,
		cpuTime: number,
		trigger: TraceItem['event'],
	) => {
		const tail = new DynamicWorkerUsageTail(
			{ props } as ExecutionContext<DynamicWorkerUsageTailProps>,
			env,
		)
		const trace: TraceItem = {
			...event,
			cpuTime,
			event: trigger,
			logs: [],
			exceptions: [],
			diagnosticsChannelEvents: [],
			scriptName: null,
			executionModel: 'stateless',
			truncated: false,
		}
		await tail.tail([trace])
	}
	await deliver(
		{
			userId: orgId,
			workerId: 'org-host',
			capabilityProxyOrgHost: { route: 'org_host' },
		},
		17,
		event.event,
	)
	await deliver(
		{ userId: orgId, workerId: 'dw_test', sandbox: { packageId: null } },
		23,
		{ rpcMethod: 'evaluate' },
	)
	// The proxy route and the customer app surface share a name.
	const appRequest: TraceItemFetchEventInfoRequest = {
		url: 'https://app.example.test/',
		method: 'GET',
		headers: {},
		getUnredacted() {
			return this
		},
	}
	await deliver(
		{
			userId: orgId,
			workerId: 'app_test',
			packageApp: { packageId: 'pkg-test', packageName: null },
		},
		29,
		{ request: appRequest, response: { status: 200 } },
	)
	expect(meter.calls.map((c) => c.cpuMs)).toEqual([11, 17])
	expect(
		points.map((p) => [p.blobs?.[1], p.blobs?.[2], p.doubles?.[1]]),
	).toEqual([
		['capability_proxy_cpu', 'app_fetch', 11],
		['capability_proxy_cpu', 'org_host', 17],
		['dynamic_worker_cpu', 'dw_test', 23],
		['dynamic_worker_cpu', 'app_test', 29],
	])
	expect(
		points.map((point) => {
			const eventType = point.blobs?.[1]
			if (
				eventType !== 'dynamic_worker_cpu' &&
				eventType !== 'capability_proxy_cpu'
			)
				throw Error('Unexpected CPU event')
			const metric = usageRollupMetric(
				eventType,
				String(point.blobs?.[5] ?? ''),
			)
			return creditAttributionMeterFromRollup(metric)
		}),
	).toEqual([null, null, 'customer_code_cpu_ms', 'customer_code_cpu_ms'])
})

test('fresh tail isolates share one cache attempt per org and can retry a failed write', async () => {
	consoleWarn.mockImplementation(() => {})
	const t = 1_700_000_000_000
	using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
	const window = new CapabilityProxyCpuWindow()
	const meter = createFakeUserMeter(async (input) => window.record(input))
	const { points, dataset } = createUsageDataset()
	const { store, kv } = createFakeKv()
	const put = vi
		.spyOn(kv, 'put')
		.mockRejectedValueOnce(new Error('temporarily unavailable'))
	const record = async (cpuTime: number) => {
		// Model separate Worker instances. Only the org's meter and KV survive.
		resetCapabilityProxyCpuBudgetIsolateState()
		await recordCapabilityProxyCpu({
			env: {
				BUNDLE_ARTIFACTS_KV: kv,
				USER_METER: meter.namespace,
				USAGE_EVENTS: dataset,
			},
			orgId: 'org-one',
			route: 'capability_proxy_call',
			event: { cpuTime, wallTime: cpuTime + 5, outcome: 'ok' },
		})
	}

	await record(4_999)
	for (let i = 0; i < 8; i++) await record(10)
	expect(put).toHaveBeenCalledTimes(1)
	expect(store.size).toBe(0)
	expect(consoleWarn).toHaveBeenCalledWith(
		'capability-proxy-cpu-budget-write-failed',
		expect.objectContaining({ orgId: 'org-one' }),
	)
	expect(meter.calls).toHaveLength(9)
	expect(points).toHaveLength(9)
	expect(window.check({ nowMs: t }).cpuMsInWindow).toBe(5_079)

	clock.mockReturnValue(t + 2_000)
	await record(1)
	await record(1)
	expect(put).toHaveBeenCalledTimes(2)
	expect(store.has(capabilityProxyCpuBudgetKey('org-one'))).toBe(true)
	expect(points).toHaveLength(11)
	expect(window.check({ nowMs: t + 2_000 }).cpuMsInWindow).toBe(5_081)
})

test('a recovery rechecks a new crossing during the KV cooldown without a further sample', async () => {
	const t = 1_700_000_000_000
	vi.useFakeTimers({ now: t })
	const window = new CapabilityProxyCpuWindow()
	const meter = createFakeUserMeter(
		async (input) => window.record(input),
		async (input) => window.check(input),
	)
	const { store, kv } = createFakeKv()
	const put = vi.spyOn(kv, 'put')
	const orgId = 'org-one'
	const key = capabilityProxyCpuBudgetKey(orgId)
	const route = 'capability_proxy_call' as const
	const env = {
		USER_METER: meter.namespace,
		BUNDLE_ARTIFACTS_KV: kv,
		CAPABILITY_PROXY_CPU_BUDGET_MODE: 'shadow',
	}
	async function record(offset: number, cpuTime: number) {
		await vi.advanceTimersByTimeAsync(t + offset - Date.now())
		resetCapabilityProxyCpuBudgetIsolateState()
		await recordCapabilityProxyCpu({
			env,
			orgId,
			route,
			event: { cpuTime, wallTime: cpuTime + 5, outcome: 'ok' },
		})
	}

	await record(0, 4_999)
	await record(59_000, 1)
	expect(store.has(key)).toBe(true)
	// A check while still over budget must not release the reservation.
	expect(window.check({ nowMs: t + 59_100 }).exceeded).toBe(true)
	await record(59_200, 1)
	expect(put).toHaveBeenCalledTimes(1)

	await vi.advanceTimersByTimeAsync(800)
	const pending: Array<Promise<unknown>> = []
	await gateCapabilityProxyCpuBudget({
		env,
		orgId,
		route,
		waitUntil: (task) => pending.push(task),
	})
	expect(pending).toHaveLength(1)
	expect(store.has(key)).toBe(false)
	await record(60_500, 4_998)
	await vi.advanceTimersByTimeAsync(1_499)
	expect(store.has(key)).toBe(false)
	await vi.advanceTimersByTimeAsync(1)
	await Promise.all(pending)
	expect(JSON.parse(store.get(key)!)).toMatchObject({
		openedAt: t + 62_000,
		cpuMsInWindow: 5_000,
	})
	await record(62_100, 1)
	expect(put).toHaveBeenCalledTimes(2)
	expect(window.check({ nowMs: t + 62_100 }).cpuMsInWindow).toBe(5_001)
})

test('pending and cooling writers leave cache reservations for a fresh isolate', async () => {
	const t = 1_700_000_000_000
	using clock = vi.spyOn(Date, 'now').mockReturnValue(t)
	const window = new CapabilityProxyCpuWindow()
	const requests: Array<boolean | undefined> = []
	const meter = createFakeUserMeter(async (input) => {
		requests.push(input.reserveCacheWrite)
		return window.record(input)
	})
	const { points, dataset } = createUsageDataset()
	const { kv } = createFakeKv()
	const started = Promise.withResolvers<void>()
	const release = Promise.withResolvers<void>()
	const put = vi.spyOn(kv, 'put').mockImplementationOnce(async () => {
		started.resolve()
		await release.promise
	})
	function record(offset: number, cpuTime: number) {
		clock.mockReturnValue(t + offset)
		return recordCapabilityProxyCpu({
			env: {
				BUNDLE_ARTIFACTS_KV: kv,
				USER_METER: meter.namespace,
				USAGE_EVENTS: dataset,
			},
			orgId: 'org-one',
			route: 'capability_proxy_call',
			event: { cpuTime, wallTime: cpuTime + 5, outcome: 'ok' },
		})
	}

	const first = record(0, 5_000)
	try {
		await started.promise
		// The meter's two seconds have elapsed, but this write is pending.
		await record(2_500, 1)
	} finally {
		release.resolve()
		await first
	}
	await record(2_600, 1) // Local cooldown after a successful write.
	resetCapabilityProxyCpuBudgetIsolateState()
	await record(2_700, 1) // A fresh isolate can update KV immediately.

	expect(put).toHaveBeenCalledTimes(2)
	expect(requests).toEqual([true, false, false, true])
	expect(points).toHaveLength(4)
	expect(window.check({ nowMs: t + 2_700 }).cpuMsInWindow).toBe(5_003)
})

test.each([
	{ crossing: 50, writes: 2 },
	{ crossing: 2_050, writes: 3 },
])(
	'a crossing $crossing ms into cleanup survives the older delete without a rate-limited rewrite',
	async ({ crossing, writes }) => {
		const t = 1_700_000_000_000
		vi.useFakeTimers({ now: t })
		const window = new CapabilityProxyCpuWindow()
		const meter = createFakeUserMeter(
			async (input) => window.record(input),
			async (input) => window.check(input),
		)
		const { kv, store } = createFakeKv()
		const orgId = 'org-one'
		const key = capabilityProxyCpuBudgetKey(orgId)
		const route = 'capability_proxy_call' as const
		const env = {
			USER_METER: meter.namespace,
			BUNDLE_ARTIFACTS_KV: kv,
			CAPABILITY_PROXY_CPU_BUDGET_MODE: 'shadow',
		}
		const record = (cpuTime: number) =>
			recordCapabilityProxyCpu({
				env,
				orgId,
				route,
				event: { cpuTime, wallTime: cpuTime + 5, outcome: 'ok' },
			})
		consoleWarn.mockImplementation(() => {})
		const attempts: Array<number> = []
		const put = vi.spyOn(kv, 'put').mockImplementation(async (key, value) => {
			const previous = attempts.at(-1)
			attempts.push(Date.now() - t)
			if (previous !== undefined && Date.now() - t - previous < 1_000) {
				throw new Error('KV rate limit')
			}
			store.set(key, String(value))
		})
		const remove = vi
			.spyOn(kv, 'delete')
			.mockImplementationOnce(async (key) => {
				// A new crossing reaches the shared meter before the old delete lands.
				await vi.advanceTimersByTimeAsync(crossing)
				await record(5_000)
				await vi.advanceTimersByTimeAsync(10)
				store.delete(key)
			})
		await record(5_000)
		await vi.advanceTimersByTimeAsync(60_000)
		const pending: Array<Promise<unknown>> = []
		await gateCapabilityProxyCpuBudget({
			env,
			orgId,
			route,
			waitUntil: (task) => pending.push(task),
		})
		expect(pending).toHaveLength(1)
		expect(Date.now()).toBe(t + 60_010 + crossing)
		await vi.advanceTimersByTimeAsync(2_000)
		await Promise.all(pending)
		expect(consoleWarn).not.toHaveBeenCalled()
		expect(attempts).toEqual(
			crossing > 2_000 ? [0, 62_050, 64_060] : [0, 62_060],
		)
		expect(store.has(key)).toBe(true)
		resetCapabilityProxyCpuBudgetIsolateState()
		await record(1)
		expect(remove).toHaveBeenCalledTimes(1)
		expect(put).toHaveBeenCalledTimes(writes)
		expect(meter.calls).toHaveLength(3)
		expect(window.check({ nowMs: Date.now() }).cpuMsInWindow).toBe(5_001)
	},
)

test('an explicit request time advances through a slow failed delete and a delayed refresh', async () => {
	const t = 1_700_000_000_000
	vi.useFakeTimers({ now: t })
	consoleWarn.mockImplementation(() => {})
	const meter = new CapabilityProxyCpuWindow()
	const checks: Array<number> = []
	const remote = createFakeUserMeter(
		async (input) => meter.record(input),
		async (input) => {
			checks.push(input.nowMs)
			return meter.check(input)
		},
	)
	const { kv, store } = createFakeKv()
	const orgId = 'org-one'
	const key = capabilityProxyCpuBudgetKey(orgId)
	const route = 'app_fetch' as const
	const env = {
		USER_METER: remote.namespace,
		BUNDLE_ARTIFACTS_KV: kv,
		CAPABILITY_PROXY_CPU_BUDGET_MODE: 'shadow',
	}
	const requestTime = t + 60_000
	store.set(key, JSON.stringify({ retryAt: requestTime, cpuMsInWindow: 5_000 }))
	vi.spyOn(kv, 'delete').mockImplementationOnce(async () => {
		await vi.advanceTimersByTimeAsync(1_900)
		await recordCapabilityProxyCpu({
			orgId,
			route,
			env,
			now: requestTime + 1_900,
			event: { cpuTime: 5_001, wallTime: 6_000, outcome: 'ok' },
		})
		await vi.advanceTimersByTimeAsync(200)
		throw new Error('temporary delete failure')
	})
	const pending: Array<Promise<unknown>> = []
	await gateCapabilityProxyCpuBudget({
		orgId,
		route,
		env,
		now: requestTime,
		waitUntil: (task) => pending.push(task),
	})
	expect(Date.now()).toBe(t + 2_100)
	expect(pending).toHaveLength(1)
	await vi.advanceTimersByTimeAsync(2_000)
	await Promise.all(pending)
	expect(consoleWarn).toHaveBeenCalledExactlyOnceWith(
		'capability-proxy-cpu-budget-delete-failed',
		expect.objectContaining({ orgId }),
	)
	expect(checks).toEqual([
		requestTime,
		requestTime + 2_100,
		requestTime + 4_100,
	])
	expect(JSON.parse(store.get(key)!)).toMatchObject({
		cpuMsInWindow: 5_001,
		openedAt: requestTime + 4_100,
	})
	expect(remote.calls).toHaveLength(1)
})

test.each(['failed', 'skipped', 'successful', 'unconfirmed'] as const)(
	'a delayed cleanup preserves a crossing after a %s cache write',
	async (result) => {
		const t = 1_700_000_000_000
		vi.useFakeTimers({ now: t })
		consoleWarn.mockImplementation(() => {})
		const window = new CapabilityProxyCpuWindow()
		const { kv, store } = createFakeKv()
		const put = vi.spyOn(kv, 'put')
		const orgId = 'org-one'
		const route = 'app_fetch' as const
		const key = capabilityProxyCpuBudgetKey(orgId)
		const complete = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		let pendingWrite: Promise<boolean> | undefined
		const meter = createFakeUserMeter(
			async (input) => {
				const status = window.record(input)
				if (status.cacheWriteReserved && result === 'skipped') {
					// An older writer starts a put while this RPC is returning.
					put.mockImplementationOnce(async () => {
						await release.promise
						throw new Error('earlier write failed')
					})
					pendingWrite = openCapabilityProxyCpuBudgetBreaker({
						env: { BUNDLE_ARTIFACTS_KV: kv },
						orgId,
						cpuMsInWindow: 5_000,
						retryAfterMs: 1_000,
					})
				}
				return status
			},
			async (input) => {
				const recovery = input.cacheRecovery
				if (typeof recovery === 'object') {
					if ('completed' in recovery) await complete.promise
					else if (result === 'unconfirmed')
						throw new Error('confirmation lost')
				}
				return window.check(input)
			},
		)
		const env = {
			BUNDLE_ARTIFACTS_KV: kv,
			USER_METER: meter.namespace,
			CAPABILITY_PROXY_CPU_BUDGET_MODE: 'shadow',
		}
		const record = (cpuTime: number) =>
			recordCapabilityProxyCpu({
				env,
				orgId,
				route,
				event: { cpuTime, wallTime: cpuTime + 5, outcome: 'ok' },
			})
		store.set(key, JSON.stringify({ retryAt: t, cpuMsInWindow: 5_000 }))
		const pending: Array<Promise<unknown>> = []
		await gateCapabilityProxyCpuBudget({
			env,
			orgId,
			route,
			waitUntil: (task) => pending.push(task),
		})
		expect(pending).toHaveLength(1)
		expect(store.has(key)).toBe(false)
		await vi.advanceTimersByTimeAsync(1_900)
		await record(5_000)
		expect(put).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(200)
		if (result === 'failed') {
			put.mockRejectedValueOnce(new Error('KV unavailable'))
		}
		await record(1)
		release.resolve()
		if (result === 'skipped') expect(await pendingWrite).toBe(false)
		expect(put).toHaveBeenCalledTimes(1)
		expect(store.has(key)).toBe(
			result === 'successful' || result === 'unconfirmed',
		)
		if (result === 'unconfirmed') {
			expect(consoleWarn).toHaveBeenCalledExactlyOnceWith(
				'capability-proxy-cpu-budget-probe-failed',
				expect.objectContaining({ orgId, error: 'confirmation lost' }),
			)
		}
		// The probe runs in a different isolate and cannot see local write state.
		resetCapabilityProxyCpuBudgetIsolateState()
		complete.resolve()
		await vi.advanceTimersByTimeAsync(1_999)
		expect(put).toHaveBeenCalledTimes(1)
		await vi.advanceTimersByTimeAsync(1)
		await Promise.all(pending)
		expect(store.has(key)).toBe(true)
		expect(JSON.parse(store.get(key)!)).toMatchObject({ cpuMsInWindow: 5_001 })
		expect(put).toHaveBeenCalledTimes(result === 'successful' ? 1 : 2)
		expect(meter.calls).toHaveLength(2)
		expect(window.check({ nowMs: Date.now() }).cpuMsInWindow).toBe(5_001)
	},
)
