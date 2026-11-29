import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
/**
 * Rolling cap on verification emails to one recipient, across signups,
 * resends, and any other `createEmailVerification` caller. The counter key
 * in `_rate_limits` is a hash of the normalized address because that table
 * stores keys in the clear.
 */

import { checkRateLimit, releaseRateLimit } from '#app/rate-limit.ts'
import { parseAccountEmail } from '#worker/identity/account-email-policy.ts'
import {
	loadVerificationRecipientHardBounce,
	verificationHardBounceMessage,
} from '#worker/email/recipient-suppression.ts'

export const verificationEmailCapMax = 5
const verificationEmailCapWindowSeconds = 24 * 60 * 60

const capKeyPrefix = 'verify-email:recipient:'

export const malformedAccountEmailSendMessage =
	"This account's email address is not valid, so we cannot send a verification email. Contact support@kody.codes and we can verify the account another way."

export type VerificationEmailSendBlock = {
	ok: false
	code: 'invalid_email' | 'recipient_hard_bounce' | 'verification_email_cap'
	error: string
	status: 400 | 409 | 429
	retryAfterSeconds: number | null
}

export type VerificationEmailReservation =
	| { ok: true; consumed: boolean; email: string }
	| VerificationEmailSendBlock

export class VerificationEmailRefusedError extends Error {
	readonly code: VerificationEmailSendBlock['code']
	readonly status: VerificationEmailSendBlock['status']
	readonly retryAfterSeconds: number | null

	constructor(block: VerificationEmailSendBlock) {
		super(block.error)
		this.name = 'VerificationEmailRefusedError'
		this.code = block.code
		this.status = block.status
		this.retryAfterSeconds = block.retryAfterSeconds
	}
}

function finiteNumber(value: unknown) {
	if (typeof value === 'number' && Number.isFinite(value)) return value
	if (typeof value === 'string' && value.trim() !== '') {
		const parsed = Number(value)
		if (Number.isFinite(parsed)) return parsed
	}
	return null
}

function isIncompleteRateLimitStore(error: unknown) {
	if (error instanceof TypeError) return true
	const message = error instanceof Error ? error.message : String(error)
	return /no such table/i.test(message) || /is not a function/i.test(message)
}

function isInfrastructureError(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	return (
		error instanceof TypeError ||
		/no such table/i.test(message) ||
		/SQLITE_ERROR/i.test(message) ||
		/\.run is not a function/i.test(message) ||
		/\.batch is not a function/i.test(message) ||
		/\.first is not a function/i.test(message)
	)
}

const sha256Hex = Effect.fn('verification-email-cap.sha256Hex')(function* (
	value: string,
) {
	const digest = yield* outbound(
		'verification-email-cap.sha256Hex.digest',
		() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
		{ timeout: '10 seconds' },
	).pipe(Effect.mapError(outboundCause))
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
})

export const verificationEmailCapKey = Effect.fn(
	'verification-email-cap.verificationEmailCapKey',
)(function* (email: string) {
	const parsed = parseAccountEmail(email)
	const normalized = parsed?.email ?? email.trim().toLowerCase()
	return `${capKeyPrefix}${yield* sha256Hex(normalized)}`
})

function formatVerificationRetry(retryAfterSeconds: number) {
	const seconds = Math.max(1, Math.ceil(retryAfterSeconds))
	if (seconds < 90) return '1 minute'
	if (seconds < 60 * 60) {
		const minutes = Math.ceil(seconds / 60)
		return `${String(minutes)} minutes`
	}
	const hours = Math.ceil(seconds / (60 * 60))
	return hours === 1 ? '1 hour' : `${String(hours)} hours`
}

