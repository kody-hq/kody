import { expect, test } from 'vitest'
import {
	computeMonthlyOverage,
	computeOverageIncludePercent,
	resolveComputeIncludeCreditsStatus,
	resolvePastIncludeStop,
	resolvePastIncludeStopLimits,
} from './compute-overage.ts'
import { planLimits, proCreditsPlanLimits } from './plans.ts'

test('purchasable Pro uses the retired Standard includes and prices only units above them', () => {
	const pro = computeMonthlyOverage({
		plan: 'pro',
		ladder: 'public',
		creditWallet: 'funded',
		usage: {
			unique_worker_days: 2_000 + 400,
			durable_object_rows_read: 5_000_000_000 + 10_000_000,
			customer_code_cpu_ms: 50_000_000 + 1_000_000,
		},
	})
	expect(pro.included.unique_worker_days).toBe(2_000)
	expect(pro.included.durable_object_rows_read).toBe(5_000_000_000)
	expect(pro.billable.unique_worker_days).toBe(400)
	expect(pro.billable.durable_object_rows_read).toBe(10_000_000)
	// 400 × $0.004 + 10 × $0.002 + $0.04 = $1.66
	expect(pro.billable.customer_code_cpu_ms).toBe(1_000_000)
	expect(pro.creditsCostMicroUsd).toBe(1_660_000)

	// Retired $49 Pro keeps its larger include (no wallet).
	const retiredPro = computeMonthlyOverage({
		plan: 'pro',
		ladder: 'public',
		creditWallet: 'none',
		usage: {
			unique_worker_days: 750,
			durable_object_rows_read: 0,
			customer_code_cpu_ms: 60_000_000,
		},
	})
	expect(retiredPro.included.unique_worker_days).toBe(
		planLimits.pro.maxUniqueWorkerDaysPerMonth,
	)
	expect(retiredPro.billable.unique_worker_days).toBe(0)
	expect(retiredPro.billable.customer_code_cpu_ms).toBe(0)
})

test('usage at or below the include and junk counts cost nothing', () => {
	for (const uniqueWorkerDays of [0, -5, Number.NaN, 2_000]) {
		const overage = computeMonthlyOverage({
			plan: 'pro',
			ladder: 'public',
			creditWallet: 'empty',
			usage: {
				unique_worker_days: uniqueWorkerDays,
				durable_object_rows_read:
					proCreditsPlanLimits.maxDurableObjectRowsReadPerMonth,
				customer_code_cpu_ms: 50_000_000,
			},
		})
		expect(overage.billable.unique_worker_days).toBe(0)
		expect(overage.creditsCostMicroUsd).toBe(0)
	}
	expect(computeOverageIncludePercent(1_000, 2_000)).toBe(0.5)
	expect(computeOverageIncludePercent(5, 0)).toBe(1)
	expect(computeOverageIncludePercent(0, 0)).toBe(0)
})

test('credits status separates debiting, add credits, switch to Pro, and operator plans', () => {
	type Input = Parameters<typeof resolveComputeIncludeCreditsStatus>[0]
	const cases: Array<[Input['plan'], Input['creditWallet'], boolean, string]> =
		[
			['pro', 'funded', false, 'within_include'],
			['pro', 'funded', true, 'debiting_credits'],
			['pro', 'empty', true, 'add_credits'],
			['free', 'none', true, 'switch_to_pro'],
			['standard', 'none', true, 'switch_to_pro'],
			['pro', 'none', true, 'switch_to_pro'],
			['max', 'none', true, 'not_charged'],
		]
	expect(
		cases.filter(
			([plan, creditWallet, pastInclude, want]) =>
				resolveComputeIncludeCreditsStatus({
					plan,
					creditWallet,
					pastInclude,
				}) !== want,
		),
	).toEqual([])
})

