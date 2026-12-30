import { planLimits } from './plans.ts'
import { monthlyCreditCapCents } from './usage-credit-policy.ts'
import { expect, test } from 'vitest'
import { nanosPerDollar, usageCreditNanos } from './tracked-pricing.ts'
test('outbound fetches use the tracked credit rate', () => {
	expect(usageCreditNanos({ eventType: 'outbound_fetch' })).toBe(18_000)
	expect(
		usageCreditNanos({ eventType: 'outbound_fetch', eventCount: 1000 }),
	).toBe(18_000_000)
})

test('run records cost two cents per thousand, independently of request events', () => {
	expect(usageCreditNanos({ eventType: 'run_created' })).toBe(20_000)
	expect(usageCreditNanos({ eventType: 'run_created', eventCount: 1000 })).toBe(
		20_000_000,
	)
	expect(usageCreditNanos({ eventType: 'package_app_dispatch' })).toBe(0)
	expect(usageCreditNanos({ eventType: 'execute' })).toBe(0)
})

test('the same five credits buy one dollar of each attributable input', () => {
	const allowance = 5 * nanosPerDollar
	expect(usageCreditNanos({ eventType: 'dynamic_worker_day' }) * 500).toBe(
		allowance,
	)
	expect(
		usageCreditNanos({
			eventType: 'dynamic_worker_cpu',
			surface: 'sandbox',
			cpuMs: 50_000_000,
		}),
	).toBe(allowance)
	for (const eventType of [
		'durable_object_rows_read',
		'durable_object_platform_rows_read',
	] as const) {
		expect(usageCreditNanos({ eventType, eventCount: 1_000_000_000 })).toBe(
			allowance,
		)
	}
	expect(
		usageCreditNanos({
			eventType: 'durable_object_rows_written',
			eventCount: 1_000_000,
		}),
	).toBe(allowance)
	expect(
		usageCreditNanos({
			eventType: 'durable_object_rows_written',
			eventCount: 1,
		}),
	).toBe(5_000)
})

test('missing counts and unattributed CPU cannot bill the publisher', () => {
	expect(usageCreditNanos({ eventType: 'durable_object_rows_written' })).toBe(0)
	expect(
		usageCreditNanos({ eventType: 'dynamic_worker_cpu', cpuMs: 50_000_000 }),
	).toBe(0)
})

test('each priced input reaches the same aggregate safety ceiling', () => {
	const limits = planLimits.free
	const ceiling = monthlyCreditCapCents * (nanosPerDollar / 100)
	expect(ceiling).toBe(2_500 * nanosPerDollar)
	expect(limits.maxTrackedCostCentsPerMonth).toBe(50_000)
	expect(
		limits.maxWorkerComputeDaysPerMonth *
			usageCreditNanos({ eventType: 'dynamic_worker_day' }),
	).toBe(ceiling)
	for (const cpuMs of [
		limits.maxDynamicWorkerCpuMsSafetyCapPerMonth,
		limits.maxCustomerCodeCpuMsSafetyCapPerMonth,
	]) {
		expect(
			usageCreditNanos({
				eventType: 'dynamic_worker_cpu',
				surface: 'sandbox',
				cpuMs,
			}),
		).toBe(ceiling)
	}
	expect(
		usageCreditNanos({
			eventType: 'durable_object_rows_read',
			eventCount: limits.maxDurableObjectRowsReadSafetyCapPerMonth,
		}),
	).toBe(ceiling)
	expect(
		usageCreditNanos({
			eventType: 'durable_object_platform_rows_read',
			eventCount: limits.maxDurableObjectPlatformRowsReadPerMonth,
		}),
	).toBe(ceiling)
	expect(
		usageCreditNanos({
			eventType: 'durable_object_rows_written',
			eventCount: 500_000_000,
		}),
	).toBe(ceiling)
})
