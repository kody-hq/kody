import * as Effect from 'effect/Effect'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { toHex } from '@kody-internal/shared/hex.ts'

export const passwordResetTokenBytes = 32
export const passwordResetTokenExpiryMs = 60 * 60 * 1000
export const adminPasswordSetupTokenExpiryMs = 7 * 24 * 60 * 60 * 1000

export function generatePasswordResetToken() {
	const bytes = new Uint8Array(passwordResetTokenBytes)
	crypto.getRandomValues(bytes)
	return toHex(bytes)
}

export const hashPasswordResetToken = Effect.fn(
	'password-reset-tokens.hashPasswordResetToken',
)(function* (token: string) {
	const data = new TextEncoder().encode(token)
	const digest = yield* outbound(
		'password-reset-tokens.hashPasswordResetToken.digest',
		() => crypto.subtle.digest('SHA-256', data),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	return toHex(new Uint8Array(digest))
})

export const createPasswordResetToken = Effect.fn(
	'password-reset-tokens.createPasswordResetToken',
)(function* (input: { db: D1Database; userId: number; expiresAt: number }) {
	const token = generatePasswordResetToken()
	const tokenHash = yield* hashPasswordResetToken(token)

	yield* d1('password-reset-tokens.createPasswordResetToken.run', () =>
		input.db
			.prepare(`DELETE FROM password_resets WHERE user_id = ?`)
			.bind(input.userId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	yield* d1('password-reset-tokens.createPasswordResetToken.run', () =>
		input.db
			.prepare(
				`INSERT INTO password_resets (user_id, token_hash, expires_at)
			 VALUES (?, ?, ?)`,
			)
			.bind(input.userId, tokenHash, input.expiresAt)
			.run(),
	).pipe(Effect.mapError(outboundCause))

	return { token, tokenHash, expiresAt: input.expiresAt }
})
