import {
	outboundFetchUsdPerThousand,
	runUsdPerThousand,
	usageCreditMultiplier,
} from '#universal/tracked-pricing.ts'
import {
	monthlyCreditCapCents,
	monthlyFreeAllowanceCents,
} from '#universal/usage-credit-policy.ts'

const dollars = new Intl.NumberFormat('en-US', {
	style: 'currency',
	currency: 'USD',
	minimumFractionDigits: 0,
})

export const monthlyFreeAllowance = dollars.format(
	monthlyFreeAllowanceCents / 100,
)
export const monthlyAllowanceCopy = `Each organization gets ${monthlyFreeAllowance} in free credits each calendar month. Unused allowance doesn’t roll over.`

export const monthlyCreditCap = dollars.format(monthlyCreditCapCents / 100)
export const monthlyCreditCapCopy = `Each organization has one combined limit of ${monthlyCreditCap} in usage credits per calendar month across all usage. Usage counts toward this limit whether you use free credits, manual purchases or auto-refills.`

export const prepaidUsageCopy = `Free and prepaid credits cover unique worker days, verified customer code CPU, Durable Object rows read (customer and platform), and writes your code makes to storage or app state.`

const activityRate = new Intl.NumberFormat('en-US', {
	style: 'currency',
	currency: 'USD',
	maximumFractionDigits: 6,
})
export const fetchRate = activityRate.format(
	outboundFetchUsdPerThousand * usageCreditMultiplier,
)
export const runRate = activityRate.format(
	runUsdPerThousand * usageCreditMultiplier,
)
export const runPricingCopy = `Runs cost ${runRate} in credits per 1,000 runs. Each run record created by an execute call, job, trigger or webhook counts once. Package app HTTP requests count toward requests and worker time, not runs.`
