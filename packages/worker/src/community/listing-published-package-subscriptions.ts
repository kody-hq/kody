// effect-edge: Subscription payload callbacks require Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { dispatchAdminPackageSubscriptionEvent } from '#worker/package-invocations/admin-package-subscriptions.ts'
import { CommunityListingPublishedDispatchCancelledError } from './errors.ts'
import {
	buildCommunityListingPublishedEvent,
	communityListingPublishedTopic,
} from './listing-published-subscription-event.ts'
import { getCommunityListingPublishedForAdmin } from './service.ts'

const communityListingPublishedSubscriptionActorTokenId =
	'internal:community-listing-published-subscriptions'

export const dispatchCommunityListingPublishedSubscriptionEvent = Effect.fn(
	'community.listing-published-package-subscriptions.dispatchCommunityListingPublishedSubscriptionEvent',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'>
	eventId: string
	listingId: string
}) {
	const baseUrl = getAppBaseUrl({ env: input.env })
	return yield* legacy('dispatchAdminPackageSubscriptionEvent', () =>
		dispatchAdminPackageSubscriptionEvent({
			env: input.env,
			baseUrl,
			topic: communityListingPublishedTopic,
			getParams: () =>
				runEdge(
					Effect.gen(function* () {
						const listing = yield* getCommunityListingPublishedForAdmin({
							db: input.env.APP_DB,
							baseUrl,
							listingId: input.listingId,
						})
						if (!listing) {
							return yield* Effect.fail(
								new CommunityListingPublishedDispatchCancelledError(
									input.listingId,
								),
							)
						}
						return buildCommunityListingPublishedEvent({
							eventId: input.eventId,
							listing,
						}) as Record<string, unknown>
					}),
				),
			source: 'community-listing-published',
			buildIdempotencyKey: (savedPackage) =>
				`community-listing-published:${input.eventId}:${savedPackage.id}:${communityListingPublishedTopic}`,
			actorTokenId: communityListingPublishedSubscriptionActorTokenId,
			retryDiscoveryFailures: true,
			retryInvocationInfrastructureFailures: true,
		}),
	)
})