export const verificationEmailCapMessage = Effect.fn(
	'verification-email-cap.verificationEmailCapMessage',
)(function* (retryAfterSeconds: number, now: Date | undefined = undefined) {
	now ??= new Date(yield* Clock.currentTimeMillis)
	const seconds = Math.max(1, Math.ceil(retryAfterSeconds))
	const retryAt = new Date(now.getTime() + seconds * 1000).toISOString()
	return `This address has already received ${String(verificationEmailCapMax)} verification emails in the last 24 hours. Try again in ${formatVerificationRetry(seconds)} (after ${retryAt}), or use a different address.`
})

const capBlock = Effect.fn('verification-email-cap.capBlock')(function* (
	retryAfterSeconds: number,
	now?: Date,
): Effect.fn.Return<VerificationEmailSendBlock> {
	return {
		ok: false,
		code: 'verification_email_cap',
		error: yield* verificationEmailCapMessage(retryAfterSeconds, now),
		status: 429,
		retryAfterSeconds,
	}
})

const retryAfterForKey = Effect.fn('verification-email-cap.retryAfterForKey')(
	function* (db: D1Database, key: string, nowSeconds: number) {
		return yield* Effect.gen(function* () {
			const row = yield* d1(
				'verification-email-cap.retryAfterForKey.first',
				() =>
					db
						.prepare(
							`SELECT MIN(ts) AS oldest
				 FROM _rate_limits
				 WHERE key = ? AND ts > ?`,
						)
						.bind(key, nowSeconds - verificationEmailCapWindowSeconds)
						.first<{ oldest: number | null }>(),
			).pipe(Effect.mapError(outboundCause))
			const oldest = finiteNumber(row?.oldest)
			if (oldest == null) return verificationEmailCapWindowSeconds
			return Math.max(
				1,
				oldest + verificationEmailCapWindowSeconds - nowSeconds,
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					const error = Cause.squash(cause)
					if (isInfrastructureError(error))
						return verificationEmailCapWindowSeconds
					return yield* Effect.fail(error)
				}),
			),
		)
	},
)

/**
 * Same table `checkRateLimit` creates. Peek runs before that insert, so the
 * first signup of a process has to create it or the count query fails open.
 */
