import * as DateTime from 'effect/DateTime'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	kv as callKv,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { joinAppUrl } from '#worker/app-base-url.ts'
import { resolveFleetPackageErrorRateEnvironment } from '#worker/usage/fleet-package-error-rate.ts'
import {
	clearFleetUsersAffectedPendingNotify,
	fleetUsersAffectedKvKey,
	fleetUsersAffectedStateTtlSeconds,
	refreshFleetUsersAffected,
	type FleetUsersAffectedEnv,
} from '#worker/usage/fleet-users-affected.ts'
import {
	buildFleetUsersAffectedElevatedEvent,
	buildFleetUsersAffectedResolvedEvent,
	fleetUsersAffectedPublicStatusUrl,
} from '#worker/usage/fleet-users-affected-subscription-event.ts'
import { dispatchFleetUsersAffectedSubscriptionEvent } from '#worker/usage/fleet-users-affected-subscriptions.ts'

export type FleetUsersAffectedAlertResult =
	| Awaited<ReturnType<typeof refreshFleetUsersAffected>>
	| {
			status: 'refreshed'
			action: 'elevate' | 'resolve'
			elevated: boolean
			notify: 'notified' | 'notify_failed'
	  }

/**
 * Fifteen-minute sweep: refresh users-affected metrics, debounce elevate /
 * resolve, and fan admin events once per transition. Operator notifier
 * packages should page on elevated and send a resolved notice on resolve.
 */
export const refreshFleetUsersAffectedAndMaybeAlert = Effect.fn(
	'fleet-users-affected-alerts.refreshFleetUsersAffectedAndMaybeAlert',
)(function* (input: {
	env: FleetUsersAffectedEnv
	now?: Date
}): Effect.fn.Return<FleetUsersAffectedAlertResult, unknown> {
	const now = input.now ?? (yield* DateTime.nowAsDate)
	const refreshed = yield* legacy(
		'fleet-users-affected-alerts.refreshFleetUsersAffected',
		() =>
			refreshFleetUsersAffected({
				env: input.env,
				now,
			}),
	)
	if (refreshed.status !== 'refreshed') return refreshed
	if (refreshed.action === 'none') return refreshed

	const insightsUrl = joinAppUrl({
		env: input.env,
		path: '/admin/insights',
	})
	const environment = resolveFleetPackageErrorRateEnvironment(input.env)
	const deploySha = input.env.CF_VERSION_METADATA?.id?.trim() || null
	const deployTimestamp =
		input.env.CF_VERSION_METADATA?.timestamp?.trim() || null

	return yield* Effect.gen(function* () {
		if (refreshed.action === 'elevate') {
			yield* legacy(
				'fleet-users-affected-alerts.dispatchFleetUsersAffectedSubscriptionEvent',
				() =>
					dispatchFleetUsersAffectedSubscriptionEvent({
						env: input.env as Pick<
							Env,
							'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'
						>,
						event: buildFleetUsersAffectedElevatedEvent({
							eventId: `elevate:${refreshed.state.incidentStartedAt ?? refreshed.metrics.windowEnd}`,
							statusUrl: fleetUsersAffectedPublicStatusUrl,
							insightsUrl,
							environment,
							observedAt: now.toISOString(),
							incidentStartedAt:
								refreshed.state.incidentStartedAt ?? now.toISOString(),
							metrics: refreshed.metrics,
							baselineAffectedMedian: refreshed.state.baselineAffectedMedian,
							baselineFractionMedian: refreshed.state.baselineFractionMedian,
							deploySha,
							deployTimestamp,
						}),
					}),
			)
			console.warn('fleet-users-affected-elevated', {
				affectedUsers: refreshed.metrics.affectedUsers,
				activeUsers: refreshed.metrics.activeUsers,
				baselineAffectedMedian: refreshed.state.baselineAffectedMedian,
				dominantPackage: refreshed.metrics.dominantPackage?.kody_id ?? null,
			})
		} else {
			const resolveIncidentId =
				refreshed.resolvedIncidentStartedAt ??
				refreshed.state.incidentStartedAt ??
				refreshed.metrics.windowEnd
			yield* legacy(
				'fleet-users-affected-alerts.dispatchFleetUsersAffectedSubscriptionEvent',
				() =>
					dispatchFleetUsersAffectedSubscriptionEvent({
						env: input.env as Pick<
							Env,
							'APP_DB' | 'BUNDLE_ARTIFACTS_KV' | 'APP_BASE_URL'
						>,
						event: buildFleetUsersAffectedResolvedEvent({
							eventId: `resolve:${resolveIncidentId}`,
							statusUrl: fleetUsersAffectedPublicStatusUrl,
							insightsUrl,
							environment,
							observedAt: now.toISOString(),
							incidentStartedAt: refreshed.resolvedIncidentStartedAt,
							metrics: refreshed.metrics,
							baselineAffectedMedian: refreshed.state.baselineAffectedMedian,
							baselineFractionMedian: refreshed.state.baselineFractionMedian,
						}),
					}),
			)
			console.warn('fleet-users-affected-resolved', {
				affectedUsers: refreshed.metrics.affectedUsers,
				activeUsers: refreshed.metrics.activeUsers,
			})
		}
		const kv = input.env.BUNDLE_ARTIFACTS_KV
		if (kv && refreshed.state.pendingNotify != null) {
			const cleared = clearFleetUsersAffectedPendingNotify(refreshed.state)
			yield* callKv('fleet-users-affected-alerts.put', () =>
				kv.put(fleetUsersAffectedKvKey, JSON.stringify(cleared), {
					expirationTtl: fleetUsersAffectedStateTtlSeconds,
				}),
			).pipe(Effect.mapError(outboundCause))
			return { ...refreshed, state: cleared, notify: 'notified' }
		}
		return { ...refreshed, notify: 'notified' }
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('fleet-users-affected-alert-failed', error)
				return { ...refreshed, notify: 'notify_failed' }
			}),
		),
	)
})
