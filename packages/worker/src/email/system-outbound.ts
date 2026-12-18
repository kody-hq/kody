import { resolveTransactionalSenderReplyTo } from '@kody-internal/shared/transactional-sender-reply-to.ts'
import {
	cloudflareCustomHeaderMaxValueBytes,
	cloudflareCustomHeaderProblem,
	cloudflareRequestRejectionMessage,
	sendCloudflareEmail,
} from '#app/email/cloudflare-email.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	findNotificationRecipientUserId,
	isNotificationEnabled,
} from '#worker/notifications/preferences.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	normalizeAddrSpec,
	normalizeHeaderMailbox,
	splitEmailLocalPart,
} from './address.ts'
import {
	loadRecipientSuppression,
	recipientSuppressedMessage,
} from './recipient-suppression.ts'
import {
	getAcceptedSystemEmailDomains,
	getSystemEmailDomain,
} from './platform-address.ts'
import {
	consumeSystemEmailDailySend,
	isSystemEmailLocal,
	refundSystemEmailDailySend,
	systemEmailLocals,
	systemEmailLimits,
	transactionalSystemEmailLocals,
	type SystemEmailLocal,
} from './system-email.ts'
import { dispatchSystemEmailSentSubscriptionEvent } from './system-email-sent-package-subscriptions.ts'
import { buildSystemEmailSentEvent } from './system-email-sent-subscription-event.ts'
import {
	claimSystemEmailSendKey,
	finishSystemEmailSendKey,
} from './system-email-send-keys.ts'
import {
	recordSystemEmailSends,
	systemEmailOperatorSendKind,
} from './system-email-sends.ts'
import {
	getSystemEmailMessageById,
	insertSystemEmailMessage,
} from './system-email-graph-store.ts'

type SystemOutboundEnv = Pick<
	Env,
	| 'APP_DB'
	| 'APP_BASE_URL'
	| 'BUNDLE_ARTIFACTS_KV'
	| 'CLOUDFLARE_ACCOUNT_ID'
	| 'CLOUDFLARE_API_BASE_URL'
	| 'CLOUDFLARE_API_TOKEN'
> & {
	SYSTEM_EMAIL_DOMAIN?: string | null
	LEGACY_SYSTEM_EMAIL_DOMAINS?: string | null
}

/**
 * Ceiling on recipients per operator send. System mail is transactional
 * one-to-one correspondence (a reply to a report, a heads-up to one user),
 * never a mailing list: bulk sending belongs on a marketing provider with
 * its own consent and unsubscribe handling.
 */
export const maxSystemOutboundRecipients = 5

export type SystemOutboundResult = {
	from: string
	to: Array<string>
	providerMessageId: string | null
	messageId?: string
	/** True when an idempotency key matched a finished send and nothing was sent. */
	replayed?: boolean
}

function escapeHtml(value: string) {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
}

/**
 * The provider requires an HTML body. Text-only callers get the same
 * paragraph-per-blank-line rendering the platform's own alert mail uses.
 */
function htmlFromText(text: string) {
	const paragraphs = text
		.split(/\n{2,}/u)
		.map((paragraph) => paragraph.trim())
		.filter((paragraph) => paragraph.length > 0)
		.map(
			(paragraph) =>
				`<p>${escapeHtml(paragraph).replaceAll('\n', '<br />')}</p>`,
		)
		.join('')
	return `<!doctype html><html lang="en"><body>${paragraphs}</body></html>`
}

function resolveRecipients(to: string | Array<string>): Array<string> {
	const values = Array.isArray(to) ? to : [to]
	const recipients: Array<string> = []
	for (const value of values) {
		const address = normalizeHeaderMailbox(value)
		if (!address) {
			throw new McpCallerError(`Invalid recipient email address: ${value}`)
		}
		if (!recipients.includes(address)) recipients.push(address)
	}
	if (recipients.length === 0) {
		throw new McpCallerError(
			'At least one recipient email address is required.',
		)
	}
	if (recipients.length > maxSystemOutboundRecipients) {
		throw new McpCallerError(
			`System email allows at most ${maxSystemOutboundRecipients} recipients per message.`,
		)
	}
	return recipients
}

