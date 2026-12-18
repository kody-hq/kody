import { expect, test } from 'vitest'
import {
	CapabilityProxyCpuWindow,
	defaultCapabilityProxyCpuBudgetLimitMs,
	defaultCapabilityProxyCpuBudgetWindowMs,
} from './capability-proxy-cpu-window.ts'

test('stays under budget below 5 CPU-seconds per rolling minute', () => {
	const window = new CapabilityProxyCpuWindow()
	const t0 = 1_700_000_000_000

	const first = window.record({ nowMs: t0, cpuMs: 2_000 })
	expect(first).toEqual({
		exceeded: false,
		cpuMsInWindow: 2_000,
		limitMs: defaultCapabilityProxyCpuBudgetLimitMs,
		windowMs: defaultCapabilityProxyCpuBudgetWindowMs,
		retryAfterMs: 0,
	})

	const second = window.record({ nowMs: t0 + 10_000, cpuMs: 2_999 })
	expect(second.exceeded).toBe(false)
	expect(second.cpuMsInWindow).toBe(4_999)
	expect(second.retryAfterMs).toBe(0)
})

test('trips at 5 CPU-seconds and computes exact retryAfterMs from oldest buckets', () => {
	const window = new CapabilityProxyCpuWindow()
	const t0 = 1_700_000_000_000

	// 3s at t=0, 2.5s at t=20s -> 5.5s total at t=20s.
	// Dropping the t=0 bucket (at t=60s) brings total to 2.5s (< 5s), so
	// retryAfterMs at t=20s is 40s.
	window.record({ nowMs: t0, cpuMs: 3_000 })
	const tripped = window.record({ nowMs: t0 + 20_000, cpuMs: 2_500 })

	expect(tripped.exceeded).toBe(true)
	expect(tripped.cpuMsInWindow).toBe(5_500)
	expect(tripped.retryAfterMs).toBe(40_000)

	// check() does not add CPU and reflects rolling decay as time advances.
	const mid = window.check({ nowMs: t0 + 50_000 })
	expect(mid.exceeded).toBe(true)
	expect(mid.retryAfterMs).toBe(10_000)

	// At t=60s the t=0 bucket ages out -> back under budget (2.5s remaining).
	const recovered = window.check({ nowMs: t0 + 60_000 })
	expect(recovered.exceeded).toBe(false)
	expect(recovered.cpuMsInWindow).toBe(2_500)
	expect(recovered.retryAfterMs).toBe(0)
})

test('ignores zero, negative, and non-finite CPU samples', () => {
	const window = new CapabilityProxyCpuWindow()
	const t0 = 1_700_000_000_000

	window.record({ nowMs: t0, cpuMs: 0 })
	window.record({ nowMs: t0, cpuMs: -50 })
	window.record({ nowMs: t0, cpuMs: Number.NaN })

	const status = window.check({ nowMs: t0 + 1_000 })
	expect(status.exceeded).toBe(false)
	expect(status.cpuMsInWindow).toBe(0)
})
