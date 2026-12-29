import { formatWholeDollars } from '#client/routes/credit-amount-input.ts'
import {
	earlyAdopterMonthlyAllowanceCents,
	monthlyCreditCapCents,
	monthlyFreeAllowanceCents,
} from '#universal/usage-credit-policy.ts'

export const allowanceCopy = `These rates and limits apply once usage billing is active for your organization. Free up to ${formatWholeDollars(monthlyFreeAllowanceCents)} a month for new organizations. As a thank you to early adopters, organizations that existed at launch get ${formatWholeDollars(earlyAdopterMonthlyAllowanceCents)} a month. Unused monthly credits expire at the end of each UTC month.`
export const creditLimitCopy = `After the allowance, usage draws from prepaid credits and stops at zero. The ${formatWholeDollars(monthlyCreditCapCents)} monthly usage cap includes the allowance and all prepaid credits used, including manual top-ups. Contact us about Enterprise for a higher cap.`
