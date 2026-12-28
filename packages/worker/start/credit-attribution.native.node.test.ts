import { createElement } from 'react'
import { expect, test } from 'vitest'
import {
	UsageItemDetail,
	WhereItWentPanel,
} from './pages/account-usage-where-it-went.tsx'
import { renderStartPage } from './test-support/render-start-page.ts'
import type {
	CreditAttributionRow,
	CreditAttributionVisitorRow,
} from '#universal/credit-attribution.ts'
const row: CreditAttributionRow = {
	packageId: 'pkg',
	name: 'Daily report',
	href: '/@ada/report',
	creditsMicroUsd: 2000000,
	share: 0.5,
	meters: [
		{
			meter: 'unique_worker_days',
			label: 'Unique worker-days',
			units: 500,
			creditsMicroUsd: 2000000,
		},
	],
	cumulative: [{ day: '2026-10-01', creditsMicroUsd: 2000000 }],
	isAdHoc: false,
}
test('usage attribution preserves package share and ad hoc credits', async () => {
	const html = await renderStartPage(
		createElement(WhereItWentPanel, {
			breakdown: {
				month: '2026-10',
				totalCreditsMicroUsd: 4000000,
				rows: [
					row,
					{ ...row, packageId: '', name: 'Ad hoc', isAdHoc: true, href: null },
				],
			},
		}),
	)
	expect(html).not.toContain('Unique worker-days:')
	expect(html).toContain('compute usage by package')
	expect(html).toContain('50%')
	expect(html).toContain('usageItem=package%3Apkg')
	expect(html).toContain('usageItem=adhoc')
	expect(html).toContain('data-where-it-went-row="adhoc"')
})

test('included usage shows meter units even when no credits were spent', async () => {
	const html = await renderStartPage(
		createElement(UsageItemDetail, {
			itemId: 'package:pkg',
			breakdown: {
				month: '2026-10',
				totalCreditsMicroUsd: 0,
				rows: [
					{
						...row,
						creditsMicroUsd: 0,
						share: 0,
						meters: [
							{
								meter: 'unique_worker_days',
								label: 'Unique worker-days',
								units: 20,
								creditsMicroUsd: 0,
							},
							{
								meter: 'durable_object_rows_read',
								label: 'Rows read',
								units: 15_000,
								creditsMicroUsd: 0,
							},
							{
								meter: 'customer_code_cpu_ms',
								label: 'CPU time (ms)',
								units: 1_500,
								creditsMicroUsd: 0,
							},
						],
					},
				],
			},
		}),
	)
	// The workspace can have attachment charges even when compute is included.
	expect(html).toContain('href="/@ada/report"')
	expect(html).toContain('Daily report')
	expect(html).toContain('Unique worker-days: 20')
	expect(html).toContain('Rows read: 15,000')
	expect(html).toContain('CPU time (ms): 1,500')
})

test('the ad hoc CPU split and cumulative chart show currency even for small debits', async () => {
	const html = await renderStartPage(
		createElement(UsageItemDetail, {
			itemId: 'adhoc',
			breakdown: {
				month: '2026-10',
				totalCreditsMicroUsd: 40_000,
				rows: [
					{
						...row,
						packageId: '',
						name: 'Ad hoc',
						isAdHoc: true,
						href: null,
						share: 1,
						creditsMicroUsd: 40_000,
						meters: [
							{
								meter: 'customer_code_cpu_ms',
								label: 'CPU time (ms)',
								units: 1_000_000,
								creditsMicroUsd: 40_000,
							},
						],
						cumulative: [
							{ day: '2026-10-01', creditsMicroUsd: 1 },
							{ day: '2026-10-02', creditsMicroUsd: 40_000 },
						],
					},
				],
			},
		}),
	)
	expect(html).toContain('CPU time (ms): 1,000,000 ($0.04 on credits)')
	expect(html).toContain('$0.02')
})

test('visitor usage reuses the account search, sort, and record table styles', async () => {
	const visitor: CreditAttributionVisitorRow = {
		displayName: 'Anonymous',
		creditsMicroUsd: 1_000_000,
		lastDay: '2026-10-16',
		meters: [
			{
				meter: 'unique_worker_days',
				label: 'Unique worker-days',
				units: 2,
				creditsMicroUsd: 1_000_000,
			},
		],
	}
	const html = await renderStartPage(
		createElement(UsageItemDetail, {
			itemId: 'package:pkg',
			breakdown: {
				month: '2026-10',
				totalCreditsMicroUsd: 1_000_000,
				rows: [
					{
						...row,
						visitors: [visitor],
						visitorCount: 1,
						visitorsTruncated: false,
					},
				],
			},
		}),
	)

	expect(html).toContain('aria-label="Search visitors"')
	expect(html).toContain('data-field-ring')
	expect(html).toContain('aria-label="Visitors"')
	expect(html).toContain('text-transform:uppercase')
	expect(html).toContain('aria-sort="descending"')
	expect(html).toContain('Anonymous')
	expect(html).toContain('1 visitor')
})

test('visitors from another org are marked as paid by their own org', async () => {
	const visitor: CreditAttributionVisitorRow = {
		displayName: 'outside-visitor',
		creditsMicroUsd: 0,
		lastDay: '2026-10-16',
		billedToVisitorOrg: true,
		meters: [
			{
				meter: 'durable_object_rows_read',
				label: 'Rows read',
				units: 40,
				creditsMicroUsd: 0,
				billedToVisitorOrg: true,
			},
		],
	}
	const html = await renderStartPage(
		createElement(UsageItemDetail, {
			itemId: 'package:pkg',
			breakdown: {
				month: '2026-10',
				totalCreditsMicroUsd: 2_000_000,
				rows: [
					{
						...row,
						visitors: [visitor],
						visitorCount: 1,
						visitorsTruncated: false,
					},
				],
			},
		}),
	)
	expect(html).toContain('data-visitors-billed-elsewhere')
	expect(html).toContain('outside-visitor (their org pays)')
	expect(html).toContain('Rows read: 40 (their org paid)')
})
