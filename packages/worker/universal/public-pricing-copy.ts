import {
	runUsdPerThousand,
	usageCreditMultiplier,
} from '#universal/tracked-pricing.ts'
import {
	earlyAdopterMonthlyAllowanceCents,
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
export const earlyAdopterMonthlyAllowance = dollars.format(
	earlyAdopterMonthlyAllowanceCents / 100,
)
export const monthlyAllowanceCopy = `Under current pricing, new organizations get ${monthlyFreeAllowance} in free credits each UTC calendar month. As a thank you to early adopters, organizations that existed at launch get ${earlyAdopterMonthlyAllowance} each UTC calendar month. Unused allowance doesn’t roll over.`

const monthlyCreditCap = dollars.format(monthlyCreditCapCents / 100)
export const monthlyCreditCapCopy = `Each organization has one combined limit of ${monthlyCreditCap} in usage credits per UTC calendar month across all usage. Usage counts toward this limit whether you use free credits, manual purchases or auto-refills.`

export const prepaidUsageCopy = `Both free and prepaid credits cover usage at ${usageCreditMultiplier}x tracked cost. This includes unique worker days, verified customer code CPU, Durable Object rows read (customer and platform), and writes your code makes to storage or app state.`

const runRate = new Intl.NumberFormat('en-US', {
	style: 'currency',
	currency: 'USD',
	maximumFractionDigits: 6,
}).format(runUsdPerThousand * usageCreditMultiplier)
export const runPricingCopy = `Runs cost ${runRate} in credits per 1,000 runs at the ${usageCreditMultiplier}x rate. Each run record created by an execute call, job, trigger or webhook counts once. Package app HTTP requests count toward requests and worker time, not runs.`
