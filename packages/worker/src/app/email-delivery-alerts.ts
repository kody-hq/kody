import * as DateTime from 'effect/DateTime'
import { d1, outboundCause, kv } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Cause from 'effect/Cause'
import { joinAppUrl } from '#worker/app-base-url.ts'
import { pruneDeliveryAlertEvents } from '#worker/email/delivery-alert-events.ts'
import { dispatchEmailDeliveryBurstSubscriptionEvent } from './email-delivery-burst-package-subscriptions.ts'
import { buildEmailDeliveryBurstEvent } from './email-delivery-burst-subscription-event.ts'

export const emailDeliveryAlertWindowMinutes = 60
export const emailDeliveryAlertThreshold = 20
export const emailDeliveryAlertCooldownMinutes = 6 * 60
export const emailDeliveryAlertKvKey = 'ops-alert:email-delivery-burst:v2'

type EmailDeliveryAlertEnv = {
	APP_DB: D1Database
	APP_BASE_URL?: string
	BUNDLE_ARTIFACTS_KV?: KVNamespace
}

export function shouldRunEmailDeliveryAlertCron(now: Date) {
	return now.getUTCMinutes() === 0
}

export type EmailDeliveryAlertResult =
	| { status: 'below_threshold'; count: number }
	| { status: 'cooldown'; count: number }
	| { status: 'notified'; count: number }
	| { status: 'skipped'; reason: 'notify_failed' }

export const checkEmailDeliveryBurstAndNotify = Effect.fn(
	'email-delivery-alerts.checkEmailDeliveryBurstAndNotify',
)(function* (input: {
	env: EmailDeliveryAlertEnv
	now?: Date
	threshold?: number
	windowMinutes?: number
	cooldownMinutes?: number
}): Effect.fn.Return<EmailDeliveryAlertResult, unknown> {
	const now = input.now ?? (yield* DateTime.nowAsDate)
	const binding = input.env.BUNDLE_ARTIFACTS_KV
	const threshold = input.threshold ?? emailDeliveryAlertThreshold
	const windowMinutes = input.windowMinutes ?? emailDeliveryAlertWindowMinutes
	const cooldownMinutes =
		input.cooldownMinutes ?? emailDeliveryAlertCooldownMinutes
	const windowStart = new Date(
		now.getTime() - windowMinutes * 60_000,
	).toISOString()
	const row = yield* d1('email-delivery-alerts.first', () =>
		input.env.APP_DB.prepare(
			`SELECT COUNT(*) AS count
		FROM email_delivery_alert_events
		WHERE provider = 'cloudflare-email'
			AND event_type IN ('complained', 'bounced')
			AND occurred_at >= ?`,
		)
			.bind(windowStart)
			.first<{ count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	const count = Number(row?.count ?? 0)
	yield* legacy('email-delivery-alerts.pruneDeliveryAlertEvents', () =>
		pruneDeliveryAlertEvents({ db: input.env.APP_DB, now }),
	)
	if (count < threshold) return { status: 'below_threshold', count }

	if (binding) {
		const lastSentRaw = yield* kv('email-delivery-alerts.get', () =>
			binding.get(emailDeliveryAlertKvKey),
		).pipe(Effect.mapError(outboundCause))
		const lastSentMs = lastSentRaw ? Number(lastSentRaw) : Number.NaN
		if (
			Number.isFinite(lastSentMs) &&
			now.getTime() - lastSentMs < cooldownMinutes * 60_000
		) {
			return { status: 'cooldown', count }
		}
	}

	const attempt = yield* Effect.gen(function* () {
		yield* dispatchEmailDeliveryBurstSubscriptionEvent({
			env: input.env as Pick<
				Env,
				'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'
			>,
			event: buildEmailDeliveryBurstEvent({
				count,
				threshold,
				windowMinutes,
				insightsUrl: joinAppUrl({
					env: input.env,
					path: '/admin/insights',
				}),
				observedAt: now.toISOString(),
			}),
		})

		return { kind: 'continue' } as const
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('email-delivery-burst-alert-failed', error)
				return {
					kind: 'return',
					value: { status: 'skipped', reason: 'notify_failed' },
				} as const
			}),
		),
	)
	if (attempt.kind === 'return') return attempt.value

	if (binding) {
		yield* kv('email-delivery-alerts.put', () =>
			binding.put(emailDeliveryAlertKvKey, String(now.getTime()), {
				expirationTtl: (cooldownMinutes + 60) * 60,
			}),
		).pipe(Effect.mapError(outboundCause))
	}
	console.warn('email-delivery-burst-alerted', {
		count,
		threshold,
	})
	return { status: 'notified', count }
})
