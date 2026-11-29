import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import { AccountDeletionInProgressError } from '#worker/account/deletion-state.ts'

const verificationTokenBytes = 32
export const verificationTokenExpiryMs = 24 * 60 * 60 * 1000

export function generateVerificationToken() {
	const bytes = new Uint8Array(verificationTokenBytes)
	crypto.getRandomValues(bytes)
	return toHex(bytes)
}

export const hashVerificationToken = Effect.fn(
	'email-verification-tokens.hashVerificationToken',
)(function* (token: string) {
	const data = new TextEncoder().encode(token)
	const digest = yield* outbound(
		'email-verification-tokens.hashVerificationToken.digest',
		() => crypto.subtle.digest('SHA-256', data),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	return toHex(new Uint8Array(digest))
})

/** Builds `/verify-email` with token and an optional safe post-verify resume target. */
export function buildEmailVerificationUrl(input: {
	appBaseUrl: string
	token: string
	redirectTo?: string | null
}) {
	const verificationUrl = new URL('/verify-email', input.appBaseUrl)
	verificationUrl.searchParams.set('token', input.token)
	const safeRedirectTo = normalizeRedirectTo(input.redirectTo)
	if (safeRedirectTo) {
		verificationUrl.searchParams.set('redirectTo', safeRedirectTo)
	}
	return verificationUrl
}

export const insertEmailVerificationToken = Effect.fn(
	'email-verification-tokens.insertEmailVerificationToken',
)(function* (input: { db: D1Database; userId: number; now?: Date }) {
	const token = generateVerificationToken()
	const tokenHash = yield* hashVerificationToken(token)
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const expiresAt = now.getTime() + verificationTokenExpiryMs
	const inserted = yield* d1(
		'email-verification-tokens.insertEmailVerificationToken.run',
		() =>
			input.db
				.prepare(
					`INSERT INTO email_verifications (user_id, token_hash, expires_at)
			 SELECT id, ?, ?
			 FROM users
			 WHERE id = ? AND deleting_at IS NULL`,
				)
				.bind(tokenHash, expiresAt, input.userId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((inserted.meta.changes ?? 0) !== 1) {
		return yield* Effect.fail(new AccountDeletionInProgressError())
	}
	return { token, tokenHash, expiresAt }
})

export const discardEmailVerificationToken = Effect.fn(
	'email-verification-tokens.discardEmailVerificationToken',
)(function* (db: D1Database, tokenHash: string) {
	yield* d1('email-verification-tokens.discardEmailVerificationToken.run', () =>
		db
			.prepare(`DELETE FROM email_verifications WHERE token_hash = ?`)
			.bind(tokenHash)
			.run(),
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(Effect.catch(() => Effect.sync(() => (() => undefined)())))
})

export const retireOtherEmailVerificationTokens = Effect.fn(
	'email-verification-tokens.retireOtherEmailVerificationTokens',
)(function* (db: D1Database, userId: number, tokenHash: string) {
	yield* d1(
		'email-verification-tokens.retireOtherEmailVerificationTokens.run',
		() =>
			db
				.prepare(
					`DELETE FROM email_verifications WHERE user_id = ? AND token_hash != ?`,
				)
				.bind(userId, tokenHash)
				.run(),
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(
			Effect.catch((value) =>
				Effect.sync(() =>
					((error) => {
						console.warn('email-verification-token-cleanup-failed', error)
					})(value),
				),
			),
		)
})

export const deleteEmailVerificationsForUser = Effect.fn(
	'email-verification-tokens.deleteEmailVerificationsForUser',
)(function* (db: D1Database, userId: number) {
	yield* d1(
		'email-verification-tokens.deleteEmailVerificationsForUser.run',
		() =>
			db
				.prepare(`DELETE FROM email_verifications WHERE user_id = ?`)
				.bind(userId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})
