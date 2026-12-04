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

export function giftTrialCheckoutCopy(trial: GiftTrialCheckout) {
	return trial.trialEndUnix === null ? (
		<>
			Your Pro trial ends on {formatTimestampDate(trial.trialEndsAt)}. There is
			too little time left to carry it over, so Pro starts and bills today.
		</>
	) : (
		giftTrialFirstChargeCopy(trial.trialEndsAt)
	)
}
