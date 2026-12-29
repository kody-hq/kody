import { formatWholeDollars } from '#client/routes/credit-amount-input.ts'
import { formatLedgerMicroUsd } from '#universal/credits.ts'
import {
	runUsdPerThousand,
	usageCreditMultiplier,
} from '#universal/tracked-pricing.ts'
import {
	earlyAdopterMonthlyAllowanceCents,
	monthlyCreditCapCents,
	monthlyFreeAllowanceCents,
} from '#universal/usage-credit-policy.ts'

export const allowanceCopy = `These rates and limits apply once usage billing is active for your organization. Free up to ${formatWholeDollars(monthlyFreeAllowanceCents)} a month for new organizations. As a thank you to early adopters, organizations that existed at launch get ${formatWholeDollars(earlyAdopterMonthlyAllowanceCents)} a month. Unused monthly credits expire at the end of each UTC month.`
export const creditLimitCopy = `After the allowance, usage draws from prepaid credits and stops at zero. The ${formatWholeDollars(monthlyCreditCapCents)} monthly usage cap includes the allowance and all prepaid credits used, including manual top-ups. Contact us about Enterprise for a higher cap.`

export function formatRunCredits(runs: number) {
	const microUsd =
		(runs / 1_000) * runUsdPerThousand * usageCreditMultiplier * 1_000_000
	return formatLedgerMicroUsd(Math.round(microUsd))
}

export const runRate = `${formatRunCredits(1_000)} of credit per 1,000 runs`
export const runCopy =
	'Each execute, job, trigger or webhook that creates a run record counts as one run. Package app HTTP requests are billed separately for requests and worker time. Storage and app state writes by your code also use credits.'
