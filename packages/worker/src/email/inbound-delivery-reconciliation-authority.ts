import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { outboundCause, r2 } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { emailRawMimeKey } from './blob-keys.ts'
import {
	createUserInboundDeliveryAuthority,
	type UserInboundDeliveryAuthorityEnv,
} from './inbound-delivery-authority.ts'
import { InboundDeliveryLeaseLostError } from './inbound-delivery.ts'
import { mailboxStaleInboundDeliveryAgeMs } from './mailbox-inbound-ledger.ts'
import { getInternalEmailMessageById } from './mailbox-internal-read.ts'

const staleBatchSize = 20

const recoverCommittedDelivery = Effect.fn(
	'inbound-delivery-reconciliation-authority.recoverCommittedDelivery',
)(function* (input: {
	env: UserInboundDeliveryAuthorityEnv & { EMAIL_BLOBS: R2Bucket }
	userId: OwnerId
	deliveryId: string
	now: Date
}) {
	const authority = createUserInboundDeliveryAuthority(input)
	const delivery = yield* authority.get(input.deliveryId)
	if (!delivery) return false
	const message = yield* getInternalEmailMessageById({
		env: input.env,
		ownerId: input.userId,
		messageId: delivery.messageId,
	})
	const rawMimeKey = message?.rawMimeKey
	if (!rawMimeKey) return false
	if (rawMimeKey !== emailRawMimeKey(input.userId, delivery.messageId)) {
		return yield* Effect.fail(
			new Error('Inbound message raw MIME key is outside its user namespace.'),
		)
	}
	const object = yield* r2(
		'inbound-delivery-reconciliation-authority.recoverCommittedDelivery.blobs-get',
		() => input.env.EMAIL_BLOBS.get(rawMimeKey),
	).pipe(Effect.mapError(outboundCause))
	if (!object) return false
	const claim = yield* authority.claimStorage(
		delivery,
		delivery.expectedAttachmentCount ?? 0,
		delivery.usageStartedAt,
		input.now,
	)
	if (!claim.claimed) return claim.delivery?.state === 'received'
	const storageLease = claim.delivery.storageLease
	if (!storageLease) {
		return yield* Effect.fail(
			new InboundDeliveryLeaseLostError(
				'Recovered inbound delivery has no storage lease.',
			),
		)
	}
	return yield* Effect.gen(function* () {
		yield* authority.receive({
			delivery: claim.delivery,
			usageDurationMs: claim.delivery.usageStartedAt
				? input.now.getTime() - Date.parse(claim.delivery.usageStartedAt)
				: 0,
			usageMonth: (message.receivedAt ?? message.createdAt).slice(0, 7),
			usageBytes: message.rawSize ?? 0,
			now: input.now,
		})
		return true
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				yield* authority.releaseStorage(claim.delivery, input.now).pipe(
					Effect.catchCause(() =>
						Effect.sync(() => {
							return undefined
						}),
					),
				)
				return yield* Effect.fail(error)
			}),
		),
	)
})

export const reconcileUserStaleInboundDeliveries = Effect.fn(
	'inbound-delivery-reconciliation-authority.reconcileUserStaleInboundDeliveries',
)(function* (input: {
	env: UserInboundDeliveryAuthorityEnv & { EMAIL_BLOBS: R2Bucket }
	userId: OwnerId
	now?: Date
	deadlineMs?: number
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const authority = createUserInboundDeliveryAuthority(input)
	const due = yield* authority.listDueStale(now, staleBatchSize)
	const staleBefore = new Date(now.getTime() - mailboxStaleInboundDeliveryAgeMs)
	let recovered = 0
	let cleaned = 0
	let budgetExhausted = false
	for (const snapshot of due.deliveries) {
		if (
			input.deadlineMs != null &&
			(yield* Clock.currentTimeMillis) >= input.deadlineMs
		) {
			budgetExhausted = true
			break
		}
		const message = yield* getInternalEmailMessageById({
			env: input.env,
			ownerId: input.userId,
			messageId: snapshot.messageId,
		})
		if (message) {
			yield* Effect.gen(function* () {
				if (
					yield* recoverCommittedDelivery({
						env: input.env,
						userId: input.userId,
						deliveryId: snapshot.deliveryId,
						now,
					})
				) {
					recovered += 1
				} else {
					yield* authority.deferReconciliation(snapshot.deliveryId, now)
				}
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						const error = Cause.squash(cause)

						console.warn(
							'inbound-email-partial-delivery-recovery-failed',
							snapshot.deliveryId,
							error,
						)
						yield* authority.deferReconciliation(snapshot.deliveryId, now).pipe(
							Effect.catchCause(() =>
								Effect.sync(() => {
									return undefined
								}),
							),
						)
					}),
				),
			)
			continue
		}

		const claim = yield* authority.claimCleanup({
			deliveryId: snapshot.deliveryId,
			expectedState: snapshot.state,
			expectedUpdatedAt: snapshot.updatedAt,
			staleBefore,
			now,
		})
		if (claim.status !== 'claimed') continue
		const racedMessage = yield* getInternalEmailMessageById({
			env: input.env,
			ownerId: input.userId,
			messageId: snapshot.messageId,
		})
		if (racedMessage) {
			yield* authority.releaseCleanup(
				snapshot.deliveryId,
				claim.delivery.cleanupLease!,
				now,
			)
			continue
		}
		let outcome: 'deleted' | 'delete-failed' = 'deleted'
		yield* Effect.gen(function* () {
			yield* r2(
				'inbound-delivery-reconciliation-authority.reconcileUserStaleInboundDeliveries.blobs-delete',
				() => input.env.EMAIL_BLOBS.delete(snapshot.rawMimeKey),
			).pipe(Effect.mapError(outboundCause))
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)

					outcome = 'delete-failed'
					console.warn(
						'inbound-email-orphan-blob-delete-failed',
						snapshot.rawMimeKey,
						error,
					)
				}),
			),
		)
		const finalized = yield* authority.markOrphanCleaned({
			deliveryId: snapshot.deliveryId,
			cleanupLease: claim.delivery.cleanupLease!,
			outcome,
			now,
		})
		if (finalized.status === 'orphan-cleaned') {
			if (outcome === 'deleted') cleaned += 1
		}
	}
	return {
		recovered,
		cleaned,
		...(budgetExhausted ? { budgetExhausted: true as const } : {}),
	}
})

export const pruneUserExpiredInboundDedupePointers = Effect.fn(
	'inbound-delivery-reconciliation-authority.pruneUserExpiredInboundDedupePointers',
)(function* (input: {
	env: UserInboundDeliveryAuthorityEnv
	userId: OwnerId
	now?: Date
	limit?: number
}) {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const authority = createUserInboundDeliveryAuthority(input)
	return yield* authority.pruneExpiredDedupe(now, input.limit)
})
