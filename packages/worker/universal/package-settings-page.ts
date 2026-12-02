import type {
	AccountPackageAnonymousVisitorExposure,
	AccountPackageDetail,
} from '#universal/loader-data.ts'

export type InternetVisibleConfirmStep = {
	/** The package is also listed on Community, so its source is public too. */
	listedOnCommunity: boolean
	/** What the app runs as, or `known: false` when Kody could not check. */
	exposure: AccountPackageAnonymousVisitorExposure | null
}

/**
 * The extra confirm step before turning on internet-visible. A Community
 * listing alone calls for it: owners read "listed" as "already public", but
 * listing shares only the source, while this lets strangers run the app.
 */
export function internetVisibleConfirmStep(
	packageDetail: Pick<
		AccountPackageDetail,
		'isInternetVisible' | 'hasCommunityListing' | 'anonymousVisitorExposure'
	>,
): InternetVisibleConfirmStep | null {
	if (packageDetail.isInternetVisible) return null
	const checked = packageDetail.anonymousVisitorExposure
	const exposure =
		checked && (!checked.known || checked.items.length > 0) ? checked : null
	const listedOnCommunity = packageDetail.hasCommunityListing
	if (!exposure && !listedOnCommunity) return null
	return { listedOnCommunity, exposure }
}
