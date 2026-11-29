import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { resolveTransactionalSenderReplyTo } from '@kody-internal/shared/transactional-sender-reply-to.ts'
import {
	cloudflareCustomHeaderProblem,
	cloudflareRequestRejectionMessage,
	sendCloudflareEmail,
} from '#app/email/cloudflare-email.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import { normalizeAddrSpec, normalizeHeaderMailbox } from './address.ts'
import {
	loadRecipientSuppression,
	recipientSuppressedMessage,
} from './recipient-suppression.ts'
import { getSystemEmailDomain } from './platform-address.ts'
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

type SystemOutboundEnv = Pick<
	Env,
	| 'APP_DB'
	| 'APP_BASE_URL'
	| 'BUNDLE_ARTIFACTS_KV'
	| 'CLOUDFLARE_ACCOUNT_ID'
	| 'CLOUDFLARE_API_BASE_URL'
	| 'CLOUDFLARE_API_TOKEN'
> & { SYSTEM_EMAIL_DOMAIN?: string | null }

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

const resolveRecipients = Effect.fn('system-outbound.resolveRecipients')(
	function* (to: string | Array<string>) {
		const values = Array.isArray(to) ? to : [to]
		const recipients: Array<string> = []
		for (const value of values) {
			const address = normalizeHeaderMailbox(value)
			if (!address) {
				return yield* Effect.fail(
					new McpCallerError(`Invalid recipient email address: ${value}`),
				)
			}
			if (!recipients.includes(address)) recipients.push(address)
		}
		if (recipients.length === 0) {
			return yield* Effect.fail(
				new McpCallerError('At least one recipient email address is required.'),
			)
		}
		if (recipients.length > maxSystemOutboundRecipients) {
			return yield* Effect.fail(
				new McpCallerError(
					`System email allows at most ${maxSystemOutboundRecipients} recipients per message.`,
				),
			)
		}
		return recipients
	},
)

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
 * authorization check — today only admin-gated, audit-logged capabilities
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
}

export const sendSystemEmail = Effect.fn('system-outbound.sendSystemEmail')(
	function* (input: Omit<SystemEmailInput, 'idempotencyKey'>) {
		if (
			!transactionalSystemEmailLocals.includes(
				(input.localPart ??
					'kody') as (typeof transactionalSystemEmailLocals)[number],
			)
		) {
			return yield* Effect.fail(
				new McpCallerError(
					`Unknown system sender "${input.localPart}". This sender is not available for transactional system email.`,
				),
			)
		}
		return (yield* sendReservedEmail(
			input,
			false,
		)) satisfies SystemOutboundResult
	},
)

// Newsletter volume and complaints use a dedicated sender and quota, separate
// from transactional correspondence.
export const sendNewsletterEmail = Effect.fn(
	'system-outbound.sendNewsletterEmail',
)(function* (
	input: Omit<SystemEmailInput, 'localPart' | 'replyTo' | 'kind' | 'to'> & {
		to: string
	},
) {
	if (typeof input.to !== 'string' || !normalizeAddrSpec(input.to)) {
		return yield* Effect.fail(
			new McpCallerError('One newsletter recipient email address is required.'),
		)
	}
	return (yield* sendReservedEmail(
		{ ...input, localPart: 'news', kind: 'marketing' },
		true,
	)) satisfies SystemOutboundResult
})

/**
 * Double opt-in confirmation for a public newsletter sign-up. It shares the
 * newsletter sender and quota so abuse of the public form cannot spend
 * transactional reputation, but records its own kind so it never appears in
 * newsletter delivery listings.
 */
export const sendNewsletterConfirmationEmail = Effect.fn(
	'system-outbound.sendNewsletterConfirmationEmail',
)(function* (
	input: Omit<
		SystemEmailInput,
		'localPart' | 'replyTo' | 'kind' | 'to' | 'idempotencyKey'
	> & {
		to: string
	},
) {
	if (typeof input.to !== 'string' || !normalizeAddrSpec(input.to)) {
		return yield* Effect.fail(
			new McpCallerError('One newsletter recipient email address is required.'),
		)
	}
	return (yield* sendReservedEmail(
		{ ...input, localPart: 'news', kind: 'marketing_confirm' },
		true,
	)) satisfies SystemOutboundResult
})

