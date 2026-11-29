import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { kv } from '@kody-internal/shared/effect/outbound.ts'
import * as Sentry from '@sentry/cloudflare'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	listWebhookOwners,
	readWebhookDeliveries,
	webhookOwnerScanConcurrency,
	type WebhookDelivery,
	type WebhookOwner,
} from './delivery-outcomes.ts'

/**
 * Hourly check for a webhook that was delivering and now only gets 401s,
 * the signature a platform auth change leaves (for example a new signature
 * requirement its sender cannot meet). Each regression is its own Sentry
 * issue, fingerprinted by endpoint, with a per-endpoint cooldown.
 */
export const webhookAuthRegressionRecentWindowMinutes = 60
export const webhookAuthRegressionLookbackDays = 7
export const webhookAuthRegressionMinStreak = 3
export const webhookAuthRegressionCooldownMinutes = 24 * 60
export const webhookAuthRegressionKvKeyPrefix =
	'ops-alert:webhook-auth-regression:v1:'

export type WebhookAuthRegression = {
	ownerId: OwnerId
	ownerSlug: string | null
	endpointKey: string
	endpointId: string | null
	packageId: string | null
	packageKodyId: string | null
	webhookName: string | null
	/** Consecutive 401 deliveries since the last success. */
	unauthorizedStreak: number
	errors: Record<string, number>
	lastDeliveredAt: string
	firstUnauthorizedAt: string
	lastUnauthorizedAt: string
}

export type WebhookAuthRegressionResult = {
	ownersScanned: number
	ownersFailed: number
	candidates: number
	regressions: Array<WebhookAuthRegression>
	alerted: number
	cooldown: number
}

/**
 * Newest-first deliveries of one endpoint: a regression is a run of at least
 * `minStreak` 401s that ends at a success. Any other outcome inside the run
 * (a 404, 409, or failed export) is not an auth regression.
 */
export function classifyWebhookAuthRegression(input: {
	owner: WebhookOwner
	deliveries: ReadonlyArray<WebhookDelivery>
	minStreak: number
}): WebhookAuthRegression | null {
	const errors: Record<string, number> = {}
	let streak = 0
	let firstUnauthorizedAt: string | null = null
	let lastUnauthorizedAt: string | null = null
	for (const delivery of input.deliveries) {
		if (delivery.delivered) {
			if (streak < input.minStreak || !firstUnauthorizedAt) return null
			return {
				ownerId: input.owner.ownerId,
				ownerSlug: input.owner.slug,
				endpointKey: delivery.endpointKey,
				endpointId: delivery.endpointId,
				packageId: delivery.packageId,
				packageKodyId: delivery.kodyId,
				webhookName: delivery.webhookName,
				unauthorizedStreak: streak,
				errors,
				lastDeliveredAt: delivery.startedAt,
				firstUnauthorizedAt,
				lastUnauthorizedAt: lastUnauthorizedAt ?? firstUnauthorizedAt,
			}
		}
		if (delivery.httpStatus !== 401) return null
		streak += 1
		lastUnauthorizedAt ??= delivery.startedAt
		firstUnauthorizedAt = delivery.startedAt
		const code = delivery.error ?? 'unknown'
		errors[code] = (errors[code] ?? 0) + 1
	}
	return null
}

