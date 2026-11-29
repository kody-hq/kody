import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import { checkRateLimit, type RateLimitConfig } from '#worker/rate-limit.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import {
	readLatestSystemEmailSend,
	type SystemEmailSendRecord,
} from '#worker/email/system-email-sends.ts'
import { auditDatabaseFromEnv, logAuditEvent } from '#worker/audit-log.ts'
import {
	assertClaimUsernameAvailable,
	convertGuestInPlace,
	findClaimTargetByEmail,
	GuestClaimError,
	mergeGuestIntoAccount,
	readClaimableGuestUser,
	type GuestClaimResult,
} from './guest-claim.ts'
import type { GuestAccount } from './guest-accounts.ts'

export const guestClaimCodeTtlMs = 15 * 60 * 1000
export const guestClaimCodeMaxAttempts = 5

/** Fresh claim codes per guest per hour (each resets the guess counter). */
export const guestClaimStartRateLimit: RateLimitConfig = {
	maxRequests: 5,
	windowSeconds: 60 * 60,
}

export type GuestClaimCodeErrorCode =
	| 'email_invalid'
	| 'code_missing'
	| 'code_invalid'
	| 'code_expired'
	| 'too_many_attempts'
	| 'send_failed'
	| 'rate_limited'

export const guestClaimCodeEmailKind = 'guest_claim_code'

export class GuestClaimCodeError extends Error {
	readonly code: GuestClaimCodeErrorCode
	/** What Kody knows about delivery of the latest code email, when relevant. */
	readonly deliveryNote: string | null
	constructor(
		code: GuestClaimCodeErrorCode,
		message: string,
		options: { deliveryNote?: string | null } = {},
	) {
		super(message)
		this.name = 'GuestClaimCodeError'
		this.code = code
		this.deliveryNote = options.deliveryNote ?? null
	}
}

const failedDeliveryStatuses = new Set([
	'bounced',
	'failed',
	'rejected',
	'complained',
])

/** One sentence on the latest claim code email, from Cloudflare's reports. */
export function describeClaimCodeDelivery(
	send: SystemEmailSendRecord | null,
): string {
	if (!send) {
		return 'Kody has no record that its mail provider accepted the code email.'
	}
	const id = send.providerMessageId
	const status = send.deliveryStatus
	if (!status) {
		return `Kody's mail provider accepted the code email (message ${id}) but has not confirmed delivery yet.`
	}
	if (status === 'delivered') {
		return `Kody's mail provider reports the code email (message ${id}) was delivered to the recipient's mail server; if it is not in the inbox, it may be in spam or held by a filter.`
	}
	if (status === 'deferred') {
		return `Delivery of the code email (message ${id}) is delayed; the mail provider is still retrying.`
	}
	if (failedDeliveryStatuses.has(status)) {
		return `The code email (message ${id}) was not delivered (${status}).`
	}
	return `The latest delivery report for the code email (message ${id}) is ${status}.`
}

const latestClaimCodeDeliveryNote = Effect.fn(
	'guest/guest-claim-code.latestClaimCodeDeliveryNote',
)(function* (db: D1Database, email: string) {
	return describeClaimCodeDelivery(
		yield* legacy(
			'guest/guest-claim-code.latestClaimCodeDeliveryNote.readLatestSystemEmailSend',
			() =>
				readLatestSystemEmailSend({
					db,
					recipient: email,
					kind: guestClaimCodeEmailKind,
				}),
		),
	)
})

type ClaimCodeRow = {
	person_id: string
	email: string
	username: string | null
	mode: 'new' | 'merge'
	code_hash: string
	attempts: number
	expires_at: string
	created_at: string
}

const hashClaimCode = Effect.fn('guest/guest-claim-code.hashClaimCode')(
	function* (code: string) {
		const digest = yield* outbound(
			'guest/guest-claim-code.hashClaimCode.digest',
			() =>
				crypto.subtle.digest(
					'SHA-256',
					new TextEncoder().encode(`guest-claim:${code}`),
				),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
		return Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, '0'),
		).join('')
	},
)

function mintSixDigitCode() {
	const value = crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000
	return value.toString().padStart(6, '0')
}

function isPlausibleEmail(email: string) {
	return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254
}

const enforceClaimLimit = Effect.fn('guest/guest-claim-code.enforceClaimLimit')(
	function* (db: D1Database, key: string, maxRequests: number) {
		const result = yield* legacy(
			'guest/guest-claim-code.enforceClaimLimit.checkRateLimit',
			() =>
				checkRateLimit(db, key, {
					maxRequests,
					windowSeconds: 3600,
				}),
		)
		if (!result.allowed)
			return yield* Effect.fail(
				new GuestClaimCodeError(
					'rate_limited',
					'Too many claim requests. Wait an hour and try again.',
				),
			)
	},
)

