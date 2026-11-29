import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Clock from 'effect/Clock'
import {
	d1,
	outboundCause,
	outbound,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import * as DateTime from 'effect/DateTime'
import { invalidatePackageAppOwnerCache } from '#app/package-app-owner.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { hashVerificationToken } from '#app/email-verification.ts'
import { assessAccountEmail } from '#worker/identity/account-email-policy.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import {
	buildEmailChangeEmail,
	buildEmailChangedSecurityEmail,
} from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { createDb, pendingEmailChangesTable } from '#worker/db.ts'
import {
	claimAccountEmail,
	isEmailReservedForOtherAccount,
} from '#worker/identity/email-claims.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { reconcileDestinationsAfterIdentityEmailChange } from '#worker/email/destinations.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { getSystemEmailDomain } from '#worker/email/platform-address.ts'

const emailChangeTokenBytes = 32
const emailChangeTokenExpiryMs = 24 * 60 * 60 * 1000
function generateEmailChangeToken() {
	const bytes = new Uint8Array(emailChangeTokenBytes)
	crypto.getRandomValues(bytes)
	return toHex(bytes)
}

function getEmailChangeConfig(input: {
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

export const createEmailChangeVerification = Effect.fn(
	'email-change.createEmailChangeVerification',
)(function* (input: {
	env: Env
	userId: number
	currentEmail: string
	newEmail: string
	requestUrl: string | URL
}) {
	const db = createDb(input.env.APP_DB)
	const token = generateEmailChangeToken()
	const tokenHash = yield* legacy('email-change.hashVerificationToken', () =>
		hashVerificationToken(token),
	)
	const expiresAt = (yield* Clock.currentTimeMillis) + emailChangeTokenExpiryMs

	yield* d1('email-change.run', () =>
		input.env.APP_DB.prepare(
			`DELETE FROM pending_email_changes WHERE user_id = ?`,
		)
			.bind(input.userId)
			.run(),
	).pipe(Effect.mapError(outboundCause))

	yield* outbound(
		'email-change.create',
		() =>
			db.create(pendingEmailChangesTable, {
				user_id: input.userId,
				new_email: input.newEmail,
				token_hash: tokenHash,
				expires_at: expiresAt,
			}),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))

	const discardNewToken = Effect.fn('email-change.discardNewToken')(
		function* () {
			yield* d1('email-change.run', () =>
				input.env.APP_DB.prepare(
					`DELETE FROM pending_email_changes WHERE token_hash = ?`,
				)
					.bind(tokenHash)
					.run(),
			)
				.pipe(Effect.mapError(outboundCause))
				.pipe(Effect.catch(() => Effect.sync(() => undefined)))
		},
	)

	const emailConfig = getEmailChangeConfig({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const verificationUrl = new URL(
		'/verify-email-change',
		emailConfig.appBaseUrl,
	)
	verificationUrl.searchParams.set('token', token)
	const email = buildEmailChangeEmail({
		appBaseUrl: emailConfig.appBaseUrl,
		currentEmail: input.currentEmail,
		newEmail: input.newEmail,
		verificationUrl: verificationUrl.toString(),
	})

	let sendResult: Awaited<ReturnType<typeof sendGatedTransactionalEmail>>
	{
		const attempt = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* legacy('email-change.sendGatedTransactionalEmail', () =>
					sendGatedTransactionalEmail({
						db: input.env.APP_DB,
						config: {
							accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
							apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
							apiToken: input.env.CLOUDFLARE_API_TOKEN,
						},
						category: 'essential',
						kind: 'email_change',
						message: {
							to: input.newEmail,
							from: emailConfig.fromEmail,
							subject: email.subject,
							html: email.html,
							text: email.text,
						},
					}),
				)
			}),
		)
		if (Exit.isFailure(attempt)) {
			const error = Cause.squash(attempt.cause)

			yield* discardNewToken()
			return yield* Effect.fail(error)
		} else {
			sendResult = attempt.value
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
				new Error(sendResult.error ?? 'Email change could not be sent.'),
			)
		}
		console.warn('email-change-send-skipped', input.userId)
	}

	yield* d1('email-change.run', () =>
		input.env.APP_DB.prepare(
			`DELETE FROM pending_email_changes WHERE user_id = ? AND token_hash != ?`,
		)
			.bind(input.userId, tokenHash)
			.run(),
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.warn('email-change-token-cleanup-failed', error)
				}),
			),
		)
})

