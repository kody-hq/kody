// effect-edge: account write leases run their callback through a Promise boundary
import * as Effect from 'effect/Effect'
import { emailD1 as d1 } from './outbound-d1.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outboundCause,
	durableObject,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { staleInboundDeliveryAgeMs } from './inbound-delivery.ts'
import { reconcileInboundDeliveryEffectsForUser } from './inbound-effects.ts'
import {
	pruneUserExpiredInboundDedupePointers,
	reconcileUserStaleInboundDeliveries,
} from './inbound-delivery-reconciliation-authority.ts'
import { systemEmailOwnerId } from './email-owner.ts'
import { assertSystemEmailGraphAuthority } from './system-email-authority.ts'
import { inboundEffectLeaseMs } from './inbound-delivery-transitions.ts'
import {
	pruneSystemExpiredInboundDedupePointers,
	reconcileSystemStaleInboundDeliveries,
} from './system-inbound-delivery-authority.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import {
	deferInboundDueOwner,
	listDueInboundOwners,
	replaceInboundDueOwnerHint,
} from './inbound-due-owners.ts'
import { mailboxRpc } from './mailbox-client.ts'

const reconciliationUserBatchSize = 25
const reconciliationTimeBudgetMs = 10_000

export const sweepStaleInboundDeliveries = Effect.fn(
	'reconcile-inbound-deliveries.sweepStaleInboundDeliveries',
)(function* (input: {
	env: Pick<
		Env,
		| 'APP_DB'
		| 'EMAIL_BLOBS'
		| 'BUNDLE_ARTIFACTS_KV'
		| 'APP_BASE_URL'
		| 'USAGE_EVENTS'
		| 'MAILBOX'
		| 'USER_METER'
	>
	now?: Date
	clock?: () => number
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const cutoff = new Date(
		now.getTime() - staleInboundDeliveryAgeMs,
	).toISOString()
	const clock = input.clock ? Effect.sync(input.clock) : Clock.currentTimeMillis
	const startedAt = yield* clock
	const deadlineMs = startedAt + reconciliationTimeBudgetMs
	const effectLeaseExpiredBefore = new Date(
		now.getTime() - inboundEffectLeaseMs,
	).toISOString()
	let usersProcessed = 0
	let recovered = 0
	let cleaned = 0
	let pointersPruned = 0
	let effectsProcessed = 0
	let errors = 0

	// Thin coordination rows discover only owner Mailboxes that reported due
	// work. Runtime is independent of total account fleet size.
	const userRows = yield* legacy(
		'reconcile-inbound-deliveries.sweepStaleInboundDeliveries.listDueInboundOwners',
		() =>
			listDueInboundOwners({
				db: input.env.APP_DB,
				now,
				limit: reconciliationUserBatchSize,
			}),
	)
	const systemDue = yield* d1(
		'reconcile-inbound-deliveries.sweepStaleInboundDeliveries.first',
		() =>
			input.env.APP_DB.prepare(
				`WITH due_work(due_at) AS (
			SELECT created_at
			FROM system_email_delivery_events
			WHERE
				provider = 'cloudflare-email-routing'
				AND event_type = 'receive_started'
				AND created_at < ?
				AND (reconcile_after IS NULL OR reconcile_after <= ?)
				AND (
					state = 'pending'
					OR (
						state = 'storing'
						AND (storage_lease_at IS NULL OR storage_lease_at < ?)
					)
					OR (
						state = 'cleaning'
						AND (cleanup_lease_at IS NULL OR cleanup_lease_at < ?)
					)
					OR (state = 'orphan-cleaned' AND cleanup_retry_at <= ?)
				)
			UNION ALL
			SELECT dedupe_expires_at
			FROM system_email_delivery_events
			WHERE
				provider = 'cloudflare-email-routing-dedupe'
				AND dedupe_expires_at <= ?
			UNION ALL
			SELECT COALESCE(
				usage_effect_retry_at, subscription_effect_retry_at, created_at
			)
			FROM system_email_delivery_events
			WHERE
				provider = 'cloudflare-email-routing'
				AND event_type = 'received'
				AND needs_effect_reconcile = 1
				AND fingerprint IS NOT NULL
				AND (
					(
						usage_effect_recorded_at IS NULL
						AND usage_effect_suppressed_at IS NULL
						AND (
							usage_effect_retry_at IS NULL OR usage_effect_retry_at <= ?
						)
						AND (
							usage_effect_lease IS NULL
							OR usage_effect_lease_at IS NULL
							OR usage_effect_lease_at < ?
						)
					)
					OR (
						COALESCE(subscription_effect_state, 'pending')
							NOT IN ('complete', 'dead-letter')
						AND (
							subscription_effect_retry_at IS NULL
							OR subscription_effect_retry_at <= ?
						)
						AND (
							COALESCE(subscription_effect_state, 'pending') !=
								'processing'
							OR subscription_effect_lease_at IS NULL
							OR subscription_effect_lease_at < ?
						)
					)
				)
		)
		SELECT ? AS user_id, MIN(due_at) AS due_at
		FROM due_work
		HAVING COUNT(*) > 0`,
			)
				.bind(
					cutoff,
					now.toISOString(),
					effectLeaseExpiredBefore,
					effectLeaseExpiredBefore,
					now.toISOString(),
					now.toISOString(),
					now.toISOString(),
					effectLeaseExpiredBefore,
					now.toISOString(),
					effectLeaseExpiredBefore,
					systemEmailOwnerId,
				)
				.first<{ user_id: OwnerId; due_at: string }>(),
	).pipe(Effect.mapError(outboundCause))
	const dueOwners = [
		...userRows.map((row) => ({
			user_id: row.userId,
			due_at: row.dueAt,
		})),
		...(systemDue ? [systemDue] : []),
	].sort(
		(left, right) =>
			left.due_at.localeCompare(right.due_at) ||
			left.user_id.localeCompare(right.user_id),
	)
	for (const { user_id: userId } of dueOwners) {
		if ((yield* clock) >= deadlineMs) break
		let ownerBudgetExhausted: boolean | undefined
		const attempt1 = yield* Effect.result(
			Effect.gen(function* () {
				const reconcileUser = Effect.fn(
					'reconcile-inbound-deliveries.reconcileUser',
				)(function* () {
					const systemOwner = userId === systemEmailOwnerId
					if (systemOwner) {
						yield* assertSystemEmailGraphAuthority(input.env.APP_DB)
					}
					const result = systemOwner
						? yield* reconcileSystemStaleInboundDeliveries({
								db: input.env.APP_DB,
								blobs: input.env.EMAIL_BLOBS,
								now,
								deadlineMs,
							})
						: yield* legacy(
								'reconcile-inbound-deliveries.reconcileUser.reconcileUserStaleInboundDeliveries',
								() =>
									reconcileUserStaleInboundDeliveries({
										env: input.env,
										userId,
										now,
										deadlineMs,
									}),
							)
					const pruned = systemOwner
						? yield* pruneSystemExpiredInboundDedupePointers({
								db: input.env.APP_DB,
								now,
							})
						: yield* legacy(
								'reconcile-inbound-deliveries.reconcileUser.pruneUserExpiredInboundDedupePointers',
								() =>
									pruneUserExpiredInboundDedupePointers({
										env: input.env,
										userId,
										now,
									}),
							)
					const effectResult = yield* legacy(
						'reconcile-inbound-deliveries.reconcileUser.reconcileInboundDeliveryEffectsForUser',
						() =>
							reconcileInboundDeliveryEffectsForUser({
								env: input.env,
								userId,
								now,
							}),
					)
					return { result, pruned, effectResult }
				})
				const { result, pruned, effectResult } =
					userId === systemEmailOwnerId
						? yield* reconcileUser()
						: yield* legacy(
								'reconcile-inbound-deliveries.sweepStaleInboundDeliveries.withAccountWriteLease',
								() =>
									withAccountWriteLease({
										db: input.env.APP_DB,
										stableUserId: userId,
										env: input.env,
										write: () => runEdge(reconcileUser()),
									}),
							)
				recovered += result.recovered
				cleaned += result.cleaned
				pointersPruned += pruned
				effectsProcessed += effectResult.processed
				errors += effectResult.errors
				usersProcessed += 1
				ownerBudgetExhausted = result.budgetExhausted
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt1._tag === 'Failure') {
			const error = attempt1.failure
			errors += 1
			usersProcessed += 1
			if (userId !== systemEmailOwnerId) {
				yield* legacy(
					'reconcile-inbound-deliveries.sweepStaleInboundDeliveries.deferInboundDueOwner',
					() =>
						deferInboundDueOwner({
							db: input.env.APP_DB,
							userId,
							error,
							now,
						}),
				).pipe(Effect.catch(() => Effect.sync(() => undefined)))
			}
			console.warn('inbound-email-user-reconciliation-failed', userId, error)
			continue
		}
		// Outside the reconcile try: a refresh failure is not a reconcile failure.
		if (userId !== systemEmailOwnerId) {
			const attempt2 = yield* Effect.result(
				Effect.gen(function* () {
					const hint = yield* durableObject(
						'reconcile-inbound-deliveries.sweepStaleInboundDeliveries.getInboundDueWorkHint',
						() =>
							mailboxRpc({
								env: input.env,
								userId,
							}).getInboundDueWorkHint({
								ownerId: userId,
								now: now.toISOString(),
							}),
					).pipe(Effect.mapError(outboundCause))
					yield* legacy(
						'reconcile-inbound-deliveries.sweepStaleInboundDeliveries.replaceInboundDueOwnerHint',
						() =>
							replaceInboundDueOwnerHint({
								db: input.env.APP_DB,
								userId,
								dueAt: hint.dueAt,
								reason: 'scheduled-refresh',
								now,
							}),
					)
				}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
			)
			if (attempt2._tag === 'Failure') {
				const error = attempt2.failure
				errors += 1
				yield* legacy(
					'reconcile-inbound-deliveries.sweepStaleInboundDeliveries.deferInboundDueOwner',
					() =>
						deferInboundDueOwner({
							db: input.env.APP_DB,
							userId,
							error,
							now,
						}),
				).pipe(Effect.catch(() => Effect.sync(() => undefined)))
				console.warn('inbound-email-due-hint-refresh-failed', userId, error)
			}
		}
		if (ownerBudgetExhausted) break
	}

	return {
		usersProcessed,
		recovered,
		cleaned,
		pointersPruned,
		effectsProcessed,
		errors,
		budgetExhausted: (yield* clock) >= deadlineMs,
	}
})
