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
const monthlyCreditCap = dollars.format(monthlyCreditCapCents / 100)
export const monthlyCreditCapCopy = `Each organization has one combined limit of ${monthlyCreditCap} in usage credits per UTC calendar month across all billable meters.`

export const prepaidUsageCopy =
	'Both free and prepaid credits cover usage at 5x tracked cost. This includes unique worker days, verified customer code CPU, Durable Object rows read (customer and platform) and attributable Durable Object writes.'
