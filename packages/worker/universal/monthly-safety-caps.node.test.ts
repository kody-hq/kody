import { expect, test } from 'vitest'
import {
	buildMonthlySafetyCapMessage,
	emptyMonthlySafetyCapUsage,
	monthlySafetyCapCandidateFloorFraction,
	monthlySafetyCapLimitKeys,
	monthlySafetyCapMeters,
	monthlySafetyCapPlanLimits,
	monthlySafetyCapResetAt,
	monthlySafetyCapUsageFromRollups,
	monthlySafetyCaps,
	parseMonthlySafetyCapMessage,
	resolveMonthlySafetyCapStop,
	resolveMonthlySafetyCapUtilization,
} from './monthly-safety-caps.ts'
import { durationMsToDurableObjectGbSeconds } from './durable-object-duration.ts'
import {
	applyLimitOverrides,
	limitOverrideKeys,
	planLimits,
	planNames,
} from './plans.ts'

test('the cap table carries the twelve agreed monthly caps on every plan', () => {
	const caps = Object.fromEntries(
		monthlySafetyCapMeters.map((meter) => [
			meter,
			monthlySafetyCapPlanLimits[monthlySafetyCaps[meter].field],
		]),
	)
	expect(caps).toEqual({
		tracked_cost_cents: 75_000,
		worker_compute_days: 60_000,
		dynamic_worker_cpu_ms: 100_000_000,
		customer_code_cpu_ms: 75_000_000,
		durable_object_gb_seconds: 2_800_000,
		durable_object_rows_read: 20_000_000_000,
		durable_object_platform_rows_read: 11_000_000_000,
		durable_object_rows_written: 750_000_000,
		executes: 1_000_000,
		job_runs: 500_000,
		package_exports: 600_000,
		outbound_fetches: 20_000_000,
	})
	for (const plan of planNames) {
		expect(planLimits[plan]).toMatchObject(monthlySafetyCapPlanLimits)
	}
})

test('every cap has its own admin override key that raises only that cap', () => {
	expect(monthlySafetyCapLimitKeys).toHaveLength(12)
	for (const meter of monthlySafetyCapMeters) {
		const { limitKey, field } = monthlySafetyCaps[meter]
		expect(limitOverrideKeys).toContain(limitKey)
		const raised = applyLimitOverrides(planLimits.free, [
			{
				key: limitKey,
				value: monthlySafetyCapPlanLimits[field] * 2,
				expiresAt: null,
			},
		])
		expect(raised[field]).toBe(monthlySafetyCapPlanLimits[field] * 2)
		expect({ ...raised, [field]: planLimits.free[field] }).toEqual(
			planLimits.free,
		)
	}
})

test('usage maps each rollup metric to its meter and prices tracked cost at list rates', () => {
	const usage = monthlySafetyCapUsageFromRollups([
		{
			metric: 'dynamic_worker_day',
			event_count: 1_000,
			total_duration_ms: 0,
			total_cpu_ms: 0,
		},
		{
			metric: 'dynamic_worker_cpu',
			event_count: 9,
			total_duration_ms: 0,
			total_cpu_ms: 300_000,
		},
		{
			metric: 'customer_code_cpu_ms',
			event_count: 9,
			total_duration_ms: 0,
			total_cpu_ms: 200_000,
		},
		{
			metric: 'durable_object_gb_seconds',
			event_count: 9,
			total_duration_ms: 7_812_500_000,
			total_cpu_ms: 0,
		},
		{
			metric: 'durable_object_rows_read',
			event_count: 3_000_000,
			total_duration_ms: 0,
			total_cpu_ms: 0,
		},
		{
			metric: 'durable_object_platform_rows_read',
			event_count: 1_000_000,
			total_duration_ms: 0,
			total_cpu_ms: 0,
		},
		{
			metric: 'durable_object_rows_written',
			event_count: 2_500_000,
			total_duration_ms: 0,
			total_cpu_ms: 0,
		},
		{
			metric: 'execute',
			event_count: 11,
			total_duration_ms: 5,
			total_cpu_ms: 5,
		},
		{
			metric: 'job_run',
			event_count: 12,
			total_duration_ms: 5,
			total_cpu_ms: 5,
		},
		{
			metric: 'package_export',
			event_count: 13,
			total_duration_ms: 5,
			total_cpu_ms: 5,
		},
		{
			metric: 'outbound_fetch',
			event_count: 14,
			total_duration_ms: 5,
			total_cpu_ms: 5,
		},
		{
			metric: 'email_send',
			event_count: 99,
			total_duration_ms: 0,
			total_cpu_ms: 0,
		},
	])
	expect(usage).toEqual({
		// $2 worker days + $0.01 CPU + $12.50 duration + $0.004 reads + $2.50 writes.
		tracked_cost_cents: 1_701.4,
		worker_compute_days: 1_000,
		dynamic_worker_cpu_ms: 500_000,
		customer_code_cpu_ms: 200_000,
		durable_object_gb_seconds: 1_000_000,
		durable_object_rows_read: 3_000_000,
		durable_object_platform_rows_read: 1_000_000,
		durable_object_rows_written: 2_500_000,
		executes: 11,
		job_runs: 12,
		package_exports: 13,
		outbound_fetches: 14,
	})
	expect(monthlySafetyCapUsageFromRollups([])).toEqual(
		emptyMonthlySafetyCapUsage,
	)
})

