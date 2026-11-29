import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	buildEntitlementUpgradeHint,
	EntitlementLimitError,
} from '#worker/entitlements/errors.ts'
import { entitlementOrgPaths } from '#worker/entitlements/service.ts'
import type { PlanName } from '#universal/plans.ts'
import {
	userMeterRpc,
	type UserMeterEnv,
} from '#worker/entitlements/user-meter-client.ts'
import {
	InboundDeliveryLeaseLostError,
	type InboundDelivery,
} from './inbound-delivery.ts'
import { mailboxRpc, type MailboxEnv } from './mailbox-client.ts'
import type {
	MailboxClaimInboundSubscriptionEffectResult,
	MailboxClaimInboundUsageEffectResult,
	MailboxCompleteInboundSubscriptionEffectResult,
	MailboxCompleteInboundUsageEffectResult,
	MailboxFailInboundSubscriptionEffectResult,
	MailboxListDueInboundEffectWorkResult,
} from './mailbox-inbound-effect-ledger.ts'
import type {
	MailboxClaimInboundDeliveryCleanupResult,
	MailboxDeferInboundDeliveryReconcileResult,
	MailboxInboundDeliveryInsertInput,
	MailboxInboundDeliverySnapshot,
	MailboxListDueStaleInboundDeliveriesResult,
	MailboxMarkInboundDeliveryOrphanCleanedResult,
	MailboxReleaseInboundDeliveryCleanupResult,
} from './mailbox-inbound-ledger.ts'
import type {
	MailboxAttachmentInput,
	MailboxCommitInboundMessageGraphResult,
	MailboxMessageInput,
	MailboxThreadInput,
} from './mailbox-types.ts'
import { systemEmailOwnerId } from './email-owner.ts'
import { replaceInboundDueOwnerHint } from './inbound-due-owners.ts'

export type UserInboundDeliveryAuthorityEnv = {
	APP_DB: D1Database
} & MailboxEnv &
	UserMeterEnv

export type CreateUserInboundDeliveryAuthorityInput = {
	env: UserInboundDeliveryAuthorityEnv
	userId: OwnerId
}

export type UserInboundDeliveryChargeInput = {
	delivery: InboundDelivery
	plan: PlanName
	limit: number
	now: Date
}

export type UserInboundDeliveryChargeResult = {
	delivery: InboundDelivery
	charged: boolean
}

export type UserInboundDeliveryReceiveInput = {
	delivery: InboundDelivery
	usageDurationMs: number
	usageMonth: string
	usageBytes: number
	now?: Date
}

export type UserInboundDeliveryStorageClaimResult =
	| { claimed: true; delivery: InboundDelivery }
	| { claimed: false; delivery: InboundDelivery | null }

export type UserInboundDeliveryOrphanCleanedInput = {
	deliveryId: string
	cleanupLease: string
	outcome: 'deleted' | 'delete-failed'
	now?: Date
}

export type UserInboundDeliveryCleanupClaimInput = {
	deliveryId: string
	expectedState: InboundDelivery['state']
	expectedUpdatedAt: string
	staleBefore: Date
	now?: Date
}

export type UserInboundUsageEffectClaimInput = {
	deliveryId: string
	expectedFinalizationToken?: string
	now?: Date
}

export type UserInboundUsageEffectCompleteInput = {
	deliveryId: string
	usageEffectLease: string
	expectedFinalizationToken: string
	mode: 'recorded' | 'suppressed'
	usageMonth: string
	usageBytes: number
	usageDurationMs: number
	now?: Date
}

export type UserInboundSubscriptionEffectClaimInput = {
	deliveryId: string
	expectedFinalizationToken?: string
	now?: Date
}

export type UserInboundSubscriptionEffectCompleteInput = {
	deliveryId: string
	subscriptionEffectLease: string
	expectedFinalizationToken: string
	mode: 'complete' | 'suppressed'
	suppressionReason?: string
	now?: Date
}

export type UserInboundSubscriptionEffectFailInput = {
	deliveryId: string
	subscriptionEffectLease: string
	expectedFinalizationToken: string
	error: string
	now?: Date
}

