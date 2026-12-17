import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import {
	personIdFromStored,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	accountSuspendedMessage,
	getAccountRestrictionsByStableUserId,
} from '#worker/account/account-suspension.ts'
import {
	emailVerificationRequiredMessage,
	isAccountEmailVerified,
} from '#worker/identity/email-verification-state.ts'
import { sendViaCloudflareEmailProvider } from './provider-send.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import { runD1WithRetry } from '#worker/d1-retry.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	assertWithinEntitlement,
	assertWithinStorageBytesEntitlement,
	consumeDailyEntitlement,
	estimateEntitlementStorageEntryBytes,
	refundDailyEntitlement,
} from '#worker/entitlements/service.ts'
import {
	billedOrgIdOf,
	type RequestContext,
} from '@kody-internal/shared/request-context.ts'
import {
	recordUsage,
	usageAttributionFieldsFromRequest,
} from '#worker/usage/record-usage.ts'
import { normalizeEmailAddress, splitEmailLocalPart } from './address.ts'
import { resolveAcceptableNotificationEmails } from './destinations.ts'
import { systemEmailOwnerId } from './email-owner.ts'
import { mailboxRpc, type MailboxEnv } from './mailbox-client.ts'
import { mailboxMessageToEmailMessageRecord } from './mailbox-record-mappers.ts'
import { QuarantinedInboundReplyError } from './quarantined-inbound-reply.ts'
import {
	replyAllStoredHeader,
	type MailboxAttachmentInput,
	type MailboxDeliveryEventInput,
	type MailboxMessageInput,
	type MailboxThreadInput,
} from './mailbox-types.ts'
import { emailOutboundPausedMessage } from './outbound-abuse.ts'
import { emailOutboundDeliveryPausedMessage } from './outbound-consecutive-failures.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	emailOutboundProviderCloudflare,
	upsertOutboundProviderIndexRow,
} from './outbound-provider-index.ts'
import {
	getAcceptedUserEmailDomains,
	resolveOwnedSenderAddress,
	resolveUserPlatformSender,
	type ResolvedPlatformSender,
} from './platform-address.ts'
import { assertUserEmailGraphAuthority } from './user-email-graph-authority.ts'
import {
	recordEmailReportingEvent,
	type EmailReportingEnv,
} from './reporting-events.ts'
import { emailAttachmentBlobKey } from './blob-keys.ts'
import {
	createKodyInboxAddressMatcher,
	deriveReplyAllRecipients,
	ownerAddedInboxToThread,
	ReplyAllNotAllowedError,
	ReplyAllThreadLimitError,
	replyAllThreadSendLimit,
	replyAllThreadWindowMs,
} from './reply-all.ts'
import {
	ensurePlatformSenderIdentity,
	listEmailInboxAddressesForUser,
} from './repo.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import type { EmailMessageRecord, EmailProcessingStatus } from './types.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	isDeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

type SendEmailEnv = Pick<
	Env,
	| 'APP_DB'
	| 'EMAIL'
	| 'EMAIL_BLOBS'
	| 'USAGE_EVENTS'
	| 'APP_BASE_URL'
	| 'USER_EMAIL_DOMAIN'
	| 'LEGACY_USER_EMAIL_DOMAINS'
	| 'CLOUDFLARE_ACCOUNT_ID'
	| 'CLOUDFLARE_API_BASE_URL'
	| 'CLOUDFLARE_API_TOKEN'
	| 'USER_METER'
	| 'MAILBOX'
	| 'EMAIL_EVENTS'
> &
	EmailReportingEnv &
	MailboxEnv

/**
 * Ceiling on the number of files per outbound message. Total size is
 * governed separately by the plan's email_message_bytes limit (and the
 * provider's own 5 MiB hard cap far above it).
 */
export const maxOutboundEmailAttachments = 10

/**
 * Hard ceiling on combined decoded attachment bytes, matching the
 * provider's 5 MiB message cap. Enforced from base64 string lengths
 * before any decoding so oversized inputs never allocate buffers;
 * plan-level email_message_bytes still applies afterwards.
 */
export const maxOutboundEmailAttachmentTotalBytes = 5 * 1024 * 1024

type OutboundEmailAttachmentInput = {
	filename: string
	contentType: string
	/** Base64-encoded attachment bytes. */
	contentBase64: string
}

