import {
	creditTopUpMaxCents,
	creditAutoRefillMaxMonthlyCapCents,
} from './credits.ts'

export const defaultUsageRefill = {
	thresholdCents: 2_500,
	targetCents: 50_000,
	monthlyCapCents: 250_000,
}

export type UsageRefill = typeof defaultUsageRefill

export type UsagePaymentControls = UsageRefill & {
	configured: boolean
	hasCard: boolean
	enabled: boolean
	failed: boolean
	pending: boolean
	version: string
	checkoutVersion: number
	checkoutCents: number | null
	refilledCents: number
}

// USD card minimum: https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts
export const minimumCardChargeCents = 50

export function usageRefillError(settings: UsageRefill) {
	const { thresholdCents, targetCents, monthlyCapCents } = settings
	if (
		![thresholdCents, targetCents, monthlyCapCents].every(
			Number.isSafeInteger,
		) ||
		thresholdCents <= 0
	)
		return 'Enter a positive threshold and amounts in whole cents.'
	if (
		targetCents < thresholdCents + minimumCardChargeCents ||
		targetCents > creditTopUpMaxCents
	)
		return 'Set a target at least $0.50 above the threshold, up to $2,500.'
	if (
		monthlyCapCents < minimumCardChargeCents ||
		monthlyCapCents > creditAutoRefillMaxMonthlyCapCents
	)
		return 'Set a monthly maximum from $0.50 to $2,500.'
	return null
}