function claimCodeEmail(input: {
	code: string
	appBaseUrl: string
	mode: 'new' | 'merge'
}) {
	if (input.mode === 'merge') {
		const subject = `Give your agent access to your Kody account: ${input.code}`
		const text = `This code gives the agent that asked access to the existing Kody account for this email, including its packages, secrets, email and jobs.\n\nYour code is ${input.code}. It expires in 15 minutes. Only enter it or share it with your own agent.\n\nIf you did not ask for this, ignore this email. Your account is unchanged.`
		return {
			subject,
			text,
			html: text
				.split('\n\n')
				.map((part) => `<p>${part}</p>`)
				.join(''),
		}
	}
	const subject = `Your Kody claim code: ${input.code}`
	const text = [
		`Your code to claim your Kody guest account is ${input.code}.`,
		'',
		'Read it to your agent to finish claiming. It expires in 15 minutes.',
		'',
		`If you did not ask for this, you can ignore this email. ${input.appBaseUrl}`,
	].join('\n')
	const html = `<p>Your code to claim your Kody guest account is <strong style="font-size:20px;letter-spacing:2px">${input.code}</strong>.</p><p>Read it to your agent to finish claiming. It expires in 15 minutes.</p><p>If you did not ask for this, you can ignore this email.</p>`
	return { subject, text, html }
}

export type GuestClaimStartResult = {
	email: string
	mode: 'new' | 'merge'
	expiresAt: string
	/** Non-production runtimes have no mail sender; the code comes back here. */
	devCode: string | null
	/** Cloudflare Email Sending message id; null when no email went out. */
	providerMessageId: string | null
	/**
	 * `accepted`: the mail provider took the email, inbox delivery is not
	 * confirmed. `dev_code`: non-production send failed or was skipped.
	 */
	codeDelivery: 'accepted' | 'dev_code'
}

/**
 * Agent-led claim, step one: check the request, then email a one-time code
 * the person reads back to their agent.
 */
