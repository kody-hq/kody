import { invalidateCommunityPublicCache } from '#app/data-cache.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { loadServingPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import {
	listActiveCommunityListingsWithoutLicense,
	updateCommunityListing,
} from './repo.ts'
import { readPublishedPackageLicense } from './package-license.ts'

export const communityListingLicenseBackfillLimitDefault = 25
export const communityListingLicenseBackfillLimitMax = 50

export type CommunityListingLicenseBackfillOutcome = {
	listingId: string
	name: string
	pinnedCommit: string
} & (
	| { outcome: 'would_update' | 'updated'; license: string }
	| { outcome: 'no_license' | 'republished' }
	| { outcome: 'failed'; error: string }
)

/**
 * Fill in the license of active listings recorded with an empty one, read from
 * the package files at each listing's pinned commit. Only `license` changes.
 */
export async function backfillCommunityListingLicenses(input: {
	env: Env
	baseUrl: string
	apply: boolean
	afterId: string | null
	limit?: number
}): Promise<{
	applied: boolean
	nextCursor: string | null
	outcomes: Array<CommunityListingLicenseBackfillOutcome>
}> {
	const limit = Math.min(
		input.limit ?? communityListingLicenseBackfillLimitDefault,
		communityListingLicenseBackfillLimitMax,
	)
	const listings = await listActiveCommunityListingsWithoutLicense(
		input.env.APP_DB,
		{ afterId: input.afterId, limit },
	)
	const outcomes: Array<CommunityListingLicenseBackfillOutcome> = []
	for (const listing of listings) {
		const base = {
			listingId: listing.id,
			name: listing.name,
			pinnedCommit: listing.pinnedCommit,
		}
		try {
			const source = await loadServingPackageSourceBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: listing.ownerUserId,
				sourceId: listing.sourceId,
				commit: listing.pinnedCommit,
			})
			const license = readPublishedPackageLicense(source.files)
			if (!license) {
				outcomes.push({ ...base, outcome: 'no_license' })
				continue
			}
			if (!input.apply) {
				outcomes.push({ ...base, outcome: 'would_update', license })
				continue
			}
			// A republish since the scan already wrote its own license.
			const updated = await updateCommunityListing(input.env.APP_DB, {
				listingId: listing.id,
				ownerUserId: listing.ownerUserId,
				license,
				requireStatus: 'active',
				requirePinnedCommit: listing.pinnedCommit,
			})
			outcomes.push(
				updated
					? { ...base, outcome: 'updated', license }
					: { ...base, outcome: 'republished' },
			)
		} catch (error) {
			console.warn(
				'community-listing-license-backfill-row-failed',
				listing.id,
				error,
			)
			outcomes.push({
				...base,
				outcome: 'failed',
				error: getErrorMessage(error),
			})
		}
	}
	if (outcomes.some((entry) => entry.outcome === 'updated')) {
		invalidateCommunityPublicCache()
	}
	return {
		applied: input.apply,
		nextCursor:
			listings.length === limit ? (listings.at(-1)?.id ?? null) : null,
		outcomes,
	}
}
