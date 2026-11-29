import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import { systemEmailOwnerId } from './email-owner.ts'
import {
	putEmailRawMime,
	RetryableInboundStorageError,
} from './email-raw-mime-store.ts'
import { resolveInboundEmailClassification } from './inbound-classification.ts'
import type { InboundDelivery } from './inbound-delivery.ts'
import {
	getSystemInboundDelivery,
	markSystemInboundDeliveryReceived,
} from './system-inbound-delivery-store.ts'
import {
	createSystemEmailThread,
	findSystemEmailThreadForInboundMessage,
	getSystemEmailMessageById,
	insertSystemEmailAttachments,
	insertSystemEmailMessage,
	listSystemEmailAttachments,
	touchSystemEmailThread,
} from './system-email-graph-store.ts'
import type { EmailAttachmentRecord, ParsedInboundEmail } from './types.ts'

export const storeIdempotentSystemInboundEmail = Effect.fn(
	'system-email-service.storeIdempotentSystemInboundEmail',
)(function* (input: {
	db: D1Database
	blobs: R2Bucket
	delivery: Omit<InboundDelivery, 'userId'>
	parsed: ParsedInboundEmail
	subjectNormalized: string
	now: string
}) {
	const delivery: InboundDelivery = {
		...input.delivery,
		userId: systemEmailOwnerId,
	}
	const { parsed } = input
	if (!delivery.storageLease) {
		return yield* Effect.fail(
			new RetryableInboundStorageError(
				'Inbound delivery storage requires an active lease.',
			),
		)
	}
	const inboundDeliveryFence = {
		deliveryId: delivery.deliveryId,
		storageLease: delivery.storageLease,
	}
	yield* legacy(
		'system-email-service.storeIdempotentSystemInboundEmail.putEmailRawMime',
		() =>
			putEmailRawMime({
				blobs: input.blobs,
				userId: systemEmailOwnerId,
				messageId: delivery.messageId,
				rawMime: parsed.rawMime,
			}),
	)

	let stored = yield* getSystemEmailMessageById({
		db: input.db,
		messageId: delivery.messageId,
	})
	if (!stored) {
		let thread = yield* findSystemEmailThreadForInboundMessage({
			db: input.db,
			inboxId: delivery.inboxId,
			references: parsed.references,
			inReplyToHeader: parsed.inReplyTo,
		})
		if (!thread) {
			thread = yield* createSystemEmailThread({
				db: input.db,
				id: delivery.threadId,
				inboxId: delivery.inboxId,
				subjectNormalized: input.subjectNormalized,
				rootMessageIdHeader: parsed.messageId,
				lastMessageAt: input.now,
				ignoreConflict: true,
				inboundDeliveryFence,
			})
		}
		const { classification, classificationReason } = yield* legacy(
			'system-email-service.storeIdempotentSystemInboundEmail.resolveInboundEmailClassification',
			() =>
				resolveInboundEmailClassification({
					db: input.db,
					userId: systemEmailOwnerId,
					fromAddress: parsed.headerFrom,
					envelopeFrom: parsed.envelopeFrom,
					authResults: parsed.authResults,
				}),
		)
		const attempt1 = yield* Effect.result(
			Effect.gen(function* () {
				return yield* insertSystemEmailMessage({
					db: input.db,
					inboundDeliveryFence,
					message: {
						id: delivery.messageId,
						inboxId: delivery.inboxId,
						threadId: thread.id,
						senderIdentityId: null,
						fromAddress: parsed.headerFrom,
						envelopeFrom: parsed.envelopeFrom,
						toAddresses: parsed.to.map((entry) => entry.address),
						ccAddresses: parsed.cc.map((entry) => entry.address),
						bccAddresses: parsed.bcc.map((entry) => entry.address),
						replyToAddresses: parsed.replyTo.map((entry) => entry.address),
						subject: parsed.subject,
						messageIdHeader: parsed.messageId,
						inReplyToHeader: parsed.inReplyTo,
						references: parsed.references,
						headers: parsed.headers,
						authResults: parsed.authResults,
						textBody: parsed.textBody,
						htmlBody: parsed.htmlBody,
						rawMimeKey: delivery.rawMimeKey,
						rawSize: parsed.rawSize,
						processingStatus: 'stored',
						classification,
						classificationReason,
						error: null,
						receivedAt: input.now,
						sentAt: null,
					},
				})
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt1._tag === 'Failure') {
			const error = attempt1.failure
			stored = yield* getSystemEmailMessageById({
				db: input.db,
				messageId: delivery.messageId,
			}).pipe(Effect.catch(() => Effect.sync(() => null)))
			if (!stored) {
				return yield* Effect.fail(
					new RetryableInboundStorageError(
						'Failed to commit inbound email message; the stable delivery will be retried.',
						error,
					),
				)
			}
		} else {
			stored = attempt1.success
		}
	}

	let storedAttachments: Array<EmailAttachmentRecord> | null | undefined
	const attempt2 = yield* Effect.result(
		Effect.gen(function* () {
			yield* insertSystemEmailAttachments({
				db: input.db,
				messageId: delivery.messageId,
				ignoreConflicts: true,
				inboundDeliveryFence,
				attachments: parsed.attachments.map((attachment, index) => ({
					id: `${delivery.messageId}:attachment:${index}`,
					filename: attachment.filename,
					contentType: attachment.contentType,
					contentId: attachment.contentId,
					disposition: attachment.disposition,
					size: attachment.size,
					storageKind: attachment.storageKind ?? 'raw-mime',
					storageKey: null,
				})),
			})
		}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
	)
	if (attempt2._tag === 'Failure') {
		const error = attempt2.failure
		storedAttachments = yield* listSystemEmailAttachments({
			db: input.db,
			messageId: delivery.messageId,
		}).pipe(Effect.catch(() => Effect.sync(() => null)))
		if (storedAttachments?.length !== parsed.attachments.length) {
			return yield* Effect.fail(
				new RetryableInboundStorageError(
					'Failed to commit inbound email attachments; the stable delivery will be retried.',
					error,
				),
			)
		}
	}
	storedAttachments ??= yield* listSystemEmailAttachments({
		db: input.db,
		messageId: delivery.messageId,
	}).pipe(
		Effect.mapError(
			(error) =>
				new RetryableInboundStorageError(
					'Failed to verify inbound email attachments; the stable delivery will be retried.',
					error,
				),
		),
	)
	if (storedAttachments.length !== parsed.attachments.length) {
		return yield* Effect.fail(
			new RetryableInboundStorageError(
				'Inbound email attachment commit was incomplete; the stable delivery will be retried.',
			),
		)
	}

	const finalization = {
		delivery,
		usageDurationMs: delivery.usageStartedAt
			? (yield* Clock.currentTimeMillis) - Date.parse(delivery.usageStartedAt)
			: 0,
		usageMonth: (stored.receivedAt ?? stored.createdAt).slice(0, 7),
		usageBytes: stored.rawSize ?? 0,
	}
	const attempt3 = yield* Effect.result(
		markSystemInboundDeliveryReceived({
			db: input.db,
			...finalization,
		}).pipe(Effect.catchDefect(Effect.fail)),
	)
	let finalizedDelivery: InboundDelivery
	if (attempt3._tag === 'Failure') {
		const error = attempt3.failure
		const committed = yield* getSystemInboundDelivery({
			db: input.db,
			deliveryId: delivery.deliveryId,
		}).pipe(Effect.catch(() => Effect.sync(() => null)))
		if (committed?.state !== 'received') {
			return yield* Effect.fail(
				new RetryableInboundStorageError(
					'Failed to finalize the inbound delivery ledger; the stable delivery will be retried.',
					error,
				),
			)
		}
		finalizedDelivery = committed
	} else {
		finalizedDelivery = attempt3.success
	}
	const storedMessage = stored
	const attempt4 = yield* Effect.result(
		Effect.gen(function* () {
			if (storedMessage.threadId) {
				yield* touchSystemEmailThread({
					db: input.db,
					threadId: storedMessage.threadId,
					lastMessageAt: input.now,
				})
			}
		}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
	)
	if (attempt4._tag === 'Failure') {
		const error = attempt4.failure
		console.error(
			'inbound-email-post-commit-bookkeeping-failed',
			stored.id,
			error,
		)
	}
	return {
		message: stored,
		finalizedDelivery,
		wonFinalization:
			finalizedDelivery.finalizationToken === delivery.storageLease,
	}
})
