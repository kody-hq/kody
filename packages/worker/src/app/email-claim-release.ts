import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Cause from 'effect/Cause'
import * as Exit from 'effect/Exit'
import * as DateTime from 'effect/DateTime'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { hashVerificationToken } from '#app/email-verification.ts'
import {
	buildDeletedAccountReleaseEmail,
	buildEmailClaimReleaseEmail,
} from '#app/email/messages.ts'
import { consumeDeletedAccountReleaseToken } from '#worker/identity/deleted-account-identity-release.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import {
	countRecentEmailClaimReleases,
	releaseAccountEmailClaim,
	resolveReleasableEmailClaim,
} from '#worker/identity/email-claims.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

export const emailClaimReleaseRequestRateLimitConfig = {
	maxRequests: 3,
	windowSeconds: 15 * 60,
}

export const emailClaimReleaseSuccessRateLimitConfig = {
	maxRequests: 3,
	windowSeconds: 24 * 60 * 60,
}

const emailClaimReleaseTokenBytes = 32
const emailClaimReleaseTokenExpiryMs = 24 * 60 * 60 * 1000

function generateEmailClaimReleaseToken() {
	const bytes = new Uint8Array(emailClaimReleaseTokenBytes)
	crypto.getRandomValues(bytes)
	return toHex(bytes)
}