export type EmailSendInput = {
	env: SendEmailEnv
	/**
	 * Mailbox / personal-org owner: Durable Object names, sender-identity and
	 * inbox rows, UserMeter, and other org-keyed storage.
	 */
	userId: OwnerId
	/**
	 * Acting person for platform-sender resolution, email verification, and
	 * account restriction lookups (`users.stable_user_id`). Defaults to the
	 * same bytes as {@link userId} for legacy equal-id personal orgs.
	 * Permanent: legacy equal-id orgs stay keyed at their stable user id indefinitely (ADR 0063).
	 */
	actorPersonId?: PersonId
	/** MCP / Open API caller context when the send is user-initiated. */
	request?: RequestContext | null
	/**
	 * Acting user's account email (not the message from/to) when the caller
	 * context has one. Package runtime contexts may pass an empty string;
	 * the account is then resolved from the person stable id so the
	 * verified-account gate and entitlement plan lookup still bind.
	 */
	accountEmail: string
	subject: string
	text?: string | null
	html?: string | null
	/**
	 * Caller-chosen From: the acting person's platform address or a plus
	 * alias of it (`{username}+{tag}@<platform domain>`). Anything else is
	 * refused. Omitted: replies use the owned address the original was sent
	 * to, other sends use the base platform address.
	 */
	from?: string | null
	/**
	 * Defaults to the From address when From is a plus alias, so replies
	 * and reply-all stay on the alias.
	 */
	replyTo?: string | null
	inReplyToHeader?: string | null
	references?: Array<string>
	threadId?: string | null
	inboxId?: string | null
	attachments?: Array<OutboundEmailAttachmentInput>
} & (
	| {
			/**
			 * Notify-self policy (emailSend): only the acting user's
			 * verified email destinations may be addressed — never
			 * an outreach channel. Identity email always counts once the
			 * account email is verified.
			 */
			recipientPolicy: 'self'
			/** Defaults to the configured default destination. */
			to?: string | Array<string> | null
	  }
	| {
			/**
			 * Reply policy (emailReply): the recipient is derived from the
			 * stored inbound message; callers never supply it. A quarantined
			 * original is refused before quota or provider send.
			 */
			recipientPolicy: 'reply'
			replyToMessageId: string
			/**
			 * Reply to everyone on the stored message (its Reply-To or From,
			 * To, and Cc, minus this inbox). Allowed only on threads the owner
			 * put the inbox on; capped per thread. Callers may only drop
			 * recipients, never add them, and Bcc is never sent.
			 */
			replyAll?: { dropRecipients?: Array<string> } | null
	  }
)

export type EmailSendResult = {
	message: EmailMessageRecord
	providerMessageId: string | null
	status: EmailProcessingStatus
	error: string | null
}

/**
 * Provider accepted the send, but Mailbox terminal persistence failed after
 * bounded retries. The message must not be marked `failed` or resent.
 */
class OutboundEmailPersistenceError extends Error {
	override name = 'OutboundEmailPersistenceError'
	readonly messageId: string
	readonly providerMessageId: string | null
	constructor(input: {
		messageId: string
		providerMessageId: string | null
		cause?: unknown
	}) {
		super(
			`Provider accepted outbound email ${input.messageId} (providerMessageId=${input.providerMessageId ?? 'null'}) but terminal persistence failed after retries. Do not resend; repair Mailbox/index state for this message.`,
			{ cause: input.cause },
		)
		this.messageId = input.messageId
		this.providerMessageId = input.providerMessageId
	}
}

async function resolveSelfRecipients(input: {
	db: D1Database
	stableUserId: string
	to: string | Array<string> | null | undefined
	accountEmail: string
}) {
	const { acceptable, defaultEmail } =
		await resolveAcceptableNotificationEmails({
			db: input.db,
			stableUserId: input.stableUserId,
			accountEmail: input.accountEmail,
		})
	const values =
		input.to == null ? [] : Array.isArray(input.to) ? input.to : [input.to]
	if (values.length === 0) {
		return [defaultEmail]
	}
	const normalized = values.map((value) => {
		const address = normalizeEmailAddress(value)
		if (!address) {
			// Caller-supplied address that does not parse — keep it off Sentry.
			throw new McpCallerError(`Invalid recipient email address: ${value}`, {
				code: 'email_recipient_invalid',
			})
		}
		return address
	})
	const unique: Array<string> = []
	for (const address of normalized) {
		if (!unique.includes(address)) unique.push(address)
	}
	const disallowed = unique.filter((value) => !acceptable.has(value))
	if (disallowed.length > 0) {
		// emailSend is notify-self only; agents often pass a third-party
		// address by mistake. That is a routine caller correction (use
		// emailReply or add a verified destination), not a platform defect
		// — keep it off Sentry.
		throw new McpCallerError(
			`emailSend only delivers to your verified email destinations. Not on the list: ${disallowed.join(', ')}. Add and verify addresses on the email inbox page, or use emailReply to answer stored inbound messages.`,
			{ code: 'email_destination_unverified' },
		)
	}
	return unique
}

function resolveRequestedSender(input: {
	requested: string
	sender: ResolvedPlatformSender
	acceptedDomains: ReadonlyArray<string>
}) {
	const owned = resolveOwnedSenderAddress({
		address: input.requested,
		sender: input.sender,
		acceptedDomains: input.acceptedDomains,
	})
	if (!owned) {
		// A caller asking for an address it does not own is a routine
		// correction, not a platform defect; keep it off Sentry.
		throw new McpCallerError(
			`Cannot send from ${input.requested}. Email can only be sent from your platform address ${input.sender.from} or a plus alias of it such as ${input.sender.username}+tag@${input.sender.domain} (tag: letters, digits, ".", "_", "-").`,
			{ code: 'email_sender_not_owned' },
		)
	}
	return owned
}

/**
 * The owned address the original was delivered to, so a reply to
 * `{username}+tag@` comes back from `{username}+tag@` and the thread stays
 * on the alias. The envelope recipient is stored first in `toAddresses`.
 */
