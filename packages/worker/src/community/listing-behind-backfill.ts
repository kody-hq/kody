import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	listActiveCommunityListingsBehindPublished,
	updateCommunityListing,
} from '#worker/community/repo.ts'
import { syncActiveCommunityListingToPublishedCommit } from '#worker/community/sync-active-community-listing.ts'

/**
 * Cron lane that advances active community listings still pinned behind their
 * package `published_commit`. Auto-follow on promote covers new publishes; this
 * clears listings that drifted before that landed, re-checking the recorded
 * publisher's community ban like promote does. Per-row failures stay behind
 * and are retried on a later tick.
 */
export const communityListingBehindBackfillBatchSize = 16

export const backfillCommunityListingsBehindPublished = Effect.fn(
	'community.listing-behind-backfill.backfillCommunityListingsBehindPublished',
)(function* (input: { env: Env; batchSize?: number }) {
	const batchSize = input.batchSize ?? communityListingBehindBackfillBatchSize
	const rows = yield* listActiveCommunityListingsBehindPublished(
		input.env.APP_DB,
		{
			limit: batchSize,
		},
	).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				// Keep the lane soft-failing so one schema/query blip does not fail the
				// whole scheduled batch; the next tick retries.
				console.warn(
					'community-listing-behind-backfill-scan-failed',
					error instanceof Error ? error.message : error,
				)
				return null
			}),
		),
	)
	if (rows === null) return { scanned: 0, synced: 0, failed: 0 }
	const baseUrl = getAppBaseUrl({ env: input.env })
	let synced = 0
	let failed = 0
	for (const row of rows) {
		yield* Effect.gen(function* () {
			const result = yield* syncActiveCommunityListingToPublishedCommit({
				env: input.env,
				baseUrl,
				ownerUserId: row.listing.ownerUserId,
				packageId: row.listing.packageId,
				publishedCommit: row.publishedCommit,
				// Promote-time sync checks the promoting person's community ban;
				// the retry must check the same person, not just the owner.
				...(row.publisherPersonId
					? { actorUserId: row.publisherPersonId }
					: {}),
			})
			if (result === 'synced') synced += 1
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const failure = Cause.squash(cause)
					const error =
						failure instanceof OutboundCallError
							? outboundCause(failure)
							: failure
					failed += 1
					console.warn(
						'community-listing-behind-backfill-row-failed',
						row.listing.id,
						error instanceof Error ? error.message : error,
					)
					// Rotate failed rows off the front of ORDER BY updated_at ASC so a
					// permanently stuck listing cannot monopolize every backfill batch.
					yield* Effect.gen(function* () {
						yield* updateCommunityListing(input.env.APP_DB, {
							listingId: row.listing.id,
							ownerUserId: row.listing.ownerUserId,
						})
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.sync(() => {
								const failure = Cause.squash(cause)
								const touchError =
									failure instanceof OutboundCallError
										? outboundCause(failure)
										: failure
								console.warn(
									'community-listing-behind-backfill-touch-failed',
									row.listing.id,
									touchError instanceof Error ? touchError.message : touchError,
								)
							}),
						),
					)
				}),
			),
		)
	}
	return { scanned: rows.length, synced, failed } satisfies {
		scanned: number
		synced: number
		failed: number
	}
})