export type VerifyEmailChangeResult =
	| {
			ok: true
			userId: number
			stableUserId: string
			oldEmail: string
			newEmail: string
	  }
	| ({
			ok: false
			reason:
				| 'missing_token'
				| 'invalid_token'
				| 'expired_token'
				| 'email_conflict'
				| 'email_rejected'
	  } & { error?: string })

export const verifyEmailChangeToken = Effect.fn(
	'email-change.verifyEmailChangeToken',
)(function* (input: {
	db: D1Database
	token: unknown
	now?: Date
	allowExampleDomain?: boolean
}): Effect.fn.Return<VerifyEmailChangeResult, unknown> {
	const token = typeof input.token === 'string' ? input.token.trim() : ''
	if (!token) return { ok: false, reason: 'missing_token' }

	const tokenHash = yield* legacy('email-change.hashVerificationToken', () =>
		hashVerificationToken(token),
	)
	const record = yield* d1('email-change.first', () =>
		input.db
			.prepare(
				`SELECT pec.id, pec.user_id, pec.new_email, pec.expires_at, u.email, u.stable_user_id
			 FROM pending_email_changes pec
			 INNER JOIN users u ON u.id = pec.user_id
			 WHERE pec.token_hash = ?${andLiveDeletedAtSql()}`,
			)
			.bind(tokenHash)
			.first<{
				id: number
				user_id: number
				new_email: string
				expires_at: number
				email: string
				stable_user_id: string
			}>(),
	).pipe(Effect.mapError(outboundCause))
	const now = input.now ?? (yield* DateTime.nowAsDate)

	if (!record) return { ok: false, reason: 'invalid_token' }
	if (record.expires_at < now.getTime()) {
		yield* d1('email-change.run', () =>
			input.db
				.prepare(`DELETE FROM pending_email_changes WHERE id = ?`)
				.bind(record.id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return { ok: false, reason: 'expired_token' }
	}

	const newEmail = normalizeEmail(record.new_email)
	const existing = yield* d1('email-change.first', () =>
		input.db
			.prepare(
				`SELECT id FROM users WHERE email = ? AND id != ?${andLiveDeletedAtSql()}`,
			)
			.bind(newEmail, record.user_id)
			.first<{ id: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (existing) return { ok: false, reason: 'email_conflict' }
	if (
		yield* legacy('email-change.isEmailReservedForOtherAccount', () =>
			isEmailReservedForOtherAccount(input.db, newEmail, record.user_id),
		)
	) {
		return { ok: false, reason: 'email_conflict' }
	}
	const emailDecision = yield* legacy('email-change.assessAccountEmail', () =>
		assessAccountEmail(newEmail, {
			allowExampleDomain: input.allowExampleDomain,
		}),
	)
	if (!emailDecision.ok) {
		return {
			ok: false,
			reason: 'email_rejected',
			error: emailDecision.error,
		}
	}

	// Preserve the existing stable id across email changes so MCP identity,
	// ownership rows, and grants stay bound to the same account.
	const stableUserId = personIdFromStored(record.stable_user_id)
	const verifiedAt = now.toISOString()

	const attempt2 = yield* Effect.gen(function* () {
		yield* d1('email-change.run', () =>
			input.db
				.prepare(
					`UPDATE users
				 SET email = ?,
				     email_verified_at = ?,
				     stable_user_id = ?,
				     updated_at = CURRENT_TIMESTAMP
				 WHERE id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(newEmail, verifiedAt, stableUserId, record.user_id)
				.run(),
		).pipe(Effect.mapError(outboundCause))

		return { kind: 'continue' } as const
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (getUniqueConstraintField(error) === 'email') {
					return {
						kind: 'return',
						value: { ok: false, reason: 'email_conflict' },
					} as const
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (attempt2.kind === 'return') return attempt2.value

	// Invalidate immediately after the email write so same-isolate package-app
	// serve cannot keep the old email while later cleanup claims may fail.
	invalidatePackageAppOwnerCache({ stableUserId })

	yield* d1('email-change.run', () =>
		input.db
			.prepare(`DELETE FROM pending_email_changes WHERE user_id = ?`)
			.bind(record.user_id)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	yield* d1('email-change.run', () =>
		input.db
			.prepare(`DELETE FROM email_verifications WHERE user_id = ?`)
			.bind(record.user_id)
			.run(),
	).pipe(Effect.mapError(outboundCause))

	yield* legacy('email-change.claimAccountEmail', () =>
		claimAccountEmail(input.db, {
			userId: record.user_id,
			email: record.email,
			now,
		}),
	)
	yield* legacy('email-change.claimAccountEmail', () =>
		claimAccountEmail(input.db, {
			userId: record.user_id,
			email: newEmail,
			now,
		}),
	)
	yield* legacy(
		'email-change.reconcileDestinationsAfterIdentityEmailChange',
		() =>
			reconcileDestinationsAfterIdentityEmailChange({
				db: input.db,
				userId: record.user_id,
				newEmail,
			}),
	)

	return {
		ok: true,
		userId: record.user_id,
		stableUserId,
		oldEmail: record.email,
		newEmail,
	}
})

/**
 * Tell the previous login address that the account email changed. Best-effort:
 * a send failure must not undo a committed change (same pattern as password
 * reset confirmation). The only commit path is `verifyEmailChangeToken`.
 */
export const notifyFormerAddressOfEmailChange = Effect.fn(
	'email-change.notifyFormerAddressOfEmailChange',
)(function* (input: {
	env: Env
	requestUrl: string | URL
	oldEmail: string
	newEmail: string
	changedAt?: Date
	ip?: string | null
	userAgent?: string | null
	country?: string | null
}) {
	if (normalizeEmail(input.oldEmail) === normalizeEmail(input.newEmail)) {
		return
	}

	const emailConfig = getEmailChangeConfig({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	const accountUrl = new URL('/account', emailConfig.appBaseUrl).toString()
	const resetPasswordUrl = new URL(
		'/reset-password',
		emailConfig.appBaseUrl,
	).toString()
	const systemDomain = getSystemEmailDomain(input.env)
	const supportEmail = systemDomain
		? `support@${systemDomain}`
		: 'support@kody.codes'
	const email = buildEmailChangedSecurityEmail({
		appBaseUrl: emailConfig.appBaseUrl,
		oldEmail: input.oldEmail,
		newEmail: input.newEmail,
		changedAt: input.changedAt ?? (yield* DateTime.nowAsDate),
		accountUrl,
		resetPasswordUrl,
		supportEmail,
		ip: input.ip,
		userAgent: input.userAgent,
		country: input.country,
	})

	yield* Effect.gen(function* () {
		const sendResult = yield* legacy(
			'email-change.sendGatedTransactionalEmail',
			() =>
				sendGatedTransactionalEmail({
					db: input.env.APP_DB,
					config: {
						accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
						apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
						apiToken: input.env.CLOUDFLARE_API_TOKEN,
					},
					category: 'essential',
					kind: 'email_changed',
					message: {
						to: input.oldEmail,
						from: emailConfig.fromEmail,
						subject: email.subject,
						html: email.html,
						text: email.text,
					},
				}),
		)
		if (!sendResult.ok) {
			console.warn(
				'email-changed-security-notice-skipped',
				sendResult.error ?? 'send skipped',
			)
		}
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('email-changed-security-notice-error', error)
			}),
		),
	)
})