function deriveReplySender(input: {
	original: EmailMessageRecord
	sender: ResolvedPlatformSender
	acceptedDomains: ReadonlyArray<string>
}) {
	for (const candidate of [
		...input.original.toAddresses,
		...input.original.ccAddresses,
	]) {
		if (typeof candidate !== 'string') continue
		const owned = resolveOwnedSenderAddress({
			address: candidate,
			sender: input.sender,
			acceptedDomains: input.acceptedDomains,
		})
		if (owned) return owned
	}
	return input.sender.from
}

function deriveReplyRecipient(original: EmailMessageRecord) {
	const candidates = [
		...original.replyToAddresses,
		original.fromAddress,
		original.envelopeFrom,
	]
	for (const candidate of candidates) {
		if (typeof candidate !== 'string') continue
		const address = normalizeEmailAddress(candidate)
		if (address) return address
	}
	throw new Error('Original message has no reply address.')
}

async function resolveReplyAllRecipients(input: {
	env: SendEmailEnv
	mailbox: ReturnType<typeof mailboxRpc>
	ownerId: OwnerId
	actorPersonId: PersonId
	sender: ResolvedPlatformSender
	acceptedDomains: ReadonlyArray<string>
	original: EmailMessageRecord
	dropRecipients: Array<string>
}) {
	const threadId = input.original.threadId
	if (!threadId) throw new ReplyAllNotAllowedError()
	const mailboxHandles = await loadMailboxHandles({
		db: input.env.APP_DB,
		ownerId: input.ownerId,
	})
	const acceptedDomains = [input.sender.domain, ...input.acceptedDomains]
	// Only this mailbox's own handles prove the owner put the inbox on the
	// thread. The actor's personal address (a team inbox's member) does not.
	const isMailboxAddress = createKodyInboxAddressMatcher({
		handles: mailboxHandles,
		acceptedDomains,
	})
	// Recipients also drop the actor's own platform address, so a reply-all
	// never mails Kody back.
	const isKodyInboxAddress = createKodyInboxAddressMatcher({
		handles: [...mailboxHandles, input.sender.username],
		acceptedDomains,
	})
	const { acceptable: ownerAddresses } =
		await resolveAcceptableNotificationEmails({
			db: input.env.APP_DB,
			stableUserId: input.actorPersonId,
			accountEmail: input.sender.accountEmail,
		})
	let cursor: string | null = null
	let allowed = false
	do {
		const page: Awaited<ReturnType<typeof input.mailbox.listMessages>> =
			await input.mailbox.listMessages({
				threadId,
				direction: 'inbound',
				limit: 500,
				cursor,
			})
		const threadMessages = page.messages.map((record) =>
			mailboxMessageToEmailMessageRecord(record, input.ownerId),
		)
		if (
			ownerAddedInboxToThread({
				threadMessages,
				ownerAddresses,
				isKodyInboxAddress: isMailboxAddress,
			})
		) {
			allowed = true
			break
		}
		cursor = page.nextCursor
	} while (cursor)
	if (!allowed) throw new ReplyAllNotAllowedError()
	return deriveReplyAllRecipients({
		original: input.original,
		isKodyInboxAddress,
		dropRecipients: input.dropRecipients,
	})
}

/**
 * Handles that route inbound mail to this mailbox: claimed handles, the org
 * slug, and the local parts of its inbox address rows.
 */
async function loadMailboxHandles(input: { db: D1Database; ownerId: OwnerId }) {
	const [org, claimed, inboxAddresses] = await Promise.all([
		input.db
			.prepare(`SELECT slug FROM orgs WHERE id = ?${andLiveDeletedAtSql()}`)
			.bind(input.ownerId)
			.first<{ slug: string | null }>(),
		input.db
			.prepare(`SELECT handle FROM handles WHERE org_id = ?`)
			.bind(input.ownerId)
			.all<{ handle: string }>(),
		listEmailInboxAddressesForUser({ db: input.db, userId: input.ownerId }),
	])
	return [
		org?.slug ?? '',
		...(claimed.results ?? []).map((row) => row.handle),
		...inboxAddresses.map(
			(row) => splitEmailLocalPart(row.localPart.toLowerCase()).base,
		),
	].filter(Boolean)
}

function buildStoredHeaders(input: {
	messageId: string
	inReplyTo?: string | null
	references?: Array<string>
	replyAll?: boolean
}) {
	const headers: Record<string, string> = {
		'Message-ID': input.messageId,
		'X-Kody-Email-Message-Id': input.messageId,
	}
	if (input.replyAll) headers[replyAllStoredHeader] = '1'
	if (input.inReplyTo) headers['In-Reply-To'] = input.inReplyTo
	if (input.references && input.references.length > 0) {
		headers['References'] = input.references.join(' ')
	}
	return headers
}

const cloudflareSendAllowedHeaders = new Set(['in-reply-to', 'references'])

function buildProviderHeaders(headers: Record<string, string>) {
	return Object.fromEntries(
		Object.entries(headers).filter(([name]) =>
			cloudflareSendAllowedHeaders.has(name.toLowerCase()),
		),
	)
}

function isUnsafeOutboundAttachmentFilename(filename: string) {
	return (
		filename === '.' ||
		filename === '..' ||
		filename.includes('/') ||
		filename.includes('\\') ||
		filename.includes('\0')
	)
}

type PreparedOutboundAttachment = {
	filename: string
	contentType: string
	bytes: Uint8Array
	contentBase64: string
}

