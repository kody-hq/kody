import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { isSystemEmailOwner } from './email-owner.ts'
import { mailboxRpc, type MailboxEnv } from './mailbox-client.ts'
import {
	mailboxAttachmentToEmailAttachmentRecord,
	mailboxMessageToEmailMessageRecord,
} from './mailbox-record-mappers.ts'
import type {
	MailboxBlobReferencePage,
	MailboxCountMessagesInput,
	MailboxCountResult,
	MailboxExportResult,
} from './mailbox-types.ts'
import {
	countSystemEmailMessages,
	getSystemEmailMessageById,
	listSystemEmailAttachments,
} from './system-email-graph-store.ts'
import type { EmailAttachmentRecord, EmailMessageRecord } from './types.ts'

/**
 * Internal product-reader chokepoint.
 *
 * USER metadata is authoritative in Mailbox and fails closed when its binding
 * or RPC is unavailable. The reserved `system:email` owner remains explicitly
 * D1-only. There is deliberately no feature flag or D1 fallback here.
 */
export type MailboxInternalReadEnv = MailboxEnv & {
	APP_DB: D1Database
}

function assertUserOwner(ownerId: OwnerId) {
	if (isSystemEmailOwner(ownerId)) {
		throw new Error('system:email has no Mailbox Durable Object.')
	}
}

export const getInternalEmailMessageById = Effect.fn(
	'mailbox-internal-read.getInternalEmailMessageById',
)(function* (input: {
	env: MailboxInternalReadEnv
	ownerId: OwnerId
	messageId: string
}): Effect.fn.Return<EmailMessageRecord | null, unknown> {
	if (isSystemEmailOwner(input.ownerId)) {
		return yield* legacy('getSystemEmailMessageById', () =>
			getSystemEmailMessageById({
				db: input.env.APP_DB,
				messageId: input.messageId,
			}),
		)
	}
	const message = yield* durableObject(
		'mailbox-internal-read.getInternalEmailMessageById.mailbox-getMessage',
		() =>
			mailboxRpc({
				env: input.env,
				userId: input.ownerId,
			}).getMessage({ messageId: input.messageId }),
	).pipe(Effect.mapError(outboundCause))
	return message
		? mailboxMessageToEmailMessageRecord(message, input.ownerId)
		: null
})

export const listInternalEmailAttachmentsForMessage = Effect.fn(
	'mailbox-internal-read.listInternalEmailAttachmentsForMessage',
)(function* (input: {
	env: MailboxInternalReadEnv
	ownerId: OwnerId
	messageId: string
}): Effect.fn.Return<Array<EmailAttachmentRecord>, unknown> {
	if (isSystemEmailOwner(input.ownerId)) {
		return yield* legacy('listSystemEmailAttachments', () =>
			listSystemEmailAttachments({
				db: input.env.APP_DB,
				messageId: input.messageId,
			}),
		)
	}
	const attachments = yield* durableObject(
		'mailbox-internal-read.listInternalEmailAttachmentsForMessage.mailbox-listAttachmentsForMessage',
		() =>
			mailboxRpc({
				env: input.env,
				userId: input.ownerId,
			}).listAttachmentsForMessage({ messageId: input.messageId }),
	).pipe(Effect.mapError(outboundCause))
	return attachments.map(mailboxAttachmentToEmailAttachmentRecord)
})

export const countInternalEmailMessages = Effect.fn(
	'mailbox-internal-read.countInternalEmailMessages',
)(function* (input: {
	env: MailboxInternalReadEnv
	ownerId: OwnerId
}): Effect.fn.Return<number, unknown> {
	if (isSystemEmailOwner(input.ownerId)) {
		return yield* countInternalSystemEmailMessages({ env: input.env })
	}
	return yield* countInternalUserEmailMessages(input)
})

export const countInternalUserEmailMessages = Effect.fn(
	'mailbox-internal-read.countInternalUserEmailMessages',
)(function* (input: {
	env: MailboxEnv
	ownerId: OwnerId
	/** Optional count filters (direction, classification, ...). */
	filters?: MailboxCountMessagesInput
}): Effect.fn.Return<number, unknown> {
	assertUserOwner(input.ownerId)
	const { total } = yield* durableObject(
		'mailbox-internal-read.countInternalUserEmailMessages.mailbox-countMessages',
		() =>
			mailboxRpc({
				env: input.env,
				userId: input.ownerId,
			}).countMessages(input.filters ?? {}),
	).pipe(Effect.mapError(outboundCause))
	return total
})

export const countInternalSystemEmailMessages = Effect.fn(
	'mailbox-internal-read.countInternalSystemEmailMessages',
)(function* (input: {
	env: { APP_DB: D1Database }
}): Effect.fn.Return<number, unknown> {
	return yield* legacy('countSystemEmailMessages', () =>
		countSystemEmailMessages({
			db: input.env.APP_DB,
		}),
	)
})

export const exportInternalUserMailbox = Effect.fn(
	'mailbox-internal-read.exportInternalUserMailbox',
)(function* (input: {
	env: MailboxEnv
	ownerId: OwnerId
	pageSize?: number
	startAfter?: string | null
}): Effect.fn.Return<MailboxExportResult, unknown> {
	assertUserOwner(input.ownerId)
	return yield* durableObject(
		'mailbox-internal-read.exportInternalUserMailbox.mailbox-exportMailbox',
		() =>
			mailboxRpc({
				env: input.env,
				userId: input.ownerId,
			}).exportMailbox({
				pageSize: input.pageSize,
				startAfter: input.startAfter,
			}),
	).pipe(Effect.mapError(outboundCause))
})

export const countInternalUserMailboxRows = Effect.fn(
	'mailbox-internal-read.countInternalUserMailboxRows',
)(function* (input: {
	env: MailboxEnv
	ownerId: OwnerId
}): Effect.fn.Return<MailboxCountResult, unknown> {
	assertUserOwner(input.ownerId)
	return yield* durableObject(
		'mailbox-internal-read.countInternalUserMailboxRows.mailbox-countMailbox',
		() =>
			mailboxRpc({
				env: input.env,
				userId: input.ownerId,
			}).countMailbox(),
	).pipe(Effect.mapError(outboundCause))
})

export const listInternalUserEmailBlobReferences = Effect.fn(
	'mailbox-internal-read.listInternalUserEmailBlobReferences',
)(function* (input: {
	env: MailboxEnv
	ownerId: OwnerId
	pageSize?: number
	startAfter?: string | null
}): Effect.fn.Return<MailboxBlobReferencePage, unknown> {
	assertUserOwner(input.ownerId)
	return yield* durableObject(
		'mailbox-internal-read.listInternalUserEmailBlobReferences.mailbox-listBlobReferences',
		() =>
			mailboxRpc({
				env: input.env,
				userId: input.ownerId,
			}).listBlobReferences({
				pageSize: input.pageSize,
				startAfter: input.startAfter,
			}),
	).pipe(Effect.mapError(outboundCause))
})
