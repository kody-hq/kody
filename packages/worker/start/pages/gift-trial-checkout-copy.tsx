import type { GiftTrialCheckout } from '#universal/loader-data.ts'
import { formatTimestampDate } from '../components/local-timestamp.tsx'

export function giftTrialFirstChargeCopy(firstChargeAt: string) {
	return (
		<>
			Your remaining Pro trial days carry over. Your first charge is on{' '}
			{formatTimestampDate(firstChargeAt)}.
		</>
	)
}

export const giftTrialSingleInvoicePromoCopy =
	'Pro started at the discounted price. Your discount applied to your first charge, and your remaining trial days did not carry over.'

export function giftTrialCheckoutCopy(
	trial: GiftTrialCheckout,
	possiblySingleInvoicePromo = false,
) {
	if (possiblySingleInvoicePromo && trial.trialEndUnix !== null) {
		return (
			<>
				If a first-charge-only discount applies, Pro starts and bills today at
				the discounted price and unused trial days do not carry over. Otherwise,
				your remaining Pro trial days carry over and your first charge is on{' '}
				{formatTimestampDate(trial.trialEndsAt)}.
			</>
		)
	}
	return trial.trialEndUnix === null ? (
		<>
			Your Pro trial ends on {formatTimestampDate(trial.trialEndsAt)}. There is
			too little time left to carry it over, so Pro starts and bills today.
		</>
	) : (
		giftTrialFirstChargeCopy(trial.trialEndsAt)
	)
}