const ensureVerificationEmailCapTable = Effect.fn(
	'verification-email-cap.ensureVerificationEmailCapTable',
)(function* (db: D1Database) {
	yield* d1(
		'verification-email-cap.ensureVerificationEmailCapTable.batch',
		() =>
			db.batch([
				db.prepare(
					`CREATE TABLE IF NOT EXISTS _rate_limits (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				key TEXT NOT NULL,
				ts INTEGER NOT NULL
			)`,
				),
				db.prepare(
					`CREATE INDEX IF NOT EXISTS idx_rate_limits_key_ts ON _rate_limits (key, ts)`,
				),
				db.prepare(
					`CREATE INDEX IF NOT EXISTS idx_rate_limits_ts ON _rate_limits (ts)`,
				),
			]),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Read the cap without consuming a slot. A missing counter (test doubles,
 * table not created yet) allows the send; `reserveVerificationEmailSend`
 * is the authoritative consume.
 */
export const peekVerificationEmailCap = Effect.fn(
	'verification-email-cap.peekVerificationEmailCap',
)(function* (input: {
	db: D1Database
	email: string
	now?: Date
}): Effect.fn.Return<VerificationEmailSendBlock | { ok: true }, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const nowSeconds = Math.floor(now.getTime() / 1000)
	const key = yield* verificationEmailCapKey(input.email)
	return yield* Effect.gen(function* () {
		yield* ensureVerificationEmailCapTable(input.db)
		const row = yield* d1(
			'verification-email-cap.peekVerificationEmailCap.first',
			() =>
				input.db
					.prepare(
						`SELECT COUNT(*) AS count, MIN(ts) AS oldest
				 FROM _rate_limits
				 WHERE key = ? AND ts > ?`,
					)
					.bind(key, nowSeconds - verificationEmailCapWindowSeconds)
					.first<{
						count: number | string | null
						oldest: number | string | null
					}>(),
		).pipe(Effect.mapError(outboundCause))
		const count = finiteNumber(row?.count)
		if (count == null) return { ok: true } as const
		if (count < verificationEmailCapMax) return { ok: true } as const
		const oldest = finiteNumber(row?.oldest)
		const retryAfterSeconds =
			oldest == null
				? verificationEmailCapWindowSeconds
				: Math.max(1, oldest + verificationEmailCapWindowSeconds - nowSeconds)
		return yield* capBlock(retryAfterSeconds, now)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				if (isIncompleteRateLimitStore(error)) return { ok: true } as const
				if (isInfrastructureError(error)) {
					console.warn('verification-email-cap-peek-failed', error)
					return { ok: true } as const
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

const readVerificationSendBlock = Effect.fn(
	'verification-email-cap.readVerificationSendBlock',
)(function* (input: {
	db: D1Database
	email: string
	now?: Date
}): Effect.fn.Return<
	VerificationEmailSendBlock | { ok: true; email: string },
	unknown
> {
	const parsed = parseAccountEmail(input.email)
	if (!parsed) {
		return {
			ok: false,
			code: 'invalid_email',
			error: malformedAccountEmailSendMessage,
			status: 400,
			retryAfterSeconds: null,
		}
	}
	const bounce = yield* legacy(
		'recipient-suppression.loadVerificationRecipientHardBounce',
		() =>
			loadVerificationRecipientHardBounce({
				db: input.db,
				recipient: parsed.email,
			}),
	)
	if (bounce) {
		return {
			ok: false,
			code: 'recipient_hard_bounce',
			error: verificationHardBounceMessage,
			status: 409,
			retryAfterSeconds: null,
		}
	}
	const cap = yield* peekVerificationEmailCap({
		db: input.db,
		email: parsed.email,
		now: input.now,
	})
	if (!cap.ok) return cap
	return { ok: true, email: parsed.email }
})

/** Suppression and cap check that does not consume a slot. */
export const inspectVerificationEmailSend = Effect.fn(
	'verification-email-cap.inspectVerificationEmailSend',
)(function* (input: {
	db: D1Database
	email: string
	now?: Date
}): Effect.fn.Return<
	VerificationEmailSendBlock | { ok: true; email: string },
	unknown
> {
	return yield* readVerificationSendBlock(input)
})

/**
 * Consume one verification-email slot after suppression and the cap peek
 * pass. Callers release the slot when the provider send does not happen.
 */
export const reserveVerificationEmailSend = Effect.fn(
	'verification-email-cap.reserveVerificationEmailSend',
)(function* (input: {
	db: D1Database
	email: string
	now?: Date
}): Effect.fn.Return<VerificationEmailReservation, unknown> {
	const blocked = yield* readVerificationSendBlock(input)
	if (!blocked.ok) return blocked
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const key = yield* verificationEmailCapKey(blocked.email)
	return yield* Effect.gen(function* () {
		const result = yield* legacy('rate-limit.checkRateLimit', () =>
			checkRateLimit(input.db, key, {
				maxRequests: verificationEmailCapMax,
				windowSeconds: verificationEmailCapWindowSeconds,
			}),
		)
		if (!result.allowed) {
			const retryAfterSeconds = yield* retryAfterForKey(
				input.db,
				key,
				Math.floor(now.getTime() / 1000),
			)
			return yield* capBlock(retryAfterSeconds, now)
		}
		return { ok: true, consumed: true, email: blocked.email } as const
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				if (isIncompleteRateLimitStore(error)) {
					return { ok: true, consumed: false, email: blocked.email } as const
				}
				if (isInfrastructureError(error)) {
					console.warn('verification-email-cap-reserve-failed', error)
					return { ok: true, consumed: false, email: blocked.email } as const
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

export const releaseVerificationEmailSend = Effect.fn(
	'verification-email-cap.releaseVerificationEmailSend',
)(function* (db: D1Database, email: string) {
	const key = yield* verificationEmailCapKey(email)
	yield* legacy('rate-limit.releaseRateLimit', () => releaseRateLimit(db, key))
})
