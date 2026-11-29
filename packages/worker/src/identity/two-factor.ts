import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { generateTOTP, getTOTPAuthUri, verifyTOTP } from '@epic-web/totp'
import {
	isSealedSecretPayload,
	openPlatformSecret,
	sealPlatformSecret,
} from '#mcp/secrets/crypto.ts'

/**
 * Epic Stack-style verification rows: an active `2fa` row for a user is the
 * "two-factor enabled" flag, and a `2fa-verify` row holds a pending setup
 * that only becomes active once the user proves they scanned the secret.
 */
export const twoFactorVerificationType = '2fa'
export const twoFactorSetupVerificationType = '2fa-verify'

export type TwoFactorVerificationType =
	| typeof twoFactorVerificationType
	| typeof twoFactorSetupVerificationType

type TwoFactorEnv = Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>

type VerificationRow = {
	secret: string
	algorithm: string
	digits: number
	period: number
	char_set: string
}

function getTwoFactorTarget(userId: number) {
	return String(userId)
}

/**
 * AAD for a TOTP secret: the verification row's target (the integer
 * users.id). Not bound to `type` because confirm promotes `2fa-verify` to
 * `2fa` in place without re-sealing.
 */
export function totpSecretContext(target: string) {
	return `user-db:${target}:totp`
}

export const sealTotpSecret = Effect.fn('two-factor.sealTotpSecret')(function* (
	env: Pick<Env, 'SECRET_STORE_KEY'>,
	target: string,
	secret: string,
) {
	return yield* legacy('two-factor.sealTotpSecret.sealPlatformSecret', () =>
		sealPlatformSecret(env, 'totp-secret', totpSecretContext(target), secret),
	)
})

/** Opens a stored TOTP secret. Anything not sealed fails closed. */
const openStoredTotpSecret = Effect.fn('two-factor.openStoredTotpSecret')(
	function* (env: TwoFactorEnv, target: string, stored: string) {
		if (!isSealedSecretPayload(stored)) {
			return yield* Effect.fail(new Error('Unable to decrypt platform secret.'))
		}
		return yield* legacy(
			'two-factor.openStoredTotpSecret.openPlatformSecret',
			() =>
				openPlatformSecret(
					env,
					'totp-secret',
					totpSecretContext(target),
					stored,
				),
		)
	},
)

export const findTwoFactorVerification = Effect.fn(
	'two-factor.findTwoFactorVerification',
)(function* (db: D1Database, userId: number, type: TwoFactorVerificationType) {
	return yield* Effect.gen(function* () {
		const value1 = yield* Clock.currentTimeMillis
		return yield* d1('two-factor.findTwoFactorVerification.first', () =>
			db
				.prepare(
					`SELECT secret, algorithm, digits, period, char_set
			 FROM verifications
			 WHERE target = ? AND type = ?
			 AND (expires_at IS NULL OR expires_at > ?)`,
				)
				.bind(getTwoFactorTarget(userId), type, value1)
				.first<VerificationRow>(),
		).pipe(Effect.mapError(outboundCause))
	})
})

export const isTwoFactorEnabled = Effect.fn('two-factor.isTwoFactorEnabled')(
	function* (db: D1Database, userId: number) {
		const verification = yield* findTwoFactorVerification(
			db,
			userId,
			twoFactorVerificationType,
		)
		return verification !== null
	},
)

/**
 * Creates (or replaces) a pending two-factor setup and returns the otpauth
 * URI for the user's authenticator app. The setup only activates after
 * `confirmTwoFactorSetup`, so abandoning it never locks the user out.
 */
