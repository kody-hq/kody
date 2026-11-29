import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { authOperationResult } from './auth-operation-result.ts'
import { createOauthSignupAccount } from './oauth-signup-account.ts'
import {
	createAuthCookie,
	destroyAuthCookie,
	isSecureRequest,
	readAuthSessionResult,
} from '#app/auth-session.ts'
import {
	destroyOauthPendingSignupCookie,
	readOauthPendingSignup,
	setOauthPendingSignupSecret,
} from '#app/oauth-pending-signup.ts'
import { isTwoFactorEnabled } from '#worker/identity/two-factor.ts'
import {
	createVerifySessionCookie,
	setVerifySessionSecret,
} from '#app/verify-session.ts'
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { withAccountCreatedQuery } from '#universal/fathom-events.ts'
import { serializeFirstTouchAttributionCookie } from '#universal/first-touch-attribution.ts'
import { serializeReferralCookie } from '#universal/referral-cookie.ts'
import {
	defaultPostVerificationRedirect,
	normalizeRedirectTo,
	resolvePostAuthLandingPath,
} from '#universal/safe-redirect.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { reconcileSignupWelcomeCreditsIfPending } from '#worker/billing/signup-welcome-credits.ts'
import { touchLastActiveAt } from '#worker/identity/activation-stamps.ts'
import {
	getEffectiveUsernameValidationError,
	normalizeUsername,
	usernameTakenError,
} from '#worker/identity/username.ts'
import {
	personIdFromStored,
	personalOrgId,
} from '@kody-internal/shared/owner-person-ids.ts'

function appendCookies(headers: Headers, cookies: Array<string>) {
	for (const cookie of cookies) {
		headers.append('Set-Cookie', cookie)
	}
}

export const completeOauthPendingSignup = Effect.fn(
	'oauth-pending-signup-operations.completeOauthPendingSignup',
)(function* ({
	env,
	request,
	body,
}: {
	env: Env
	request: Request
	body: Record<string, unknown>
}) {
	setOauthPendingSignupSecret(env.COOKIE_SECRET)
	const secure = isSecureRequest(request)
	const clearPending = yield* legacy(
		'oauth-pending-signup-operations.completeOauthPendingSignup.destroyOauthPendingSignupCookie',
		() => destroyOauthPendingSignupCookie(secure),
	)
	const requestIp = getRequestIp(request) ?? undefined
	const url = new URL(request.url)
	const { session } = yield* legacy(
		'oauth-pending-signup-operations.completeOauthPendingSignup.readAuthSessionResult',
		() => readAuthSessionResult(request),
	)

	if (session) {
		return authOperationResult(
			{
				ok: false as const,
				error: 'Already signed in.',
				code: 'already_signed_in',
			},
			{ status: 400, headers: { 'Set-Cookie': clearPending } },
		)
	}

	const pending = yield* legacy(
		'oauth-pending-signup-operations.completeOauthPendingSignup.readOauthPendingSignup',
		() => readOauthPendingSignup(request),
	)
	if (!pending) {
		yield* Effect.forkDetach(
			legacy(
				'oauth-pending-signup-operations.completeOauthPendingSignup.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'oauth_signup',
						result: 'failure',
						ip: requestIp,
						path: url.pathname,
						reason: 'pending_missing_or_expired',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{
				ok: false as const,
				error:
					'Your sign-up session expired. Sign in with your provider again to choose a username.',
				code: 'pending_expired' as const,
			},
			{ status: 401, headers: { 'Set-Cookie': clearPending } },
		)
	}

	const csrf =
		typeof body.csrf === 'string'
			? body.csrf
			: typeof body.pendingCsrf === 'string'
				? body.pendingCsrf
				: ''
	if (
		!csrf ||
		!(yield* legacy(
			'oauth-pending-signup-operations.completeOauthPendingSignup.timingSafeEqualString',
			() => timingSafeEqualString(csrf, pending.csrf),
		))
	) {
		yield* Effect.forkDetach(
			legacy(
				'oauth-pending-signup-operations.completeOauthPendingSignup.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'oauth_signup',
						result: 'failure',
						email: pending.email,
						ip: requestIp,
						path: url.pathname,
						reason: 'pending_csrf_mismatch',
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{
				ok: false as const,
				error: 'Your sign-up session is invalid. Please try again.',
				code: 'pending_csrf' as const,
			},
			{ status: 403, headers: { 'Set-Cookie': clearPending } },
		)
	}

	const username = normalizeUsername(body.username)
	const usernameError = yield* getEffectiveUsernameValidationError(
		username,
		env,
	)
	if (usernameError) {
		// Keep the pending cookie so they can fix the name without re-OAuth.
		return authOperationResult(
			{ ok: false as const, error: usernameError, code: 'invalid_username' },
			{ status: 400 },
		)
	}

	const created = yield* createOauthSignupAccount({
		env,
		provider: pending.provider,
		providerUserId: pending.providerUserId,
		providerDisplayName: pending.providerUsername ?? pending.displayName,
		email: pending.email,
		username,
		accessToken: pending.accessToken,
		requestIp,
		path: url.pathname,
		cookieHeader: request.headers.get('Cookie'),
		searchParams: url.searchParams,
	})

	if (!created.ok) {
		if (
			created.reason === 'invalid_username' ||
			created.reason === 'username_exists'
		) {
			return authOperationResult(
				{
					ok: false as const,
					error:
						created.reason === 'username_exists'
							? usernameTakenError(username)
							: ((yield* getEffectiveUsernameValidationError(username, env)) ??
								'Invalid username.'),
					code: created.reason,
				},
				{ status: created.reason === 'username_exists' ? 409 : 400 },
			)
		}
		yield* Effect.forkDetach(
			legacy(
				'oauth-pending-signup-operations.completeOauthPendingSignup.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'oauth_signup',
						result: 'failure',
						email: pending.email,
						ip: requestIp,
						path: url.pathname,
						reason: created.reason,
					}),
			),
			{ startImmediately: true },
		)
		return authOperationResult(
			{
				ok: false as const,
				error: 'We could not create your account. Please try again.',
				code: 'account_error' as const,
			},
			{ status: 500, headers: { 'Set-Cookie': clearPending } },
		)
	}

	const redirectTo = normalizeRedirectTo(pending.redirectTo)
	const rawPostLoginPath = redirectTo ?? defaultPostVerificationRedirect
	const postLoginPath =
		resolvePostAuthLandingPath(rawPostLoginPath) ?? rawPostLoginPath
	const destination = withAccountCreatedQuery(postLoginPath)
	const stableUserId = personalOrgId(
		personIdFromStored(created.user.stable_user_id),
	)

	const headers = new Headers()
	appendCookies(headers, [clearPending])

	if (yield* isTwoFactorEnabled(env.APP_DB, created.user.id)) {
		setVerifySessionSecret(env.COOKIE_SECRET)
		const verifyCookie = yield* legacy(
			'oauth-pending-signup-operations.completeOauthPendingSignup.createVerifySessionCookie',
			() =>
				createVerifySessionCookie(
					{
						stableUserId,
						email: created.user.email,
						rememberMe: false,
					},
					secure,
				),
		)
		appendCookies(headers, [
			verifyCookie,
			yield* legacy(
				'oauth-pending-signup-operations.completeOauthPendingSignup.destroyAuthCookie',
				() => destroyAuthCookie(secure),
			),
		])
		appendCookies(headers, [
			serializeReferralCookie({ code: null, secure }),
			serializeFirstTouchAttributionCookie({ attribution: null, secure }),
		])
		return authOperationResult(
			{
				ok: true as const,
				requiresTwoFactor: true as const,
				redirectTo: redirectTo
					? `/verify?redirectTo=${encodeURIComponent(redirectTo)}`
					: '/verify',
			},
			{ status: 200, headers },
		)
	}

	const sessionCookie = yield* legacy(
		'oauth-pending-signup-operations.completeOauthPendingSignup.createAuthCookie',
		() =>
			createAuthCookie(
				{ stableUserId, email: created.user.email, rememberMe: false },
				secure,
			),
	)
	yield* touchLastActiveAt(env.APP_DB, { stableUserId })
	yield* Effect.gen(function* () {
		const value1 = yield* legacy(
			'oauth-pending-signup-operations.completeOauthPendingSignup.loadPersonalOrgIdForPerson',
			() =>
				loadPersonalOrgIdForPerson(
					env.APP_DB,
					personIdFromStored(created.user.stable_user_id),
				),
		)
		return yield* legacy(
			'oauth-pending-signup-operations.completeOauthPendingSignup.reconcileSignupWelcomeCreditsIfPending',
			() =>
				reconcileSignupWelcomeCreditsIfPending({
					db: env.APP_DB,
					userId: value1,
				}),
		)
	})
	appendCookies(headers, [
		sessionCookie,
		serializeReferralCookie({ code: null, secure }),
		serializeFirstTouchAttributionCookie({ attribution: null, secure }),
	])

	return authOperationResult(
		{
			ok: true as const,
			requiresTwoFactor: false as const,
			redirectTo: destination,
			username: created.user.username,
		},
		{ status: 200, headers },
	)
})

