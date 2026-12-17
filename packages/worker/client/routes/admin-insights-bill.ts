import type { AdminCloudflareBill } from '#universal/loader-data.ts'
export type BillPeriod =
	AdminCloudflareBill['periods'][keyof AdminCloudflareBill['periods']]

export function billBreakdown(period: BillPeriod) {
	const adjustment =
		'invoice' in period ? period.reconciliationUsd : period.planFeeUsd
	const total =
		'invoice' in period ? period.invoice.usd : period.usageApiUsd + adjustment
	const slices = []
	const other = []
	// The area denominator is usage. The invoice adjustment or plan fee is
	// separate and must never change an area's share of metered usage.
	for (const item of period.areas) {
		if (item.area === 'Unattributed' || item.usd >= period.usageApiUsd * 0.02)
			slices.push(item)
		else other.push(item)
	}
	if (other.length)
		slices.push({
			area: 'Other areas (each under 2%)',
			usd: other.reduce((sum, item) => sum + item.usd, 0),
		})
	return { total, adjustment, slices, other }
}
