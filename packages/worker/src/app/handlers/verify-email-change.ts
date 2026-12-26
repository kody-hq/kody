import type { EmailVerificationResult } from '#universal/token-outcomes.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	deferAuditEvent,
} from '#worker/audit-log.ts'
import {
	createAuthCookie,
	isSecureRequest,
	setAuthSessionSecret,
} from '#app/auth-session.ts'
import { readLiveAuthSession } from '#app/request-auth-cache.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import {
	notifyFormerAddressOfEmailChange,
	verifyEmailChangeToken,
} from '#app/email-change.ts'
import { waitUntil } from 'cloudflare:workers'
import { recordMarketingVerifiedAccount } from '#worker/newsletter/consent-outbox.ts'
import { onEmailVerified } from '#worker/identity/email-verified.ts'

function getRequestCountry(request: Request) {
	const cf = (request as Request & { cf?: { country?: string } }).cf
	const country = cf?.country?.trim()
	return country && country.length > 0 ? country : undefined
}

function getVerifyEmailChangeError(result: {
	reason:
		| 'missing_token'
		| 'invalid_token'
		| 'expired_token'
		| 'email_conflict'
		| 'email_rejected'
	error?: string
}) {
	switch (result.reason) {
		case 'missing_token':
			return 'Verification token is required.'
		case 'invalid_token':
			return 'Email change link is invalid.'
		case 'expired_token':
			return 'Email change link has expired.'
		case 'email_conflict':
			return 'That email address is already registered.'
		case 'email_rejected':
			return (
				result.error ??
				'That email address cannot be used. Use a different address.'
			)
		default: {
			const unreachable: never = result.reason
			return unreachable
		}
	}
}

export async function executeVerifyEmailChange({
	request,
	env,
	token,
}: {
	request: Request
	env: Env
	token: string | null
}): Promise<EmailVerificationResult> {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const result = await verifyEmailChangeToken({
		db: env.APP_DB,
		token: token,
		allowExampleDomain: isNonProductionRuntime(env),
	})
	const requestIp = getRequestIp(request) ?? undefined

	if (!result.ok) {
		deferAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'email_change_verify',
			result: 'failure',
			ip: requestIp,
			path: '/verify-email-change',
			reason: result.reason,
		})
		return {
			title: 'Verify email change',
			status: 400,
			ok: false,
			error: getVerifyEmailChangeError(result),
		}
	}

	const parsed = (await readLiveAuthSession(request, env)).parsed
	const session = parsed?.session
	// Keep the session id so signing out still revokes pre-change copies.
	const setCookie =
		session?.stableUserId === result.stableUserId && parsed?.sessionId
			? await createAuthCookie(
					{
						stableUserId: session.stableUserId,
						email: result.newEmail,
						rememberMe: session.rememberMe,
					},
					isSecureRequest(request),
					Date.now(),
					parsed.sessionId,
					parsed.activationId,
					parsed.generation,
					parsed.activatedAt ?? parsed.issuedAt,
				)
			: null

	// Newsletter subscribers keep their choice; the ledger learns the new address.
	waitUntil(
		recordMarketingVerifiedAccount({ env, stableUserId: result.stableUserId }),
	)
	await onEmailVerified({ env, stableUserId: result.stableUserId })

	deferAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'account',
		action: 'email_change_verify',
		result: 'success',
		email: result.newEmail,
		ip: requestIp,
		path: '/verify-email-change',
		reason: `old_email=${result.oldEmail}`,
	})

	// The change already committed; a slow security-notice send must not hold
	// up the success response.
	waitUntil(
		notifyFormerAddressOfEmailChange({
			env,
			requestUrl: request.url,
			oldEmail: result.oldEmail,
			newEmail: result.newEmail,
			ip: requestIp,
			userAgent: request.headers.get('user-agent'),
			country: getRequestCountry(request),
		}),
	)

	return {
		title: 'Email changed',
		setCookie: setCookie ?? undefined,
		ok: true,
		kind: 'email_change',
		message:
			'Your account email has been changed and verified. The previous address stays tied to this account until you release it from Account settings → Former addresses.',
	}
}
