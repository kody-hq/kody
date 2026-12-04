export const giftTrialCheckoutMetadataKey = 'kody_gift_trial_end'
export const giftTrialSingleInvoicePromoMetadataKey =
	'kody_gift_trial_single_invoice_promo'

const minimumTrialMs = 49 * 60 * 60 * 1000

export function resolveGiftTrialCheckout(
	expiresAt: string | null,
	now: Date,
): { trialEndsAt: string; trialEndUnix: number | null } | null {
	const trialEndUnix = Math.floor(Date.parse(expiresAt ?? '') / 1000)
	const remainingMs = trialEndUnix * 1000 - now.getTime()
	if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null
	return {
		trialEndsAt: new Date(trialEndUnix * 1000).toISOString(),
		trialEndUnix: remainingMs >= minimumTrialMs ? trialEndUnix : null,
	}
}