test('tracked cost at the candidate floor of every other default cap stays under its own cap', () => {
	// The crossing sweep relies on this: an org can only reach a tracked cost
	// threshold after a component meter passed its candidate floor.
	const limits = monthlySafetyCapPlanLimits
	const at = (cap: number) =>
		Math.floor(cap * monthlySafetyCapCandidateFloorFraction)
	const row = (
		metric: string,
		values: { events?: number; durationMs?: number; cpuMs?: number },
	) => ({
		metric,
		event_count: values.events ?? 0,
		total_duration_ms: values.durationMs ?? 0,
		total_cpu_ms: values.cpuMs ?? 0,
	})
	const usage = monthlySafetyCapUsageFromRollups([
		row('dynamic_worker_day', {
			events: at(limits.maxWorkerComputeDaysPerMonth),
		}),
		// Dynamic Worker CPU adds the customer code row, so no separate row.
		row('customer_code_cpu_ms', {
			cpuMs: at(limits.maxDynamicWorkerCpuMsSafetyCapPerMonth),
		}),
		row('durable_object_gb_seconds', {
			durationMs:
				(at(limits.maxDurableObjectGbSecondsPerMonth) /
					durationMsToDurableObjectGbSeconds(1_000)) *
				1_000,
		}),
		row('durable_object_rows_read', {
			events: at(limits.maxDurableObjectRowsReadSafetyCapPerMonth),
		}),
		row('durable_object_platform_rows_read', {
			events: at(limits.maxDurableObjectPlatformRowsReadPerMonth),
		}),
		row('durable_object_rows_written', {
			events: at(limits.maxDurableObjectRowsWrittenPerMonth),
		}),
	])
	expect(usage.durable_object_gb_seconds).toBeCloseTo(
		at(limits.maxDurableObjectGbSecondsPerMonth),
	)
	expect(usage.tracked_cost_cents).toBeLessThan(
		limits.maxTrackedCostCentsPerMonth,
	)
})

test.each(monthlySafetyCapMeters)(
	'%s stops at exactly 100 percent of its cap and not one unit before',
	(meter) => {
		const cap = monthlySafetyCapPlanLimits[monthlySafetyCaps[meter].field]
		const limits = planLimits.free
		expect(
			resolveMonthlySafetyCapStop({
				limits,
				usage: { ...emptyMonthlySafetyCapUsage, [meter]: cap - 1 },
			}),
		).toBeNull()
		expect(
			resolveMonthlySafetyCapStop({
				limits,
				usage: { ...emptyMonthlySafetyCapUsage, [meter]: cap },
			}),
		).toMatchObject({
			meter,
			current: cap,
			cap,
			percentOfCap: 100,
			reached: true,
			crossedThresholds: [25, 50, 75, 100],
		})
	},
)

test('utilization reports the thresholds each meter has crossed', () => {
	const utilization = resolveMonthlySafetyCapUtilization({
		limits: planLimits.free,
		usage: {
			...emptyMonthlySafetyCapUsage,
			executes: 249_000,
			job_runs: 125_000,
			package_exports: planLimits.free.maxPackageExportsPerMonth * 0.52,
			outbound_fetches: 15_000_000,
		},
	})
	const byMeter = Object.fromEntries(
		utilization.map((entry) => [
			entry.meter,
			[entry.percentOfCap, entry.crossedThresholds],
		]),
	)
	expect(byMeter).toMatchObject({
		executes: [24.9, []],
		job_runs: [25, [25]],
		package_exports: [52, [25, 50]],
		outbound_fetches: [75, [25, 50, 75]],
		worker_compute_days: [0, []],
	})
})

test('the reset is the start of the next UTC month, across a year end', () => {
	expect(monthlySafetyCapResetAt(new Date('2026-12-28T23:59:59.000Z'))).toBe(
		'2027-01-01T00:00:00.000Z',
	)
	expect(monthlySafetyCapResetAt(new Date('2027-02-01T00:00:00.000Z'))).toBe(
		'2027-03-01T00:00:00.000Z',
	)
})

test.each(monthlySafetyCapMeters)(
	'the %s denial message parses back to the same details',
	(meter) => {
		const details = {
			meter,
			unit: monthlySafetyCaps[meter].unit,
			current: 15_000.25,
			cap: 15_000,
			month: '2026-12',
			resetAt: '2027-01-01T00:00:00.000Z',
		}
		const message = buildMonthlySafetyCapMessage(details)
		expect(message).toContain(meter)
		expect(message).toContain('2027-01-01T00:00:00.000Z')
		expect(parseMonthlySafetyCapMessage(`Error: wrapped`)).toBeNull()
		expect(parseMonthlySafetyCapMessage(message)).toMatchObject({
			code: 'monthly_safety_cap_reached',
			label: monthlySafetyCaps[meter].label,
			...details,
		})
	},
)