export type UserInboundDeliveryAuthority = {
	get: (deliveryId: string) => Effect.Effect<InboundDelivery | null, unknown>
	getWindow: (
		fingerprint: string,
		now: Date,
	) => Effect.Effect<InboundDelivery | null, unknown>
	claimWindow: (
		delivery: InboundDelivery,
		now: Date,
	) => Effect.Effect<InboundDelivery, unknown>
	charge: (
		input: UserInboundDeliveryChargeInput,
	) => Effect.Effect<UserInboundDeliveryChargeResult, unknown>
	claimStorage: (
		delivery: InboundDelivery,
		expectedAttachmentCount: number,
		usageStartedAt?: string,
		now?: Date,
	) => Effect.Effect<UserInboundDeliveryStorageClaimResult, unknown>
	releaseStorage: (
		delivery: InboundDelivery,
		now?: Date,
	) => Effect.Effect<void, unknown>
	reject: (
		delivery: InboundDelivery,
		reason: string,
		now?: Date,
	) => Effect.Effect<InboundDelivery | null, unknown>
	receive: (
		input: UserInboundDeliveryReceiveInput,
	) => Effect.Effect<InboundDelivery, unknown>
	commitInboundMessageGraph: (input: {
		delivery: InboundDelivery
		thread: MailboxThreadInput
		message: MailboxMessageInput
		attachments: Array<MailboxAttachmentInput>
	}) => Effect.Effect<MailboxCommitInboundMessageGraphResult, unknown>
	findThreadForInboundMessage: (input: {
		inboxId?: string | null
		references: Array<string>
		inReplyToHeader?: string | null
	}) => Effect.Effect<MailboxThreadInput | null, unknown>
	deferReconciliation: (
		deliveryId: string,
		now?: Date,
	) => Effect.Effect<MailboxDeferInboundDeliveryReconcileResult, unknown>
	listDueStale: (
		now?: Date,
		limit?: number,
	) => Effect.Effect<MailboxListDueStaleInboundDeliveriesResult, unknown>
	claimCleanup: (
		input: UserInboundDeliveryCleanupClaimInput,
	) => Effect.Effect<MailboxClaimInboundDeliveryCleanupResult, unknown>
	releaseCleanup: (
		deliveryId: string,
		cleanupLease: string,
		now?: Date,
	) => Effect.Effect<MailboxReleaseInboundDeliveryCleanupResult, unknown>
	markOrphanCleaned: (
		input: UserInboundDeliveryOrphanCleanedInput,
	) => Effect.Effect<MailboxMarkInboundDeliveryOrphanCleanedResult, unknown>
	pruneExpiredDedupe: (
		now?: Date,
		limit?: number,
	) => Effect.Effect<number, unknown>
	claimUsageEffect: (
		input: UserInboundUsageEffectClaimInput,
	) => Effect.Effect<MailboxClaimInboundUsageEffectResult, unknown>
	completeUsageEffect: (
		input: UserInboundUsageEffectCompleteInput,
	) => Effect.Effect<MailboxCompleteInboundUsageEffectResult, unknown>
	claimSubscriptionEffect: (
		input: UserInboundSubscriptionEffectClaimInput,
	) => Effect.Effect<MailboxClaimInboundSubscriptionEffectResult, unknown>
	completeSubscriptionEffect: (
		input: UserInboundSubscriptionEffectCompleteInput,
	) => Effect.Effect<MailboxCompleteInboundSubscriptionEffectResult, unknown>
	failSubscriptionEffect: (
		input: UserInboundSubscriptionEffectFailInput,
	) => Effect.Effect<MailboxFailInboundSubscriptionEffectResult, unknown>
	listDueEffects: (
		now?: Date,
		limit?: number,
	) => Effect.Effect<MailboxListDueInboundEffectWorkResult, unknown>
}

function toInsertInput(
	delivery: InboundDelivery,
): MailboxInboundDeliveryInsertInput {
	return {
		fingerprint: delivery.fingerprint,
		deliveryId: delivery.deliveryId,
		messageId: delivery.messageId,
		threadId: delivery.threadId,
		rawMimeKey: delivery.rawMimeKey,
		inboxId: delivery.inboxId,
		recipient: delivery.recipient,
		envelopeFrom: delivery.envelopeFrom,
		provider: delivery.provider,
		quotaDay: delivery.quotaDay,
		dedupeExpiresAt: delivery.dedupeExpiresAt,
		usageStartedAt: delivery.usageStartedAt,
	}
}

