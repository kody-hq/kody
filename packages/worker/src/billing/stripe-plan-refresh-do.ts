// effect-edge: Durable Object RPCs, alarm, and write-lease callback return Promises
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	d1,
	outboundCause,
	OutboundCallError,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Sentry from '@sentry/cloudflare'
import { DurableObject } from 'cloudflare:workers'
import {
	AccountDeletionInProgressError,
	withAccountWriteLease,
} from '#worker/account/deletion-state.ts'
import { buildSentryOptions } from '#worker/sentry-options.ts'
import { stripePlanRefreshBackstopDelayMs } from './stripe-plan-refresh-client.ts'
import {
	refreshStripePlanForOrg,
	refreshStripePlanForUser,
} from './subscription-sync.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

const userIdStorageKey = 'user-id'

class StripePlanRefreshBase extends DurableObject<Env> {
	schedule(input: { userId: OwnerId; refreshAt?: number }) {
		const { ctx } = this
		return runEdge(
			Effect.fn('stripe-plan-refresh-do.schedule')(function* () {
				const userId = input.userId.trim()
				if (!userId) {
					return yield* Effect.fail(
						new Error('Stripe plan refresh requires a non-empty userId.'),
					)
				}
				const refreshAt =
					input.refreshAt ??
					(yield* Clock.currentTimeMillis) + stripePlanRefreshBackstopDelayMs
				if (!Number.isFinite(refreshAt)) {
					return yield* Effect.fail(
						new Error('Stripe plan refresh requires a finite refreshAt.'),
					)
				}
				yield* durableObject('stripe-plan-refresh-do.schedule.put', () =>
					ctx.storage.put(userIdStorageKey, userId),
				)
				yield* durableObject('stripe-plan-refresh-do.schedule.setAlarm', () =>
					ctx.storage.setAlarm(refreshAt),
				)
				return { scheduledAt: new Date(refreshAt).toISOString() }
			})(),
		)
	}

	purgeUser(input: { userId: OwnerId }) {
		const { ctx } = this
		return runEdge(
			Effect.fn('stripe-plan-refresh-do.purgeUser')(function* () {
				const storedUserId = yield* durableObject(
					'stripe-plan-refresh-do.purgeUser.get',
					() => ctx.storage.get<string>(userIdStorageKey),
				)
				if (storedUserId && storedUserId !== input.userId.trim()) {
					return yield* Effect.fail(
						new Error(
							'Stripe plan refresh userId does not match stored owner.',
						),
					)
				}
				yield* durableObject(
					'stripe-plan-refresh-do.purgeUser.deleteAlarm',
					() => ctx.storage.deleteAlarm(),
				)
				yield* durableObject('stripe-plan-refresh-do.purgeUser.deleteAll', () =>
					ctx.storage.deleteAll(),
				)
				return { ok: true as const }
			})(),
		)
	}

	alarm() {
		const { ctx, env } = this
		return runEdge(
			Effect.fn('stripe-plan-refresh-do.alarm')(function* () {
				const billingSubjectId = yield* durableObject(
					'stripe-plan-refresh-do.alarm.get',
					() => ctx.storage.get<OwnerId>(userIdStorageKey),
				)
				if (!billingSubjectId) {
					yield* durableObject('stripe-plan-refresh-do.alarm.deleteAll', () =>
						ctx.storage.deleteAll(),
					)
					return
				}
				const user = yield* d1('stripe-plan-refresh-do.alarm.first', () =>
					env.APP_DB.prepare(
						`SELECT id
			 FROM users
			 WHERE stable_user_id = ?${andLiveDeletedAtSql()}`,
					)
						.bind(billingSubjectId)
						.first<{ id: number }>(),
				)
				const org = yield* d1('stripe-plan-refresh-do.alarm.first', () =>
					env.APP_DB.prepare(
						`SELECT stripe_customer_id FROM orgs
			 WHERE id = ? AND deleted_at IS NULL`,
					)
						.bind(billingSubjectId)
						.first<{ stripe_customer_id: string | null }>(),
				)
				const customerId = org?.stripe_customer_id?.trim() || null
				if (!customerId) {
					yield* durableObject('stripe-plan-refresh-do.alarm.deleteAll', () =>
						ctx.storage.deleteAll(),
					)
					return
				}

				{
					const attempt = yield* Effect.result(
						Effect.gen(function* () {
							if (user?.id != null) {
								yield* legacy(
									'stripe-plan-refresh-do.alarm.withAccountWriteLease',
									() =>
										withAccountWriteLease({
											db: env.APP_DB,
											stableUserId: billingSubjectId,
											holder: 'stripe_plan_refresh_alarm',
											env,
											write: () =>
												runEdge(
													Effect.fn('stripe-plan-refresh-do.write')(
														function* () {
															yield* refreshStripePlanForUser({
																env,
																userId: user.id,
																customerId,
															})
														},
													)(),
												),
										}),
								)
							} else {
								yield* refreshStripePlanForOrg({
									env,
									orgId: billingSubjectId,
									customerId,
								})
							}
						}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
					)
					if (attempt._tag === 'Failure') {
						const error =
							attempt.failure instanceof OutboundCallError
								? outboundCause(attempt.failure)
								: attempt.failure

						if (error instanceof AccountDeletionInProgressError) {
							yield* durableObject(
								'stripe-plan-refresh-do.alarm.deleteAll',
								() => ctx.storage.deleteAll(),
							)
							return
						}
						console.error('stripe_plan_refresh_alarm_failed', {
							userId: billingSubjectId,
							error,
						})
						Sentry.withScope((scope) => {
							scope.setTag('billing.operation', 'stripe_plan_refresh_alarm')
							scope.setContext('stripe_plan_refresh', {
								userId: billingSubjectId,
							})
							Sentry.captureException(error)
						})
						yield* Effect.gen(function* () {
							const resolved0 = yield* Clock.currentTimeMillis
							return yield* durableObject(
								'stripe-plan-refresh-do.alarm.setAlarm',
								() =>
									ctx.storage.setAlarm(
										resolved0 + stripePlanRefreshBackstopDelayMs,
									),
							)
						})
						return
					}
				}
				console.info('stripe_plan_refresh_alarm', {
					userId: billingSubjectId,
					status: 'refreshed',
				})
				yield* durableObject('stripe-plan-refresh-do.alarm.deleteAll', () =>
					ctx.storage.deleteAll(),
				)
			})(),
		)
	}
}

export const StripePlanRefresh = Sentry.instrumentDurableObjectWithSentry(
	(env: Env) => buildSentryOptions(env),
	StripePlanRefreshBase,
)
