import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { listingNeedsRepublish } from '#worker/community/listing-needs-republish.ts'
import { getCommunityListingByOwnerAndPackage } from '#worker/community/repo.ts'
import { publishCommunityListing } from '#worker/community/service.ts'

/**
 * When a package already has an active community listing, advance that listing
 * pin (and catalog snapshot) to the current `published_commit`. First-time
 * listing creation still requires an explicit visibility / communityPublish
 * step — this only keeps an existing public listing in sync with promote.
 *
 * Best-effort: callers must not unwind a successful runtime publish when this
 * rejects.
 */
export const syncActiveCommunityListingToPublishedCommit = Effect.fn(
	'community.sync-active-community-listing.syncActiveCommunityListingToPublishedCommit',
)(function* (input: {
	env: Env
	baseUrl: string
	ownerUserId: OwnerId | string
	packageId: string
	publishedCommit: string
	actorUserId?: string
}) {
	if (typeof input.env.APP_DB?.prepare !== 'function') return 'skipped'
	const listing = yield* getCommunityListingByOwnerAndPackage(
		input.env.APP_DB,
		{
			ownerUserId: input.ownerUserId,
			packageId: input.packageId,
		},
	).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				console.warn(
					`[listing-auto-follow] lookup failed for ${input.packageId}:`,
					error instanceof Error ? error.message : error,
				)
				return null
			}),
		),
	)
	if (!listing || listing.status !== 'active') return 'skipped'
	if (
		!listingNeedsRepublish({
			listingPinnedCommit: listing.pinnedCommit,
			sourcePublishedCommit: input.publishedCommit,
		})
	) {
		return 'skipped'
	}
	yield* publishCommunityListing({
		env: input.env,
		baseUrl: input.baseUrl,
		userId: input.ownerUserId as OwnerId,
		actorUserId: input.actorUserId,
		packageId: input.packageId,
	})
	return 'synced'
})
