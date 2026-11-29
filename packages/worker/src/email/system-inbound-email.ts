import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { recordUsage } from '#worker/usage/record-usage.ts'
import { normalizeEmailAddress, normalizeSubject } from './address.ts'
import { RetryableInboundStorageError } from './email-raw-mime-store.ts'
import { assertSystemEmailGraphAuthority } from './system-email-authority.ts'
import {
	buildInboundDelivery,
	readSystemInboundReceiveCount,
	systemInboundQuotaDay,
} from './inbound-delivery.ts'
import { scheduleInboundDeliveryEffects } from './inbound-effect-scheduler.ts'
import { evaluateEmailSenderRules } from './sender-rules.ts'
import {
	InboundRawMimeTooLargeError,
	maxSurvivableInboundRawBytes,
	mergePreparedInboundParse,
	parseForwardableEmailRawMime,
	readAndPrepareForwardableEmailRawMime,
} from './parser.ts'
import {
	deleteEmptySystemEmailThreads,
	getSystemEmailMessageById,
} from './system-email-graph-store.ts'
import {
	chargeSystemInboundDeliveryOnce,
	claimSystemInboundDeliveryStorage,
	claimSystemInboundDeliveryWindow,
	getSystemInboundDelivery,
	getSystemInboundDeliveryWindow,
	markSystemInboundDeliveryRejected,
	pruneSystemExpiredInboundDedupePointers,
	reconcileSystemStaleInboundDeliveries,
	releaseSystemInboundDeliveryStorage,
} from './system-inbound-delivery-store.ts'
import { systemInboundDeletedRejectionReason } from './system-inbound-dedupe.ts'
import { storeIdempotentSystemInboundEmail } from './system-email-service.ts'
import { recordBoundedEmailRejectionEvent } from './service.ts'
import {
	countStoredSystemEmailMessages,
	ensureSystemEmailInbox,
	systemEmailLimits,
	systemEmailOwnerId,
	type SystemEmailLocal,
} from './system-email.ts'

function warnRejectionAuditWriteFailed(error: unknown) {
	console.warn('email-rejection-audit-write-failed', error)
}

