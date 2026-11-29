import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	checkAuthRateLimit,
	checkRateLimit,
	twoFactorVerifyRateLimitConfig,
} from '#app/rate-limit.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	cancelTwoFactorSetup,
	confirmTwoFactorSetup,
	createTwoFactorSetup,
	disableTwoFactor,
	findTwoFactorVerification,
	isTwoFactorEnabled,
	twoFactorSetupVerificationType,
	twoFactorVerificationType,
	verifyTwoFactorCode,
} from '#worker/identity/two-factor.ts'
import type { AccountTwoFactorLoaderData } from '#universal/loader-data.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'

const limitTwoFactorMutation = Effect.fn(
	'account-two-factor.limitTwoFactorMutation',
)(function* (
	env: Env,
	request: Request,
	user: AuthenticatedAppUser,
	verifiesCode: boolean,
) {
	const ingress = yield* legacy(
		'account-two-factor.limitTwoFactorMutation.checkAuthRateLimit',
		() =>
			checkAuthRateLimit(env, `auth:ip:${getRequestIp(request) ?? 'unknown'}`),
	)
	const limit =
		!ingress.allowed || !verifiesCode
			? ingress
			: yield* legacy(
					'account-two-factor.limitTwoFactorMutation.checkRateLimit',
					() =>
						checkRateLimit(
							env.APP_DB,
							`auth:2fa-manage:${user.sessionUserId}`,
							twoFactorVerifyRateLimitConfig,
						),
				)
	if (limit.allowed) return null
	return {
		ok: false as const,
		error: 'Too many attempts. Please try again later.' as const,
		retryAfter: String(limit.retryAfterSeconds ?? 60),
	}
})

export const loadTwoFactorStatus = Effect.fn(
	'account-two-factor.loadTwoFactorStatus',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<AccountTwoFactorLoaderData, unknown> {
	return {
		ok: true as const,
		enabled: yield* legacy(
			'account-two-factor.loadTwoFactorStatus.isTwoFactorEnabled',
			() => isTwoFactorEnabled(db, userId),
		),
	}
})

