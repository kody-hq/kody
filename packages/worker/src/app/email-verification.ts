import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as DateTime from 'effect/DateTime'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { buildVerificationEmail } from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import {
	sendGatedTransactionalEmail,
	type GatedTransactionalSendResult,
} from '#worker/email/transactional-send-policy.ts'
import {
	clearUserEmailVerificationDelivery,
	EmailVerificationSendBlockedError,
	registerTransactionalEmailDelivery,
	setUserEmailVerificationDelivery,
} from '#worker/email/verification-delivery.ts'
import {
	AccountDeletionInProgressError,
	assertAccountWritableDb,
} from '#worker/account/deletion-state.ts'
import {
	buildEmailVerificationUrl,
	discardEmailVerificationToken,
	hashVerificationToken,
	insertEmailVerificationToken,
	retireOtherEmailVerificationTokens,
} from '#worker/identity/email-verification-tokens.ts'
import {
	releaseVerificationEmailSend,
	reserveVerificationEmailSend,
	VerificationEmailRefusedError,
} from '#app/verification-email-cap.ts'

/**
 * The read-only verification check moved to
 * `#worker/identity/email-verification-state.ts` so callers outside the app
 * layer do not pull in the token-minting pipeline. Re-exported for app-layer
 * callers that read it alongside the token helpers below.
 */
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export {
	emailVerificationRequiredMessage,
	isAccountEmailVerified,
} from '#worker/identity/email-verification-state.ts'

export { buildEmailVerificationUrl, hashVerificationToken }

function getVerificationEmailConfig(input: {
	env: Pick<Env, 'APP_BASE_URL' | 'SYSTEM_EMAIL_DOMAIN'> & {
		WRANGLER_IS_LOCAL_DEV?: string
	}
	requestUrl: string | URL
}) {
	return (
		resolveTransactionalEmailConfig({
			env: input.env,
			requestUrl: input.requestUrl,
		}) ?? {
			appBaseUrl: new URL(input.requestUrl).origin,
			fromEmail: `kody@${new URL(input.requestUrl).hostname}`,
		}
	)
}

export const createEmailVerification = Effect.fn(
	'email-verification.createEmailVerification',
)(function* (input: {
	env: Env
	userId: number
	email: string
	requestUrl: string | URL
	redirectTo?: string | null
}) {
	const reservation = yield* legacy(
		'email-verification.reserveVerificationEmailSend',
		() =>
			reserveVerificationEmailSend({
				db: input.env.APP_DB,
				email: input.email,
			}),
	)
	if (!reservation.ok) {
		return yield* Effect.fail(new VerificationEmailRefusedError(reservation))
	}

	let unsentCapEmail = reservation.consumed ? reservation.email : null
	const releaseUnsentCap = Effect.fn('email-verification.releaseUnsentCap')(
		function* () {
			if (!unsentCapEmail) return
			const email = unsentCapEmail
			unsentCapEmail = null
			yield* legacy('email-verification.releaseVerificationEmailSend', () =>
				releaseVerificationEmailSend(input.env.APP_DB, email),
			).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.warn('verification-email-cap-release-failed', error)
					}),
				),
			)
		},
	)

	let minted: Awaited<ReturnType<typeof insertEmailVerificationToken>>
	{
		const attempt = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* legacy(
					'email-verification.insertEmailVerificationToken',
					() =>
						insertEmailVerificationToken({
							db: input.env.APP_DB,
							userId: input.userId,
						}),
				)
			}),
		)
		if (Exit.isFailure(attempt)) {
			const error = Cause.squash(attempt.cause)

			yield* releaseUnsentCap()
			return yield* Effect.fail(error)
		} else {
			minted = attempt.value
		}
	}
	const discardNewToken = Effect.fn('email-verification.discardNewToken')(
		function* () {
			yield* legacy('email-verification.discardEmailVerificationToken', () =>
				discardEmailVerificationToken(input.env.APP_DB, minted.tokenHash),
			)
		},
	)

	const emailConfig = getVerificationEmailConfig({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const verificationUrl = buildEmailVerificationUrl({
		appBaseUrl: emailConfig.appBaseUrl,
		token: minted.token,
		redirectTo: input.redirectTo,
	})
	const email = buildVerificationEmail({
		appBaseUrl: emailConfig.appBaseUrl,
		verificationUrl: verificationUrl.toString(),
	})

	let sendResult: GatedTransactionalSendResult
	{
		const attempt2 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* legacy(
					'email-verification.sendGatedTransactionalEmail',
					() =>
						sendGatedTransactionalEmail({
							db: input.env.APP_DB,
							config: {
								accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
								apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
								apiToken: input.env.CLOUDFLARE_API_TOKEN,
							},
							category: 'essential',
							kind: 'email_verification',
							message: {
								to: input.email,
								from: emailConfig.fromEmail,
								subject: email.subject,
								html: email.html,
								text: email.text,
							},
						}),
				)
			}),
		)
		if (Exit.isFailure(attempt2)) {
			const error = Cause.squash(attempt2.cause)

			yield* discardNewToken()
			yield* releaseUnsentCap()
			return yield* Effect.fail(error)
		} else {
			sendResult = attempt2.value
		}
	}
	if (!sendResult.ok) {
		if ('hold' in sendResult && sendResult.hold) {
			yield* discardNewToken()
			yield* releaseUnsentCap()
			return yield* Effect.fail(
				new EmailVerificationSendBlockedError(sendResult.error),
			)
		}
		// Local dev, preview, and test runtimes may have no email sender
		// configured; those accounts are verified through seeded tokens
		// instead. Anywhere else an unsent verification email would strand
		// the account with no way to verify, so fail hard and let callers
		// roll back.
		if (!(sendResult.skipped && isNonProductionRuntime(input.env))) {
			yield* discardNewToken()
			yield* releaseUnsentCap()
			return yield* Effect.fail(
				new Error(sendResult.error ?? 'Verification email could not be sent.'),
			)
		}
		// A skipped send did not reach the recipient, so it does not count
		// toward the per-address verification cap.
		yield* releaseUnsentCap()
		// This branch only exists for non-production runtimes (checked above),
		// so an operator warning would be noise; keep it informational.
		console.info('email-verification-send-skipped', input.userId)
	}

	if (sendResult.ok && sendResult.messageId) {
		yield* legacy('email-verification.registerTransactionalEmailDelivery', () =>
			registerTransactionalEmailDelivery({
				db: input.env.APP_DB,
				providerMessageId: sendResult.messageId,
				userId: input.userId,
				recipient: input.email,
			}),
		).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('email-verification-delivery-index-failed', error)
				}),
			),
		)
	}
	if (sendResult.ok || sendResult.skipped) {
		yield* legacy('email-verification.setUserEmailVerificationDelivery', () =>
			setUserEmailVerificationDelivery({
				db: input.env.APP_DB,
				userId: input.userId,
				status: 'accepted',
				class: null,
				detail: null,
			}),
		).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('email-verification-delivery-status-failed', error)
				}),
			),
		)
	}

	// The new token is delivered (or the send was deliberately skipped in a
	// non-production runtime); retire older outstanding tokens. Best-effort
	// only: the email is already out, so a cleanup failure must not bubble
	// up and make callers (signup rollback) treat the send as failed —
	// stale tokens expire on their own and are purged when any token
	// verifies.
	yield* legacy('email-verification.retireOtherEmailVerificationTokens', () =>
		retireOtherEmailVerificationTokens(
			input.env.APP_DB,
			input.userId,
			minted.tokenHash,
		),
	)
})