/**
 * Send transactional mail from a reserved system sender
 * (`{local}@<system domain>`) to arbitrary recipients.
 *
 * This is the operator correspondence channel, structurally separate from
 * user mail: it does not touch any user mailbox, sender identity, or plan
 * entitlement, and it is protected by its own per-sender daily cap so a
 * runaway caller cannot burn the apex domain's sending reputation. Mail
 * From `kody@<domain>` sets Reply-To to `support@<domain>` unless the
 * caller passes an explicit `replyTo`. Callers are responsible for the
 * authorization check: today only admin-gated, audit-logged capabilities
 * and internal platform alerts reach it.
 *
 * Every send is recorded in `system_email_sends` so delivery reports match
 * it, and a recipient fully suppressed after repeated hard bounces is
 * refused before the counter is consumed (`adminEmailSuppressionClear`
 * lifts it).
 */
type SystemEmailInput = {
	env: SystemOutboundEnv
	/** Reserved system local part; defaults to the `kody` sender. */
	localPart?: SystemEmailLocal
	to: string | Array<string>
	subject: string
	text?: string | null
	html?: string | null
	replyTo?: string | null
	headers?: Record<string, string>
	/** Send kind recorded for delivery-report matching. */
	kind?: string
	/**
	 * Newsletter only. Reserved per send kind before the counter or provider
	 * is touched; see `system-email-send-keys.ts`.
	 */
	idempotencyKey?: string
	now?: Date
	waitUntil?: (promise: Promise<unknown>) => void
	incidentDelivery?: boolean
}

export class IncidentEmailDeliveryError extends Error {
	readonly status: 'failed' | 'unknown' | 'rate_limited'
	constructor(status: 'failed' | 'unknown' | 'rate_limited') {
		super('Incident email delivery did not complete.')
		this.status = status
	}
}

export async function sendSystemEmail(
	input: Omit<SystemEmailInput, 'idempotencyKey'>,
): Promise<SystemOutboundResult> {
	try {
		if (
			!transactionalSystemEmailLocals.includes(
				(input.localPart ??
					'kody') as (typeof transactionalSystemEmailLocals)[number],
			)
		) {
			throw new McpCallerError(
				`Unknown system sender "${input.localPart}". This sender is not available for transactional system email.`,
			)
		}
		return await sendReservedEmail(input, false)
	} catch (error) {
		if (
			input.incidentDelivery &&
			!(error instanceof IncidentEmailDeliveryError)
		)
			throw new IncidentEmailDeliveryError('failed')
		throw error
	}
}

function systemReplyReferences(values: Array<unknown>, parent: string) {
	const prior = [
		...new Set(
			values.filter(
				(value): value is string =>
					typeof value === 'string' && value !== parent,
			),
		),
	]
	const encoder = new TextEncoder()
	const references = [parent]
	let bytes = encoder.encode(parent).byteLength
	const root = prior[0]
	if (!root) return references
	const rootBytes = encoder.encode(root).byteLength + 1
	const keepRoot = bytes + rootBytes <= cloudflareCustomHeaderMaxValueBytes
	if (keepRoot) bytes += rootBytes
	for (let index = prior.length - 1; index > 0; index--) {
		const reference = prior[index]!
		bytes += encoder.encode(reference).byteLength + 1
		if (bytes > cloudflareCustomHeaderMaxValueBytes) break
		references.push(reference)
	}
	if (keepRoot) references.push(root)
	return references.reverse()
}