/** Restart sign-up without dropping a pending OAuth authorization. */
export function buildSignupRestartPath(redirectTo: string | null | undefined) {
	const safeRedirectTo = normalizeRedirectTo(redirectTo)
	return safeRedirectTo
		? `/signup?${new URLSearchParams({ redirectTo: safeRedirectTo })}`
		: '/signup'
}

export const loadOauthPendingSignupPage = Effect.fn(
	'oauth-pending-signup-operations.loadOauthPendingSignupPage',
)(function* ({
	env,
	request,
	fallbackRedirectTo = null,
}: {
	env: Env
	request: Request
	/** Unsigned query copy, used only when the pending cookie is gone. */
	fallbackRedirectTo?: string | null
}) {
	setOauthPendingSignupSecret(env.COOKIE_SECRET)
	const secure = isSecureRequest(request)
	const { session } = yield* legacy(
		'oauth-pending-signup-operations.loadOauthPendingSignupPage.readAuthSessionResult',
		() => readAuthSessionResult(request),
	)
	if (session) {
		return {
			ok: false as const,
			code: 'already_signed_in' as const,
			redirectTo: '/account',
		}
	}

	const pending = yield* legacy(
		'oauth-pending-signup-operations.loadOauthPendingSignupPage.readOauthPendingSignup',
		() => readOauthPendingSignup(request),
	)
	if (!pending) {
		return {
			ok: false as const,
			code: 'pending_expired' as const,
			redirectTo: buildSignupRestartPath(fallbackRedirectTo),
			clearCookie: yield* legacy(
				'oauth-pending-signup-operations.loadOauthPendingSignupPage.destroyOauthPendingSignupCookie',
				() => destroyOauthPendingSignupCookie(secure),
			),
		}
	}

	return {
		ok: true as const,
		csrf: pending.csrf,
		suggestedUsername: pending.suggestedUsername,
		email: pending.email,
		provider: pending.provider,
		providerUsername: pending.providerUsername,
		displayName: pending.displayName,
		redirectTo: pending.redirectTo,
	}
})