export function createUserInboundDeliveryAuthority(
	input: CreateUserInboundDeliveryAuthorityInput,
): UserInboundDeliveryAuthority {
	const { env, userId } = input
	if (userId === systemEmailOwnerId) {
		throw new Error(
			'system:email inbound delivery authority must remain in D1.',
		)
	}
	const mailbox = mailboxRpc({ env, userId })
	const refreshDueHint = Effect.fn('inbound-delivery-authority.refreshDueHint')(
		function* (reason: string, now?: Date) {
			now ??= new Date(yield* Clock.currentTimeMillis)

			yield* Effect.gen(function* () {
				const hint = yield* durableObject(
					'inbound-delivery-authority.refreshDueHint.mailbox-getInboundDueWorkHint',
					() => mailbox.getInboundDueWorkHint({ ownerId: userId }),
				).pipe(Effect.mapError(outboundCause))
				yield* replaceInboundDueOwnerHint({
					db: env.APP_DB,
					userId,
					dueAt: hint.dueAt,
					reason,
					now,
				})
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						const error = Cause.squash(cause)

						console.warn('inbound-due-owner-hint-write-failed', error)
					}),
				),
			)
		},
	)
	const toDelivery = (snapshot: MailboxInboundDeliverySnapshot) => {
		const {
			createdAt: _createdAt,
			updatedAt: _updatedAt,
			...delivery
		} = snapshot
		return { ...delivery, userId }
	}
	const get = Effect.fn('inbound-delivery-authority.get')(function* (
		deliveryId: string,
	) {
		const current = yield* durableObject(
			'inbound-delivery-authority.get.mailbox-getInboundDelivery',
			() =>
				mailbox.getInboundDelivery({
					ownerId: userId,
					deliveryId,
				}),
		).pipe(Effect.mapError(outboundCause))
		return current ? toDelivery(current) : null
	})
	const getWindow = Effect.fn('inbound-delivery-authority.getWindow')(
		function* (fingerprint: string, now: Date) {
			const current = yield* durableObject(
				'inbound-delivery-authority.getWindow.mailbox-getInboundDeliveryWindow',
				() =>
					mailbox.getInboundDeliveryWindow({
						ownerId: userId,
						fingerprint,
						now: now.toISOString(),
					}),
			).pipe(Effect.mapError(outboundCause))
			return current ? toDelivery(current) : null
		},
	)
	const claimWindow = Effect.fn('inbound-delivery-authority.claimWindow')(
		function* (delivery: InboundDelivery, now: Date) {
			const snapshot = yield* durableObject(
				'inbound-delivery-authority.claimWindow.mailbox-claimInboundDeliveryWindow',
				() =>
					mailbox.claimInboundDeliveryWindow({
						ownerId: userId,
						delivery: toInsertInput(delivery),
						now: now.toISOString(),
					}),
			).pipe(Effect.mapError(outboundCause))
			return toDelivery(snapshot)
		},
	)
	const charge = Effect.fn('inbound-delivery-authority.charge')(function* (
		chargeInput: UserInboundDeliveryChargeInput,
	) {
		// Resolve the canonical dedupe winner before charging. Concurrent
		// boundary candidates therefore consume quota only under the winner id.
		const claimedDelivery = yield* claimWindow(
			chargeInput.delivery,
			chargeInput.now,
		)
		const existing = yield* get(claimedDelivery.deliveryId)
		if (existing) return { delivery: existing, charged: false }
		const chargedDelivery = {
			...claimedDelivery,
			quotaDay: chargeInput.delivery.quotaDay,
		}
		const updatedAt = chargeInput.now.toISOString()
		const meter = userMeterRpc({ env, userId })
		// Accepted non-atomic cross-DO window: if Email Routing exhausts retries
		// after UserMeter consume but before Mailbox insert, one daily receive unit
		// may burn until reset. Replays self-heal while retries continue and cannot
		// duplicate a message because both operations use the dedupe winner id.
		let meterResult = yield* durableObject(
			'inbound-delivery-authority.charge.meter-consumeInboundDelivery',
			() =>
				meter.consumeInboundDelivery({
					deliveryId: chargedDelivery.deliveryId,
					resource: 'email_receives_per_day',
					day: chargedDelivery.quotaDay,
					limit: chargeInput.limit,
					updatedAt,
				}),
		).pipe(Effect.mapError(outboundCause))
		if (meterResult.outcome === 'needs_bootstrap') {
			yield* durableObject(
				'inbound-delivery-authority.charge.meter-initialize',
				() =>
					meter.initialize({
						resource: 'email_receives_per_day',
						day: chargedDelivery.quotaDay,
						count: 0,
						updatedAt,
					}),
			).pipe(Effect.mapError(outboundCause))
			meterResult = yield* durableObject(
				'inbound-delivery-authority.charge.meter-consumeInboundDelivery',
				() =>
					meter.consumeInboundDelivery({
						deliveryId: chargedDelivery.deliveryId,
						resource: 'email_receives_per_day',
						day: chargedDelivery.quotaDay,
						limit: chargeInput.limit,
						updatedAt,
					}),
			).pipe(Effect.mapError(outboundCause))
			if (meterResult.outcome === 'needs_bootstrap') {
				return yield* Effect.fail(
					new Error(
						'UserMeter inbound delivery consume still needs bootstrap after initialize.',
					),
				)
			}
		}
		if (!meterResult.consumed && !meterResult.replayed) {
			const paths = yield* legacy('entitlementOrgPaths', () =>
				entitlementOrgPaths(env.APP_DB, userId),
			)
			return yield* Effect.fail(
				new EntitlementLimitError({
					resource: 'email_receives_per_day',
					plan: chargeInput.plan,
					limit: chargeInput.limit,
					current: meterResult.count,
					...(paths.orgSlug ? { orgSlug: paths.orgSlug } : {}),
					upgradeHint: buildEntitlementUpgradeHint({
						resource: 'email_receives_per_day',
						plan: chargeInput.plan,
						billingPath: paths.billingPath,
						...(paths.usagePath ? { usagePath: paths.usagePath } : {}),
						now: chargeInput.now,
					}),
				}),
			)
		}
		const result = yield* durableObject(
			'inbound-delivery-authority.charge.mailbox-insertChargedPendingInboundDelivery',
			() =>
				mailbox.insertChargedPendingInboundDelivery({
					ownerId: userId,
					delivery: toInsertInput(chargedDelivery),
					now: updatedAt,
				}),
		).pipe(Effect.mapError(outboundCause))
		yield* refreshDueHint('inbound-charge', chargeInput.now)
		const delivery = toDelivery(result.delivery)
		return {
			delivery,
			charged:
				result.status === 'inserted' &&
				claimedDelivery.deliveryId === chargeInput.delivery.deliveryId,
		}
	})
	return {
		get,
		getWindow,
		claimWindow,
		charge,
		claimStorage: Effect.fn('inbound-delivery-authority.claimStorage')(
			function* (
				delivery: InboundDelivery,
				expectedAttachmentCount: number,
				usageStartedAt?: string,
				now?: Date,
			) {
				now ??= new Date(yield* Clock.currentTimeMillis)

				const result = yield* durableObject(
					'inbound-delivery-authority.claimStorage.mailbox-claimInboundDeliveryStorage',
					() =>
						mailbox.claimInboundDeliveryStorage({
							ownerId: userId,
							deliveryId: delivery.deliveryId,
							expectedAttachmentCount,
							usageStartedAt,
							now: now.toISOString(),
						}),
				).pipe(Effect.mapError(outboundCause))
				if (result.status === 'claimed') {
					const storageLease = result.delivery.storageLease
					if (!storageLease) {
						return yield* Effect.fail(
							new Error(
								'Mailbox returned a claimed inbound storage delivery without a lease.',
							),
						)
					}
					return {
						claimed: true as const,
						delivery: toDelivery(result.delivery),
					}
				}
				return {
					claimed: false as const,
					delivery: result.delivery ? toDelivery(result.delivery) : null,
				}
			},
		),
		releaseStorage: Effect.fn('inbound-delivery-authority.releaseStorage')(
			function* (delivery: InboundDelivery, now?: Date) {
				now ??= new Date(yield* Clock.currentTimeMillis)

				const storageLease = delivery.storageLease
				if (!storageLease) return
				yield* durableObject(
					'inbound-delivery-authority.releaseStorage.mailbox-releaseInboundDeliveryStorage',
					() =>
						mailbox.releaseInboundDeliveryStorage({
							ownerId: userId,
							deliveryId: delivery.deliveryId,
							storageLease,
							now: now.toISOString(),
						}),
				).pipe(Effect.mapError(outboundCause))
			},
		),
		reject: Effect.fn('inbound-delivery-authority.reject')(function* (
			delivery: InboundDelivery,
			reason: string,
			now?: Date,
		) {
			now ??= new Date(yield* Clock.currentTimeMillis)

			const result = yield* durableObject(
				'inbound-delivery-authority.reject.mailbox-markInboundDeliveryRejected',
				() =>
					mailbox.markInboundDeliveryRejected({
						ownerId: userId,
						deliveryId: delivery.deliveryId,
						reason,
						expectedStorageLease: delivery.storageLease,
						expectedState: delivery.state,
						now: now.toISOString(),
					}),
			).pipe(Effect.mapError(outboundCause))
			yield* refreshDueHint('inbound-rejected', now)
			if (
				result.status === 'rejected' ||
				result.status === 'already-rejected'
			) {
				return toDelivery(result.delivery)
			}
			if (result.status === 'already-received') {
				return null
			}
			return yield* Effect.fail(
				new InboundDeliveryLeaseLostError(
					'Inbound rejection lost a state race; delivery should be retried.',
				),
			)
		}),
		receive: Effect.fn('inbound-delivery-authority.receive')(function* (
			input: UserInboundDeliveryReceiveInput,
		) {
			const storageLease = input.delivery.storageLease
			if (!storageLease) {
				return yield* Effect.fail(
					new InboundDeliveryLeaseLostError(
						'Inbound delivery finalization requires a storage lease.',
					),
				)
			}
			const result = yield* Effect.gen(function* () {
				const argument1 = {
					ownerId: userId,
					deliveryId: input.delivery.deliveryId,
					storageLease,
					usageDurationMs: input.usageDurationMs,
					usageMonth: input.usageMonth,
					usageBytes: input.usageBytes,
					now: (
						input.now ?? new Date(yield* Clock.currentTimeMillis)
					).toISOString(),
				}
				return yield* durableObject(
					'inbound-delivery-authority.receive.mailbox-markInboundDeliveryReceived',
					() => mailbox.markInboundDeliveryReceived(argument1),
				).pipe(Effect.mapError(outboundCause))
			})
			yield* refreshDueHint('inbound-received', input.now)
			if (
				result.status === 'received' ||
				result.status === 'already-received'
			) {
				return toDelivery(result.delivery)
			}
			return yield* Effect.fail(
				new InboundDeliveryLeaseLostError(
					'Inbound delivery storage lease was lost before finalization.',
				),
			)
		}),
		commitInboundMessageGraph: Effect.fn(
			'inbound-delivery-authority.commitInboundMessageGraph',
		)(function* (input) {
			const storageLease = input.delivery.storageLease
			if (!storageLease) {
				return yield* Effect.fail(
					new InboundDeliveryLeaseLostError(
						'Inbound graph commit requires an active storage lease.',
					),
				)
			}
			return yield* durableObject(
				'inbound-delivery-authority.commitInboundMessageGraph.mailbox-commitInboundMessageGraph',
				() =>
					mailbox.commitInboundMessageGraph({
						ownerId: userId,
						deliveryId: input.delivery.deliveryId,
						storageLease,
						thread: input.thread,
						message: input.message,
						attachments: input.attachments,
					}),
			).pipe(Effect.mapError(outboundCause))
		}),
		findThreadForInboundMessage: Effect.fn(
			'inbound-delivery-authority.findThreadForInboundMessage',
		)(function* (input) {
			const thread = yield* durableObject(
				'inbound-delivery-authority.findThreadForInboundMessage.mailbox-findThreadForInboundMessage',
				() => mailbox.findThreadForInboundMessage(input),
			).pipe(Effect.mapError(outboundCause))
			return thread
				? {
						...thread,
						subjectNormalized: thread.subjectNormalized ?? '',
					}
				: null
		}),
		deferReconciliation: Effect.fn(
			'inbound-delivery-authority.deferReconciliation',
		)(function* (deliveryId: string, now?: Date) {
			now ??= new Date(yield* Clock.currentTimeMillis)

			const result = yield* durableObject(
				'inbound-delivery-authority.deferReconciliation.mailbox-deferInboundDeliveryReconciliation',
				() =>
					mailbox.deferInboundDeliveryReconciliation({
						ownerId: userId,
						deliveryId,
						now: now.toISOString(),
					}),
			).pipe(Effect.mapError(outboundCause))
			yield* refreshDueHint('inbound-reconcile-deferred', now)
			return result
		}),
		listDueStale: Effect.fn('inbound-delivery-authority.listDueStale')(
			function* (now?: Date, limit?: number) {
				now ??= new Date(yield* Clock.currentTimeMillis)

				return yield* durableObject(
					'inbound-delivery-authority.listDueStale.mailbox-listDueStaleInboundDeliveries',
					() =>
						mailbox.listDueStaleInboundDeliveries({
							ownerId: userId,
							now: now.toISOString(),
							limit,
						}),
				).pipe(Effect.mapError(outboundCause))
			},
		),
		claimCleanup: Effect.fn('inbound-delivery-authority.claimCleanup')(
			function* (input: UserInboundDeliveryCleanupClaimInput) {
				const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
				const result = yield* durableObject(
					'inbound-delivery-authority.claimCleanup.mailbox-claimInboundDeliveryCleanup',
					() =>
						mailbox.claimInboundDeliveryCleanup({
							ownerId: userId,
							deliveryId: input.deliveryId,
							expectedState: input.expectedState,
							expectedUpdatedAt: input.expectedUpdatedAt,
							staleBefore: input.staleBefore.toISOString(),
							now: now.toISOString(),
						}),
				).pipe(Effect.mapError(outboundCause))
				if (result.status === 'claimed') {
					const cleanupLease = result.delivery.cleanupLease
					if (!cleanupLease) {
						return yield* Effect.fail(
							new Error(
								'Mailbox returned a claimed inbound cleanup delivery without a lease.',
							),
						)
					}
				}
				return result
			},
		),
		releaseCleanup: Effect.fn('inbound-delivery-authority.releaseCleanup')(
			function* (deliveryId: string, cleanupLease: string, now?: Date) {
				now ??= new Date(yield* Clock.currentTimeMillis)

				const result = yield* durableObject(
					'inbound-delivery-authority.releaseCleanup.mailbox-releaseInboundDeliveryCleanup',
					() =>
						mailbox.releaseInboundDeliveryCleanup({
							ownerId: userId,
							deliveryId,
							cleanupLease,
							now: now.toISOString(),
						}),
				).pipe(Effect.mapError(outboundCause))
				yield* refreshDueHint('inbound-cleanup-released', now)
				return result
			},
		),
		markOrphanCleaned: Effect.fn(
			'inbound-delivery-authority.markOrphanCleaned',
		)(function* (input: UserInboundDeliveryOrphanCleanedInput) {
			const result = yield* Effect.gen(function* () {
				const argument2 = {
					ownerId: userId,
					deliveryId: input.deliveryId,
					cleanupLease: input.cleanupLease,
					outcome: input.outcome,
					now: (
						input.now ?? new Date(yield* Clock.currentTimeMillis)
					).toISOString(),
				}
				return yield* durableObject(
					'inbound-delivery-authority.markOrphanCleaned.mailbox-markInboundDeliveryOrphanCleaned',
					() => mailbox.markInboundDeliveryOrphanCleaned(argument2),
				).pipe(Effect.mapError(outboundCause))
			})
			yield* refreshDueHint('inbound-orphan-cleaned', input.now)
			return result
		}),
		pruneExpiredDedupe: Effect.fn(
			'inbound-delivery-authority.pruneExpiredDedupe',
		)(function* (now?: Date, limit?: number) {
			now ??= new Date(yield* Clock.currentTimeMillis)

			const result = yield* durableObject(
				'inbound-delivery-authority.pruneExpiredDedupe.mailbox-pruneExpiredInboundDedupePointers',
				() =>
					mailbox.pruneExpiredInboundDedupePointers({
						ownerId: userId,
						now: now.toISOString(),
						limit,
					}),
			).pipe(Effect.mapError(outboundCause))
			yield* refreshDueHint('inbound-dedupe-pruned', now)
			return result.pruned
		}),
		claimUsageEffect: Effect.fn('inbound-delivery-authority.claimUsageEffect')(
			function* (input: UserInboundUsageEffectClaimInput) {
				const result = yield* Effect.gen(function* () {
					const argument3 = {
						ownerId: userId,
						deliveryId: input.deliveryId,
						expectedFinalizationToken: input.expectedFinalizationToken,
						now: (
							input.now ?? new Date(yield* Clock.currentTimeMillis)
						).toISOString(),
					}
					return yield* durableObject(
						'inbound-delivery-authority.claimUsageEffect.mailbox-claimInboundUsageEffect',
						() => mailbox.claimInboundUsageEffect(argument3),
					).pipe(Effect.mapError(outboundCause))
				})
				return result
			},
		),
		completeUsageEffect: Effect.fn(
			'inbound-delivery-authority.completeUsageEffect',
		)(function* (input: UserInboundUsageEffectCompleteInput) {
			const result = yield* Effect.gen(function* () {
				const argument4 = {
					ownerId: userId,
					deliveryId: input.deliveryId,
					usageEffectLease: input.usageEffectLease,
					expectedFinalizationToken: input.expectedFinalizationToken,
					mode: input.mode,
					usageMonth: input.usageMonth,
					usageBytes: input.usageBytes,
					usageDurationMs: input.usageDurationMs,
					now: (
						input.now ?? new Date(yield* Clock.currentTimeMillis)
					).toISOString(),
				}
				return yield* durableObject(
					'inbound-delivery-authority.completeUsageEffect.mailbox-completeInboundUsageEffect',
					() => mailbox.completeInboundUsageEffect(argument4),
				).pipe(Effect.mapError(outboundCause))
			})
			yield* refreshDueHint('inbound-usage-effect-complete', input.now)
			return result
		}),
		claimSubscriptionEffect: Effect.fn(
			'inbound-delivery-authority.claimSubscriptionEffect',
		)(function* (input: UserInboundSubscriptionEffectClaimInput) {
			const result = yield* Effect.gen(function* () {
				const argument5 = {
					ownerId: userId,
					deliveryId: input.deliveryId,
					expectedFinalizationToken: input.expectedFinalizationToken,
					now: (
						input.now ?? new Date(yield* Clock.currentTimeMillis)
					).toISOString(),
				}
				return yield* durableObject(
					'inbound-delivery-authority.claimSubscriptionEffect.mailbox-claimInboundSubscriptionEffect',
					() => mailbox.claimInboundSubscriptionEffect(argument5),
				).pipe(Effect.mapError(outboundCause))
			})
			return result
		}),
		completeSubscriptionEffect: Effect.fn(
			'inbound-delivery-authority.completeSubscriptionEffect',
		)(function* (input: UserInboundSubscriptionEffectCompleteInput) {
			const result = yield* Effect.gen(function* () {
				const argument6 = {
					ownerId: userId,
					deliveryId: input.deliveryId,
					subscriptionEffectLease: input.subscriptionEffectLease,
					expectedFinalizationToken: input.expectedFinalizationToken,
					mode: input.mode,
					suppressionReason: input.suppressionReason,
					now: (
						input.now ?? new Date(yield* Clock.currentTimeMillis)
					).toISOString(),
				}
				return yield* durableObject(
					'inbound-delivery-authority.completeSubscriptionEffect.mailbox-completeInboundSubscriptionEffect',
					() => mailbox.completeInboundSubscriptionEffect(argument6),
				).pipe(Effect.mapError(outboundCause))
			})
			yield* refreshDueHint('inbound-subscription-effect-complete', input.now)
			return result
		}),
		failSubscriptionEffect: Effect.fn(
			'inbound-delivery-authority.failSubscriptionEffect',
		)(function* (input: UserInboundSubscriptionEffectFailInput) {
			const result = yield* Effect.gen(function* () {
				const argument7 = {
					ownerId: userId,
					deliveryId: input.deliveryId,
					subscriptionEffectLease: input.subscriptionEffectLease,
					expectedFinalizationToken: input.expectedFinalizationToken,
					error: input.error,
					now: (
						input.now ?? new Date(yield* Clock.currentTimeMillis)
					).toISOString(),
				}
				return yield* durableObject(
					'inbound-delivery-authority.failSubscriptionEffect.mailbox-failInboundSubscriptionEffect',
					() => mailbox.failInboundSubscriptionEffect(argument7),
				).pipe(Effect.mapError(outboundCause))
			})
			yield* refreshDueHint('inbound-subscription-effect-failed', input.now)
			return result
		}),
		listDueEffects: Effect.fn('inbound-delivery-authority.listDueEffects')(
			function* (now?: Date, limit?: number) {
				now ??= new Date(yield* Clock.currentTimeMillis)

				return yield* durableObject(
					'inbound-delivery-authority.listDueEffects.mailbox-listDueInboundEffectWork',
					() =>
						mailbox.listDueInboundEffectWork({
							ownerId: userId,
							now: now.toISOString(),
							limit,
						}),
				).pipe(Effect.mapError(outboundCause))
			},
		),
	} satisfies UserInboundDeliveryAuthority
}
