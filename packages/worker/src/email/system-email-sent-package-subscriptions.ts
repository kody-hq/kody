import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { dispatchAdminPackageSubscriptionEvent } from '#worker/package-invocations/admin-package-subscriptions.ts'
import {
	buildSystemEmailSentIdempotencyKey,
	type SystemEmailSentEvent,
} from './system-email-sent-subscription-event.ts'

const systemEmailSentSubscriptionActorTokenId =
	'internal:system-email-sent-subscriptions'

/**
 * Fans a successful `sendSystemEmail` to admin-owned packages that declare
 * `email.system-message.sent`. Best-effort: the provider send already
 * succeeded, and a missed invoke is logged rather than failing the send.
 */
export const dispatchSystemEmailSentSubscriptionEvent = Effect.fn(
	'system-email-sent-package-subscriptions.dispatchSystemEmailSentSubscriptionEvent',
)(function* (input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'>
	event: SystemEmailSentEvent
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const baseUrl = getAppBaseUrl({ env: input.env })
	return yield* legacy(
		'system-email-sent-package-subscriptions.dispatchSystemEmailSentSubscriptionEvent.dispatchAdminPackageSubscriptionEvent',
		() =>
			dispatchAdminPackageSubscriptionEvent({
				env: input.env,
				baseUrl,
				topic: input.event.event,
				getParams: () => input.event as Record<string, unknown>,
				source: 'system-email-sent',
				buildIdempotencyKey: (savedPackage) =>
					buildSystemEmailSentIdempotencyKey({
						event: input.event,
						packageId: savedPackage.id,
					}),
				actorTokenId: systemEmailSentSubscriptionActorTokenId,
				waitUntil: input.waitUntil,
			}),
	)
})