export async function replyToSystemEmail(
	input: Omit<
		SystemEmailInput,
		'to' | 'subject' | 'idempotencyKey' | 'kind' | 'incidentDelivery'
	> & { messageId: string },
): Promise<SystemOutboundResult> {
	const db = input.env.APP_DB
	const original = await getSystemEmailMessageById({
		db,
		messageId: input.messageId,
	})
	if (!original || original.direction !== 'inbound') {
		throw new McpCallerError(
			`Inbound system email not found: ${input.messageId}`,
		)
	}
	if (!original.inboxId || !original.threadId || !original.messageIdHeader) {
		throw new McpCallerError(
			'A threaded reply requires a stored inbox, thread, and original Message-ID.',
		)
	}
	const recipient = original.replyToAddresses[0] ?? original.fromAddress
	if (typeof recipient !== 'string' || !normalizeAddrSpec(recipient)) {
		throw new McpCallerError('The original message has no valid reply address.')
	}
	if (
		Object.keys(input.headers ?? {}).some((name) =>
			['in-reply-to', 'references'].includes(name.toLowerCase()),
		)
	) {
		throw new McpCallerError(
			'In-Reply-To and References come from the stored message in reply mode.',
		)
	}
	const envelopeTo = original.toAddresses[0]
	const [local, recipientDomain] =
		typeof envelopeTo === 'string' ? envelopeTo.split('@') : []
	const addressedLocal =
		local &&
		recipientDomain &&
		getAcceptedSystemEmailDomains(input.env).includes(recipientDomain)
			? splitEmailLocalPart(local).base
			: null
	const localPart =
		input.localPart ??
		transactionalSystemEmailLocals.find((sender) => sender === addressedLocal)
	const originalSubject = original.subject?.trim() || '(no subject)'
	const subject = /^re:/iu.test(originalSubject)
		? originalSubject
		: `Re: ${originalSubject}`
	const references = systemReplyReferences(
		original.references,
		original.messageIdHeader,
	)
	const headers = {
		...input.headers,
		'In-Reply-To': original.messageIdHeader,
		References: references.join(' '),
	}
	const now = input.now ?? new Date()
	const result = await sendSystemEmail({
		...input,
		localPart,
		to: recipient,
		subject,
		headers,
		now,
	})
	const text = input.text?.trim() || null
	const replyTo = resolveTransactionalSenderReplyTo({
		from: result.from,
		replyTo: input.replyTo ? normalizeHeaderMailbox(input.replyTo) : null,
	})
	try {
		const stored = await insertSystemEmailMessage({
			db,
			direction: 'outbound',
			message: {
				inboxId: original.inboxId,
				threadId: original.threadId,
				fromAddress: result.from,
				toAddresses: result.to,
				replyToAddresses: replyTo ? [replyTo] : [],
				subject,
				messageIdHeader:
					result.providerMessageId &&
					/^<[^<>\s@]+@[^<>\s@]+>$/u.test(result.providerMessageId)
						? result.providerMessageId
						: null,
				inReplyToHeader: original.messageIdHeader,
				references,
				headers: Object.fromEntries(
					Object.entries(headers).map(([key, value]) => [key, [value]]),
				),
				textBody: text,
				htmlBody: input.html?.trim() || htmlFromText(text ?? ''),
				processingStatus: 'sent',
				sentAt: now.toISOString(),
			},
		})
		return { ...result, messageId: stored.id }
	} catch (error) {
		reportHandledError('system-email-reply-record-failed', error)
		throw new Error(
			'The provider accepted the reply, but recording it in the system inbox failed. Do not resend.',
		)
	}
}

// Newsletter volume and complaints use a dedicated sender and quota, separate
// from transactional correspondence.
export async function sendNewsletterEmail(
	input: Omit<SystemEmailInput, 'localPart' | 'replyTo' | 'kind' | 'to'> & {
		to: string
	},
): Promise<SystemOutboundResult> {
	if (typeof input.to !== 'string' || !normalizeAddrSpec(input.to)) {
		throw new McpCallerError(
			'One newsletter recipient email address is required.',
		)
	}
	const accountId = await findNotificationRecipientUserId(
		input.env.APP_DB,
		input.to,
	)
	if (
		accountId &&
		!(await isNotificationEnabled(input.env.APP_DB, {
			userId: accountId,
			kind: 'newsletter',
			channel: 'email',
		}))
	) {
		throw new McpCallerError(
			'This recipient has the Kody newsletter turned off in notification settings.',
		)
	}
	return sendReservedEmail(
		{ ...input, localPart: 'news', kind: 'marketing' },
		true,
	)
}

/**
 * Double opt-in confirmation for a public newsletter sign-up. It shares the
 * newsletter sender and quota so abuse of the public form cannot spend
 * transactional reputation, but records its own kind so it never appears in
 * newsletter delivery listings.
 */
