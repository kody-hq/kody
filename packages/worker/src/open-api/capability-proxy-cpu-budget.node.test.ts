import { afterEach, expect, test, vi } from 'vitest'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import {
	capabilityProxyCpuBudgetCooldownMs,
	capabilityProxyCpuBudgetErrorCode,
	capabilityProxyCpuBudgetKey,
	gateCapabilityProxyCpuBudget,
	openCapabilityProxyCpuBudgetBreaker,
	OrgCpuBudgetExceededError,
	resetCapabilityProxyCpuBudgetIsolateState,
} from './capability-proxy-cpu-budget.ts'
import { apiErrorResponse, toApiError } from './errors.ts'

afterEach(() => {
	resetCapabilityProxyCpuBudgetIsolateState()
	vi.restoreAllMocks()
})

function createMemoryKv(options?: { failGet?: boolean }) {
	const store = new Map<string, string>()
	let gets = 0
	let deletes = 0
	return {
		store,
		get gets() {
			return gets
		},
		get deletes() {
			return deletes
		},
		kv: {
			async get(key: string, type?: string) {
				gets += 1
				if (options?.failGet) throw new Error('KV unavailable')
				const raw = store.get(key)
				if (raw === undefined) return null
				return type === 'json' ? JSON.parse(raw) : raw
			},
			async put(key: string, value: string) {
				store.set(key, value)
			},
			async delete(key: string) {
				deletes += 1
				store.delete(key)
			},
		} as unknown as KVNamespace,
	}
}

function createFakeUserMeter(
	checkImpl: () => Promise<{
		exceeded: boolean
		cpuMsInWindow: number
		limitMs: number
		windowMs: number
		retryAfterMs: number
	}>,
) {
	let checks = 0
	return {
		get checks() {
			return checks
		},
		namespace: {
			idFromName(name: string) {
				return name as unknown as DurableObjectId
			},
			get() {
				return {
					async checkCapabilityProxyCpuBudget() {
						checks += 1
						return checkImpl()
					},
				}
			},
		} as unknown as Env['USER_METER'],
	}
}

test('closed breaker caches KV miss in isolate memory with zero DO or D1 calls', async () => {
	const kv = createMemoryKv()
	const t0 = 1_700_000_000_000

	await gateCapabilityProxyCpuBudget({
		env: { BUNDLE_ARTIFACTS_KV: kv.kv },
		orgId: 'org-ok',
		route: 'capability_proxy_call',
		now: t0,
	})
	await gateCapabilityProxyCpuBudget({
		env: { BUNDLE_ARTIFACTS_KV: kv.kv },
		orgId: 'org-ok',
		route: 'app_fetch',
		now: t0 + 1_000,
	})

	expect(kv.gets).toBe(1)
})

test('open breaker logs would-limit in shadow mode without refusing', async () => {
	const info = vi.spyOn(console, 'info').mockImplementation(() => {})
	const kv = createMemoryKv()
	const t0 = 1_700_000_000_000

	await openCapabilityProxyCpuBudgetBreaker({
		env: { BUNDLE_ARTIFACTS_KV: kv.kv },
		orgId: 'org-noah',
		cpuMsInWindow: 6_200,
		retryAfterMs: 12_000,
		now: t0,
	})

	await expect(
		gateCapabilityProxyCpuBudget({
			env: {
				BUNDLE_ARTIFACTS_KV: kv.kv,
				CAPABILITY_PROXY_CPU_BUDGET_MODE: 'shadow',
			},
			orgId: 'org-noah',
			route: 'capability_proxy_call',
			now: t0 + 1_000,
		}),
	).resolves.toBeUndefined()

	expect(info).toHaveBeenCalledWith(
		'capability-proxy-cpu-budget-would-limit',
		expect.objectContaining({
			orgId: 'org-noah',
			route: 'capability_proxy_call',
			state: 'open',
			cpuMsInWindow: 6_200,
		}),
	)
})

test('open breaker rejects with HTTP 429 org_cpu_budget_exceeded and Retry-After in enforce mode', async () => {
	const kv = createMemoryKv()
	const t0 = 1_700_000_000_000

	await openCapabilityProxyCpuBudgetBreaker({
		env: { BUNDLE_ARTIFACTS_KV: kv.kv },
		orgId: 'org-noah',
		cpuMsInWindow: 5_800,
		retryAfterMs: 8_000,
		now: t0,
	})

	let caught: unknown
	try {
		await gateCapabilityProxyCpuBudget({
			env: {
				BUNDLE_ARTIFACTS_KV: kv.kv,
				CAPABILITY_PROXY_CPU_BUDGET_MODE: 'enforce',
			},
			orgId: 'org-noah',
			route: 'app_fetch',
			now: t0 + 2_000,
		})
	} catch (error) {
		caught = error
	}

	expect(caught).toBeInstanceOf(OrgCpuBudgetExceededError)
	const apiError = toApiError(caught)
	expect(apiError.status).toBe(429)
	expect(apiError.code).toBe(capabilityProxyCpuBudgetErrorCode)
	expect(apiError.headers['Retry-After']).toBe('6')
	expect(apiError.message).toContain('5 CPU-seconds per minute')
	expect(apiError.message).toContain('Retry after 6 seconds')
	expect(apiError.message).not.toMatch(/\b(free|pro|max|standard|plan)\b/i)

	const response = apiErrorResponse(apiError)
	expect(response.status).toBe(429)
	expect(response.headers.get('Retry-After')).toBe('6')
	const body = (await response.json()) as {
		error: { code: string; message: string }
	}
	expect(body.error.code).toBe('org_cpu_budget_exceeded')
})

