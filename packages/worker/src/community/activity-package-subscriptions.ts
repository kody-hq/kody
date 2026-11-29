// effect-edge: Subscription payload callbacks require Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { dispatchAdminPackageSubscriptionEvent } from '#worker/package-invocations/admin-package-subscriptions.ts'
import {
	buildCommunityActivityRecordedEvent,
	communityActivityRecordedTopic,
} from './activity-subscription-event.ts'
import { CommunityActivityDispatchCancelledError } from './errors.ts'
import { getCommunityActivityForAdmin } from './service.ts'
import type { CommunityActivityKind } from './types.ts'

const communityActivitySubscriptionActorTokenId =
	'internal:community-activity-subscriptions'

export const dispatchCommunityActivityRecordedSubscriptionEvent = Effect.fn(
	'community.activity-package-subscriptions.dispatchCommunityActivityRecordedSubscriptionEvent',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'>
	eventId: string
	kind: CommunityActivityKind
	activityId: string
}) {
	const baseUrl = getAppBaseUrl({ env: input.env })
	return yield* legacy('dispatchAdminPackageSubscriptionEvent', () =>
		dispatchAdminPackageSubscriptionEvent({
			env: input.env,
			baseUrl,
			topic: communityActivityRecordedTopic,
			getParams: () =>
				runEdge(
					Effect.gen(function* () {
						const activity = yield* getCommunityActivityForAdmin({
							db: input.env.APP_DB,
							kind: input.kind,
							activityId: input.activityId,
						})
						if (!activity) {
							return yield* Effect.fail(
								new CommunityActivityDispatchCancelledError({
									kind: input.kind,
									activityId: input.activityId,
								}),
							)
						}
						return buildCommunityActivityRecordedEvent({
							eventId: input.eventId,
							activity,
						}) as Record<string, unknown>
					}),
				),
			source: 'community-activity',
			buildIdempotencyKey: (savedPackage) =>
				`community-activity:${input.eventId}:${savedPackage.id}:${communityActivityRecordedTopic}`,
			actorTokenId: communityActivitySubscriptionActorTokenId,
			retryDiscoveryFailures: true,
			retryInvocationInfrastructureFailures: true,
		}),
	)
})
