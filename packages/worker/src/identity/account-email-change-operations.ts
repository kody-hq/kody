import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { authOperationResult } from './auth-operation-result.ts'
import { object, parseSafe, string } from 'remix/data-schema'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { getUniqueConstraintField } from '#worker/database-errors.ts'
import { createEmailChangeVerification } from '#app/email-change.ts'
import { isEmailReservedForOtherAccount } from '#worker/identity/email-claims.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { assessAccountEmail } from '#worker/identity/account-email-policy.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'
import { checkRateLimit, releaseRateLimit } from '#app/rate-limit.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { verifyPassword } from '@kody-internal/shared/password-hash.ts'

export const emailChangeRateLimitConfig = {
	maxRequests: 3,
	windowSeconds: 15 * 60,
}

const emailChangeRequestSchema = object({
	email: string(),
	password: string(),
})

export const requestWebsiteEmailChange = Effect.fn(
	'account-email-change-operations.requestWebsiteEmailChange',
)(function* ({
	env,
	request,
	url,
	body,
}: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
}) {
	const db = createDb(env.APP_DB)
	const user = yield* legacy(
		'account-email-change-operations.requestWebsiteEmailChange.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env),
	)
	if (!user) {
		return authOperationResult({ ok: false, error: 'Unauthorized.' }, 401)
	}

	const parsed = parseSafe(emailChangeRequestSchema, body)
	const requestIp = getRequestIp(request) ?? undefined
	const password = parsed.success ? parsed.value.password : ''
	if (!parsed.success) {
		yield* Effect.forkDetach(
			legacy(
				'account-email-change-operations.requestWebsiteEmailChange.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: 'email_change_request',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: 'invalid_payload',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{ ok: false, error: 'Invalid request body.' },
			400,
		)
	}
	const requestedEmail = normalizeEmail(parsed.value.email)
	if (requestedEmail === normalizeEmail(user.email)) {
		return authOperationResult(
			{ ok: false, error: 'Enter a different email address.' },
			400,
		)
	}

	const userRecord = yield* outbound(
		'account-email-change-operations.requestWebsiteEmailChange.findOne',
		() =>
			db.findOne(usersTable, {
				where: { id: user.userId },
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	if (!userRecord) {
		return authOperationResult({ ok: false, error: 'Unauthorized.' }, 401)
	}

	if (!userRecord.email_verified_at) {
		yield* Effect.forkDetach(
			legacy(
				'account-email-change-operations.requestWebsiteEmailChange.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: 'email_change_request',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: 'email_unverified',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{
				ok: false,
				error: 'Verify your current email address before changing it.',
			},
			403,
		)
	}

	const rateLimitKey = `email-change:user:${user.userId}`
	const rateLimit = yield* legacy(
		'account-email-change-operations.requestWebsiteEmailChange.checkRateLimit',
		() => checkRateLimit(env.APP_DB, rateLimitKey, emailChangeRateLimitConfig),
	)
	if (!rateLimit.allowed) {
		yield* Effect.forkDetach(
			legacy(
				'account-email-change-operations.requestWebsiteEmailChange.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: 'email_change_request',
						result: 'rate_limited',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{
				ok: false,
				error: 'Too many email change requests. Please try again later.',
			},
			{
				status: 429,
				headers: {
					'Retry-After': String(rateLimit.retryAfterSeconds ?? 60),
				},
			},
		)
	}

	const emailDecision = yield* assessAccountEmail(requestedEmail, {
		allowExampleDomain: isNonProductionRuntime(env),
	})
	if (!emailDecision.ok) {
		yield* legacy(
			'account-email-change-operations.requestWebsiteEmailChange.releaseRateLimit',
			() => releaseRateLimit(env.APP_DB, rateLimitKey),
		).pipe(Effect.catch(() => Effect.sync(() => (() => undefined)())))
		yield* Effect.forkDetach(
			legacy(
				'account-email-change-operations.requestWebsiteEmailChange.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: 'email_change_request',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: emailDecision.code,
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{
				ok: false,
				error: emailDecision.error,
				code: emailDecision.code,
				...(emailDecision.suggestion
					? { suggestion: emailDecision.suggestion }
					: {}),
			},
			400,
		)
	}
	const newEmail = emailDecision.email

	const passwordValid = yield* legacy(
		'account-email-change-operations.requestWebsiteEmailChange.verifyPassword',
		() => verifyPassword(password, userRecord.password_hash),
	)
	if (!passwordValid) {
		yield* Effect.forkDetach(
			legacy(
				'account-email-change-operations.requestWebsiteEmailChange.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: 'email_change_request',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: 'invalid_password',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{
				ok: false,
				code: 'invalid_password',
				error: 'Password is incorrect.',
			},
			401,
		)
	}

	const existingUser = yield* outbound(
		'account-email-change-operations.requestWebsiteEmailChange.findOne',
		() =>
			db.findOne(usersTable, {
				where: { email: newEmail },
			}),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
	const reservedByOther = existingUser
		? existingUser.id !== user.userId
		: yield* isEmailReservedForOtherAccount(env.APP_DB, newEmail, user.userId)
	if (reservedByOther) {
		yield* Effect.forkDetach(
			legacy(
				'account-email-change-operations.requestWebsiteEmailChange.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: 'email_change_request',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: 'email_exists',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{ ok: false, error: 'Email already registered.' },
			409,
		)
	}

	const result1 = yield* Effect.gen(function* () {
		yield* legacy(
			'account-email-change-operations.requestWebsiteEmailChange.createEmailChangeVerification',
			() =>
				createEmailChangeVerification({
					env,
					userId: user.userId,
					currentEmail: user.email,
					newEmail,
					requestUrl: url,
				}),
		)
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						yield* legacy(
							'account-email-change-operations.requestWebsiteEmailChange.releaseRateLimit',
							() => releaseRateLimit(env.APP_DB, rateLimitKey),
						).pipe(Effect.catch(() => Effect.sync(() => (() => undefined)())))
						const uniqueField = getUniqueConstraintField(error)
						if (uniqueField === 'new_email') {
							return {
								value: authOperationResult(
									{ ok: false, error: 'Email change is already pending.' },
									409,
								),
							} as const
						}
						console.error('Failed to request email change:', error)
						yield* Effect.forkDetach(
							legacy(
								'account-email-change-operations.requestWebsiteEmailChange.logAuditEvent',
								() =>
									logAuditEvent({
										db: auditDatabaseFromEnv(env),
										category: 'account',
										action: 'email_change_request',
										result: 'failure',
										email: user.email,
										ip: requestIp,
										path: url.pathname,
										reason: 'send_failed',
									}),
							),
							{ startImmediately: true },
						)
						return {
							value: authOperationResult(
								{
									ok: false,
									error:
										'Unable to send the email change verification. Please try again later.',
								},
								502,
							),
						} as const
					}),
		),
	)
	if (result1) return result1.value

	yield* Effect.forkDetach(
		legacy(
			'account-email-change-operations.requestWebsiteEmailChange.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'account',
					action: 'email_change_request',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: url.pathname,
					reason: `new_email=${newEmail}`,
				}),
		),
		{ startImmediately: true },
	)
	return authOperationResult({
		ok: true,
		formerEmailRemainsClaimed: true,
		message:
			'Verification email sent to your new address. After you confirm, your current address stays tied to this account until you release it from Former addresses.',
	})
})
