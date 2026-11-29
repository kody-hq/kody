// effect-edge: Subscription payload callbacks require Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { dispatchAdminPackageSubscriptionEvent } from '#worker/package-invocations/admin-package-subscriptions.ts'
import {
	buildPlatformFeedbackSubmittedEvent,
	platformFeedbackSubmittedTopic,
} from './subscription-event.ts'
import { PlatformFeedbackDispatchCancelledError } from './errors.ts'
import { getPlatformFeedbackForAdmin } from './service.ts'

const platformFeedbackSubscriptionActorTokenId =
	'internal:platform-feedback-subscriptions'

export const dispatchPlatformFeedbackSubmittedSubscriptionEvent = Effect.fn(
	'platform-feedback.package-subscriptions.dispatchPlatformFeedbackSubmittedSubscriptionEvent',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'>
	feedbackId: string
}) {
	const baseUrl = getAppBaseUrl({ env: input.env })
	return yield* legacy('dispatchAdminPackageSubscriptionEvent', () =>
		dispatchAdminPackageSubscriptionEvent({
			env: input.env,
			baseUrl,
			topic: platformFeedbackSubmittedTopic,
			getParams: () =>
				runEdge(
					Effect.gen(function* () {
						const feedback = yield* getPlatformFeedbackForAdmin({
							db: input.env.APP_DB,
							feedbackId: input.feedbackId,
						})
						if (!feedback) {
							return yield* Effect.fail(
								new PlatformFeedbackDispatchCancelledError(input.feedbackId),
							)
						}
						return buildPlatformFeedbackSubmittedEvent({
							baseUrl,
							feedback,
						}) as Record<string, unknown>
					}),
				),
			source: 'platform-feedback',
			buildIdempotencyKey: (savedPackage) =>
				`platform-feedback:${input.feedbackId}:${savedPackage.id}:${platformFeedbackSubmittedTopic}`,
			actorTokenId: platformFeedbackSubscriptionActorTokenId,
			retryDiscoveryFailures: true,
			retryInvocationInfrastructureFailures: true,
		}),
	)
})
