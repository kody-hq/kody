import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import type { CommunityListingRelease } from '#worker/community/fork-upstream-updated-subscription-event.ts'
import { deliverFollowRecords, deliverListingForkAliases } from './deliver.ts'
import { hasAppDb, listActiveFollowsByTarget } from './repo.ts'

/**
 * Fan `follow.published` out to active follows of a package whose live
 * version moved. When `listing` pin moved, also emit
 * `community.fork.upstream_updated` once per fork still behind that pin,
 * including forks whose follow is paused or absent.
 * Best-effort: a failure here must not unwind publish.
 */
export const notifyFollowsOfPublishedPackage = Effect.fn(
	'follow/notify.notifyFollowsOfPublishedPackage',
)(function* (input: {
	env: Env
	ownerId: string
	packageId: string
	previousCommit: string | null
	publishedCommit: string
	publishedAt: string
	listing?: {
		listingId: string
		previous: CommunityListingRelease
		current: CommunityListingRelease
	} | null
}): Effect.fn.Return<void, unknown> {
	if (!hasAppDb(input.env.APP_DB)) return undefined
	if (input.previousCommit === input.publishedCommit) return undefined
	const listing = input.listing
	if (
		listing &&
		listing.previous.pinnedCommit !== listing.current.pinnedCommit
	) {
		yield* Effect.gen(function* () {
			yield* deliverListingForkAliases({
				env: input.env,
				listingId: listing.listingId,
				previous: listing.previous,
				current: listing.current,
				publishedAt: input.publishedAt,
			})
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(function () {
					const error = Cause.squash(cause)

					console.error('follow-fork-alias-failed', input.packageId, error)
				}),
			),
		)
	}
	return yield* Effect.gen(function* () {
		const follows = yield* listActiveFollowsByTarget(input.env.APP_DB, {
			targetKind: 'package',
			targetId: input.packageId,
		})
		if (follows.length === 0) return undefined
		yield* deliverFollowRecords({
			env: input.env,
			follows,
			now: new Date(input.publishedAt),
			published: {
				previousCommit: input.previousCommit,
				publishedCommit: input.publishedCommit,
				publishedAt: input.publishedAt,
			},
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(function () {
				const error = Cause.squash(cause)

				console.error('follow-published-notify-failed', input.packageId, error)
			}),
		),
	)
})
