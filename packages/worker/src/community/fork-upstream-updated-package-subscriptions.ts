import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	OutboundCallError,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	loadMatchingPackageSubscriptions,
	type LoadedPackageSubscription,
} from '#worker/package-invocations/admin-package-subscriptions.ts'
import { packageEventFiltersMatchPayload } from '#worker/package-invocations/subscription-dispatch.ts'
import { invokePackageSubscription } from '#worker/package-invocations/service.ts'
import {
	buildCommunityForkUpstreamUpdatedEvent,
	communityForkUpstreamUpdatedTopic,
	type CommunityListingRelease,
} from './fork-upstream-updated-subscription-event.ts'
import type { CommunityListingPublishedProjection } from './listing-published-subscription-event.ts'
import type { CommunityForkRecord } from './types.ts'

const communityForkUpstreamUpdatedSubscriptionActorTokenId =
	'internal:community-fork-upstream-updated-subscriptions'

type CommunityForkUpstreamUpdatedAliasInput = {
	eventId: string
	listing: CommunityListingPublishedProjection
	fork: CommunityForkRecord
	previous: CommunityListingRelease
	current: CommunityListingRelease
	publishedAt: string
}

/** Same object `buildCommunityForkUpstreamUpdatedEvent` returns. */
function communityForkUpstreamUpdatedAliasParams(
	input: CommunityForkUpstreamUpdatedAliasInput,
) {
	return buildCommunityForkUpstreamUpdatedEvent(input)
}

/**
 * Compatibility alias for one fork. Emitted from the follow pipeline when a
 * `follow.published` delivery corresponds to a community listing pin move.
 * Payload shape matches the historical fork dispatcher. A 429 (credits or
 * run limit, before the handler runs) does not throw, so nothing is queued
 * for retry.
 * Remove when: no package subscription listens for the fork upstream-updated alias.
 */
export const deliverCommunityForkUpstreamUpdatedAlias = Effect.fn(
	'community.fork-upstream-updated-package-subscriptions.deliverCommunityForkUpstreamUpdatedAlias',
)(function* (input: {
	env: Env
	baseUrl?: string
	alias: CommunityForkUpstreamUpdatedAliasInput
}) {
	const baseUrl = input.baseUrl ?? getAppBaseUrl({ env: input.env })
	const params = communityForkUpstreamUpdatedAliasParams(input.alias)
	let subscriptions: Array<LoadedPackageSubscription> = []
	const attempt53 = yield* Effect.gen(function* () {
		const loaded = yield* legacy('loadMatchingPackageSubscriptions', () =>
			loadMatchingPackageSubscriptions({
				env: input.env,
				baseUrl,
				userId: input.alias.fork.forkerUserId,
				topic: communityForkUpstreamUpdatedTopic,
			}),
		)
		if (loaded.discoveryErrors.length > 0) {
			console.error('community-fork-upstream-updated-discovery-failed', {
				forkId: input.alias.fork.id,
				error: loaded.discoveryErrors[0],
			})
		}
		subscriptions = loaded.subscriptions.filter((entry) =>
			packageEventFiltersMatchPayload({
				filters: entry.subscription.filters,
				payload: params as unknown as Record<string, unknown>,
			}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const failure = Cause.squash(cause)
				const error =
					failure instanceof OutboundCallError
						? outboundCause(failure)
						: failure
				console.error('community-fork-upstream-updated-discovery-failed', {
					forkId: input.alias.fork.id,
					error,
				})
				return { value: 'failed' }
			}),
		),
	)
	if (attempt53) return attempt53.value
	if (subscriptions.length === 0) return 'none'
	let delivered = false
	let zeroCredits = false
	let failed = false
	for (const { savedPackage } of subscriptions) {
		yield* Effect.gen(function* () {
			const response = yield* legacy('invokePackageSubscription', () =>
				invokePackageSubscription({
					env: input.env,
					baseUrl,
					savedPackage,
					topic: communityForkUpstreamUpdatedTopic,
					params: params as unknown as Record<string, unknown>,
					idempotencyKey: `community-fork-upstream-updated:${input.alias.listing.id}:${input.alias.current.pinnedCommit}:${input.alias.fork.id}:${savedPackage.id}`,
					source: 'community-fork-upstream-updated',
					request: {
						kind: 'platform-event',
						sourceId: 'community-fork-upstream-updated',
					},
					actorTokenId: communityForkUpstreamUpdatedSubscriptionActorTokenId,
					audience: {
						resource: { type: 'package', id: input.alias.fork.forkedPackageId },
					},
				}),
			)
			if (response.status === 429) {
				zeroCredits = true
				return
			}
			delivered = true
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)
					failed = true
					console.error('community-fork-upstream-updated-invocation-failed', {
						forkId: input.alias.fork.id,
						packageId: savedPackage.id,
						error,
					})
				}),
			),
		)
	}
	if (zeroCredits) return 'zero_credits'
	if (failed && !delivered) return 'failed'
	return delivered ? 'delivered' : 'none'
})
