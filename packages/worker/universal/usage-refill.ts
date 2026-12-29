import { creditTopUpMaxCents } from './credits.ts'

export const defaultUsageRefill = {
	thresholdCents: 500,
	targetCents: 2500,
	monthlyCapCents: 10000,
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

export const minimumCardChargeCents = 50

export function usageRefillError(settings: UsageRefill) {
	const { thresholdCents, targetCents, monthlyCapCents } = settings
	if (
		![thresholdCents, targetCents, monthlyCapCents].every(
			Number.isSafeInteger,
		) ||
		thresholdCents < 0
	)
		return 'Enter nonnegative amounts in whole cents.'
	if (
		targetCents < thresholdCents + minimumCardChargeCents ||
		targetCents > creditTopUpMaxCents
	)
		return 'Set a target at least $0.50 above the threshold, up to $500.'
	if (monthlyCapCents < minimumCardChargeCents || monthlyCapCents > 200000)
		return 'Set a monthly maximum from $0.50 to $2,000.'
	return null
}
