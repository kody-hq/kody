// effect-edge: Promise callbacks and execution context handoffs
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { maxConcurrentDynamicWorkerEvaluationsPerRequest } from '#worker/dynamic-worker-evaluation-budget.ts'
import { recordUsage } from '#worker/usage/record-usage.ts'
import { createUserInboundDeliveryAuthority } from './inbound-delivery-authority.ts'
import {
	dispatchInboundEmailSubscriptionEvents,
	dispatchSystemInboundEmailSubscriptionEvents,
} from './package-subscriptions.ts'
import { getInternalEmailMessageById } from './mailbox-internal-read.ts'
import { systemEmailOwnerId } from './email-owner.ts'
import {
	claimSystemInboundSubscriptionEffect,
	completeSystemInboundSubscriptionEffect,
	failSystemInboundSubscriptionEffect,
	getSystemInboundDelivery,
	listDueSystemInboundEffects,
	recordSystemInboundUsageEffect,
} from './system-inbound-delivery-store.ts'

const maxSubscriptionEffectAttempts = 3

const reconciliationEffectConcurrency =
	maxConcurrentDynamicWorkerEvaluationsPerRequest

export function resolveSubscriptionEffectFailure(attemptCount: number) {
	const nextAttempt = Math.max(0, Math.floor(attemptCount)) + 1
	return {
		attemptCount: nextAttempt,
		deadLettered: nextAttempt >= maxSubscriptionEffectAttempts,
	}
}

type InboundEffectsEnv = Pick<
	Env,
	| 'APP_DB'
	| 'BUNDLE_ARTIFACTS_KV'
	| 'APP_BASE_URL'
	| 'USAGE_EVENTS'
	| 'MAILBOX'
	| 'USER_METER'
>

const recordUserInboundUsageRollup = Effect.fn(
	'inbound-effects.recordUserInboundUsageRollup',
)(function* (input: {
	env: InboundEffectsEnv
	userId: OwnerId
	deliveryId: string
	usageBytes: number
	usageDurationMs: number
	now: Date
}) {
	// Keep this aggregate in Analytics Engine; D1 has no USER delivery graph.
	if (!input.env.USAGE_EVENTS) return 'suppressed' as const
	yield* legacy('recordUsage', () =>
		recordUsage(input.env, {
			userId: input.userId,
			eventType: 'email_received',
			entityId: input.deliveryId,
			bytes: input.usageBytes,
			durationMs: input.usageDurationMs,
			outcome: 'success',
			timestamp: input.now.toISOString(),
			actorUserId: '',
			automationSource: 'email',
		}),
	)
	return 'recorded' as const
})