function getEmailClaimReleaseConfig(input: {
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

export const createEmailClaimReleaseVerification = Effect.fn(
	'email-claim-release.createEmailClaimReleaseVerification',
)(function* (input: {
	env: Env
	userId: number
	currentEmail: string
	email: string
	requestUrl: string | URL
}) {
	const email = normalizeEmail(input.email)
	const releasable = yield* legacy(
		'email-claim-release.resolveReleasableEmailClaim',
		() =>
			resolveReleasableEmailClaim({
				db: input.env.APP_DB,
				userId: input.userId,
				currentEmail: input.currentEmail,
				email,
			}),
	)
	if (!releasable.ok) {
		return yield* Effect.fail(
			new EmailClaimReleaseRequestError(releasable.reason),
		)
	}
	yield* sendEmailClaimReleaseLink({
		env: input.env,
		userId: input.userId,
		email,
		requestUrl: input.requestUrl,
		buildMessage: buildEmailClaimReleaseEmail,
	})
})

/**
 * Mail a link that proves the signup email before a soft-deleted account
 * holding it is superseded. Password signup alone is not proof.
 */
export const createDeletedAccountReleaseVerification = Effect.fn(
	'email-claim-release.createDeletedAccountReleaseVerification',
)(function* (input: {
	env: Env
	deletedUserId: number
	email: string
	requestUrl: string | URL
}) {
	yield* sendEmailClaimReleaseLink({
		env: input.env,
		userId: input.deletedUserId,
		email: normalizeEmail(input.email),
		requestUrl: input.requestUrl,
		buildMessage: buildDeletedAccountReleaseEmail,
		// One mail per address per window, however many signups or resets ask.
		onlyIfNoneWithinSeconds:
			emailClaimReleaseRequestRateLimitConfig.windowSeconds,
	})
})

const sendEmailClaimReleaseLink = Effect.fn(
	'email-claim-release.sendEmailClaimReleaseLink',
)(function* (input: {
	env: Env
	userId: number
	email: string
	requestUrl: string | URL
	buildMessage: (input: {
		appBaseUrl: string
		email: string
		verificationUrl: string
	}) => { subject: string; html: string; text: string }
	/** Reserve atomically and skip the send when a link is this recent. */
	onlyIfNoneWithinSeconds?: number
}) {
	const email = input.email
	const token = generateEmailClaimReleaseToken()
	const tokenHash = yield* legacy(
		'email-claim-release.hashVerificationToken',
		() => hashVerificationToken(token),
	)
	const expiresAt =
		(yield* Clock.currentTimeMillis) + emailClaimReleaseTokenExpiryMs
	let restorePrevious: (() => Effect.Effect<void, unknown>) | null = null

	if (input.onlyIfNoneWithinSeconds == null) {
		yield* d1('email-claim-release.run', () =>
			input.env.APP_DB.prepare(
				`DELETE FROM pending_email_claim_releases WHERE user_id = ? AND email = ?`,
			)
				.bind(input.userId, email)
				.run(),
		).pipe(Effect.mapError(outboundCause))

		yield* d1('email-claim-release.run', () =>
			input.env.APP_DB.prepare(
				`INSERT INTO pending_email_claim_releases (user_id, email, token_hash, expires_at)
			 VALUES (?, ?, ?, ?)`,
			)
				.bind(input.userId, email, tokenHash, expiresAt)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	} else {
		// (user_id, email) is unique. A recent link wins; a stale one is
		// swapped in place (restored if the new mail fails); a concurrent
		// caller that loses the swap or insert sends nothing.
		const existing = yield* d1('email-claim-release.first', () =>
			input.env.APP_DB.prepare(
				`SELECT id, token_hash, expires_at, created_at,
			        created_at > datetime('now', ?) AS recent
			 FROM pending_email_claim_releases
			 WHERE user_id = ? AND email = ?`,
			)
				.bind(`-${input.onlyIfNoneWithinSeconds} seconds`, input.userId, email)
				.first<{
					id: number
					token_hash: string
					expires_at: number
					created_at: string
					recent: number
				}>(),
		).pipe(Effect.mapError(outboundCause))
		if (existing?.recent) return
		if (existing) {
			const swapped = yield* d1('email-claim-release.run', () =>
				input.env.APP_DB.prepare(
					`UPDATE pending_email_claim_releases
				 SET token_hash = ?, expires_at = ?, created_at = CURRENT_TIMESTAMP
				 WHERE id = ? AND token_hash = ?`,
				)
					.bind(tokenHash, expiresAt, existing.id, existing.token_hash)
					.run(),
			).pipe(Effect.mapError(outboundCause))
			if ((swapped.meta.changes ?? 0) === 0) return
			restorePrevious = Effect.fnUntraced(function* () {
				yield* d1('email-claim-release.run', () =>
					input.env.APP_DB.prepare(
						`UPDATE pending_email_claim_releases
					 SET token_hash = ?, expires_at = ?, created_at = ?
					 WHERE token_hash = ?`,
					)
						.bind(
							existing.token_hash,
							existing.expires_at,
							existing.created_at,
							tokenHash,
						)
						.run(),
				).pipe(Effect.mapError(outboundCause))
			})
		} else {
			const attempt = yield* Effect.gen(function* () {
				const reserved = yield* d1('email-claim-release.run', () =>
					input.env.APP_DB.prepare(
						`INSERT INTO pending_email_claim_releases (user_id, email, token_hash, expires_at)
				 SELECT ?, ?, ?, ?
				 WHERE NOT EXISTS (
				   SELECT 1 FROM pending_email_claim_releases
				   WHERE user_id = ? AND email = ?
				 )`,
					)
						.bind(
							input.userId,
							email,
							tokenHash,
							expiresAt,
							input.userId,
							email,
						)
						.run(),
				).pipe(Effect.mapError(outboundCause))
				if ((reserved.meta.changes ?? 0) === 0)
					return { kind: 'return', value: undefined } as const

				return { kind: 'continue' } as const
			}).pipe(
				Effect.catchCause((caughtCause) =>
					Effect.gen(function* () {
						const error = Cause.squash(caughtCause)

						if (getUniqueConstraintField(error))
							return { kind: 'return', value: undefined } as const
						return yield* Effect.fail(error)
					}),
				),
			)
			if (attempt.kind === 'return') return attempt.value
		}
	}

	const discardNewToken = Effect.fn('email-claim-release.discardNewToken')(
		function* () {
			if (restorePrevious) {
				yield* restorePrevious().pipe(Effect.ignore)
				return
			}
			yield* d1('email-claim-release.run', () =>
				input.env.APP_DB.prepare(
					`DELETE FROM pending_email_claim_releases WHERE token_hash = ?`,
				)
					.bind(tokenHash)
					.run(),
			)
				.pipe(Effect.mapError(outboundCause))
				.pipe(Effect.catch(() => Effect.sync(() => undefined)))
		},
	)

	const emailConfig = getEmailClaimReleaseConfig({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const verificationUrl = new URL(
		'/verify-email-claim-release',
		emailConfig.appBaseUrl,
	)
	verificationUrl.searchParams.set('token', token)
	const message = input.buildMessage({
		appBaseUrl: emailConfig.appBaseUrl,
		email,
		verificationUrl: verificationUrl.toString(),
	})

	let sendResult: Awaited<ReturnType<typeof sendGatedTransactionalEmail>>
	{
		const attempt2 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* legacy(
					'email-claim-release.sendGatedTransactionalEmail',
					() =>
						sendGatedTransactionalEmail({
							db: input.env.APP_DB,
							config: {
								accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
								apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
								apiToken: input.env.CLOUDFLARE_API_TOKEN,
							},
							category: 'essential',
							kind: 'email_claim_release',
							message: {
								to: email,
								from: emailConfig.fromEmail,
								subject: message.subject,
								html: message.html,
								text: message.text,
							},
						}),
				)
			}),
		)
		if (Exit.isFailure(attempt2)) {
			const error = Cause.squash(attempt2.cause)

			yield* discardNewToken()
			return yield* Effect.fail(error)
		} else {
			sendResult = attempt2.value
		}
	}
	if (!sendResult.ok) {
		if ('hold' in sendResult && sendResult.hold) {
			yield* discardNewToken()
			return yield* Effect.fail(new Error(sendResult.error))
		}
		if (!(sendResult.skipped && isNonProductionRuntime(input.env))) {
			yield* discardNewToken()
			return yield* Effect.fail(
				new Error(sendResult.error ?? 'Release email could not be sent.'),
			)
		}
		console.warn('email-claim-release-send-skipped', input.userId)
	}
})

export type VerifyEmailClaimReleaseResult =
	| {
			ok: true
			userId: number
			email: string
			supersededDeletedAccount?: true
	  }
	| {
			ok: false
			reason:
				| 'missing_token'
				| 'invalid_token'
				| 'expired_token'
				| 'not_claimed'
				| 'current_email'
				| 'daily_cap'
	  }

export const verifyEmailClaimReleaseToken = Effect.fn(
	'email-claim-release.verifyEmailClaimReleaseToken',
)(function* (input: {
	db: D1Database
	token: unknown
	now?: Date
}): Effect.fn.Return<VerifyEmailClaimReleaseResult, unknown> {
	const token = typeof input.token === 'string' ? input.token.trim() : ''
	if (!token) return { ok: false, reason: 'missing_token' }

	const tokenHash = yield* legacy(
		'email-claim-release.hashVerificationToken',
		() => hashVerificationToken(token),
	)
	const now = input.now ?? (yield* DateTime.nowAsDate)
	const deletedAccountRelease = yield* legacy(
		'email-claim-release.consumeDeletedAccountReleaseToken',
		() => consumeDeletedAccountReleaseToken(input.db, tokenHash, now),
	)
	if (deletedAccountRelease) return deletedAccountRelease
	const record = yield* d1('email-claim-release.first', () =>
		input.db
			.prepare(
				`SELECT pec.id, pec.user_id, pec.email, pec.expires_at,
			        u.email AS current_email
			 FROM pending_email_claim_releases pec
			 INNER JOIN users u ON u.id = pec.user_id
			 WHERE pec.token_hash = ?${andLiveDeletedAtSql()}`,
			)
			.bind(tokenHash)
			.first<{
				id: number
				user_id: number
				email: string
				expires_at: number
				current_email: string
			}>(),
	).pipe(Effect.mapError(outboundCause))

	if (!record) return { ok: false, reason: 'invalid_token' }
	if (record.expires_at < now.getTime()) {
		yield* d1('email-claim-release.run', () =>
			input.db
				.prepare(`DELETE FROM pending_email_claim_releases WHERE id = ?`)
				.bind(record.id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return { ok: false, reason: 'expired_token' }
	}

	const releasable = yield* legacy(
		'email-claim-release.resolveReleasableEmailClaim',
		() =>
			resolveReleasableEmailClaim({
				db: input.db,
				userId: record.user_id,
				currentEmail: record.current_email,
				email: record.email,
			}),
	)
	if (!releasable.ok) {
		yield* d1('email-claim-release.run', () =>
			input.db
				.prepare(`DELETE FROM pending_email_claim_releases WHERE id = ?`)
				.bind(record.id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return {
			ok: false,
			reason:
				releasable.reason === 'already_released'
					? 'not_claimed'
					: releasable.reason,
		}
	}

	const recentReleases = yield* legacy(
		'email-claim-release.countRecentEmailClaimReleases',
		() =>
			countRecentEmailClaimReleases(input.db, {
				userId: record.user_id,
				windowSeconds: emailClaimReleaseSuccessRateLimitConfig.windowSeconds,
				now,
			}),
	)
	if (recentReleases >= emailClaimReleaseSuccessRateLimitConfig.maxRequests) {
		return { ok: false, reason: 'daily_cap' }
	}

	yield* legacy('email-claim-release.releaseAccountEmailClaim', () =>
		releaseAccountEmailClaim(input.db, {
			userId: record.user_id,
			email: releasable.email,
			now,
		}),
	)
	yield* d1('email-claim-release.run', () =>
		input.db
			.prepare(
				`DELETE FROM pending_email_claim_releases WHERE user_id = ? AND email = ?`,
			)
			.bind(record.user_id, releasable.email)
			.run(),
	).pipe(Effect.mapError(outboundCause))

	return {
		ok: true,
		userId: record.user_id,
		email: releasable.email,
	}
})

export class EmailClaimReleaseRequestError extends Error {
	readonly reason: 'current_email' | 'not_claimed' | 'already_released'

	constructor(reason: 'current_email' | 'not_claimed' | 'already_released') {
		super(`Email claim cannot be released (${reason}).`)
		this.name = 'EmailClaimReleaseRequestError'
		this.reason = reason
	}
}