test('past-include stop: only an empty purchasable-Pro wallet stops, and only beyond your included amount', () => {
	const emptyPro = (uniqueWorkerDays: number, durableObjectRowsRead: number) =>
		resolvePastIncludeStop({
			plan: 'pro',
			ladder: 'public',
			creditWallet: 'empty',
			usage: {
				unique_worker_days: uniqueWorkerDays,
				durable_object_rows_read: durableObjectRowsRead,
				customer_code_cpu_ms: 50_000_000,
			},
		})
	// Include is free: at or under 2,000 / 5B never stops, even at $0.
	expect(emptyPro(2_000, 5_000_000_000)).toBeNull()
	expect(emptyPro(2_001, 0)).toEqual({
		resource: 'unique_worker_days',
		limit: 2_000,
		current: 2_001,
	})
	expect(emptyPro(10, 5_000_000_001)).toEqual({
		resource: 'durable_object_rows_read',
		limit: 5_000_000_000,
		current: 5_000_000_001,
	})
	// Unique worker-days wins when both are past.
	expect(emptyPro(2_050, 6_000_000_000)?.resource).toBe('unique_worker_days')
	// Funded wallets pay past the include; wallet-less plans keep hard caps.
	for (const input of [
		{ plan: 'pro', creditWallet: 'funded' },
		{ plan: 'pro', creditWallet: 'none' },
		{ plan: 'standard', creditWallet: 'none' },
		{ plan: 'free', creditWallet: 'none' },
		{ plan: 'max', creditWallet: 'none' },
	] as const) {
		expect(
			resolvePastIncludeStop({
				...input,
				ladder: 'public',
				usage: {
					unique_worker_days: 1_000_000,
					durable_object_rows_read: 1_000_000_000_000,
					customer_code_cpu_ms: 3_000_000_000,
				},
			}),
		).toBeNull()
	}
})

test('a monthly override moves the $0 stop and the stop thresholds warnings compare against', () => {
	const base = {
		plan: 'pro',
		ladder: 'public',
		creditWallet: 'empty',
	} as const
	const limitOverrides = [
		{
			key: 'unique_worker_days_per_month',
			value: 3_000,
			expiresAt: null,
		},
	] as const
	expect(resolvePastIncludeStopLimits(base)).toEqual({
		unique_worker_days: 2_000,
		durable_object_rows_read: 5_000_000_000,
		customer_code_cpu_ms: 50_000_000,
	})
	expect(resolvePastIncludeStopLimits({ ...base, limitOverrides })).toEqual({
		unique_worker_days: 3_000,
		durable_object_rows_read: 5_000_000_000,
		customer_code_cpu_ms: 50_000_000,
	})
	const stop = (uniqueWorkerDays: number) =>
		resolvePastIncludeStop({
			...base,
			limitOverrides,
			usage: {
				unique_worker_days: uniqueWorkerDays,
				durable_object_rows_read: 0,
				customer_code_cpu_ms: 0,
			},
		})
	expect(stop(2_050)).toBeNull()
	expect(stop(3_001)).toEqual({
		resource: 'unique_worker_days',
		limit: 3_000,
		current: 3_001,
	})
	// Debits still settle against the plan include.
	expect(
		computeMonthlyOverage({
			...base,
			creditWallet: 'funded',
			usage: {
				unique_worker_days: 2_050,
				durable_object_rows_read: 0,
				customer_code_cpu_ms: 0,
			},
		}).billable.unique_worker_days,
	).toBe(50)
})

test('CPU has its own monthly stop, and an override does not discount funded CPU', () => {
	const base = {
		plan: 'pro',
		ladder: 'public',
		creditWallet: 'empty',
		usage: {
			unique_worker_days: 0,
			durable_object_rows_read: 0,
			customer_code_cpu_ms: 51_000_000,
		},
	} as const
	expect(resolvePastIncludeStop(base)).toEqual({
		resource: 'customer_code_cpu_ms',
		current: 51_000_000,
		limit: 50_000_000,
	})
	const raised = {
		...base,
		limitOverrides: [
			{
				key: 'customer_code_cpu_ms_per_month',
				value: 60_000_000,
				expiresAt: null,
			},
		],
	} as const
	expect(resolvePastIncludeStop(raised)).toBeNull()
	expect(
		computeMonthlyOverage({ ...raised, creditWallet: 'funded' })
			.creditsCostMicroUsd,
	).toBe(40_000)
})