const processUserInboundDeliveryEffectsWithLeaseHeld = Effect.fn(
	'inbound-effects.processUserInboundDeliveryEffectsWithLeaseHeld',
)(function* (input: {
	env: InboundEffectsEnv
	userId: OwnerId
	deliveryId: string
	expectedFinalizationToken?: string
	durationMs?: number
	now?: Date
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const authority = createUserInboundDeliveryAuthority({
		env: input.env,
		userId: input.userId,
	})
	const delivery = yield* authority.get(input.deliveryId)
	if (
		delivery?.state !== 'received' ||
		!delivery.finalizationToken ||
		(input.expectedFinalizationToken != null &&
			delivery.finalizationToken !== input.expectedFinalizationToken)
	) {
		return { outcome: 'stale' as const }
	}
	const message = yield* getInternalEmailMessageById({
		env: input.env,
		ownerId: input.userId,
		messageId: delivery.messageId,
	})
	const usageMonth =
		delivery.usageMonth ??
		(message
			? (message.receivedAt ?? message.createdAt).slice(0, 7)
			: now.toISOString().slice(0, 7))
	const usageBytes = delivery.usageBytes ?? message?.rawSize ?? 0
	const usageDurationMs = delivery.usageDurationMs ?? input.durationMs ?? 0
	const usageClaim = yield* authority.claimUsageEffect({
		deliveryId: delivery.deliveryId,
		expectedFinalizationToken: delivery.finalizationToken,
		now,
	})
	if (usageClaim.status === 'claimed') {
		const usageMode = yield* recordUserInboundUsageRollup({
			env: input.env,
			userId: input.userId,
			deliveryId: delivery.deliveryId,
			usageBytes,
			usageDurationMs,
			now,
		})
		const completed = yield* authority.completeUsageEffect({
			deliveryId: delivery.deliveryId,
			usageEffectLease: usageClaim.delivery.usageEffectLease!,
			expectedFinalizationToken: delivery.finalizationToken,
			mode: usageMode,
			usageMonth,
			usageBytes,
			usageDurationMs,
			now,
		})
		if (completed.status === 'lease-lost') {
			return { outcome: 'stale' as const }
		}
	}

	const finalizationToken = delivery.finalizationToken
	const subscriptionClaim = yield* authority.claimSubscriptionEffect({
		deliveryId: delivery.deliveryId,
		expectedFinalizationToken: finalizationToken,
		now,
	})
	if (subscriptionClaim.status !== 'claimed') {
		return { outcome: 'usage-only' as const }
	}
	const effectLease = subscriptionClaim.delivery.subscriptionEffectLease!
	return yield* Effect.gen(function* () {
		if (!message) {
			yield* authority.completeSubscriptionEffect({
				deliveryId: delivery.deliveryId,
				subscriptionEffectLease: effectLease,
				expectedFinalizationToken: finalizationToken,
				mode: 'suppressed',
				suppressionReason: 'missing-message',
				now,
			})
			return { outcome: 'missing-message' as const }
		}
		yield* legacy('dispatchInboundEmailSubscriptionEvents', () =>
			dispatchInboundEmailSubscriptionEvents({
				env: input.env,
				userId: input.userId,
				message,
				waitUntil: input.waitUntil,
			}),
		)
		const completed = yield* authority.completeSubscriptionEffect({
			deliveryId: delivery.deliveryId,
			subscriptionEffectLease: effectLease,
			expectedFinalizationToken: finalizationToken,
			mode: 'complete',
			now,
		})
		if (completed.status === 'lease-lost') {
			return { outcome: 'stale' as const }
		}
		return { outcome: 'complete' as const }
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				const failure = yield* authority.failSubscriptionEffect({
					deliveryId: delivery.deliveryId,
					subscriptionEffectLease: effectLease,
					expectedFinalizationToken: finalizationToken,
					error: error instanceof Error ? error.message : String(error),
					now,
				})
				if (failure.status === 'lease-lost') {
					return { outcome: 'stale' as const }
				}
				if (failure.status === 'dead-letter') {
					console.error('inbound-email-subscription-effect-dead-lettered', {
						userId: input.userId,
						deliveryId: delivery.deliveryId,
						attemptCount: failure.delivery.subscriptionEffectAttemptCount,
						error,
					})
					return { outcome: 'dead-letter' as const }
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

export type ProcessInboundDeliveryEffectsInput = {
	env: InboundEffectsEnv
	userId: OwnerId
	deliveryId: string
	expectedFinalizationToken?: string
	durationMs?: number
	now?: Date
	waitUntil?: (promise: Promise<unknown>) => void
}

const processDedicatedSystemInboundDeliveryEffects = Effect.fn(
	'inbound-effects.processDedicatedSystemInboundDeliveryEffects',
)(function* (input: ProcessInboundDeliveryEffectsInput) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const delivery = yield* legacy('getSystemInboundDelivery', () =>
		getSystemInboundDelivery({
			db: input.env.APP_DB,
			deliveryId: input.deliveryId,
		}),
	)
	if (
		delivery?.state !== 'received' ||
		(input.expectedFinalizationToken != null &&
			delivery.finalizationToken !== input.expectedFinalizationToken)
	) {
		return { outcome: 'stale' as const }
	}
	const message = yield* getInternalEmailMessageById({
		env: input.env,
		ownerId: systemEmailOwnerId,
		messageId: delivery.messageId,
	})
	const usageMonth =
		delivery.usageMonth ??
		(message
			? (message.receivedAt ?? message.createdAt).slice(0, 7)
			: now.toISOString().slice(0, 7))
	const usageBytes = delivery.usageBytes ?? message?.rawSize ?? 0
	const usageDurationMs = delivery.usageDurationMs ?? input.durationMs ?? 0
	const includeRollup = !input.env.USAGE_EVENTS
	yield* legacy('recordSystemInboundUsageEffect', () =>
		recordSystemInboundUsageEffect({
			db: input.env.APP_DB,
			delivery,
			usageMonth,
			usageBytes,
			usageDurationMs,
			now,
			includeRollup,
		}),
	)
	const lease = yield* legacy('claimSystemInboundSubscriptionEffect', () =>
		claimSystemInboundSubscriptionEffect({
			db: input.env.APP_DB,
			deliveryId: delivery.deliveryId,
			finalizationToken: delivery.finalizationToken,
			now,
		}),
	)
	if (!lease) return { outcome: 'usage-only' as const }
	return yield* Effect.gen(function* () {
		if (!message) {
			const completed = yield* legacy(
				'completeSystemInboundSubscriptionEffect',
				() =>
					completeSystemInboundSubscriptionEffect({
						db: input.env.APP_DB,
						deliveryId: delivery.deliveryId,
						lease,
						now,
						detailField: '$.subscriptionEffectMissingMessageAt',
					}),
			)
			if (!completed) return { outcome: 'stale' as const }
			return { outcome: 'missing-message' as const }
		}
		if (message.classification !== 'quarantined') {
			yield* legacy('dispatchSystemInboundEmailSubscriptionEvents', () =>
				dispatchSystemInboundEmailSubscriptionEvents({
					env: input.env,
					message,
					waitUntil: input.waitUntil,
				}),
			)
		}
		const completed = yield* legacy(
			'completeSystemInboundSubscriptionEffect',
			() =>
				completeSystemInboundSubscriptionEffect({
					db: input.env.APP_DB,
					deliveryId: delivery.deliveryId,
					lease,
					now,
					detailField:
						message.classification === 'quarantined'
							? '$.subscriptionEffectSuppressedQuarantineAt'
							: undefined,
				}),
		)
		if (!completed) return { outcome: 'stale' as const }
		return { outcome: 'complete' as const }
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				const failure = resolveSubscriptionEffectFailure(
					delivery.subscriptionEffectAttemptCount ?? 0,
				)
				const failed = yield* legacy(
					'failSystemInboundSubscriptionEffect',
					() =>
						failSystemInboundSubscriptionEffect({
							db: input.env.APP_DB,
							deliveryId: delivery.deliveryId,
							lease,
							error: error instanceof Error ? error.message : String(error),
							attemptCount: failure.attemptCount,
							deadLettered: failure.deadLettered,
							now,
						}),
				)
				if (!failed) return { outcome: 'stale' as const }
				if (failure.deadLettered) {
					console.error('inbound-email-subscription-effect-dead-lettered', {
						userId: systemEmailOwnerId,
						deliveryId: delivery.deliveryId,
						attemptCount: failure.attemptCount,
						error,
					})
					return { outcome: 'dead-letter' as const }
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

export const processInboundDeliveryEffects = Effect.fn(
	'inbound-effects.processInboundDeliveryEffects',
)(function* (input: ProcessInboundDeliveryEffectsInput) {
	if (input.userId === systemEmailOwnerId) {
		return yield* processDedicatedSystemInboundDeliveryEffects(input)
	}
	return yield* legacy('withAccountWriteLease', () =>
		withAccountWriteLease({
			db: input.env.APP_DB,
			stableUserId: input.userId,
			env: input.env,
			write: () =>
				runEdge(
					Effect.gen(function* () {
						return yield* processUserInboundDeliveryEffectsWithLeaseHeld(input)
					}),
				),
		}),
	)
})

export const reconcileInboundDeliveryEffectsForUser = Effect.fn(
	'inbound-effects.reconcileInboundDeliveryEffectsForUser',
)(function* (input: {
	env: InboundEffectsEnv
	userId: OwnerId
	now?: Date
	limit?: number
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	if (input.userId !== systemEmailOwnerId) {
		const authority = createUserInboundDeliveryAuthority({
			env: input.env,
			userId: input.userId,
		})
		let processed = 0
		let errors = 0
		const due = yield* authority.listDueEffects(now, input.limit)
		// Due deliveries are independent; process a few at once so one slow
		// subscription handler does not serialize the whole backlog.
		yield* Effect.forEach(
			due.deliveries,
			(delivery) =>
				Effect.gen(function* () {
					yield* Effect.gen(function* () {
						yield* processInboundDeliveryEffects({
							env: input.env,
							userId: input.userId,
							deliveryId: delivery.deliveryId,
							now: input.now,
						})
						processed += 1
					}).pipe(
						Effect.catchCause((cause) =>
							Effect.sync(() => {
								const error = Cause.squash(cause)

								errors += 1
								console.warn(
									'inbound-email-effect-reconciliation-failed',
									input.userId,
									delivery.deliveryId,
									error,
								)
							}),
						),
					)
				}),
			{ concurrency: reconciliationEffectConcurrency, discard: true },
		)
		return { processed, errors }
	}
	const rows = yield* legacy('listDueSystemInboundEffects', () =>
		listDueSystemInboundEffects({
			db: input.env.APP_DB,
			now,
			limit: input.limit ?? 20,
		}),
	)
	let processed = 0
	let errors = 0
	for (const row of rows) {
		yield* Effect.gen(function* () {
			yield* processInboundDeliveryEffects({
				env: input.env,
				userId: input.userId,
				deliveryId: row.id,
				now: input.now,
			})
			processed += 1
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)

					errors += 1
					console.warn(
						'inbound-email-effect-reconciliation-failed',
						input.userId,
						row.id,
						error,
					)
				}),
			),
		)
	}
	return { processed, errors }
})
