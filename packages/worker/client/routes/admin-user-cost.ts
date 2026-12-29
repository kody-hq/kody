import {
	adminCostRiskNoneStatus,
	fleetDynamicWorkerCostAlertUsd,
} from '#universal/dynamic-worker-cost.ts'
import type { AdminCostRiskKind } from '#universal/loader-data.ts'

export function formatUsdFromCents(cents: number) {
	return new Intl.NumberFormat('en-US', {
		style: 'currency',
		currency: 'USD',
		maximumFractionDigits: cents % 100 === 0 ? 0 : 2,
	}).format(cents / 100)
}

function formatAdminCostRiskLabel(
	risk: AdminCostRiskKind,
	estimatedGrossUsd = 0,
): string | null {
	switch (risk) {
		case 'none':
			return null
		case 'paid_underwater':
			return 'paid underwater'
		case 'free_near_allotment': {
			const freeAlertUsd = fleetDynamicWorkerCostAlertUsd('free') ?? 2
			return estimatedGrossUsd >= freeAlertUsd
				? 'past included allotment'
				: 'near included allotment'
		}
		case 'missing_price_id':
			return 'paid unknown'
		default: {
			const exhaustive: never = risk
			throw new Error(`Unknown cost risk: ${String(exhaustive)}`)
		}
	}
}

export function formatAdminCostRiskStatus(input: {
	risk: AdminCostRiskKind
	estimatedGrossUsd: number
	estimatedPaidUsdCents: number
}) {
	return (
		formatAdminCostRiskLabel(input.risk, input.estimatedGrossUsd) ??
		adminCostRiskNoneStatus(input)
	)
}
