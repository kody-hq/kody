import { personalOrgIdFromUserRow } from '#worker/orgs/personal-org-id.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { checkPublicFormProtection } from '#app/public-form-protection.ts'
import { authOperationResult } from './auth-operation-result.ts'
import { object, parseSafe, string } from 'remix/data-schema'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	deferAuditEvent,
} from '#worker/audit-log.ts'
import { isSecureRequest, setAuthSessionSecret } from '#app/auth-session.ts'
import {
	issueBrowserSession,
	withBrowserAccountAdd,
} from '#app/browser-account-switch.ts'
import {
	twoFactorVerificationType,
	verifyTwoFactorCode,
} from '#worker/identity/two-factor.ts'
import {
	destroyVerifySessionCookie,
	readVerifySession,
	setVerifySessionSecret,
} from '#app/verify-session.ts'
import {
	checkRateLimit,
	releaseRateLimit,
	twoFactorVerifyRateLimitConfig,
} from '#app/rate-limit.ts'
import { createDb, usersTable } from '#worker/db.ts'
import { touchLastActiveAt } from '#worker/identity/activation-stamps.ts'
import { reconcileSignupWelcomeCreditsIfPending } from '#worker/billing/signup-welcome-credits.ts'

const verifyRequestSchema = object({
	code: string(),
})

export async function verifyWebsiteTwoFactor(input: {
	env: Env
	request: Request
	url: URL
	body: Record<string, unknown>
}) {
	setVerifySessionSecret(input.env.COOKIE_SECRET)
	const pending = await readVerifySession(input.request)
	const result = await withBrowserAccountAdd(
		input.request,
		input.env,
		pending?.addAccount === true,
		() => finishWebsiteTwoFactor(input),
	)
	if (pending?.addAccount && result.status >= 400) {
		result.headers.append(
			'Set-Cookie',
			await destroyVerifySessionCookie(isSecureRequest(input.request)),
		)
		return {
			...result,
			data: { ...result.data, addAccountEnded: true as const },
		}
	}
	return result
}

async function finishWebsiteTwoFactor({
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
	setVerifySessionSecret(env.COOKIE_SECRET)
	setAuthSessionSecret(env.COOKIE_SECRET)

	const requestIp = getRequestIp(request) ?? undefined
	const pendingSession = await readVerifySession(request)
	if (!pendingSession) {
		return authOperationResult(
			{
				ok: false,
				code: 'expired',
				error: 'Your verification session expired. Please log in again.',
			},
			401,
		)
	}

	// Same honeypot and Turnstile gate as password sign-in, checked before the
	// per-account guess budget so automated submits cannot burn it.
	const protection = await checkPublicFormProtection({ env, request, body })
	if (!protection.ok) {
		return authOperationResult(
			{ ok: false, error: protection.error },
			protection.status ?? 400,
		)
	}

	const parsed = parseSafe(verifyRequestSchema, body)
	const code = parsed.success ? parsed.value.code.trim() : ''
	if (!code) {
		return authOperationResult(
			{ ok: false, error: 'Verification code is required.' },
			400,
		)
	}

	// Per-account budget for code guesses. The pending cookie is a
	// stateless 10-minute credential that can be re-minted by logging in
	// again, so the attempt counter has to live outside it.
	const rateLimitKey = `auth:2fa-verify:${pendingSession.stableUserId}`
	const rateLimit = await checkRateLimit(
		env.APP_DB,
		rateLimitKey,
		twoFactorVerifyRateLimitConfig,
	)
	if (!rateLimit.allowed) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'login_2fa_verify',
			result: 'rate_limited',
			email: pendingSession.email,
			ip: requestIp,
			path: url.pathname,
		})
		return authOperationResult(
			{
				ok: false,
				code: 'locked',
				error:
					'Too many verification attempts. Please log in again in a few minutes.',
			},
			{
				status: 429,
				headers: {
					'Retry-After': String(
						rateLimit.retryAfterSeconds ??
							twoFactorVerifyRateLimitConfig.windowSeconds,
					),
					'Set-Cookie': await destroyVerifySessionCookie(
						isSecureRequest(request),
					),
				},
			},
		)
	}

	const db = createDb(env.APP_DB)
	const userRecord = await db.findOne(usersTable, {
		where: { stable_user_id: pendingSession.stableUserId },
	})
	const liveUserRecord = userRecord?.deleted_at ? null : userRecord
	const codeValid =
		liveUserRecord != null &&
		(await verifyTwoFactorCode({
			env,
			userId: liveUserRecord.id,
			code,
			type: twoFactorVerificationType,
		}))
	if (!liveUserRecord || !codeValid) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'auth',
			action: 'login_2fa_verify',
			result: 'failure',
			email: pendingSession.email,
			ip: requestIp,
			path: url.pathname,
			reason: 'invalid_code',
		})
		return authOperationResult({ ok: false, error: 'Invalid code.' }, 400)
	}

	// A completed sign-in should not leave the account's remaining
	// attempt budget spent.
	await releaseRateLimit(env.APP_DB, rateLimitKey).catch((error: unknown) =>
		reportHandledError('verify-website-two-factor-release-rate-limit', error),
	)

	const secure = isSecureRequest(request)
	const headers = new Headers({
		'Cache-Control': 'no-store',
		'Content-Type': 'application/json; charset=utf-8',
	})
	for (const cookie of await issueBrowserSession(request, env, {
		stableUserId: pendingSession.stableUserId,
		email: pendingSession.email,
		rememberMe: pendingSession.rememberMe,
	}))
		headers.append('Set-Cookie', cookie)
	headers.append('Set-Cookie', await destroyVerifySessionCookie(secure))

	await touchLastActiveAt(env.APP_DB, {
		stableUserId: pendingSession.stableUserId,
	})
	await reconcileSignupWelcomeCreditsIfPending({
		env,
		db: env.APP_DB,
		userId: personalOrgIdFromUserRow(liveUserRecord),
	})
	deferAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'auth',
		action: 'login_2fa_verify',
		result: 'success',
		email: pendingSession.email,
		ip: requestIp,
		path: url.pathname,
	})
	return authOperationResult(
		{ ok: true },
		{
			status: 200,
			headers,
		},
	)
}
