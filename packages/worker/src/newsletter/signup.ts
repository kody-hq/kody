import {
	mirrorNewsletterOptOut,
	newsletterPreferenceConflictSql,
} from '#worker/notifications/preferences.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	deferAuditEvent,
} from '#worker/audit-log.ts'
import { renderTransactionalEmail } from '#app/email/template.ts'
import { resolveTransactionalEmailConfig } from '#worker/email/sender-config.ts'
import { sendNewsletterConfirmationEmail } from '#worker/email/system-outbound.ts'
import { sqlSourcesOf } from '@kody-internal/shared/state-machine.ts'
import { checkPublicFormProtection } from '#app/public-form-protection.ts'
import { normalizeAddrSpec } from '#worker/email/address.ts'
import { enqueueRecordedMarketingConsentChange } from '#worker/newsletter/consent-outbox.ts'
import { newsletterSignupState } from '#worker/newsletter/signup-state.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import { checkRateLimit, type RateLimitConfig } from '#worker/rate-limit.ts'
import { honeypotFieldName } from '#universal/public-form-protection.ts'

/** Sign-up requests per IP address. */
export const newsletterSignupIpRateLimit: RateLimitConfig = {
	maxRequests: 5,
	windowSeconds: 10 * 60,
}

/** Confirmation emails per address, so the form cannot flood one inbox. */
export const newsletterSignupEmailRateLimit: RateLimitConfig = {
	maxRequests: 3,
	windowSeconds: 60 * 60,
}

export const newsletterConfirmTokenExpiryMs = 7 * 24 * 60 * 60 * 1000

const confirmGuard = sqlSourcesOf(newsletterSignupState, 'CONFIRM')

const emailPattern = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/

export type NewsletterSignupResult =
	| { ok: true }
	| {
			ok: false
			error:
				| 'invalid_email'
				| 'rate_limited'
				| 'unavailable'
				| 'verification_failed'
	  }

type SignupEnv = Parameters<typeof sendNewsletterConfirmationEmail>[0]['env'] &
	Parameters<typeof resolveTransactionalEmailConfig>[0]['env'] &
	Parameters<typeof auditDatabaseFromEnv>[0] &
	Parameters<typeof checkPublicFormProtection>[0]['env']

function randomHex(bytes: number) {
	return toHex(crypto.getRandomValues(new Uint8Array(bytes)))
}

async function hashToken(token: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(token),
	)
	return toHex(new Uint8Array(digest))
}

export function buildNewsletterConfirmEmail(input: {
	appBaseUrl: string
	confirmUrl: string
}) {
	return renderTransactionalEmail({
		appBaseUrl: input.appBaseUrl,
		subject: "Confirm your What's New in Kody subscription",
		preheader: 'One click to confirm, then one short email every other week.',
		heading: "Confirm your What's New in Kody subscription",
		body: [
			"Someone asked to send What's New in Kody to this address: one short email every other week about what's new in Kody.",
			"Confirming adds this address to the Kody marketing email list, which sends What's New in Kody.",
			'If that was you, confirm below. You are not subscribed until you do.',
		],
		action: { label: 'Confirm subscription', url: input.confirmUrl },
		afterAction: ['This link expires in 7 days and can only be used once.'],
		footnote:
			'If you did not ask for this, ignore this email and you will not hear from us again.',
	})
}

/**
 * Handle a public sign-up request. Nothing joins the newsletter list here: the
 * address only gets a confirmation link. The result is the same whether the
 * address is new, pending, already subscribed, or throttled per address, so the
 * form cannot be used to learn who is subscribed.
 */
