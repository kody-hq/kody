import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { dispatchAdminPackageSubscriptionEvent } from '#worker/package-invocations/admin-package-subscriptions.ts'
import {
	authDenialBurstTopic,
	buildAuthBurstIdempotencyKey,
	type AuthBurstEvent,
} from './auth-denial-subscription-event.ts'

/**
 * Fans an auth burst snapshot to admin-owned packages that declare its topic.
 * Best-effort: audit rows already exist, and
 * a missed invoke is logged rather than failing the hourly cron.
 */
export async function dispatchAuthBurstSubscriptionEvent(input: {
	env: Pick<Env, 'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'>
	event: AuthBurstEvent
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const baseUrl = getAppBaseUrl({ env: input.env })
	const source =
		input.event.event === authDenialBurstTopic
			? 'auth-denial-burst'
			: 'login-failure-burst'
	return await dispatchAdminPackageSubscriptionEvent({
		env: input.env,
		baseUrl,
		topic: input.event.event,
		getParams: () => input.event as Record<string, unknown>,
		source,
		buildIdempotencyKey: (savedPackage) =>
			buildAuthBurstIdempotencyKey({
				event: input.event,
				packageId: savedPackage.id,
			}),
		actorTokenId: `internal:${source}-subscriptions`,
		waitUntil: input.waitUntil,
	})
}