export type VerifyEmailResult =
	| {
			ok: true
			userId: number
			email: string
			stableUserId: OwnerId
			newlyVerified: boolean
	  }
	| { ok: false; reason: 'missing_token' | 'invalid_token' | 'expired_token' }

export const verifyEmailToken = Effect.fn(
	'email-verification.verifyEmailToken',
)(function* (input: {
	db: D1Database
	token: unknown
	now?: Date
}): Effect.fn.Return<VerifyEmailResult, unknown> {
	const token = typeof input.token === 'string' ? input.token.trim() : ''
	if (!token) return { ok: false, reason: 'missing_token' }

	const tokenHash = yield* legacy(
		'email-verification.hashVerificationToken',
		() => hashVerificationToken(token),
	)
	const record = yield* d1('email-verification.first', () =>
		input.db
			.prepare(
				`SELECT ev.id, ev.user_id, ev.expires_at, u.email,
			        u.stable_user_id, u.email_verified_at
			 FROM email_verifications ev
			 INNER JOIN users u ON u.id = ev.user_id
			 WHERE ev.token_hash = ?${andLiveDeletedAtSql()}`,
			)
			.bind(tokenHash)
			.first<{
				id: number
				user_id: number
				expires_at: number
				email: string
				stable_user_id: OwnerId
				email_verified_at: string | null
			}>(),
	).pipe(Effect.mapError(outboundCause))
	const now = input.now ?? (yield* DateTime.nowAsDate)

	if (!record) return { ok: false, reason: 'invalid_token' }
	if (record.expires_at < now.getTime()) {
		yield* d1('email-verification.run', () =>
			input.db
				.prepare(`DELETE FROM email_verifications WHERE id = ?`)
				.bind(record.id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return { ok: false, reason: 'expired_token' }
	}

	const attempt3 = yield* Effect.gen(function* () {
		yield* legacy('email-verification.assertAccountWritableDb', () =>
			assertAccountWritableDb(input.db, record.stable_user_id),
		)

		return { kind: 'continue' } as const
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof AccountDeletionInProgressError) {
					return {
						kind: 'return',
						value: { ok: false, reason: 'invalid_token' },
					} as const
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (attempt3.kind === 'return') return attempt3.value

	const newlyVerified = !record.email_verified_at
	const verifiedAt = now.toISOString()
	const stamped = yield* d1('email-verification.run', () =>
		input.db
			.prepare(
				`UPDATE users
			 SET email_verified_at = COALESCE(email_verified_at, ?),
			     updated_at = CURRENT_TIMESTAMP
			 WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
			)
			.bind(verifiedAt, record.user_id)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((stamped.meta.changes ?? 0) !== 1) {
		return { ok: false, reason: 'invalid_token' }
	}
	yield* legacy('email-verification.clearUserEmailVerificationDelivery', () =>
		clearUserEmailVerificationDelivery(input.db, record.user_id),
	).pipe(Effect.catch(() => Effect.sync(() => undefined)))
	yield* d1('email-verification.run', () =>
		input.db
			.prepare(`DELETE FROM email_verifications WHERE user_id = ?`)
			.bind(record.user_id)
			.run(),
	).pipe(Effect.mapError(outboundCause))

	return {
		ok: true,
		userId: record.user_id,
		email: record.email,
		stableUserId: record.stable_user_id,
		newlyVerified,
	}
})