export const startGuestClaim = Effect.fn(
	'guest/guest-claim-code.startGuestClaim',
)(function* (input: {
	env: Env
	guest: GuestAccount
	email: string
	username?: string | null
	merge?: boolean
	requestUrl: string
	requestIp?: string | null
	now?: Date
}): Effect.fn.Return<GuestClaimStartResult, unknown> {
	const { env, guest } = input
	const db = env.APP_DB
	yield* readClaimableGuestUser(db, guest)
	const email = normalizeEmail(input.email)
	if (!isPlausibleEmail(email)) {
		return yield* Effect.fail(
			new GuestClaimCodeError(
				'email_invalid',
				'That does not look like an email address.',
			),
		)
	}
	const mode = input.merge ? 'merge' : 'new'
	yield* enforceClaimLimit(db, `guest-claim-start:email:${email}`, 5)
	if (input.requestIp)
		yield* enforceClaimLimit(db, `guest-claim-start:ip:${input.requestIp}`, 10)
	let username: string | null = null
	if (mode === 'merge') {
		if (!(yield* findClaimTargetByEmail(db, email))) {
			return yield* Effect.fail(
				new GuestClaimError(
					'no_account',
					'No Kody account uses that email. Claim into a new account with a username instead.',
				),
			)
		}
	} else {
		if (!input.username?.trim()) {
			return yield* Effect.fail(
				new GuestClaimError(
					'username_invalid',
					'Pick a username for the new account, or ask to merge into an existing account.',
				),
			)
		}
		if (yield* findClaimTargetByEmail(db, email)) {
			return yield* Effect.fail(
				new GuestClaimError(
					'email_taken',
					'That email already has a Kody account. Ask to merge into it instead.',
				),
			)
		}
		username = yield* assertClaimUsernameAvailable(
			env,
			input.username,
			guest.personId,
		)
	}
	const startLimit = yield* legacy(
		'guest/guest-claim-code.startGuestClaim.checkRateLimit',
		() =>
			checkRateLimit(
				db,
				`guest-claim-start:${guest.personId}`,
				guestClaimStartRateLimit,
			),
	)
	if (!startLimit.allowed) {
		return yield* Effect.fail(
			new GuestClaimCodeError(
				'rate_limited',
				'Too many claim codes were sent for this guest account. Wait an hour, or use the claim link instead.',
			),
		)
	}
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const code = mintSixDigitCode()
	const expiresAt = new Date(now.getTime() + guestClaimCodeTtlMs).toISOString()
	const writeCode = Effect.fn('guest/guest-claim-code.writeCode')(function* () {
		return yield* d1('guest/guest-claim-code.writeCode.run', () =>
			db
				.prepare(
					`INSERT INTO guest_claim_codes
				(person_id, email, username, mode, code_hash, attempts, expires_at, created_at)
			 VALUES (?, ?, ?, ?, ?, 0, ?, ?)
			 ON CONFLICT(person_id) DO UPDATE SET
				email = excluded.email, username = excluded.username, mode = excluded.mode,
				code_hash = excluded.code_hash, attempts = 0,
				expires_at = excluded.expires_at, created_at = excluded.created_at`,
				)
				.bind(
					guest.personId,
					email,
					username,
					mode,
					codeHash,
					expiresAt,
					now.toISOString(),
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	})
	const codeHash = yield* hashClaimCode(code)
	const emailConfig = resolveTransactionalEmailConfig({
		env,
		requestUrl: input.requestUrl,
	}) ?? {
		appBaseUrl: new URL(input.requestUrl).origin,
		fromEmail: `kody@${new URL(input.requestUrl).hostname}`,
	}
	const message = claimCodeEmail({
		code,
		appBaseUrl: emailConfig.appBaseUrl,
		mode,
	})
	const nonProduction = isNonProductionRuntime(env)
	const sent = yield* Effect.catch(
		legacy(
			'guest/guest-claim-code.startGuestClaim.sendGatedTransactionalEmail',
			() =>
				sendGatedTransactionalEmail({
					db,
					config: {
						accountId: env.CLOUDFLARE_ACCOUNT_ID,
						apiBaseUrl: env.CLOUDFLARE_API_BASE_URL,
						apiToken: env.CLOUDFLARE_API_TOKEN,
					},
					category: 'essential',
					kind: guestClaimCodeEmailKind,
					message: {
						to: email,
						from: emailConfig.fromEmail,
						subject: message.subject,
						html: message.html,
						text: message.text,
					},
				}),
		),
		(error: unknown) =>
			Effect.sync(() => {
				console.warn('guest-claim-code-send-threw', {
					error: error instanceof Error ? error.message : String(error),
				})
				return { ok: false as const, error: 'provider_error' }
			}),
	)
	const providerMessageId = sent.ok ? (sent.messageId ?? null) : null
	const failure = sent.ok
		? null
		: 'hold' in sent && sent.hold
			? `held:${sent.code}`
			: 'skipped' in sent && sent.skipped
				? 'skipped'
				: 'provider_error'
	void (yield* legacy(
		'guest/guest-claim-code.startGuestClaim.logAuditEvent',
		() =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'guest_claim_code_sent',
				result: sent.ok ? 'success' : 'failure',
				email,
				reason: sent.ok
					? `mode=${mode};message_id=${providerMessageId ?? 'none'}`
					: `mode=${mode};error=${failure}`,
			}),
	))
	if (!sent.ok && !nonProduction) {
		return yield* Effect.fail(
			new GuestClaimCodeError(
				'send_failed',
				failure?.startsWith('held:')
					? 'Kody is holding email to that address after earlier delivery problems, so no claim code was sent.'
					: 'Kody could not send the claim code email. Try again in a minute.',
			),
		)
	}
	yield* writeCode()
	return {
		email,
		mode,
		expiresAt,
		devCode: nonProduction ? code : null,
		providerMessageId,
		codeDelivery: sent.ok ? 'accepted' : 'dev_code',
	}
})