export const checkWebhookAuthRegressionsAndAlert = Effect.fn(
	'webhooks.auth-regression-alert.checkWebhookAuthRegressionsAndAlert',
)(function* (input: {
	env: Env
	now?: Date
	minStreak?: number
	cooldownMinutes?: number
}): Effect.fn.Return<WebhookAuthRegressionResult, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const minStreak = input.minStreak ?? webhookAuthRegressionMinStreak
	const cooldownMinutes =
		input.cooldownMinutes ?? webhookAuthRegressionCooldownMinutes
	const recentSince = new Date(
		now.getTime() - webhookAuthRegressionRecentWindowMinutes * 60_000,
	).toISOString()
	const lookbackSince = new Date(
		now.getTime() - webhookAuthRegressionLookbackDays * 24 * 60 * 60_000,
	).toISOString()

	const owners = yield* listWebhookOwners({
		db: input.env.APP_DB,
		scope: 'live',
	})
	let ownersFailed = 0
	let candidates = 0
	const perOwner = yield* Effect.forEach(
		owners,
		(owner) =>
			Effect.gen(function* () {
				const recent = yield* readWebhookDeliveries({
					env: input.env,
					ownerId: owner.ownerId,
					filter: { status: 'error', since: recentSince },
				})
				const unauthorized = new Map<string, WebhookDelivery>()
				for (const delivery of recent.deliveries) {
					if (delivery.httpStatus === 401) {
						unauthorized.set(delivery.endpointKey, delivery)
					}
				}
				candidates += unauthorized.size
				const found: Array<WebhookAuthRegression> = []
				for (const sample of unauthorized.values()) {
					// RunLog filters by package and name only; a reminted webhook
					// shares both with the endpoint it replaced.
					const isSameEndpoint = (delivery: WebhookDelivery) =>
						delivery.endpointKey === sample.endpointKey
					const history = yield* readWebhookDeliveries({
						env: input.env,
						ownerId: owner.ownerId,
						filter: {
							since: lookbackSince,
							packageId: sample.packageId,
							name: sample.webhookName,
						},
						stopWhen: (delivery) =>
							isSameEndpoint(delivery) &&
							(delivery.delivered || delivery.httpStatus !== 401),
					})
					const regression = classifyWebhookAuthRegression({
						owner,
						deliveries: history.deliveries.filter(isSameEndpoint),
						minStreak,
					})
					if (regression) found.push(regression)
				}
				return found
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						ownersFailed += 1
						console.warn('webhook-auth-regression-owner-failed', {
							ownerId: owner.ownerId,
							error,
						})
						return [] as Array<WebhookAuthRegression>
					}),
				),
			),
		{ concurrency: webhookOwnerScanConcurrency },
	)
	const regressions = perOwner.flat()

	let alerted = 0
	let cooldown = 0
	for (const regression of regressions) {
		const kvKey = `${webhookAuthRegressionKvKeyPrefix}${regression.endpointKey}`
		if (yield* isOnCooldown({ env: input.env, kvKey, now, cooldownMinutes })) {
			cooldown += 1
			continue
		}
		reportWebhookAuthRegression(regression)
		alerted += 1
		const kvBinding = input.env.BUNDLE_ARTIFACTS_KV
		if (kvBinding) {
			yield* kv('webhooks.auth-regression-alert.putCooldown', () =>
				kvBinding.put(kvKey, String(now.getTime()), {
					expirationTtl: (cooldownMinutes + 60) * 60,
				}),
			)
		}
	}

	return {
		ownersScanned: owners.length,
		ownersFailed,
		candidates,
		regressions,
		alerted,
		cooldown,
	}
})

function reportWebhookAuthRegression(regression: WebhookAuthRegression) {
	const label = `${regression.ownerSlug ?? regression.ownerId}/${regression.packageKodyId ?? regression.packageId ?? '?'}/${regression.webhookName ?? '?'}`
	console.warn('webhook-auth-regression-alerted', { label, ...regression })
	Sentry.withScope((scope) => {
		scope.setLevel('warning')
		scope.setFingerprint(['webhook-auth-regression', regression.endpointKey])
		scope.setTag('webhook.auth_regression', 'true')
		scope.setTag('webhook.owner', regression.ownerSlug ?? regression.ownerId)
		scope.setContext('webhook_auth_regression', regression)
		Sentry.captureMessage(
			`Webhook ${label} went from successes to ${String(regression.unauthorizedStreak)} straight 401s (${Object.keys(regression.errors).join(', ')})`,
		)
	})
}

const isOnCooldown = Effect.fn('webhooks.auth-regression-alert.isOnCooldown')(
	function* (input: {
		env: Env
		kvKey: string
		now: Date
		cooldownMinutes: number
	}) {
		const kvBinding = input.env.BUNDLE_ARTIFACTS_KV
		if (!kvBinding) return false
		return yield* kv('webhooks.auth-regression-alert.getCooldown', () =>
			kvBinding.get(input.kvKey),
		).pipe(
			Effect.map((raw) => {
				const lastSentMs = Number(raw)
				return (
					Number.isFinite(lastSentMs) &&
					lastSentMs > 0 &&
					input.now.getTime() - lastSentMs < input.cooldownMinutes * 60_000
				)
			}),
			Effect.catch((error) =>
				Effect.sync(() => {
					console.debug('webhook-auth-regression-cooldown-read-failed', error)
					return false
				}),
			),
		)
	},
)