export const createTwoFactorSetup = Effect.fn(
	'two-factor.createTwoFactorSetup',
)(function* (input: {
	env: TwoFactorEnv
	userId: number
	accountName: string
	issuer: string
}) {
	const { otp: _otp, ...config } = yield* outbound(
		'two-factor.createTwoFactorSetup.generateTOTP',
		() => generateTOTP(),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	const target = getTwoFactorTarget(input.userId)
	const sealedSecret = yield* sealTotpSecret(input.env, target, config.secret)
	yield* d1('two-factor.createTwoFactorSetup.run', () =>
		input.env.APP_DB.prepare(
			`INSERT INTO verifications (
				type, target, secret, algorithm, digits, period, char_set, expires_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
			ON CONFLICT (target, type) DO UPDATE SET
				secret = excluded.secret,
				algorithm = excluded.algorithm,
				digits = excluded.digits,
				period = excluded.period,
				char_set = excluded.char_set,
				expires_at = NULL,
				created_at = CURRENT_TIMESTAMP`,
		)
			.bind(
				twoFactorSetupVerificationType,
				target,
				sealedSecret,
				config.algorithm,
				config.digits,
				config.period,
				config.charSet,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))

	const otpUri = getTOTPAuthUri({
		secret: config.secret,
		algorithm: config.algorithm,
		digits: config.digits,
		period: config.period,
		accountName: input.accountName,
		issuer: input.issuer,
	})
	return { otpUri, secret: config.secret }
})

export const verifyTwoFactorCode = Effect.fn('two-factor.verifyTwoFactorCode')(
	function* (input: {
		env: TwoFactorEnv
		userId: number
		code: string
		type: TwoFactorVerificationType
	}) {
		const verification = yield* findTwoFactorVerification(
			input.env.APP_DB,
			input.userId,
			input.type,
		)
		if (!verification) return false

		const secret = yield* openStoredTotpSecret(
			input.env,
			getTwoFactorTarget(input.userId),
			verification.secret,
		)
		const result = yield* outbound(
			'two-factor.verifyTwoFactorCode.verifyTOTP',
			() =>
				verifyTOTP({
					otp: input.code,
					secret,
					algorithm: verification.algorithm,
					digits: verification.digits,
					period: verification.period,
					charSet: verification.char_set,
				}),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
		return result !== null
	},
)

/**
 * Promotes the pending `2fa-verify` row to the active `2fa` type in place so
 * the exact secret the user scanned stays the active secret. Returns whether
 * a pending row was actually promoted (false when the setup vanished, e.g.
 * a concurrent cancel).
 *
 * The active-row delete (needed to satisfy the UNIQUE(target, type)
 * constraint before promoting) is conditional on a pending row existing so
 * that a concurrent duplicate confirm can never delete the active factor
 * without promoting a replacement.
 */
export const confirmTwoFactorSetup = Effect.fn(
	'two-factor.confirmTwoFactorSetup',
)(function* (db: D1Database, userId: number) {
	const target = getTwoFactorTarget(userId)
	const [, promotion] = yield* d1(
		'two-factor.confirmTwoFactorSetup.batch',
		() =>
			db.batch([
				db
					.prepare(
						`DELETE FROM verifications WHERE target = ? AND type = ?
				 AND EXISTS (
					SELECT 1 FROM verifications WHERE target = ? AND type = ?
				 )`,
					)
					.bind(
						target,
						twoFactorVerificationType,
						target,
						twoFactorSetupVerificationType,
					),
				db
					.prepare(
						`UPDATE verifications SET type = ? WHERE target = ? AND type = ?`,
					)
					.bind(
						twoFactorVerificationType,
						target,
						twoFactorSetupVerificationType,
					),
			]),
	).pipe(Effect.mapError(outboundCause))
	return (promotion?.meta.changes ?? 0) > 0
})

export const cancelTwoFactorSetup = Effect.fn(
	'two-factor.cancelTwoFactorSetup',
)(function* (db: D1Database, userId: number) {
	yield* d1('two-factor.cancelTwoFactorSetup.run', () =>
		db
			.prepare(`DELETE FROM verifications WHERE target = ? AND type = ?`)
			.bind(getTwoFactorTarget(userId), twoFactorSetupVerificationType)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const disableTwoFactor = Effect.fn('two-factor.disableTwoFactor')(
	function* (db: D1Database, userId: number) {
		// Also drop any pending setup so a stale scanned secret can't be
		// re-activated later without going through the full setup flow.
		const result = yield* d1('two-factor.disableTwoFactor.run', () =>
			db
				.prepare(
					`DELETE FROM verifications WHERE target = ? AND type IN (?, ?)`,
				)
				.bind(
					getTwoFactorTarget(userId),
					twoFactorVerificationType,
					twoFactorSetupVerificationType,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return result.meta?.changes ?? 0
	},
)
