import { expect, test } from 'vitest'
import { toCreditsDebitMeters } from '#app/account-credits-data.ts'

test('toCreditsDebitMeters maps usage meters into the credits rate card', () => {
	const rows = toCreditsDebitMeters([
		{
			resource: 'unique_worker_days',
			label: 'Unique worker-days',
			current: 2_050,
			include: 2_000,
			percentOfLimit: 2_050 / 2_000,
		},
		{
			resource: 'durable_object_rows_read',
			label: 'Rows read',
			current: 1_000_000,
			include: 5_000_000_000,
			percentOfLimit: 1_000_000 / 5_000_000_000,
		},
		{
			resource: 'customer_code_cpu_ms',
			label: 'CPU time (ms)',
			current: 51_000_000,
			include: 50_000_000,
			percentOfLimit: 1.02,
		},
		{
			resource: 'capability_proxy_cpu',
			label: 'CPU',
			current: 99,
			include: 10,
			percentOfLimit: 9.9,
		},
	])
	expect(rows).toHaveLength(3)
	expect(rows[0]).toMatchObject({
		meter: 'unique_worker_days',
		include: 2_000,
		used: 2_050,
		pastInclude: 50,
		estCreditsMicroUsd: 200_000,
	})
	expect(rows[2]).toMatchObject({
		meter: 'customer_code_cpu_ms',
		pastInclude: 1_000_000,
		estCreditsMicroUsd: 40_000,
	})
	expect(rows[1]).toMatchObject({
		meter: 'durable_object_rows_read',
		pastInclude: 0,
		estCreditsMicroUsd: 0,
	})
})