function prepareOutboundAttachments(
	attachments: Array<OutboundEmailAttachmentInput> | undefined,
): Array<PreparedOutboundAttachment> {
	if (!attachments || attachments.length === 0) return []
	if (attachments.length > maxOutboundEmailAttachments) {
		throw new McpCallerError(
			`Outbound email supports at most ${maxOutboundEmailAttachments} attachments.`,
			{ code: 'email_attachment_count_limit' },
		)
	}
	// Base64 encodes 3 bytes per 4 characters, so the string length bounds
	// the decoded size without allocating anything.
	const estimatedTotalBytes = attachments.reduce(
		(total, attachment) =>
			total + Math.floor((attachment.contentBase64.trim().length * 3) / 4),
		0,
	)
	if (estimatedTotalBytes > maxOutboundEmailAttachmentTotalBytes) {
		throw new McpCallerError(
			`Outbound email attachments exceed the ${Math.floor(maxOutboundEmailAttachmentTotalBytes / (1024 * 1024))} MiB combined limit.`,
			{ code: 'email_attachment_size_limit' },
		)
	}
	return attachments.map((attachment) => {
		const filename = attachment.filename.trim()
		if (!filename)
			throw new McpCallerError('Attachment filename is required.', {
				code: 'email_attachment_filename_required',
			})
		if (isUnsafeOutboundAttachmentFilename(filename)) {
			throw new McpCallerError(
				`Attachment filename is not allowed: ${filename}`,
				{ code: 'email_attachment_filename_invalid' },
			)
		}
		const contentType = attachment.contentType.trim()
		if (!contentType) {
			throw new McpCallerError(
				`Attachment content type is required: ${filename}`,
				{ code: 'email_attachment_content_type_required' },
			)
		}
		const contentBase64 = attachment.contentBase64.trim()
		let bytes: Uint8Array
		try {
			bytes = base64ToBytes(contentBase64)
		} catch {
			throw new McpCallerError(
				`Attachment content must be valid base64: ${filename}`,
				{ code: 'email_attachment_content_invalid' },
			)
		}
		if (bytes.byteLength === 0) {
			throw new McpCallerError(`Attachment content is empty: ${filename}`, {
				code: 'email_attachment_content_required',
			})
		}
		return { filename, contentType, bytes, contentBase64 }
	})
}

/**
 * Persist outbound attachment bytes to R2 and prepare Mailbox metadata.
 * A failed blob put degrades that attachment to metadata-only
 * (storage_kind 'unavailable') rather than blocking the send — the provider
 * still receives the in-memory bytes.
 */
async function storeOutboundAttachments(input: {
	blobs: R2Bucket
	userId: OwnerId
	messageId: string
	attachments: Array<PreparedOutboundAttachment>
	now: string
}): Promise<Array<MailboxAttachmentInput>> {
	const rows: Array<MailboxAttachmentInput> = []
	for (const attachment of input.attachments) {
		const attachmentId = crypto.randomUUID()
		const storageKey = emailAttachmentBlobKey(
			input.userId,
			input.messageId,
			attachmentId,
		)
		let stored = false
		try {
			await withDeadline(
				{ label: 'blobs.put', timeoutMs: outboundTimeoutMs.r2 },
				() =>
					input.blobs.put(storageKey, attachment.bytes, {
						httpMetadata: { contentType: attachment.contentType },
					}),
			)
			stored = true
		} catch (error) {
			console.warn(
				'email-outbound-attachment-blob-put-failed',
				storageKey,
				error,
			)
		}
		rows.push({
			id: attachmentId,
			messageId: input.messageId,
			filename: attachment.filename,
			contentType: attachment.contentType,
			contentId: null,
			disposition: 'attachment',
			size: attachment.bytes.byteLength,
			storageKind: stored ? 'external' : 'unavailable',
			storageKey: stored ? storageKey : null,
			createdAt: input.now,
		})
	}
	return rows
}

async function requireStoredEmailMessage(input: {
	env: SendEmailEnv
	userId: OwnerId
	messageId: string
}) {
	const stored = await withDeadline(
		{
			label: 'mailbox.get_message',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() =>
			mailboxRpc({
				env: input.env,
				userId: input.userId,
			}).getMessage({ messageId: input.messageId }),
	)
	if (!stored) {
		throw new Error(
			`Email message disappeared after delivery update: ${input.messageId}`,
		)
	}
	return mailboxMessageToEmailMessageRecord(stored, input.userId)
}

function outboundEmailContentBytes(
	text: string | null,
	html: string | null,
	attachmentBytes = 0,
): number | undefined {
	if (!text && !html && attachmentBytes === 0) return undefined
	let bytes = attachmentBytes
	if (text) bytes += new TextEncoder().encode(text).byteLength
	if (html) bytes += new TextEncoder().encode(html).byteLength
	return bytes
}

function outboundDeliveryEvent(input: {
	id?: string
	messageId: string
	inboxId: string | null
	eventType: MailboxDeliveryEventInput['eventType']
	providerMessageId: string | null
	detail: Record<string, unknown>
	now: string
}): MailboxDeliveryEventInput {
	return {
		id: input.id ?? crypto.randomUUID(),
		messageId: input.messageId,
		inboxId: input.inboxId,
		eventType: input.eventType,
		provider: 'cloudflare-email',
		providerMessageId: input.providerMessageId,
		providerEventId: null,
		detailJson: JSON.stringify(input.detail),
		needsEffectReconcile: false,
		state: null,
		fingerprint: null,
		storageLease: null,
		storageLeaseAt: null,
		cleanupLease: null,
		cleanupLeaseAt: null,
		cleanupRetryAt: null,
		expectedAttachmentCount: null,
		finalizationToken: null,
		reconcileAfter: null,
		dedupeExpiresAt: null,
		usageEffectRecordedAt: null,
		usageEffectSuppressedAt: null,
		usageStartedAt: null,
		usageMonth: null,
		usageBytes: null,
		usageDurationMs: null,
		usageEffectRetryAt: null,
		usageEffectLease: null,
		usageEffectLeaseAt: null,
		subscriptionEffectState: null,
		subscriptionEffectLease: null,
		subscriptionEffectLeaseAt: null,
		subscriptionEffectRetryAt: null,
		subscriptionEffectAttemptCount: null,
		subscriptionEffectDeadLetterAt: null,
		subscriptionEffectLastError: null,
		createdAt: input.now,
		updatedAt: input.now,
	}
}

async function retryMailboxTerminal<T>(
	operation: () => Promise<T>,
): Promise<T> {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await operation()
		} catch (error) {
			if (attempt >= 2) throw error
			await new Promise<void>((resolve) =>
				setTimeout(resolve, 50 * 2 ** attempt),
			)
		}
	}
}

