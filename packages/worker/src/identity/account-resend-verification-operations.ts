import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { authOperationResult } from './auth-operation-result.ts'
import { personalOrgId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { createEmailVerification } from '#app/email-verification.ts'
import { checkRateLimit, releaseRateLimit } from '#app/rate-limit.ts'
import {
	inspectVerificationEmailSend,
	VerificationEmailRefusedError,
} from '#app/verification-email-cap.ts'
import { emailVerificationSenderBlockMessage } from '#universal/email-verification-delivery.ts'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import {
	EmailVerificationSendBlockedError,
	assertVerificationResendAllowed,
} from '#worker/email/verification-delivery.ts'
import {
	AccountDeletionInProgressError,
	assertAccountWritableDb,
} from '#worker/account/deletion-state.ts'

export const resendVerificationRateLimitConfig = {
	maxRequests: 3,
	windowSeconds: 15 * 60,
}

function readResendRedirectTo(body: Record<string, unknown>) {
	const redirectTo = body.redirectTo
	return typeof redirectTo === 'string' ? normalizeRedirectTo(redirectTo) : null
}

export const resendWebsiteVerification = Effect.fn(
	'account-resend-verification-operations.resendWebsiteVerification',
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
	const user = yield* legacy(
		'account-resend-verification-operations.resendWebsiteVerification.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env),
	)
	if (!user) {
		return authOperationResult({ ok: false, error: 'Unauthorized.' }, 401)
	}

	const requestIp = getRequestIp(request) ?? undefined
	if (user.emailVerified) {
		return authOperationResult(
			{ ok: false, error: 'Your email is already verified.' },
			400,
		)
	}

	const result1 = yield* Effect.gen(function* () {
		yield* legacy(
			'account-resend-verification-operations.resendWebsiteVerification.assertAccountWritableDb',
			() =>
				assertAccountWritableDb(env.APP_DB, personalOrgId(user.mcpUser.userId)),
		)
	}).pipe(
		Effect.catchCause((cause2) =>
			Cause.hasInterrupts(cause2)
				? Effect.failCause(cause2)
				: Effect.gen(function* () {
						const error = Cause.squash(cause2)
						if (error instanceof AccountDeletionInProgressError) {
							return {
								value: authOperationResult(
									{
										ok: false,
										error: error.message,
										code: 'account_deleting',
									},
									409,
								),
							} as const
						}
						return yield* Effect.fail(error)
					}),
		),
	)
	if (result1) return result1.value

	const redirectTo = readResendRedirectTo(body)

	const verificationSend = yield* legacy(
		'account-resend-verification-operations.resendWebsiteVerification.inspectVerificationEmailSend',
		() =>
			inspectVerificationEmailSend({
				db: env.APP_DB,
				email: user.email,
			}),
	)
	if (!verificationSend.ok) {
		yield* Effect.forkDetach(
			legacy(
				'account-resend-verification-operations.resendWebsiteVerification.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'email_verification_resend',
						result:
							verificationSend.code === 'verification_email_cap'
								? 'rate_limited'
								: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: verificationSend.code,
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{
				ok: false,
				error: verificationSend.error,
				code: verificationSend.code,
			},
			{
				status: verificationSend.status,
				headers:
					verificationSend.retryAfterSeconds == null
						? undefined
						: {
								'Retry-After': String(verificationSend.retryAfterSeconds),
							},
			},
		)
	}

	const result3 = yield* Effect.gen(function* () {
		yield* legacy(
			'account-resend-verification-operations.resendWebsiteVerification.assertVerificationResendAllowed',
			() => assertVerificationResendAllowed(env.APP_DB, user.userId),
		)
	}).pipe(
		Effect.catchCause((cause4) =>
			Cause.hasInterrupts(cause4)
				? Effect.failCause(cause4)
				: Effect.gen(function* () {
						const error = Cause.squash(cause4)
						if (error instanceof EmailVerificationSendBlockedError) {
							yield* Effect.forkDetach(
								legacy(
									'account-resend-verification-operations.resendWebsiteVerification.logAuditEvent',
									() =>
										logAuditEvent({
											db: auditDatabaseFromEnv(env),
											category: 'auth',
											action: 'email_verification_resend',
											result: 'failure',
											email: user.email,
											ip: requestIp,
											path: url.pathname,
											reason: 'sender_block',
										}),
								),
								{ startImmediately: true },
							)
							return {
								value: authOperationResult(
									{
										ok: false,
										error: error.message || emailVerificationSenderBlockMessage,
										code: 'sender_block',
									},
									409,
								),
							} as const
						}
						return yield* Effect.fail(error)
					}),
		),
	)
	if (result3) return result3.value

	const rateLimitKey = `verification-resend:user:${user.userId}`
	const rateLimit = yield* legacy(
		'account-resend-verification-operations.resendWebsiteVerification.checkRateLimit',
		() =>
			checkRateLimit(
				env.APP_DB,
				rateLimitKey,
				resendVerificationRateLimitConfig,
			),
	)
	if (!rateLimit.allowed) {
		yield* Effect.forkDetach(
			legacy(
				'account-resend-verification-operations.resendWebsiteVerification.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'email_verification_resend',
						result: 'rate_limited',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
					}),
			),
			{ startImmediately: true },
		)
		const retryAfterSeconds = rateLimit.retryAfterSeconds ?? 60
		return authOperationResult(
			{
				ok: false,
				error: `Too many verification emails for this account. You can request ${String(resendVerificationRateLimitConfig.maxRequests)} every ${String(resendVerificationRateLimitConfig.windowSeconds / 60)} minutes. Try again in ${String(Math.ceil(retryAfterSeconds / 60))} minutes.`,
				code: 'verification_resend_cap',
			},
			{
				status: 429,
				headers: {
					'Retry-After': String(retryAfterSeconds),
				},
			},
		)
	}

	const result5 = yield* Effect.gen(function* () {
		yield* legacy(
			'account-resend-verification-operations.resendWebsiteVerification.createEmailVerification',
			() =>
				createEmailVerification({
					env,
					userId: user.userId,
					email: user.email,
					requestUrl: url,
					redirectTo,
				}),
		)
	}).pipe(
		Effect.catchCause((cause6) =>
			Cause.hasInterrupts(cause6)
				? Effect.failCause(cause6)
				: Effect.gen(function* () {
						const error = Cause.squash(cause6)
						if (error instanceof AccountDeletionInProgressError) {
							return {
								value: authOperationResult(
									{
										ok: false,
										error: error.message,
										code: 'account_deleting',
									},
									409,
								),
							} as const
						}
						if (error instanceof VerificationEmailRefusedError) {
							yield* legacy(
								'account-resend-verification-operations.resendWebsiteVerification.releaseRateLimit',
								() => releaseRateLimit(env.APP_DB, rateLimitKey),
							).pipe(Effect.catch(() => Effect.sync(() => (() => undefined)())))
							yield* Effect.forkDetach(
								legacy(
									'account-resend-verification-operations.resendWebsiteVerification.logAuditEvent',
									() =>
										logAuditEvent({
											db: auditDatabaseFromEnv(env),
											category: 'auth',
											action: 'email_verification_resend',
											result:
												error.code === 'verification_email_cap'
													? 'rate_limited'
													: 'failure',
											email: user.email,
											ip: requestIp,
											path: url.pathname,
											reason: error.code,
										}),
								),
								{ startImmediately: true },
							)
							return {
								value: authOperationResult(
									{ ok: false, error: error.message, code: error.code },
									{
										status: error.status,
										headers:
											error.retryAfterSeconds == null
												? undefined
												: { 'Retry-After': String(error.retryAfterSeconds) },
									},
								),
							} as const
						}
						console.error('Failed to resend verification email:', error)
						// A failed send should not eat into the user's resend
						// allowance; refund the slot so they can retry promptly.
						yield* legacy(
							'account-resend-verification-operations.resendWebsiteVerification.releaseRateLimit',
							() => releaseRateLimit(env.APP_DB, rateLimitKey),
						).pipe(Effect.catch(() => Effect.sync(() => (() => undefined)())))
						yield* Effect.forkDetach(
							legacy(
								'account-resend-verification-operations.resendWebsiteVerification.logAuditEvent',
								() =>
									logAuditEvent({
										db: auditDatabaseFromEnv(env),
										category: 'auth',
										action: 'email_verification_resend',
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
										'Unable to send the verification email. Please try again later.',
								},
								502,
							),
						} as const
					}),
		),
	)
	if (result5) return result5.value

	yield* Effect.forkDetach(
		legacy(
			'account-resend-verification-operations.resendWebsiteVerification.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'email_verification_resend',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: url.pathname,
				}),
		),
		{ startImmediately: true },
	)
	return authOperationResult({
		ok: true,
		message: 'Verification email sent. Check your inbox.',
	})
})