test('half-open probe closes breaker when rolling window recovers and re-opens when still over budget', async () => {
	const kv = createMemoryKv()
	const t0 = 1_700_000_000_000

	await openCapabilityProxyCpuBudgetBreaker({
		env: { BUNDLE_ARTIFACTS_KV: kv.kv },
		orgId: 'org-noah',
		cpuMsInWindow: 6_000,
		retryAfterMs: capabilityProxyCpuBudgetCooldownMs,
		now: t0,
	})

	// Still over budget after cooldown -> half-open probe re-opens locally.
	const stillBusyMeter = createFakeUserMeter(async () => ({
		exceeded: true,
		cpuMsInWindow: 5_400,
		limitMs: 5_000,
		windowMs: 60_000,
		retryAfterMs: 4_000,
	}))
	await expect(
		gateCapabilityProxyCpuBudget({
			env: {
				BUNDLE_ARTIFACTS_KV: kv.kv,
				USER_METER: stillBusyMeter.namespace,
				CAPABILITY_PROXY_CPU_BUDGET_MODE: 'enforce',
			},
			orgId: 'org-noah',
			route: 'capability_proxy_call',
			now: t0 + capabilityProxyCpuBudgetCooldownMs + 500,
		}),
	).rejects.toBeInstanceOf(OrgCpuBudgetExceededError)
	expect(stillBusyMeter.checks).toBe(1)
	expect(kv.deletes).toBe(0)

	// After second cooldown -> probe sees recovery and deletes KV deny entry.
	const recoveredMeter = createFakeUserMeter(async () => ({
		exceeded: false,
		cpuMsInWindow: 1_200,
		limitMs: 5_000,
		windowMs: 60_000,
		retryAfterMs: 0,
	}))
	await expect(
		gateCapabilityProxyCpuBudget({
			env: {
				BUNDLE_ARTIFACTS_KV: kv.kv,
				USER_METER: recoveredMeter.namespace,
				CAPABILITY_PROXY_CPU_BUDGET_MODE: 'enforce',
			},
			orgId: 'org-noah',
			route: 'capability_proxy_call',
			now: t0 + capabilityProxyCpuBudgetCooldownMs + 5_000,
		}),
	).resolves.toBeUndefined()
	expect(recoveredMeter.checks).toBe(1)
	expect(kv.deletes).toBe(1)
	expect(kv.store.has(capabilityProxyCpuBudgetKey('org-noah'))).toBe(false)
})

test('fails open when KV or UserMeter is unavailable', async () => {
	consoleWarn.mockImplementation(() => {})
	const t0 = 1_700_000_000_000

	// KV read throws -> fail open.
	const brokenKv = createMemoryKv({ failGet: true })
	await expect(
		gateCapabilityProxyCpuBudget({
			env: {
				BUNDLE_ARTIFACTS_KV: brokenKv.kv,
				CAPABILITY_PROXY_CPU_BUDGET_MODE: 'enforce',
			},
			orgId: 'org-noah',
			route: 'capability_proxy_call',
			now: t0,
		}),
	).resolves.toBeUndefined()

	// Half-open UserMeter probe throws -> fail open.
	const workingKv = createMemoryKv()
	await openCapabilityProxyCpuBudgetBreaker({
		env: { BUNDLE_ARTIFACTS_KV: workingKv.kv },
		orgId: 'org-noah',
		cpuMsInWindow: 6_000,
		retryAfterMs: 5_000,
		now: t0,
	})
	const brokenMeter = createFakeUserMeter(async () => {
		throw new Error('DO unreachable')
	})
	await expect(
		gateCapabilityProxyCpuBudget({
			env: {
				BUNDLE_ARTIFACTS_KV: workingKv.kv,
				USER_METER: brokenMeter.namespace,
				CAPABILITY_PROXY_CPU_BUDGET_MODE: 'enforce',
			},
			orgId: 'org-noah',
			route: 'capability_proxy_call',
			now: t0 + 6_000,
		}),
	).resolves.toBeUndefined()

	expect(consoleWarn).toHaveBeenCalledWith(
		'capability-proxy-cpu-budget-read-failed',
		expect.objectContaining({ orgId: 'org-noah' }),
	)
	expect(consoleWarn).toHaveBeenCalledWith(
		'capability-proxy-cpu-budget-probe-failed',
		expect.objectContaining({ orgId: 'org-noah' }),
	)
})

test('concurrent breaker opens for the same org coalesce into one KV write', async () => {
	resetCapabilityProxyCpuBudgetIsolateState()
	let releasePut!: () => void
	const putBarrier = new Promise<void>((resolve) => {
		releasePut = resolve
	})
	const put = vi.fn(async () => {
		await putBarrier
	})
	const kv = { put } as unknown as KVNamespace

	const first = openCapabilityProxyCpuBudgetBreaker({
		env: { BUNDLE_ARTIFACTS_KV: kv },
		orgId: 'org-coalesce',
		cpuMsInWindow: 6_000,
		retryAfterMs: 10_000,
		now: 1_000_000,
	})
	const second = openCapabilityProxyCpuBudgetBreaker({
		env: { BUNDLE_ARTIFACTS_KV: kv },
		orgId: 'org-coalesce',
		cpuMsInWindow: 6_500,
		retryAfterMs: 10_000,
		now: 1_000_010,
	})
	const otherOrg = openCapabilityProxyCpuBudgetBreaker({
		env: { BUNDLE_ARTIFACTS_KV: kv },
		orgId: 'org-other',
		cpuMsInWindow: 6_000,
		retryAfterMs: 10_000,
		now: 1_000_010,
	})

	releasePut()
	await expect(Promise.all([first, second, otherOrg])).resolves.toEqual([
		true,
		false,
		true,
	])
	expect(put).toHaveBeenCalledTimes(2)
})
