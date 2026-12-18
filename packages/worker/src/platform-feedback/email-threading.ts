/**
 * Client threading for platform-feedback mail.
 *
 * Cloudflare Email Sending generates Message-ID (callers cannot set it) and
 * returns it on send. Follow-ups set In-Reply-To / References to that id and
 * use a stable Re: subject so Gmail-style clients keep the conversation on one
 * thread. When no acknowledgement Message-ID is stored, follow-ups still
 * use the per-item subject and omit threading headers.
 */

const feedbackSubjectTitleLimit = 80

function singleLineSubjectText(value: string) {
	return value.replace(/[\s\p{White_Space}\p{Cc}]+/gu, ' ').trim()
}

export function buildPlatformFeedbackEmailSubject(input: {
	feedbackId: string
	summary?: string
	reply?: boolean
}) {
	const title = singleLineSubjectText(input.summary ?? '')
	const characters = Array.from(title)
	const excerpt =
		characters.length > feedbackSubjectTitleLimit
			? characters
					.slice(0, feedbackSubjectTitleLimit - 1)
					.join('')
					.trimEnd() + '…'
			: title
	const reference = `(ref ${singleLineSubjectText(input.feedbackId)})`
	const prefix = input.reply ? 'Re: Kody feedback' : 'Kody feedback'
	return excerpt
		? `${prefix}: ${excerpt} ${reference}`
		: `${prefix} ${reference}`
}

/** Normalize a provider Message-ID into RFC angle-bracket form, or null. */
export function normalizeRfcMessageId(
	value: string | null | undefined,
): string | null {
	if (typeof value !== 'string') return null
	const trimmed = value.trim()
	if (!trimmed) return null
	const wrapped =
		trimmed.startsWith('<') && trimmed.endsWith('>') ? trimmed : `<${trimmed}>`
	// Reject empty or malformed ids that would break In-Reply-To.
	if (wrapped.length < 5 || !wrapped.includes('@')) return null
	if (wrapped.includes('\r') || wrapped.includes('\n')) return null
	if (wrapped.length > 998) return null
	return wrapped
}

export type PlatformFeedbackFollowUpMailMeta = {
	subject: string
	headers?: Record<string, string>
	threaded: boolean
}

/**
 * Subject and optional threading headers for a follow-up about one feedback
 * item. Pass the stored acknowledgement Message-ID when present.
 */
export function buildPlatformFeedbackFollowUpMailMeta(input: {
	acknowledgementMessageId: string | null | undefined
	subject: string
}): PlatformFeedbackFollowUpMailMeta {
	const messageId = normalizeRfcMessageId(input.acknowledgementMessageId)
	if (!messageId) {
		return {
			subject: input.subject,
			threaded: false,
		}
	}
	return {
		subject: input.subject,
		headers: {
			'In-Reply-To': messageId,
			References: messageId,
		},
		threaded: true,
	}
}