const sendReservedEmail = Effect.fn('system-outbound.sendReservedEmail')(
	function* (input: SystemEmailInput, newsletter: boolean) {
		const localPart = input.localPart ?? 'kody'
		if (!isSystemEmailLocal(localPart)) {
			return yield* Effect.fail(
				new McpCallerError(
					`Unknown system sender "${localPart}". Expected one of: ${systemEmailLocals.join(', ')}.`,
				),
			)
		}
		const domain = getSystemEmailDomain(input.env)
		if (!domain) {
			return yield* Effect.fail(
				new Error(
					'System email is unavailable because no system email domain is configured.',
				),
			)
		}
		const from = `${localPart}@${domain}`
		const to = yield* resolveRecipients(input.to)
		const subject = input.subject.trim()
		if (!subject)
			return yield* Effect.fail(
				new McpCallerError('Email subject is required.'),
			)
		const text = input.text?.trim() || null
		const html = input.html?.trim() || null
		if (!text && !html) {
			return yield* Effect.fail(
				new McpCallerError('Email text or HTML body is required.'),
			)
		}
		const headerProblem = cloudflareCustomHeaderProblem(input.headers)
		if (headerProblem)
			return yield* Effect.fail(new McpCallerError(headerProblem))
		const explicitReplyTo = input.replyTo
			? normalizeHeaderMailbox(input.replyTo)
			: null
		if (input.replyTo && !explicitReplyTo) {
			return yield* Effect.fail(
				new McpCallerError(`Invalid reply-to address: ${input.replyTo}`),
			)
		}
		const replyTo = newsletter
			? `kent@${domain}`
			: (resolveTransactionalSenderReplyTo({
					from,
					replyTo: explicitReplyTo,
				}) ?? null)
		const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
		const kind = input.kind ?? systemEmailOperatorSendKind
		const key = newsletter ? input.idempotencyKey?.trim() || null : null
		if (key) {
			const claim = yield* claimSystemEmailSendKey({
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
				} satisfies SystemOutboundResult
			}
		}
		let providerReached = false
		return yield* Effect.gen(function* () {
			const result: SystemOutboundResult = yield* deliverReservedEmail({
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
				onAccepted: (providerMessageId) =>
					Effect.gen(function* () {
						if (!key) return
						yield* finishSystemEmailSendKey({
							db: input.env.APP_DB,
							kind,
							key,
							state: 'sent',
							sender: from,
							providerMessageId,
							now,
						})
					}),
			})
			return result
		})
			.pipe(Effect.catchDefect((defect) => Effect.fail(defect)))
			.pipe(
				Effect.catch((error) =>
					Effect.gen(function* () {
						if (key) {
							// A thrown provider call may have reached Cloudflare; a definite
							// rejection or any failure before the call did not.
							yield* finishSystemEmailSendKey({
								db: input.env.APP_DB,
								kind,
								key,
								state:
									providerReached && !(error instanceof ProviderRejection)
										? 'unknown'
										: 'failed',
								now,
							}).pipe(
								Effect.catch((finishError: unknown) =>
									Effect.sync(() => {
										console.warn(
											'system-email-send-key-finish-failed',
											finishError,
										)
									}),
								),
							)
						}
						if (error instanceof ProviderRejection)
							return yield* Effect.fail(error.rejection)
						return yield* Effect.fail(error)
					}),
				),
			)
	},
)

/** A definite provider response that the message was not accepted. */
class ProviderRejection extends Error {
	readonly rejection: Error
	constructor(rejection: Error) {
		super(rejection.message)
		this.rejection = rejection
	}
}

const deliverReservedEmail = Effect.fn('system-outbound.deliverReservedEmail')(
	function* ({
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
		onAccepted: (
			providerMessageId: string | null,
		) => Effect.Effect<void, unknown>
	}) {
		for (const recipient of to) {
			const suppression = yield* loadRecipientSuppression({
				db: input.env.APP_DB,
				recipient,
			})
			if (suppression?.scope === 'all') {
				return yield* Effect.fail(
					new McpCallerError(`${recipient}: ${recipientSuppressedMessage}`),
				)
			}
		}

		const sentAt = input.now ?? new Date(yield* Clock.currentTimeMillis)
		const consumed = yield* consumeSystemEmailDailySend({
			db: input.env.APP_DB,
			localPart,
			now: sentAt,
			limit: newsletter
				? systemEmailLimits.maxNewsletterSendsPerDay
				: systemEmailLimits.maxSendsPerDay,
		})
		if (consumed === null) {
			return yield* Effect.fail(
				new McpCallerError(
					newsletter
						? `Daily newsletter send limit (${systemEmailLimits.maxNewsletterSendsPerDay}) reached for ${from}. Try again tomorrow.`
						: `Daily system email send limit reached for ${from}. Try again tomorrow.`,
				),
			)
		}

		onProviderCall()
		const attempt2 = yield* Effect.result(
			Effect.gen(function* () {
				return yield* legacy(
					'system-outbound.deliverReservedEmail.sendCloudflareEmail',
					() =>
						sendCloudflareEmail(
							{
								accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
								apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
								apiToken: input.env.CLOUDFLARE_API_TOKEN,
								retryTransportErrors: !newsletter,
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
						),
				)
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt2._tag === 'Failure') {
			const error = attempt2.failure
			yield* refundSystemEmailDailySend({
				db: input.env.APP_DB,
				localPart,
				now: sentAt,
			})
			return yield* Effect.fail(error)
		}
		const result = attempt2.success
		if (!result.ok) {
			yield* refundSystemEmailDailySend({
				db: input.env.APP_DB,
				localPart,
				now: sentAt,
			})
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
			return yield* Effect.fail(
				mayHaveSent ? error : new ProviderRejection(error),
			)
		}
		const providerMessageId = result.messageId ?? null
		yield* recordSystemEmailSends({
			db: input.env.APP_DB,
			providerMessageId,
			recipients: to,
			sender: from,
			kind,
			now: sentAt,
		})
		yield* onAccepted(providerMessageId)
		const resolvedHtml = html ?? htmlFromText(text ?? '')
		const attempt3 = yield* Effect.result(
			Effect.gen(function* () {
				yield* dispatchSystemEmailSentSubscriptionEvent({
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
			}).pipe(Effect.catchDefect((defect) => Effect.fail(defect))),
		)
		if (attempt3._tag === 'Failure') {
			const error = attempt3.failure
			console.warn('system-email-sent-subscription-dispatch-failed', error)
		}
		return { from, to, providerMessageId } satisfies SystemOutboundResult
	},
)