export async function requestNewsletterSignup(input: {
	env: SignupEnv
	request: Request
	form: Record<string, unknown>
	now?: Date
	waitUntil?: (promise: Promise<unknown>) => void
}): Promise<NewsletterSignupResult> {
	const { env, request } = input
	// A slower request can reach the token write after a later one has mailed.
	const now = input.now ?? new Date()
	const db = env.APP_DB
	const ip = getRequestIp(request) ?? undefined
	const audit = (
		result: 'success' | 'failure' | 'rate_limited',
		reason: string,
		email?: string,
	) =>
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'newsletter_signup_request',
			result,
			ip,
			path: '/newsletter',
			reason,
			email,
		})

	// Bots that fill every field get the normal success page and no email.
	const trap = input.form[honeypotFieldName]
	if (typeof trap === 'string' && trap.trim()) {
		audit('failure', 'honeypot')
		return { ok: true }
	}

	const ipLimit = await checkRateLimit(
		db,
		`newsletter-signup:ip:${ip ?? 'unknown'}`,
		newsletterSignupIpRateLimit,
	)
	if (!ipLimit.allowed) {
		audit('rate_limited', 'ip')
		return { ok: false, error: 'rate_limited' }
	}

	// Human verification comes before any row or email exists, so a failed
	// or missing Turnstile token never produces a confirmation email.
	const protection = await checkPublicFormProtection({
		env,
		request,
		body: input.form,
	})
	if (!protection.ok) {
		const unavailable = protection.status === 503
		audit('failure', unavailable ? 'turnstile_unconfigured' : 'turnstile')
		return {
			ok: false,
			error: unavailable ? 'unavailable' : 'verification_failed',
		}
	}

	const rawEmail = input.form.email
	const email = typeof rawEmail === 'string' ? normalizeEmail(rawEmail) : ''
	// The sender's own address check has the last word: an address it would
	// refuse must fail here, not report a link that is never sent.
	if (
		!email ||
		email.length > 254 ||
		!emailPattern.test(email) ||
		!normalizeAddrSpec(email)
	) {
		audit('failure', 'invalid_email')
		return { ok: false, error: 'invalid_email' }
	}

	// An older settings opt-out may still have a confirmed public signup.
	// Reconcile it before checking whether to offer a fresh confirmation.
	const [, subscribed] = await db.batch([
		mirrorNewsletterOptOut(db, { email }),
		db
			.prepare(
				`SELECT 1 AS found FROM newsletter_signups WHERE email = ? AND status = 'confirmed'
			 UNION ALL
			 SELECT 1 AS found FROM users
			 WHERE email = ? AND deleted_at IS NULL AND deleting_at IS NULL
				AND email_verified_at IS NOT NULL AND EXISTS (SELECT 1 FROM notification_preferences np WHERE np.user_id = users.stable_user_id AND np.kind = 'newsletter' AND np.channel = 'email' AND np.enabled = 1)
			 LIMIT 1`,
			)
			.bind(email, email),
	])
	if (subscribed!.results.length) {
		audit('success', 'already_subscribed', email)
		return { ok: true }
	}

	const emailLimit = await checkRateLimit(
		db,
		`newsletter-signup:email:${await hashToken(email)}`,
		newsletterSignupEmailRateLimit,
	)
	if (!emailLimit.allowed) {
		audit('rate_limited', 'email', email)
		return { ok: true }
	}

	const config = resolveTransactionalEmailConfig({
		env,
		requestUrl: env.WRANGLER_IS_LOCAL_DEV === 'true' ? request.url : undefined,
	})
	if (!config) {
		audit('failure', 'email_unconfigured', email)
		return { ok: false, error: 'unavailable' }
	}

	const token = randomHex(32)
	const nowIso = now.toISOString()
	const saved = await db
		.prepare(
			`INSERT INTO newsletter_signups (stable_id, email, token_hash, token_expires_at, requested_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT(email) DO UPDATE SET
				token_hash = excluded.token_hash,
				token_expires_at = excluded.token_expires_at,
				requested_at = excluded.requested_at,
				updated_at = CASE WHEN newsletter_signups.status = 'pending'
					THEN excluded.updated_at ELSE newsletter_signups.updated_at END
			 WHERE newsletter_signups.status IN ${confirmGuard}
			   AND julianday(newsletter_signups.requested_at) <= julianday(excluded.requested_at)
			   AND julianday(newsletter_signups.updated_at) <= julianday(excluded.requested_at)`,
		)
		.bind(
			randomHex(32),
			email,
			await hashToken(token),
			now.getTime() + newsletterConfirmTokenExpiryMs,
			nowIso,
			nowIso,
		)
		.run()
	if (saved.meta.changes === 0) {
		audit('success', 'superseded_request', email)
		return { ok: true }
	}

	const confirmUrl = new URL('/newsletter/confirm', config.appBaseUrl)
	confirmUrl.searchParams.set('token', token)
	const message = buildNewsletterConfirmEmail({
		appBaseUrl: config.appBaseUrl,
		confirmUrl: confirmUrl.toString(),
	})
	try {
		await sendNewsletterConfirmationEmail({
			env,
			to: email,
			subject: message.subject,
			html: message.html,
			text: message.text,
			now,
			waitUntil: input.waitUntil,
		})
	} catch (error) {
		// A suppressed or rejected recipient looks like any other request, so
		// the form does not reveal delivery state. Outages are reported.
		console.warn(
			'newsletter-signup-confirm-email-failed',
			error instanceof Error ? error.message.replaceAll(email, '[email]') : '',
		)
		audit('failure', 'send_failed', email)
		return { ok: true }
	}
	audit('success', 'confirmation_sent', email)
	return { ok: true }
}

