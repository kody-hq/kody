import * as Effect from 'effect/Effect'
import {
	outboundCause,
	durableObject,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { mailboxRpc, type MailboxEnv } from './mailbox-client.ts'
import {
	mailboxAttachmentToEmailAttachmentRecord,
	mailboxDeliveryEventToEmailDeliveryEventRecord,
	mailboxMessageToEmailMessageRecord,
} from './mailbox-record-mappers.ts'
import { loadEmailAttachmentContent, loadRawMime } from './service.ts'
import type {
	EmailAttachmentRecord,
	EmailClassification,
	EmailDeliveryEventRecord,
	EmailDeliveryEventType,
	EmailDeliveryStatus,
	EmailDirection,
	EmailMessageRecord,
	EmailMessageView,
	EmailProcessingStatus,
} from './types.ts'

export type OwnerEmailReaderEnv = MailboxEnv & {
	EMAIL_BLOBS?: R2Bucket
}

type OwnerReadBase = {
	env: OwnerEmailReaderEnv
	ownerId: OwnerId
}

function ownerMailbox(input: OwnerReadBase) {
	return mailboxRpc({ env: input.env, userId: input.ownerId })
}

export const getOwnerEmailMessageById = Effect.fn(
	'owner-email-reader.getOwnerEmailMessageById',
)(function* (input: OwnerReadBase & { messageId: string }) {
	const message = yield* durableObject(
		'owner-email-reader.getOwnerEmailMessageById.getMessage',
		() =>
			ownerMailbox(input).getMessage({
				messageId: input.messageId,
			}),
	).pipe(Effect.mapError(outboundCause))
	return (
		message ? mailboxMessageToEmailMessageRecord(message, input.ownerId) : null
	) satisfies EmailMessageRecord | null
})

export const listOwnerEmailMessages = Effect.fn(
	'owner-email-reader.listOwnerEmailMessages',
)(function* (
	input: OwnerReadBase & {
		inboxId?: string | null
		inboxIds?: ReadonlyArray<string> | null
		direction?: EmailDirection | null
		processingStatus?: EmailProcessingStatus | null
		deliveryStatus?: EmailDeliveryStatus | null
		classification?: EmailClassification | null
		view?: EmailMessageView | null
		limit: number
	},
) {
	const listed = yield* durableObject(
		'owner-email-reader.listOwnerEmailMessages.listMessages',
		() =>
			ownerMailbox(input).listMessages({
				inboxId: input.inboxId,
				inboxIds: input.inboxIds,
				direction: input.direction,
				processingStatus: input.processingStatus,
				deliveryStatus: input.deliveryStatus,
				classification: input.classification,
				view: input.view,
				limit: input.limit,
			}),
	).pipe(Effect.mapError(outboundCause))
	return listed.messages.map((message) =>
		mailboxMessageToEmailMessageRecord(message, input.ownerId),
	) satisfies Array<EmailMessageRecord>
})

export const searchOwnerEmailMessages = Effect.fn(
	'owner-email-reader.searchOwnerEmailMessages',
)(function* (
	input: OwnerReadBase & {
		query: string
		inboxId?: string | null
		inboxIds?: ReadonlyArray<string> | null
		direction?: EmailDirection | null
		processingStatus?: EmailProcessingStatus | null
		deliveryStatus?: EmailDeliveryStatus | null
		classification?: EmailClassification | null
		view?: EmailMessageView | null
		limit: number
	},
) {
	const searched = yield* durableObject(
		'owner-email-reader.searchOwnerEmailMessages.searchMessages',
		() =>
			ownerMailbox(input).searchMessages({
				query: input.query,
				inboxId: input.inboxId,
				inboxIds: input.inboxIds,
				direction: input.direction,
				processingStatus: input.processingStatus,
				deliveryStatus: input.deliveryStatus,
				classification: input.classification,
				view: input.view,
				limit: input.limit,
			}),
	).pipe(Effect.mapError(outboundCause))
	return searched.messages.map((message) =>
		mailboxMessageToEmailMessageRecord(message, input.ownerId),
	) satisfies Array<EmailMessageRecord>
})

export const listOwnerEmailMessagesPage = Effect.fn(
	'owner-email-reader.listOwnerEmailMessagesPage',
)(function* (
	input: OwnerReadBase & {
		query: string
		view: EmailMessageView
		inboxIds?: ReadonlyArray<string> | null
		pageSize: number
		offset: number
	},
) {
	const mailbox = ownerMailbox(input)
	const filters = {
		view: input.view,
		query: input.query || null,
		inboxIds: input.inboxIds,
	}
	const [{ total }, listed] = yield* Effect.all(
		[
			durableObject(
				'owner-email-reader.listOwnerEmailMessagesPage.countMessages',
				() => mailbox.countMessages(filters),
			).pipe(Effect.mapError(outboundCause)),
			durableObject(
				'owner-email-reader.listOwnerEmailMessagesPage.listMessages',
				() =>
					input.query
						? mailbox.searchMessages({
								query: input.query,
								view: input.view,
								inboxIds: input.inboxIds,
								limit: input.pageSize,
								offset: input.offset,
							})
						: mailbox.listMessages({
								view: input.view,
								inboxIds: input.inboxIds,
								limit: input.pageSize,
								offset: input.offset,
							}),
			).pipe(Effect.mapError(outboundCause)),
		],
		{ concurrency: 'unbounded' },
	)
	return {
		total,
		messages: listed.messages.map((message) =>
			mailboxMessageToEmailMessageRecord(message, input.ownerId),
		),
	} satisfies { total: number; messages: Array<EmailMessageRecord> }
})

export const listOwnerEmailAttachmentsForMessage = Effect.fn(
	'owner-email-reader.listOwnerEmailAttachmentsForMessage',
)(function* (input: OwnerReadBase & { messageId: string }) {
	const attachments = yield* durableObject(
		'owner-email-reader.listOwnerEmailAttachmentsForMessage.listAttachmentsForMessage',
		() =>
			ownerMailbox(input).listAttachmentsForMessage({
				messageId: input.messageId,
			}),
	).pipe(Effect.mapError(outboundCause))
	return attachments.map(
		mailboxAttachmentToEmailAttachmentRecord,
	) satisfies Array<EmailAttachmentRecord>
})

export const getOwnerEmailAttachmentRecordById = Effect.fn(
	'owner-email-reader.getOwnerEmailAttachmentRecordById',
)(function* (input: OwnerReadBase & { attachmentId: string }) {
	const attachment = yield* durableObject(
		'owner-email-reader.getOwnerEmailAttachmentRecordById.getAttachment',
		() =>
			ownerMailbox(input).getAttachment({
				attachmentId: input.attachmentId,
			}),
	).pipe(Effect.mapError(outboundCause))
	return (
		attachment ? mailboxAttachmentToEmailAttachmentRecord(attachment) : null
	) satisfies EmailAttachmentRecord | null
})

export const getOwnerEmailAttachmentById = Effect.fn(
	'owner-email-reader.getOwnerEmailAttachmentById',
)(function* (
	input: OwnerReadBase & {
		blobs: R2Bucket
		attachmentId: string
	},
) {
	const attachment = yield* getOwnerEmailAttachmentRecordById(input)
	if (!attachment) return null
	const message = yield* getOwnerEmailMessageById({
		...input,
		messageId: attachment.messageId,
	})
	return yield* loadEmailAttachmentContent({
		blobs: input.blobs,
		attachment,
		message,
	})
})

export const listOwnerEmailDeliveryEvents = Effect.fn(
	'owner-email-reader.listOwnerEmailDeliveryEvents',
)(function* (
	input: OwnerReadBase & {
		messageId?: string | null
		eventType?: EmailDeliveryEventType | null
		limit: number
	},
) {
	const events = yield* durableObject(
		'owner-email-reader.listOwnerEmailDeliveryEvents.listDeliveryEvents',
		() =>
			ownerMailbox(input).listDeliveryEvents({
				messageId: input.messageId,
				eventType: input.eventType,
				limit: input.limit,
			}),
	).pipe(Effect.mapError(outboundCause))
	return events.map((event) =>
		mailboxDeliveryEventToEmailDeliveryEventRecord(event, input.ownerId),
	) satisfies Array<EmailDeliveryEventRecord>
})

export const loadOwnerEmailRawMime = Effect.fn(
	'owner-email-reader.loadOwnerEmailRawMime',
)(function* (
	input: OwnerReadBase & {
		blobs: R2Bucket
		messageId: string
	},
) {
	const message = yield* getOwnerEmailMessageById(input)
	if (!message) return null satisfies string | null
	return (yield* loadRawMime({ blobs: input.blobs, message })) satisfies
		| string
		| null
})

export {
	mailboxAttachmentToEmailAttachmentRecord,
	mailboxMessageToEmailMessageRecord,
} from './mailbox-record-mappers.ts'
