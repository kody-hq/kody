import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getCommunityListingById } from '#worker/community/repo.ts'
import {
	getFollowByTarget,
	hasAppDb,
	insertFollow,
	resumeFollow,
} from './repo.ts'

/**
 * Forking a listing follows the upstream package. Does not consume the
 * interactive follow-create rate limit (fork already has its own limits).
 * A second fork keeps an active follow and resumes a paused one, attributing
 * delivery access to the person who forked.
 */
export const ensureFollowForCommunityFork = Effect.fn(
	'follow/fork-follow.ensureFollowForCommunityFork',
)(function* (input: {
	env: Env
	listingId: string
	followerOrgId: string
	creatorUserId: string
}): Effect.fn.Return<void, unknown> {
	if (!hasAppDb(input.env.APP_DB)) return undefined
	return yield* Effect.gen(function* () {
		const listing = yield* legacy(
			'follow/fork-follow.ensureFollowForCommunityFork.getCommunityListingById',
			() =>
				getCommunityListingById(input.env.APP_DB, {
					listingId: input.listingId,
					includeDelisted: true,
				}),
		)
		if (!listing || !listing.packageId || !listing.name) return undefined
		const existing = yield* getFollowByTarget(input.env.APP_DB, {
			followerOrgId: input.followerOrgId,
			targetKind: 'package',
			targetId: listing.packageId,
		})
		if (existing) {
			if (existing.status === 'paused') {
				yield* resumeFollow(input.env.APP_DB, {
					id: existing.id,
					updatedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
					creatorUserId: input.creatorUserId,
				})
			}
			return undefined
		}
		const now = new Date(yield* Clock.currentTimeMillis).toISOString()
		yield* insertFollow(input.env.APP_DB, {
			id: crypto.randomUUID(),
			followerOrgId: input.followerOrgId,
			creatorUserId: input.creatorUserId,
			targetKind: 'package',
			targetOwnerId: listing.ownerUserId,
			targetId: listing.packageId,
			targetName: listing.name,
			createdAt: now,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(function () {
				const error = Cause.squash(cause)

				console.error('follow-fork-create-failed', input.listingId, error)
			}),
		),
	)
})