export const startAccountTwoFactorSetup = Effect.fn(
	'account-two-factor.startAccountTwoFactorSetup',
)(function* ({
	env,
	request,
	user,
}: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
}) {
	const limited = yield* limitTwoFactorMutation(env, request, user, false)
	if (limited) return limited

	const url = new URL(request.url)
	const requestIp = getRequestIp(request) ?? undefined
	// A hijacked session must not be able to swap out the active
	// factor: re-enrollment requires disabling first, which demands
	// a current code.
	if (
		yield* legacy(
			'account-two-factor.startAccountTwoFactorSetup.isTwoFactorEnabled',
			() => isTwoFactorEnabled(env.APP_DB, user.userId),
		)
	) {
		return {
			ok: false as const,
			error:
				'Two-factor authentication is already enabled. Disable it first to set up a new authenticator.' as const,
		}
	}
	const { otpUri, secret } = yield* legacy(
		'account-two-factor.startAccountTwoFactorSetup.createTwoFactorSetup',
		() =>
			createTwoFactorSetup({
				env,
				userId: user.userId,
				accountName: user.email,
				issuer: url.hostname,
			}),
	)
	yield* Effect.forkDetach(
		legacy('account-two-factor.startAccountTwoFactorSetup.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'account',
				action: 'two_factor_setup_start',
				result: 'success',
				email: user.email,
				ip: requestIp,
				path: '/account/two-factor',
			}),
		),
		{ startImmediately: true },
	)
	return { ok: true as const, otpUri, secret }
})
export const confirmAccountTwoFactorSetup = Effect.fn(
	'account-two-factor.confirmAccountTwoFactorSetup',
)(function* ({
	env,
	request,
	user,
	code: rawCode,
}: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	code: string
}) {
	const limited = yield* limitTwoFactorMutation(env, request, user, true)
	if (limited) return limited

	const requestIp = getRequestIp(request) ?? undefined
	const code = rawCode.trim()
	if (!code) {
		return {
			ok: false as const,
			error: 'Verification code is required.' as const,
		}
	}
	// A stale pending row must never replace an already-active
	// factor (same reasoning as the setup guard).
	if (
		yield* legacy(
			'account-two-factor.confirmAccountTwoFactorSetup.isTwoFactorEnabled',
			() => isTwoFactorEnabled(env.APP_DB, user.userId),
		)
	) {
		return {
			ok: false as const,
			error: 'Two-factor authentication is already enabled.' as const,
		}
	}
	const pendingSetup = yield* legacy(
		'account-two-factor.confirmAccountTwoFactorSetup.findTwoFactorVerification',
		() =>
			findTwoFactorVerification(
				env.APP_DB,
				user.userId,
				twoFactorSetupVerificationType,
			),
	)
	if (!pendingSetup) {
		return {
			ok: false as const,
			error: 'No two-factor setup is in progress.' as const,
		}
	}
	const codeValid = yield* legacy(
		'account-two-factor.confirmAccountTwoFactorSetup.verifyTwoFactorCode',
		() =>
			verifyTwoFactorCode({
				env,
				userId: user.userId,
				code,
				type: twoFactorSetupVerificationType,
			}),
	)
	if (!codeValid) {
		yield* Effect.forkDetach(
			legacy(
				'account-two-factor.confirmAccountTwoFactorSetup.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'account',
						action: 'two_factor_enable',
						result: 'failure',
						email: user.email,
						ip: requestIp,
						path: '/account/two-factor',
						reason: 'invalid_code',
					}),
			),
			{ startImmediately: true },
		)
		return { ok: false as const, error: 'Invalid code.' as const }
	}
	const promoted = yield* legacy(
		'account-two-factor.confirmAccountTwoFactorSetup.confirmTwoFactorSetup',
		() => confirmTwoFactorSetup(env.APP_DB, user.userId),
	)
	if (!promoted) {
		return {
			ok: false as const,
			error: 'No two-factor setup is in progress.' as const,
		}
	}
	yield* Effect.forkDetach(
		legacy(
			'account-two-factor.confirmAccountTwoFactorSetup.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'account',
					action: 'two_factor_enable',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: '/account/two-factor',
				}),
		),
		{ startImmediately: true },
	)
	return yield* loadTwoFactorStatus(env.APP_DB, user.userId)
})
export const cancelAccountTwoFactorSetup = Effect.fn(
	'account-two-factor.cancelAccountTwoFactorSetup',
)(function* ({
	env,
	request,
	user,
}: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
}) {
	const limited = yield* limitTwoFactorMutation(env, request, user, false)
	if (limited) return limited

	yield* legacy(
		'account-two-factor.cancelAccountTwoFactorSetup.cancelTwoFactorSetup',
		() => cancelTwoFactorSetup(env.APP_DB, user.userId),
	)
	return yield* loadTwoFactorStatus(env.APP_DB, user.userId)
})
export const disableAccountTwoFactor = Effect.fn(
	'account-two-factor.disableAccountTwoFactor',
)(function* ({
	env,
	request,
	user,
	code: rawCode,
}: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	code: string
}) {
	const limited = yield* limitTwoFactorMutation(env, request, user, true)
	if (limited) return limited

	const requestIp = getRequestIp(request) ?? undefined
	const code = rawCode.trim()
	// Disabling weakens account security, so require a fresh code
	// from the active authenticator (Epic Stack requires recent
	// re-verification; an inline code is the stateless equivalent).
	if (!code) {
		return {
			ok: false as const,
			error: 'Verification code is required.' as const,
		}
	}
	const codeValid = yield* legacy(
		'account-two-factor.disableAccountTwoFactor.verifyTwoFactorCode',
		() =>
			verifyTwoFactorCode({
				env,
				userId: user.userId,
				code,
				type: twoFactorVerificationType,
			}),
	)
	if (!codeValid) {
		yield* Effect.forkDetach(
			legacy('account-two-factor.disableAccountTwoFactor.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'account',
					action: 'two_factor_disable',
					result: 'failure',
					email: user.email,
					ip: requestIp,
					path: '/account/two-factor',
					reason: 'invalid_code',
				}),
			),
			{ startImmediately: true },
		)
		return { ok: false as const, error: 'Invalid code.' as const }
	}
	yield* legacy(
		'account-two-factor.disableAccountTwoFactor.disableTwoFactor',
		() => disableTwoFactor(env.APP_DB, user.userId),
	)
	yield* Effect.forkDetach(
		legacy('account-two-factor.disableAccountTwoFactor.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'account',
				action: 'two_factor_disable',
				result: 'success',
				email: user.email,
				ip: requestIp,
				path: '/account/two-factor',
			}),
		),
		{ startImmediately: true },
	)
	return yield* loadTwoFactorStatus(env.APP_DB, user.userId)
})
