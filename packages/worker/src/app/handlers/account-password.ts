import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	applyPasswordChange,
	type ApplyPasswordChangeResult,
} from '#app/apply-password-change.ts'
import {
	createAuthCookie,
	isSecureRequest,
	readParsedAuthSession,
} from '#app/auth-session.ts'
import { checkRateLimit } from '#app/rate-limit.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { isUsablePasswordHash } from '#worker/identity/usable-password.ts'
import type { OAuthGrantHelpers } from '#worker/oauth-grants.ts'
import {
	personalOrgId,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { verifyPassword } from '@kody-internal/shared/password-hash.ts'
import { getPasswordPolicyError } from '@kody-internal/shared/password-policy.ts'
import { object, optional, parseSafe, string } from 'remix/data-schema'

const passwordChangeRateLimitConfig = {
	maxRequests: 5,
	windowSeconds: 15 * 60,
}

const passwordChangeRequestSchema = object({
	currentPassword: optional(string()),
	newPassword: string(),
})

function applyFailureReason(
	result: Extract<ApplyPasswordChangeResult, { ok: false }>,
) {
	switch (result.reason) {
		case 'oauth_provider_unavailable':
			return result.reason
		case 'oauth_grant_revoke_failed':
			return result.detail
		default: {
			const unreachable: never = result
			return unreachable
		}
	}
}

const passwordChangeIssuedAt = Effect.fn(
	'account-password.passwordChangeIssuedAt',
)(function* (result: ApplyPasswordChangeResult) {
	if (result.ok) return result.changedAtMs + 1
	if (
		result.reason === 'oauth_grant_revoke_failed' &&
		result.changedAtMs != null
	) {
		return result.changedAtMs + 1
	}
	return yield* Clock.currentTimeMillis
})

export const changeAccountPassword = Effect.fn(
	'account-password.changeAccountPassword',
)(function* ({
	env,
	request,
	user,
	body,
}: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	body: unknown
}): Effect.fn.Return<
	{
		status: number
		payload: { ok: boolean; error?: string; message?: string; code?: string }
		sessionCookie?: string
		retryAfter?: string
	},
	unknown
> {
	const db = createDb(env.APP_DB)
	const url = new URL(request.url)
	const parsed = parseSafe(passwordChangeRequestSchema, body)
	const requestIp = getRequestIp(request) ?? undefined
	const currentPassword = parsed.success
		? (parsed.value.currentPassword ?? '')
		: ''
	const newPassword = parsed.success ? parsed.value.newPassword : ''

	if (!parsed.success || !newPassword) {
		yield* Effect.forkDetach(
			legacy('account-password.changeAccountPassword.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'password_change',
					result: 'failure',
					email: user.email,
					ip: requestIp,
					path: url.pathname,
					reason: 'invalid_payload',
				}),
			),
			{ startImmediately: true },
		)
		return {
			status: 400 as const,
			payload: {
				ok: false as const,
				error: 'New password is required.' as const,
			},
		}
	}

	const passwordError = getPasswordPolicyError(newPassword)
	if (passwordError) {
		yield* Effect.forkDetach(
			legacy('account-password.changeAccountPassword.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'password_change',
					result: 'failure',
					email: user.email,
					ip: requestIp,
					path: url.pathname,
					reason: 'weak_password',
				}),
			),
			{ startImmediately: true },
		)
		return {
			status: 400 as const,
			payload: { ok: false as const, error: passwordError },
		}
	}

	const userRecord = yield* legacy(
		'account-password.changeAccountPassword.findOne',
		() =>
			db.findOne(usersTable, {
				where: { id: user.userId },
			}),
	)
	if (!userRecord) {
		return {
			status: 401 as const,
			payload: { ok: false as const, error: 'Unauthorized.' as const },
		}
	}

	const rateLimitKey = `password-change:user:${user.userId}`
	const rateLimit = yield* legacy(
		'account-password.changeAccountPassword.checkRateLimit',
		() =>
			checkRateLimit(env.APP_DB, rateLimitKey, passwordChangeRateLimitConfig),
	)
	if (!rateLimit.allowed) {
		yield* Effect.forkDetach(
			legacy('account-password.changeAccountPassword.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'password_change',
					result: 'rate_limited',
					email: user.email,
					ip: requestIp,
					path: url.pathname,
				}),
			),
			{ startImmediately: true },
		)
		return {
			status: 429 as const,
			payload: {
				ok: false as const,
				error:
					'Too many password change attempts. Please try again later.' as const,
			},
			retryAfter: String(rateLimit.retryAfterSeconds ?? 60),
		}
	}

	const hasUsablePassword = isUsablePasswordHash(userRecord.password_hash)
	if (hasUsablePassword) {
		if (!currentPassword) {
			yield* Effect.forkDetach(
				legacy('account-password.changeAccountPassword.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_change',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: 'missing_current_password',
					}),
				),
				{ startImmediately: true },
			)
			return {
				status: 400 as const,
				payload: {
					ok: false as const,
					error: 'Current password is required.' as const,
				},
			}
		}
		const passwordValid = yield* legacy(
			'account-password.changeAccountPassword.verifyPassword',
			() => verifyPassword(currentPassword, userRecord.password_hash),
		)
		if (!passwordValid) {
			yield* Effect.forkDetach(
				legacy('account-password.changeAccountPassword.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_change',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: 'invalid_password',
					}),
				),
				{ startImmediately: true },
			)
			return {
				status: 401 as const,
				payload: {
					ok: false as const,
					code: 'invalid_password',
					error: 'Current password is incorrect.' as const,
				},
			}
		}
		if (currentPassword === newPassword) {
			yield* Effect.forkDetach(
				legacy('account-password.changeAccountPassword.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'password_change',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: url.pathname,
						reason: 'same_password',
					}),
				),
				{ startImmediately: true },
			)
			return {
				status: 400 as const,
				payload: {
					ok: false as const,
					error: 'Choose a different password.' as const,
				},
			}
		}
	}

	const helpers = (env as Env & { OAUTH_PROVIDER?: OAuthGrantHelpers })
		.OAUTH_PROVIDER
	const result = yield* legacy(
		'account-password.changeAccountPassword.applyPasswordChange',
		() =>
			applyPasswordChange({
				db,
				d1: env.APP_DB,
				helpers,
				userId: user.userId,
				// Password sessions are person-owned.
				stableUserId: personalOrgId(
					personIdFromStored(userRecord.stable_user_id),
				),
				password: newPassword,
			}),
	)

	const sessionUserId = user.sessionUserId
	const sessionEmail = user.email
	const sessionCookieForChange = Effect.fn(
		'account-password.sessionCookieForChange',
	)(function* () {
		const parsedSession = yield* legacy(
			'account-password.sessionCookieForChange.readParsedAuthSession',
			() => readParsedAuthSession(request),
		)
		return yield* Effect.gen(function* () {
			const argument1 = yield* passwordChangeIssuedAt(result)
			return yield* legacy(
				'account-password.sessionCookieForChange.createAuthCookie',
				() =>
					createAuthCookie(
						{
							stableUserId: sessionUserId,
							email: sessionEmail,
							rememberMe: parsedSession?.session.rememberMe ?? false,
						},
						isSecureRequest(request),
						argument1,
					),
			)
		})
	})

	if (!result.ok) {
		yield* Effect.forkDetach(
			legacy('account-password.changeAccountPassword.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'password_change',
					result: 'failure',
					email: user.email,
					ip: requestIp,
					path: url.pathname,
					reason: applyFailureReason(result),
				}),
			),
			{ startImmediately: true },
		)
		if (!result.stamped) {
			return {
				status: 500 as const,
				payload: {
					ok: false as const,
					error: 'Unable to update your password right now.' as const,
				},
			}
		}
		return {
			status: 500 as const,
			payload: {
				ok: false as const,
				error: 'Unable to update your password right now.' as const,
			},
			sessionCookie: yield* sessionCookieForChange(),
		}
	}

	yield* Effect.forkDetach(
		legacy('account-password.changeAccountPassword.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'password_change',
				result: 'success',
				email: user.email,
				ip: requestIp,
				path: url.pathname,
			}),
		),
		{ startImmediately: true },
	)
	return {
		status: 200 as const,
		payload: {
			ok: true as const,
			message: hasUsablePassword
				? 'Password updated. Other sessions and connected MCP hosts need to sign in again.'
				: 'Password saved. You can sign in with email and password, and other sessions and connected MCP hosts need to sign in again.',
		},
		sessionCookie: yield* sessionCookieForChange(),
	}
})
