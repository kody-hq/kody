import { expect, test } from 'vitest'
import { nanosPerDollar, usageCreditNanos } from './tracked-pricing.ts'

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