export async function sendNewsletterConfirmationEmail(
	input: Omit<
		SystemEmailInput,
		'localPart' | 'replyTo' | 'kind' | 'to' | 'idempotencyKey'
	> & {
		to: string
	},
): Promise<SystemOutboundResult> {
	if (typeof input.to !== 'string' || !normalizeAddrSpec(input.to)) {
		throw new McpCallerError(
			'One newsletter recipient email address is required.',
		)
	}
	return sendReservedEmail(
		{ ...input, localPart: 'news', kind: 'marketing_confirm' },
		true,
	)
}

async function sendReservedEmail(
	input: SystemEmailInput,
	newsletter: boolean,
): Promise<SystemOutboundResult> {
	const localPart = input.localPart ?? 'kody'
	if (!isSystemEmailLocal(localPart)) {
		throw new McpCallerError(
			`Unknown system sender "${localPart}". Expected one of: ${systemEmailLocals.join(', ')}.`,
		)
	}
	const domain = getSystemEmailDomain(input.env)
	if (!domain) {
		throw new Error(
			'System email is unavailable because no system email domain is configured.',
		)
	}
	const from = `${localPart}@${domain}`
	const to = resolveRecipients(input.to)
	const subject = input.subject.trim()
	if (!subject) throw new McpCallerError('Email subject is required.')
	const text = input.text?.trim() || null
	const html = input.html?.trim() || null
	if (!text && !html) {
		throw new McpCallerError('Email text or HTML body is required.')
	}
	const headerProblem = cloudflareCustomHeaderProblem(input.headers)
	if (headerProblem) throw new McpCallerError(headerProblem)
	const explicitReplyTo = input.replyTo
		? normalizeHeaderMailbox(input.replyTo)
		: null
	if (input.replyTo && !explicitReplyTo) {
		throw new McpCallerError(`Invalid reply-to address: ${input.replyTo}`)
	}
	const replyTo = newsletter
		? `kent@${domain}`
		: (resolveTransactionalSenderReplyTo({
				from,
				replyTo: explicitReplyTo,
			}) ?? null)
	const now = input.now ?? new Date()
	const kind = input.kind ?? systemEmailOperatorSendKind
	const key = newsletter ? input.idempotencyKey?.trim() || null : null
	if (key) {
		const claim = await claimSystemEmailSendKey({
			db: input.env.APP_DB,
			kind,
			key,
			recipient: to[0]!,
			now,
		})
		if (claim.type === 'replay') {
			return {
				from: claim.sender || from,
				to,
				providerMessageId: claim.providerMessageId,
				replayed: true,
			}
		}
	}
	let providerReached = false
	try {
		const result = await deliverReservedEmail({
			input,
			newsletter,
			localPart,
			from,
			to,
			subject,
			text,
			html,
			replyTo,
			kind,
			onProviderCall: () => {
				providerReached = true
			},
			onAccepted: async (providerMessageId) => {
				if (!key) return
				await finishSystemEmailSendKey({
					db: input.env.APP_DB,
					kind,
					key,
					state: 'sent',
					sender: from,
					providerMessageId,
					now,
				})
			},
		})
		return result
	} catch (error) {
		if (key) {
			// A thrown provider call may have reached Cloudflare; a definite
			// rejection or any failure before the call did not.
			await finishSystemEmailSendKey({
				db: input.env.APP_DB,
				kind,
				key,
				state:
					providerReached && !(error instanceof ProviderRejection)
						? 'unknown'
						: 'failed',
				now,
			}).catch((finishError: unknown) => {
				console.warn('system-email-send-key-finish-failed', finishError)
			})
		}
		if (error instanceof ProviderRejection) throw error.rejection
		if (input.incidentDelivery && providerReached)
			throw new IncidentEmailDeliveryError('unknown')
		throw error
	}
}

/** A definite provider response that the message was not accepted. */
class ProviderRejection extends Error {
	readonly rejection: Error
	constructor(rejection: Error) {
		super(rejection.message)
		this.rejection = rejection
	}
}

