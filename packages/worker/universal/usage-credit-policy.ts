export const monthlyFreeAllowanceCents = 1_000
export const earlyAdopterMonthlyAllowanceCents = 1_500
export const monthlyCreditCapCents = 250_000

export type AllowanceRenewal = 'monthly' | 'once'
export const allowanceRenewal: AllowanceRenewal = 'monthly'

// In one-time mode only the first eligible UTC month gets an allowance.
// The safety cap always resets monthly, independently of this setting.
export function includedCreditsForMonth(
	amountCents: number,
	firstMonth: string,
	month: string,
	renewal: AllowanceRenewal = allowanceRenewal,
) {
	if (month < firstMonth || (renewal === 'once' && month !== firstMonth))
		return 0
	return amountCents
}