export async function sendOutboundEmail(
	unsafeInput: EmailSendInput,
): Promise<EmailSendResult> {
	if (unsafeInput.userId === systemEmailOwnerId) {
		throw new Error('System outbound email is unsupported.')
	}
	const actorPersonId =
		unsafeInput.actorPersonId ??
		personIdFromStored(unsafeInput.userId as string)
	const input: EmailSendInput = {
		...unsafeInput,
		actorPersonId,
		env: {
			...unsafeInput.env,
			APP_DB: unsafeInput.env.APP_DB,
		},
	}
	const write = async (): Promise<EmailSendResult> => {
		await assertUserEmailGraphAuthority({
			db: input.env.APP_DB,
			ownerId: input.userId,
		})
		const mailbox = mailboxRpc({ env: input.env, userId: input.userId })
		// The from address is always platform-assigned: {username}@<platform
		// domain> or a plus alias of it. There is no self-service sender
		// verification and no sending as another handle. The resolved
		// account email (recovered from the person stable id when the caller
		// context carried none, e.g. package subscription handlers) backs the
		// verified-account gate and the entitlement plan lookup so plan limits
		// can never be bypassed by an empty context email.
		const sender = await resolveUserPlatformSender({
			db: input.env.APP_DB,
			env: input.env,
			accountEmail: input.accountEmail,
			userId: actorPersonId,
		})
		const entitlementEmail = entitlementEmailForOwner(
			{
				user: {
					userId: actorPersonId,
					email: sender.accountEmail,
					personalOrgId: await loadPersonalOrgIdForPerson(
						input.env.APP_DB,
						actorPersonId,
					),
				},
			},
			input.userId,
		)
		const acceptedSenderDomains = getAcceptedUserEmailDomains(input.env)
		const requestedFrom =
			input.from == null
				? null
				: resolveRequestedSender({
						requested: input.from.trim(),
						sender,
						acceptedDomains: acceptedSenderDomains,
					})
		const accountEmailVerified = await isAccountEmailVerified({
			db: input.env.APP_DB,
			email: sender.accountEmail,
			stableUserId: actorPersonId,
		})
		if (!accountEmailVerified) {
			throw new McpCallerError(emailVerificationRequiredMessage, {
				code: 'email_verification_required',
			})
		}
		// Abuse gates: a suspended account cannot send at all, and an
		// account paused by the delivery-event abuse monitor (spam
		// complaints / repeated bounces) stays blocked until an admin
		// clears the pause. Both protect the shared platform sending
		// domain's reputation.
		const restrictions = await getAccountRestrictionsByStableUserId({
			db: input.env.APP_DB,
			stableUserId: actorPersonId,
		})
		if (restrictions?.suspendedAt) {
			throw new McpCallerError(accountSuspendedMessage, {
				code: 'email_account_suspended',
			})
		}
		if (restrictions?.emailOutboundPausedAt) {
			throw new McpCallerError(emailOutboundPausedMessage, {
				code: 'email_outbound_paused',
			})
		}
		// Delivery-event pauses (abuse + consecutive-failure) are written to
		// the mailbox owner org (`message.userId`). Gate on that owner —
		// `input.userId` — so team-mailbox pauses actually stop team sends and
		// match Account → Email resume for the selected org. Personal abuse
		// pause above still blocks the actor's own sends.
		const mailboxPauses = await input.env.APP_DB.prepare(
			`SELECT email_outbound_paused_at, email_outbound_delivery_paused_at
			 FROM orgs
			 WHERE id = ?${andLiveDeletedAtSql()}`,
		)
			.bind(input.userId)
			.first<{
				email_outbound_paused_at: string | null
				email_outbound_delivery_paused_at: string | null
			}>()
		if (mailboxPauses?.email_outbound_paused_at) {
			throw new McpCallerError(emailOutboundPausedMessage, {
				code: 'email_outbound_paused',
			})
		}
		if (mailboxPauses?.email_outbound_delivery_paused_at) {
			throw new McpCallerError(emailOutboundDeliveryPausedMessage, {
				code: 'email_outbound_delivery_paused',
			})
		}
		// Sends reference the platform-provisioned sender identity. It is
		// normally created alongside the default inbox at signup; ensuring it
		// here also covers accounts provisioned before the identity existed.
		const senderIdentity = await ensurePlatformSenderIdentity({
			db: input.env.APP_DB,
			userId: input.userId,
			email: sender.from,
			domain: sender.domain,
		})

		let original: EmailMessageRecord | null = null
		let to: Array<string>
		let cc: Array<string> = []
		let replyAll = false
		let from = requestedFrom ?? sender.from
		if (input.recipientPolicy === 'reply') {
			// The recipient is derived from the stored inbound message — callers
			// can never turn a reply into outreach.
			const replyOriginalRecord = await withDeadline(
				{
					label: 'mailbox.get_message',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					mailbox.getMessage({
						messageId: input.replyToMessageId,
					}),
			)
			const replyOriginal = replyOriginalRecord
				? mailboxMessageToEmailMessageRecord(replyOriginalRecord, input.userId)
				: null
			if (!replyOriginal || replyOriginal.direction !== 'inbound') {
				throw new McpCallerError('Replying requires a stored inbound message.')
			}
			// Before recipient derivation, daily send quota, storage, or the
			// provider. Quarantined mail is often spoofed; a reply backscatters.
			switch (replyOriginal.classification) {
				case 'quarantined':
				case 'spam':
					throw new QuarantinedInboundReplyError(replyOriginal.classification)
				case 'accepted':
					break
				default: {
					const unexpected: never = replyOriginal.classification
					throw new Error(
						`Unexpected inbound classification: ${String(unexpected)}`,
					)
				}
			}
			original = replyOriginal
			if (input.replyAll) {
				const recipients = await resolveReplyAllRecipients({
					env: input.env,
					mailbox,
					ownerId: input.userId,
					actorPersonId,
					sender,
					acceptedDomains: acceptedSenderDomains,
					original: replyOriginal,
					dropRecipients: input.replyAll.dropRecipients ?? [],
				})
				to = recipients.to
				cc = recipients.cc
				replyAll = true
			} else {
				to = [deriveReplyRecipient(replyOriginal)]
			}
			from =
				requestedFrom ??
				deriveReplySender({
					original: replyOriginal,
					sender,
					acceptedDomains: acceptedSenderDomains,
				})
		} else {
			if (input.inReplyToHeader) {
				const originalRecord = await withDeadline(
					{
						label: 'mailbox.get_message_by_message_id_header',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() =>
						mailbox.getMessageByMessageIdHeader({
							messageIdHeader: input.inReplyToHeader!,
						}),
				)
				original = originalRecord
					? mailboxMessageToEmailMessageRecord(originalRecord, input.userId)
					: null
				if (!original) {
					throw new McpCallerError(
						`Cannot reply because original message ${input.inReplyToHeader} was not found.`,
					)
				}
			}
			to = await resolveSelfRecipients({
				db: input.env.APP_DB,
				stableUserId: actorPersonId,
				to: input.to,
				accountEmail: sender.accountEmail,
			})
		}
		const replyTo = input.replyTo?.trim()
			? input.replyTo
			: from !== sender.from
				? from
				: null
		const subject = input.subject.trim()
		if (!subject)
			throw new McpCallerError('Email subject is required.', {
				code: 'email_subject_required',
			})
		const text = input.text?.trim() || null
		const html = input.html?.trim() || null
		if (!text && !html)
			throw new McpCallerError('Email text or HTML body is required.', {
				code: 'email_body_required',
			})
		const attachments = prepareOutboundAttachments(input.attachments)
		const attachmentBytesTotal = attachments.reduce(
			(total, attachment) => total + attachment.bytes.byteLength,
			0,
		)
		if (attachments.length > 0) {
			// Attachments put outbound mail under the same per-message ceiling
			// as inbound mail. Body-only sends keep their pre-attachment
			// behavior (no per-message cap).
			await assertWithinEntitlement({
				db: input.env.APP_DB,
				userId: input.userId,
				email: entitlementEmail,
				resource: 'email_message_bytes',
				requested: 0,
				getCurrent: async () =>
					(outboundEmailContentBytes(text, html) ?? 0) + attachmentBytesTotal,
			})
		}
		const messageIdHeader = `<${crypto.randomUUID()}@kody.local>`
		const storedHeaders = buildStoredHeaders({
			messageId: messageIdHeader,
			inReplyTo: input.inReplyToHeader ?? null,
			references: input.references ?? [],
			replyAll,
		})
		await assertWithinStorageBytesEntitlement({
			db: input.env.APP_DB,
			env: input.env,
			userId: input.userId,
			email: entitlementEmail,
			requested:
				estimateEntitlementStorageEntryBytes({
					key: messageIdHeader,
					value: {
						from,
						to,
						cc,
						subject,
						replyTo,
						text,
						html,
						headers: storedHeaders,
					},
				}) + attachmentBytesTotal,
		})

		// Atomic check-and-increment via UserMeter (sole daily authority).
		const entitlementNow = new Date()
		await consumeDailyEntitlement({
			db: input.env.APP_DB,
			env: input.env,
			userId: input.userId,
			email: entitlementEmail,
			resource: 'email_sends_per_day',
			now: entitlementNow,
		})

		const now = entitlementNow.toISOString()
		const inboxId = original?.inboxId ?? input.inboxId ?? null
		const existingThreadId = original?.threadId ?? input.threadId ?? null
		let storedAttachments: Awaited<
			ReturnType<typeof storeOutboundAttachments>
		> = []
		let graphCommitStarted = false
		const messageId = crypto.randomUUID()
		const providerHeaders = buildProviderHeaders(storedHeaders)
		let thread: MailboxThreadInput
		let message: MailboxMessageInput
		try {
			const existingThread = existingThreadId
				? await withDeadline(
						{
							label: 'mailbox.get_thread',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() => mailbox.getThread({ threadId: existingThreadId }),
					)
				: null
			if (existingThreadId && !existingThread) {
				throw new McpCallerError(
					`Email thread was not found: ${existingThreadId}`,
				)
			}
			thread = existingThread
				? {
						...existingThread,
						subjectNormalized: existingThread.subjectNormalized ?? '',
						lastMessageAt:
							existingThread.lastMessageAt > now
								? existingThread.lastMessageAt
								: now,
						updatedAt: now,
					}
				: {
						id: crypto.randomUUID(),
						inboxId,
						subjectNormalized: subject.toLowerCase(),
						rootMessageIdHeader: input.inReplyToHeader ?? null,
						lastMessageAt: now,
						createdAt: now,
						updatedAt: now,
					}
			message = {
				id: messageId,
				direction: 'outbound',
				inboxId,
				threadId: thread.id,
				senderIdentityId: senderIdentity.id,
				fromAddress: from,
				envelopeFrom: from,
				toAddresses: to,
				ccAddresses: cc,
				bccAddresses: [],
				replyToAddresses: replyTo
					? [normalizeEmailAddress(replyTo)].filter(
							(value): value is string => typeof value === 'string',
						)
					: [],
				subject,
				messageIdHeader,
				inReplyToHeader: input.inReplyToHeader ?? null,
				references: input.references ?? [],
				headers: storedHeaders,
				authResults: null,
				textBody: text,
				htmlBody: html,
				rawMimeKey: null,
				rawSize: 0,
				processingStatus: 'stored',
				classification: 'accepted',
				classificationReason: null,
				archivedAt: null,
				providerMessageId: null,
				deliveryStatus: null,
				deliveryStatusAt: null,
				error: null,
				receivedAt: null,
				sentAt: null,
				createdAt: now,
				updatedAt: now,
			}
			storedAttachments = await storeOutboundAttachments({
				blobs: input.env.EMAIL_BLOBS,
				userId: input.userId,
				messageId: message.id,
				attachments,
				now,
			})
			graphCommitStarted = true
			const graph = await withDeadline(
				{
					label: 'mailbox.upsert_message_graph',
					timeoutMs: outboundTimeoutMs.durableObject,
				},
				() =>
					mailbox.upsertMessageGraph({
						ownerId: input.userId,
						thread,
						message,
						attachments: storedAttachments,
						...(replyAll
							? {
									threadReplyAllLimit: {
										threadId: thread.id,
										since: new Date(
											entitlementNow.getTime() - replyAllThreadWindowMs,
										).toISOString(),
										max: replyAllThreadSendLimit,
									},
								}
							: {}),
					}),
			)
			if (graph.threadReplyAllLimited) {
				throw new ReplyAllThreadLimitError()
			}
			if (!graph.accepted) {
				throw new Error('Outbound Mailbox graph rejected the message.')
			}
		} catch (error) {
			// A timed out commit can still land and reference these blobs, so
			// keep them (and the send charge) when the outcome is unknown.
			if (graphCommitStarted && isDeadlineExceededError(error)) throw error
			await refundDailyEntitlement({
				env: input.env,
				userId: input.userId,
				resource: 'email_sends_per_day',
				now: entitlementNow,
			}).catch((refundError: unknown) => {
				console.warn(
					'email-outbound-send-entitlement-refund-failed',
					refundError,
				)
			})
			await Promise.all(
				storedAttachments
					.filter((attachment) => attachment.storageKey != null)
					.map((attachment) =>
						withDeadline(
							{ label: 'email_blobs.delete', timeoutMs: outboundTimeoutMs.r2 },
							() => input.env.EMAIL_BLOBS.delete(attachment.storageKey!),
						).catch((deleteError: unknown) => {
							console.warn(
								'email-outbound-attachment-blob-cleanup-failed',
								attachment.storageKey,
								deleteError,
							)
						}),
					),
			)
			throw error
		}
		recordEmailReportingEvent(input.env, {
			userId: input.userId,
			eventType: 'email_send',
		})
		await withDeadline(
			{
				label: 'mailbox.upsert_delivery_event',
				timeoutMs: outboundTimeoutMs.durableObject,
			},
			() =>
				mailbox.upsertDeliveryEvent({
					ownerId: input.userId,
					event: outboundDeliveryEvent({
						messageId: message.id,
						inboxId,
						eventType: 'send_requested',
						providerMessageId: null,
						detail: {
							to,
							...(replyAll ? { cc, replyAll: true } : {}),
							from,
							subject,
							attachmentCount: attachments.length,
						},
						now,
					}),
				}),
		)

		const messageContentBytes = outboundEmailContentBytes(
			text,
			html,
			attachmentBytesTotal,
		)
		const sendStartedAtMs = Date.now()
		let sendOutcome: 'success' | 'error' = 'success'
		try {
			let acceptedProviderMessageId: string | null
			try {
				const providerResult = await sendViaCloudflareEmailProvider({
					env: input.env,
					from,
					to,
					cc,
					subject,
					text,
					html,
					replyTo: replyTo
						? (normalizeEmailAddress(replyTo) ?? undefined)
						: undefined,
					headers: providerHeaders,
					attachments,
				})
				acceptedProviderMessageId = providerResult.messageId
			} catch (error) {
				reportHandledError('send-outbound-email-provider-send', error)
				// Provider did not accept the send. Safe to mark failed / clear id.
				sendOutcome = 'error'
				const messageText = getErrorMessage(error)
				const failedAt = new Date().toISOString()
				const failedEvent = outboundDeliveryEvent({
					messageId: message.id,
					inboxId,
					eventType: 'failed',
					providerMessageId: null,
					detail: { error: messageText },
					now: failedAt,
				})
				await retryMailboxTerminal(() =>
					withDeadline(
						{
							label: 'mailbox.commit_outbound_terminal',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							mailbox.commitOutboundTerminal({
								ownerId: input.userId,
								messageId: message.id,
								processingStatus: 'failed',
								providerMessageId: null,
								error: messageText,
								sentAt: null,
								event: failedEvent,
							}),
					),
				)
				return {
					message: await requireStoredEmailMessage({
						env: input.env,
						userId: input.userId,
						messageId: message.id,
					}),
					providerMessageId: null,
					status: 'failed',
					error: messageText,
				}
			}

			// Provider accepted — never re-enter the provider call. Persist the
			// owner Mailbox terminal first.
			const sentAt = new Date().toISOString()
			const sentEvent = outboundDeliveryEvent({
				messageId: message.id,
				inboxId,
				eventType: 'sent',
				providerMessageId: acceptedProviderMessageId,
				detail: {
					providerMessageId: acceptedProviderMessageId,
				},
				now: sentAt,
			})
			try {
				await retryMailboxTerminal(() =>
					withDeadline(
						{
							label: 'mailbox.commit_outbound_terminal',
							timeoutMs: outboundTimeoutMs.durableObject,
						},
						() =>
							mailbox.commitOutboundTerminal({
								ownerId: input.userId,
								messageId: message.id,
								processingStatus: 'sent',
								providerMessageId: acceptedProviderMessageId,
								error: null,
								sentAt,
								event: sentEvent,
								...(acceptedProviderMessageId
									? {
											providerIndexRepair: {
												provider: emailOutboundProviderCloudflare,
												providerMessageId: acceptedProviderMessageId,
												messageId: message.id,
												inboxId,
												createdAt: sentAt,
											},
										}
									: {}),
							}),
					),
				)
			} catch (error) {
				console.warn('email-outbound-terminal-persistence-failed', {
					messageId: message.id,
					providerMessageId: acceptedProviderMessageId,
					error,
				})
				throw new OutboundEmailPersistenceError({
					messageId: message.id,
					providerMessageId: acceptedProviderMessageId,
					cause: error,
				})
			}
			// The operational reverse index is independently idempotent. A failed
			// index write must not turn provider acceptance into a resend signal;
			// the Mailbox alarm retries its durable pending repair.
			if (acceptedProviderMessageId) {
				await runD1WithRetry(() =>
					upsertOutboundProviderIndexRow({
						db: input.env.APP_DB,
						providerMessageId: acceptedProviderMessageId,
						userId: input.userId,
						messageId: message.id,
						inboxId,
						now: sentAt,
					}),
				)
					.then(async () => {
						await withDeadline(
							{
								label: 'mailbox.complete_outbound_provider_index_repair',
								timeoutMs: outboundTimeoutMs.durableObject,
							},
							() =>
								mailbox.completeOutboundProviderIndexRepair({
									ownerId: input.userId,
									provider: emailOutboundProviderCloudflare,
									providerMessageId: acceptedProviderMessageId,
								}),
						)
					})
					.catch((error: unknown) => {
						console.warn('email-outbound-provider-index-persistence-failed', {
							messageId: message.id,
							providerMessageId: acceptedProviderMessageId,
							error,
						})
					})
			}

			return {
				message: await requireStoredEmailMessage({
					env: input.env,
					userId: input.userId,
					messageId: message.id,
				}),
				providerMessageId: acceptedProviderMessageId,
				status: 'sent',
				error: null,
			}
		} finally {
			if (input.userId) {
				await recordUsage(input.env, {
					userId: billedOrgIdOf(input.request, input.userId),
					eventType: 'email_send',
					entityId: message.id,
					bytes: messageContentBytes,
					durationMs: Date.now() - sendStartedAtMs,
					outcome: sendOutcome,
					...usageAttributionFieldsFromRequest(input.request),
				})
			}
		}
	}
	return input.userId
		? await withAccountWriteLease({
				db: input.env.APP_DB,
				ownerId: input.userId,
				env: input.env,
				write,
			})
		: await write()
}