async function deliverReservedEmail({
	input,
	newsletter,
	localPart,
	from,
	to,
	subject,
	text,
	html,
	replyTo,
	kind,
	onProviderCall,
	onAccepted,
}: {
	input: SystemEmailInput
	newsletter: boolean
	localPart: SystemEmailLocal
	from: string
	to: Array<string>
	subject: string
	text: string | null
	html: string | null
	replyTo: string | null
	kind: string
	onProviderCall: () => void
	onAccepted: (providerMessageId: string | null) => Promise<void>
}): Promise<SystemOutboundResult> {
	for (const recipient of to) {
		const suppression = await loadRecipientSuppression({
			db: input.env.APP_DB,
			recipient,
		})
		if (suppression?.scope === 'all') {
			throw new McpCallerError(`${recipient}: ${recipientSuppressedMessage}`)
		}
	}

	const sentAt = input.now ?? new Date()
	const consumed = await consumeSystemEmailDailySend({
		db: input.env.APP_DB,
		localPart,
		now: sentAt,
		limit: newsletter
			? systemEmailLimits.maxNewsletterSendsPerDay
			: systemEmailLimits.maxSendsPerDay,
	})
	if (consumed === null) {
		if (input.incidentDelivery)
			throw new IncidentEmailDeliveryError('rate_limited')
		throw new McpCallerError(
			newsletter
				? `Daily newsletter send limit (${systemEmailLimits.maxNewsletterSendsPerDay}) reached for ${from}. Try again tomorrow.`
				: `Daily system email send limit reached for ${from}. Try again tomorrow.`,
		)
	}

	const refundAfterFailure = () =>
		refundSystemEmailDailySend({
			db: input.env.APP_DB,
			localPart,
			now: sentAt,
		}).catch(() => {
			reportHandledError(
				'system-email-quota-refund-failed',
				'Quota refund did not complete.',
			)
		})
	let result: Awaited<ReturnType<typeof sendCloudflareEmail>>
	onProviderCall()
	try {
		result = await sendCloudflareEmail(
			{
				accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
				apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
				apiToken: input.env.CLOUDFLARE_API_TOKEN,
				retryTransportErrors: !newsletter && !input.incidentDelivery,
				privateDelivery: input.incidentDelivery,
			},
			{
				to: to.length === 1 ? to[0]! : to,
				from,
				...(newsletter ? { fromName: 'Kent from Kody' } : {}),
				subject,
				html: html ?? htmlFromText(text ?? ''),
				text: text ?? undefined,
				...(replyTo ? { replyTo } : {}),
				...(input.headers ? { headers: input.headers } : {}),
			},
		)
	} catch (error) {
		await refundAfterFailure()
		throw error
	}
	if (!result.ok) {
		await refundAfterFailure()
		const rejection = cloudflareRequestRejectionMessage(result)
		const error = rejection
			? new McpCallerError(rejection)
			: new Error(
					result.skipped
						? 'System email was skipped because no Cloudflare Email credentials are configured.'
						: (result.error ?? 'System email send failed.'),
				)
		// Lost transport, a 5xx, or a 2xx without a Cloudflare error code may
		// still have queued the message. An unreadable 2xx throws earlier.
		const mayHaveSent =
			!result.skipped &&
			!result.messageId &&
			(result.status === undefined ||
				result.status >= 500 ||
				(result.status < 300 && result.providerCode === undefined))
		throw mayHaveSent ? error : new ProviderRejection(error)
	}
	const providerMessageId = result.messageId ?? null
	await recordSystemEmailSends({
		db: input.env.APP_DB,
		providerMessageId,
		recipients: to,
		sender: from,
		kind,
		now: sentAt,
		privateDelivery: input.incidentDelivery,
	})
	await onAccepted(providerMessageId)
	if (input.incidentDelivery) return { from, to, providerMessageId }
	const resolvedHtml = html ?? htmlFromText(text ?? '')
	try {
		await dispatchSystemEmailSentSubscriptionEvent({
			env: input.env,
			event: buildSystemEmailSentEvent({
				from,
				to,
				subject,
				text,
				html: resolvedHtml,
				replyTo,
				providerMessageId,
				sentAt: sentAt.toISOString(),
			}),
			waitUntil: input.waitUntil,
		})
	} catch (error) {
		console.warn('system-email-sent-subscription-dispatch-failed', error)
	}
	return { from, to, providerMessageId }
}