/** Agent-led claim, step two: check the code and finish the claim. */
export const finishGuestClaim = Effect.fn(
	'guest/guest-claim-code.finishGuestClaim',
)(function* (input: {
	env: Env
	guest: GuestAccount
	code: string
	baseUrl: string
	requestIp?: string | null
	now?: Date
	/** `email_code` from the claim page, `agent` (default) from guestClaimFinish. */
	method?: 'email_code' | 'agent'
}): Effect.fn.Return<GuestClaimResult, unknown> {
	const { env, guest } = input
	const db = env.APP_DB
	let row = yield* d1('guest/guest-claim-code.finishGuestClaim.first', () =>
		db
			.prepare(`SELECT * FROM guest_claim_codes WHERE person_id = ?`)
			.bind(guest.personId)
			.first<ClaimCodeRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) {
		return yield* Effect.fail(
			new GuestClaimCodeError(
				'code_missing',
				`No claim is in progress. Start one with the person's email first.`,
			),
		)
	}
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	yield* enforceClaimLimit(db, `guest-claim-finish:email:${row.email}`, 10)
	if (input.requestIp)
		yield* enforceClaimLimit(db, `guest-claim-finish:ip:${input.requestIp}`, 30)
	const consumed = yield* d1(
		'guest/guest-claim-code.finishGuestClaim.first',
		() =>
			db
				.prepare(
					`UPDATE guest_claim_codes SET attempts = attempts + 1 WHERE person_id = ? AND attempts < ? AND expires_at > ? RETURNING *`,
				)
				.bind(guest.personId, guestClaimCodeMaxAttempts, now.toISOString())
				.first<ClaimCodeRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (consumed) row = consumed
	else {
		const current = yield* d1(
			'guest/guest-claim-code.finishGuestClaim.first',
			() =>
				db
					.prepare(`SELECT * FROM guest_claim_codes WHERE person_id = ?`)
					.bind(guest.personId)
					.first<ClaimCodeRow>(),
		).pipe(Effect.mapError(outboundCause))
		if (!current)
			return yield* Effect.fail(
				new GuestClaimCodeError(
					'code_missing',
					'No claim is in progress. Start again to get a new code.',
				),
			)
		row = current
	}
	if (Date.parse(row.expires_at) <= now.getTime()) {
		return yield* Effect.fail(
			new GuestClaimCodeError(
				'code_expired',
				'That code expired. Start the claim again to get a new one.',
				{ deliveryNote: yield* latestClaimCodeDeliveryNote(db, row.email) },
			),
		)
	}
	if (!consumed) {
		return yield* Effect.fail(
			new GuestClaimCodeError(
				'too_many_attempts',
				'Too many wrong codes. Start the claim again to get a new one.',
				{ deliveryNote: yield* latestClaimCodeDeliveryNote(db, row.email) },
			),
		)
	}
	const code = input.code.replace(/\D/g, '')
	if (
		!(yield* Effect.gen(function* () {
			const outboundArg1 = yield* hashClaimCode(code)
			return yield* legacy(
				'guest/guest-claim-code.finishGuestClaim.timingSafeEqualString',
				() => timingSafeEqualString(outboundArg1, row.code_hash),
			)
		}))
	) {
		if (row.attempts >= guestClaimCodeMaxAttempts) {
			yield* d1('guest/guest-claim-code.finishGuestClaim.run', () =>
				db
					.prepare(
						`DELETE FROM guest_claim_codes WHERE person_id = ? AND code_hash = ?`,
					)
					.bind(guest.personId, row.code_hash)
					.run(),
			).pipe(Effect.mapError(outboundCause))
		}
		return yield* Effect.fail(
			new GuestClaimCodeError(
				'code_invalid',
				'That code is not right. Check the email and try again.',
				{ deliveryNote: yield* latestClaimCodeDeliveryNote(db, row.email) },
			),
		)
	}
	const deleted = yield* d1('guest/guest-claim-code.finishGuestClaim.run', () =>
		db
			.prepare(
				`DELETE FROM guest_claim_codes WHERE person_id = ? AND code_hash = ?`,
			)
			.bind(guest.personId, row.code_hash)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	if (deleted.meta.changes !== 1)
		return yield* Effect.fail(
			new GuestClaimCodeError(
				'code_missing',
				'No claim is in progress. Start again to get a new code.',
			),
		)
	return yield* Effect.gen(function* () {
		if (row.mode === 'merge') {
			const target = yield* findClaimTargetByEmail(db, row.email)
			if (!target) {
				return yield* Effect.fail(
					new GuestClaimError(
						'no_account',
						'No Kody account uses that email anymore.',
					),
				)
			}
			return yield* mergeGuestIntoAccount({
				env,
				guest,
				target,
				baseUrl: input.baseUrl,
				now,
				method: input.method ?? 'agent',
			})
		}
		return yield* convertGuestInPlace({
			env,
			guest,
			email: row.email,
			username: row.username ?? '',
			now,
			method: input.method ?? 'agent',
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				yield* d1('guest/guest-claim-code.finishGuestClaim.run', () =>
					db
						.prepare(
							`INSERT INTO guest_claim_codes (person_id, email, username, mode, code_hash, attempts, expires_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(person_id) DO NOTHING`,
						)
						.bind(
							guest.personId,
							row.email,
							row.username,
							row.mode,
							row.code_hash,
							row.attempts,
							row.expires_at,
							row.created_at,
						)
						.run(),
				).pipe(Effect.mapError(outboundCause))
				return yield* Effect.fail(error)
			}),
		),
	)
})