export type NewsletterConfirmResult =
	| { ok: true }
	| { ok: false; error: 'invalid_link' }

async function confirmNewsletterChoice(
	db: D1Database,
	tokenHash: string,
	now: Date,
) {
	const signup = await db
		.prepare(
			'SELECT stable_id, email FROM newsletter_signups WHERE token_hash = ?',
		)
		.bind(tokenHash)
		.first<{ stable_id: string; email: string }>()
	if (!signup) return null
	const at = now.toISOString()
	const outboxId = crypto.randomUUID()
	// Consuming the token must leave both the choice and its delivery record.
	// Each changes() refers to the preceding statement in this D1 transaction.
	const [confirmed] = await db.batch<{ stable_id: string }>([
		db
			.prepare(
				`UPDATE newsletter_signups
			 SET status = 'confirmed', source = 'newsletter_page', confirmed_at = ?, updated_at = ?, token_hash = NULL, token_expires_at = NULL
			 WHERE stable_id = ? AND token_hash = ? AND token_expires_at > ? AND status IN ${confirmGuard}
			   AND julianday(updated_at) <= julianday(?)
			   AND NOT EXISTS (
			     SELECT 1 FROM users u JOIN notification_preferences np ON np.user_id = u.stable_user_id
			     WHERE u.email = newsletter_signups.email AND u.email_verified_at IS NOT NULL
			       AND u.deleted_at IS NULL AND u.deleting_at IS NULL
			       AND np.kind = 'newsletter' AND np.channel = 'email'
			       AND julianday(np.updated_at) > julianday(?)
			   )
			 RETURNING stable_id`,
			)
			.bind(at, at, signup.stable_id, tokenHash, now.getTime(), at, at),
		db
			.prepare(
				`INSERT INTO marketing_consent_outbox (id, recipient_id, opted_in, source, occurred_at, created_at)
				 SELECT ?, COALESCE(u.stable_user_id, s.stable_id), 1, 'newsletter_page', ?, ?
				 FROM newsletter_signups s LEFT JOIN users u ON u.email = s.email
				   AND u.email_verified_at IS NOT NULL AND u.deleted_at IS NULL AND u.deleting_at IS NULL
				 WHERE changes() = 1 AND s.stable_id = ?`,
			)
			.bind(outboxId, at, at, signup.stable_id),
		db
			.prepare(
				`INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at)
			 SELECT u.stable_user_id, 'newsletter', 'email', 1, 'email_link', ?
			 FROM users u JOIN newsletter_signups s ON s.email = u.email
			 WHERE changes() = 1 AND s.stable_id = ?
			   AND u.email_verified_at IS NOT NULL AND u.deleted_at IS NULL AND u.deleting_at IS NULL
			 ON CONFLICT (user_id, kind, channel) ${newsletterPreferenceConflictSql}`,
			)
			.bind(at, signup.stable_id),
	])
	if (!confirmed!.results.length) return null
	return { outboxId, email: signup.email }
}

/**
 * Confirm a sign-up from its emailed link. This is the only step that adds an
 * address to the newsletter list. Tokens are single use.
 */
export async function confirmNewsletterSignup(input: {
	env: Pick<SignupEnv, 'APP_DB'> &
		Parameters<typeof auditDatabaseFromEnv>[0] &
		Parameters<typeof enqueueRecordedMarketingConsentChange>[0]['env']
	request: Request
	token: string | null
	now?: Date
}): Promise<NewsletterConfirmResult> {
	const db = input.env.APP_DB
	const now = input.now ?? new Date()
	const ip = getRequestIp(input.request) ?? undefined
	const token = input.token?.trim() ?? ''
	const confirmed = /^[a-f0-9]{64}$/.test(token)
		? await confirmNewsletterChoice(db, await hashToken(token), now)
		: null
	if (!confirmed) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(input.env),
			category: 'account',
			action: 'newsletter_signup_confirm',
			result: 'failure',
			ip,
			path: '/newsletter/confirm',
			reason: 'invalid_link',
		})
		return { ok: false, error: 'invalid_link' }
	}
	// The page already confirmed; telling subscribers never fails the confirm.
	await enqueueRecordedMarketingConsentChange({
		env: input.env,
		outboxId: confirmed.outboxId,
		now,
	})
	deferAuditEvent({
		db: auditDatabaseFromEnv(input.env),
		category: 'account',
		action: 'newsletter_signup_confirm',
		result: 'success',
		ip,
		path: '/newsletter/confirm',
		email: confirmed.email,
	})
	return { ok: true }
}