const cleanupSystemInboundDurability = Effect.fn(
	'system-inbound-email.cleanupSystemInboundDurability',
)(function* (input: { env: Pick<Env, 'APP_DB' | 'EMAIL_BLOBS'> }) {
	const attempt1 = yield* Effect.result(
		Effect.gen(function* () {
			yield* reconcileSystemStaleInboundDeliveries({
				db: input.env.APP_DB,
				blobs: input.env.EMAIL_BLOBS,
			})
			yield* pruneSystemExpiredInboundDedupePointers({
				db: input.env.APP_DB,
			})
			yield* deleteEmptySystemEmailThreads({
				db: input.env.APP_DB,
				before: new Date(
					(yield* Clock.currentTimeMillis) - 48 * 60 * 60 * 1000,
				).toISOString(),
				limit: 20,
			})
		}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
	)
	if (attempt1._tag === 'Failure') {
		const error = attempt1.failure
		console.warn(
			'inbound-email-durability-cleanup-failed',
			systemEmailOwnerId,
			error,
		)
	}
})

export const handleSystemInboundEmail = Effect.fn(
	'system-inbound-email.handleSystemInboundEmail',
)(function* (input: {
	message: ForwardableEmailMessage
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
	recipient: string
	localPart: SystemEmailLocal
	systemDomain: string
	ctx?: ExecutionContext
}) {
	yield* assertSystemEmailGraphAuthority(input.env.APP_DB)
	const provisioned = yield* ensureSystemEmailInbox({
		db: input.env.APP_DB,
		localPart: input.localPart,
		domain: input.systemDomain,
	})
	if (!provisioned) {
		input.message.setReject('Email inbox is unavailable.')
		return
	}
	const { inbox } = provisioned
	const receiveStartedAtMs = yield* Clock.currentTimeMillis
	const recordReceiveUsage = Effect.fn(
		'system-inbound-email.recordReceiveUsage',
	)(function* (recordInput: {
		entityId?: string | null
		outcome: 'success' | 'error'
	}) {
		yield* Effect.gen(function* () {
			const outboundArg0 = yield* Clock.currentTimeMillis
			return yield* legacy(
				'system-inbound-email.recordReceiveUsage.recordUsage',
				() =>
					recordUsage(input.env, {
						userId: systemEmailOwnerId,
						eventType: 'email_received',
						entityId: recordInput.entityId ?? null,
						bytes: input.message.rawSize,
						durationMs: outboundArg0 - receiveStartedAtMs,
						outcome: recordInput.outcome,
						actorUserId: '',
						automationSource: 'email',
					}),
			)
		})
	})

	const systemSenderAddress = normalizeEmailAddress(input.message.from)
	if (systemSenderAddress) {
		const senderRule = yield* evaluateEmailSenderRules({
			db: input.env.APP_DB,
			userId: systemEmailOwnerId,
			senderAddress: systemSenderAddress,
		})
		if (senderRule?.effect === 'block') {
			const reason = 'Message rejected by recipient policy.'
			input.message.setReject(reason)
			yield* recordBoundedEmailRejectionEvent({
				env: input.env,
				db: input.env.APP_DB,
				userId: systemEmailOwnerId,
				inboxId: inbox.id,
				recipient: input.recipient,
				reason,
				phase: 'sender-policy',
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => warnRejectionAuditWriteFailed(error)),
				),
			)
			yield* recordReceiveUsage({ outcome: 'error' })
			return
		}
	}

	if (input.message.rawSize > maxSurvivableInboundRawBytes) {
		input.message.setReject('Recipient mailbox is over quota.')
		yield* recordBoundedEmailRejectionEvent({
			env: input.env,
			db: input.env.APP_DB,
			userId: systemEmailOwnerId,
			inboxId: inbox.id,
			recipient: input.recipient,
			reason: `Inbound email raw MIME is too large (${input.message.rawSize} bytes, max ${maxSurvivableInboundRawBytes}).`,
			phase: 'size',
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => warnRejectionAuditWriteFailed(error)),
			),
		)
		yield* recordReceiveUsage({ outcome: 'error' })
		return
	}

	yield* cleanupSystemInboundDurability({ env: input.env })
	const attempt2 = yield* Effect.result(
		readAndPrepareForwardableEmailRawMime(input.message, {
			maxKeptBytes: systemEmailLimits.maxMessageBytes,
		}).pipe(Effect.catchDefect(Effect.fail)),
	)
	if (attempt2._tag === 'Failure') {
		const error = attempt2.failure
		if (error instanceof InboundRawMimeTooLargeError) {
			input.message.setReject('Recipient mailbox is over quota.')
			yield* recordBoundedEmailRejectionEvent({
				env: input.env,
				db: input.env.APP_DB,
				userId: systemEmailOwnerId,
				inboxId: inbox.id,
				recipient: input.recipient,
				reason: error.message,
				phase: 'size',
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => warnRejectionAuditWriteFailed(error)),
				),
			)
			yield* recordReceiveUsage({ outcome: 'error' })
			return
		}
		return yield* Effect.fail(
			new RetryableInboundStorageError(
				'Failed to read inbound raw MIME; delivery should be retried.',
				error,
			),
		)
	}
	const prepared = attempt2.success
	const quotaNow = new Date(yield* Clock.currentTimeMillis)
	const candidateDelivery = yield* legacy(
		'system-inbound-email.handleSystemInboundEmail.buildInboundDelivery',
		() =>
			buildInboundDelivery({
				userId: systemEmailOwnerId,
				inboxId: inbox.id,
				recipient: input.recipient,
				envelopeFrom: input.message.from,
				rawMime: prepared.rawMime,
				quotaDay: systemInboundQuotaDay(quotaNow),
				now: quotaNow,
			}),
	)
	const activeWindow = yield* getSystemInboundDeliveryWindow({
		db: input.env.APP_DB,
		fingerprint: candidateDelivery.fingerprint,
		now: quotaNow,
	})
	if (activeWindow?.state === 'rejected') {
		input.message.setReject(
			activeWindow.rejectionReason ?? systemInboundDeletedRejectionReason,
		)
		return
	}
	let delivery = activeWindow ?? candidateDelivery
	let existingDelivery = yield* getSystemInboundDelivery({
		db: input.env.APP_DB,
		deliveryId: delivery.deliveryId,
	})
	if (!existingDelivery) {
		const storedMessages = yield* countStoredSystemEmailMessages({
			db: input.env.APP_DB,
		})
		if (storedMessages >= systemEmailLimits.maxStoredMessages) {
			input.message.setReject('Recipient mailbox is over quota.')
			yield* recordBoundedEmailRejectionEvent({
				env: input.env,
				db: input.env.APP_DB,
				userId: systemEmailOwnerId,
				inboxId: inbox.id,
				recipient: input.recipient,
				reason: `System inbox stored-message cap ${systemEmailLimits.maxStoredMessages} reached.`,
				phase: 'system-limit',
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => warnRejectionAuditWriteFailed(error)),
				),
			)
			yield* recordReceiveUsage({ outcome: 'error' })
			return
		}
		const receivesToday = yield* legacy(
			'system-inbound-email.handleSystemInboundEmail.readSystemInboundReceiveCount',
			() =>
				readSystemInboundReceiveCount({
					db: input.env.APP_DB,
					localPart: input.localPart,
					day: systemInboundQuotaDay(quotaNow),
				}),
		)
		if (receivesToday >= systemEmailLimits.maxReceivesPerDay) {
			input.message.setReject('Recipient mailbox is over quota.')
			yield* recordBoundedEmailRejectionEvent({
				env: input.env,
				db: input.env.APP_DB,
				userId: systemEmailOwnerId,
				inboxId: inbox.id,
				recipient: input.recipient,
				reason: `System inbox daily receive cap ${systemEmailLimits.maxReceivesPerDay} reached for ${input.localPart}.`,
				phase: 'system-limit',
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => warnRejectionAuditWriteFailed(error)),
				),
			)
			yield* recordReceiveUsage({ outcome: 'error' })
			return
		}
	}
	if (!activeWindow) {
		delivery = yield* claimSystemInboundDeliveryWindow({
			db: input.env.APP_DB,
			delivery: candidateDelivery,
			now: quotaNow,
		})
		if (delivery.state === 'rejected') {
			input.message.setReject(
				delivery.rejectionReason ?? systemInboundDeletedRejectionReason,
			)
			return
		}
		if (
			!existingDelivery ||
			existingDelivery.deliveryId !== delivery.deliveryId
		) {
			existingDelivery = yield* getSystemInboundDelivery({
				db: input.env.APP_DB,
				deliveryId: delivery.deliveryId,
			})
		}
	}
	const claim = existingDelivery
		? { delivery: existingDelivery, overLimit: false as const }
		: yield* chargeSystemInboundDeliveryOnce({
				db: input.env.APP_DB,
				delivery: {
					...delivery,
					quotaDay: systemInboundQuotaDay(quotaNow),
				},
				localPart: input.localPart,
				limit: systemEmailLimits.maxReceivesPerDay,
				now: quotaNow,
			})
	if (claim.overLimit || !claim.delivery) {
		input.message.setReject('Recipient mailbox is over quota.')
		yield* recordBoundedEmailRejectionEvent({
			env: input.env,
			db: input.env.APP_DB,
			userId: systemEmailOwnerId,
			inboxId: inbox.id,
			recipient: input.recipient,
			reason: `System inbox daily receive cap ${systemEmailLimits.maxReceivesPerDay} reached for ${input.localPart}.`,
			phase: 'system-limit',
		}).pipe(
			Effect.catch((error) =>
				Effect.sync(() => warnRejectionAuditWriteFailed(error)),
			),
		)
		yield* recordReceiveUsage({ outcome: 'error' })
		return
	}
	const claimedDelivery = claim.delivery
	if (claimedDelivery.state === 'rejected') {
		input.message.setReject(
			claimedDelivery.rejectionReason ?? 'Failed to parse inbound email.',
		)
		return
	}
	if (claimedDelivery.state === 'received') {
		const existing = yield* getSystemEmailMessageById({
			db: input.env.APP_DB,
			messageId: claimedDelivery.messageId,
		})
		if (existing) {
			yield* Effect.gen(function* () {
				const outboundArg0 = yield* Clock.currentTimeMillis
				return yield* legacy(
					'system-inbound-email.handleSystemInboundEmail.scheduleInboundDeliveryEffects',
					() =>
						scheduleInboundDeliveryEffects({
							env: input.env,
							userId: systemEmailOwnerId,
							deliveryId: claimedDelivery.deliveryId,
							durationMs: outboundArg0 - receiveStartedAtMs,
							ctx: input.ctx,
							logLabel: 'System inbound email effect reconciliation failed',
						}),
				)
			})
			return
		}
	}
	const attempt3 = yield* Effect.result(
		Effect.gen(function* () {
			return mergePreparedInboundParse(
				yield* parseForwardableEmailRawMime(input.message, prepared.rawMime),
				prepared,
			)
		}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
	)
	if (attempt3._tag === 'Failure') {
		const error = attempt3.failure
		const reason =
			error instanceof Error ? error.message : 'Failed to parse inbound email.'
		const transitioned = yield* markSystemInboundDeliveryRejected({
			db: input.env.APP_DB,
			delivery: claimedDelivery,
			reason,
		}).pipe(
			Effect.catch((transitionError: unknown) =>
				Effect.gen(function* () {
					warnRejectionAuditWriteFailed(transitionError)
					return yield* Effect.fail(transitionError)
				}),
			),
		)
		if (transitioned) input.message.setReject(reason)
		if (!transitioned) return
		yield* recordReceiveUsage({ outcome: 'error' })
		return
	}
	const parsed = attempt3.success
	const storageClaim = yield* claimSystemInboundDeliveryStorage({
		db: input.env.APP_DB,
		delivery: claimedDelivery,
		expectedAttachmentCount: parsed.attachments.length,
		usageStartedAt: new Date(receiveStartedAtMs).toISOString(),
	})
	if (!storageClaim.claimed) {
		if (storageClaim.delivery?.state === 'received') return
		return yield* Effect.fail(
			new RetryableInboundStorageError(
				'Inbound delivery is already being stored; retry the stable delivery.',
			),
		)
	}
	if (!storageClaim.delivery) {
		return yield* Effect.fail(
			new RetryableInboundStorageError(
				'Inbound delivery storage lease disappeared after it was claimed.',
			),
		)
	}
	const storageDelivery = storageClaim.delivery
	const attempt4 = yield* Effect.result(
		Effect.gen(function* () {
			return yield* storeIdempotentSystemInboundEmail({
				db: input.env.APP_DB,
				blobs: input.env.EMAIL_BLOBS,
				delivery: storageDelivery,
				parsed,
				subjectNormalized: normalizeSubject(parsed.subject),
				now: new Date(yield* Clock.currentTimeMillis).toISOString(),
			})
		}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
	)
	if (attempt4._tag === 'Failure') {
		const error = attempt4.failure
		yield* releaseSystemInboundDeliveryStorage({
			db: input.env.APP_DB,
			delivery: storageDelivery,
		}).pipe(
			Effect.catch((releaseError) =>
				Effect.sync(() => {
					console.error(
						'inbound-email-storage-lease-release-failed',
						storageDelivery.deliveryId,
						releaseError,
					)
				}),
			),
		)
		return yield* Effect.fail(error)
	}
	const storedResult = attempt4.success
	if (!storedResult.wonFinalization) return
	yield* Effect.gen(function* () {
		const outboundArg0 = yield* Clock.currentTimeMillis
		return yield* legacy(
			'system-inbound-email.handleSystemInboundEmail.scheduleInboundDeliveryEffects',
			() =>
				scheduleInboundDeliveryEffects({
					env: input.env,
					userId: systemEmailOwnerId,
					deliveryId: storedResult.finalizedDelivery.deliveryId,
					expectedFinalizationToken:
						storedResult.finalizedDelivery.finalizationToken,
					durationMs: outboundArg0 - receiveStartedAtMs,
					ctx: input.ctx,
					logLabel: 'System inbound email effect dispatch failed',
				}),
		)
	})
})
