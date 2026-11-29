// effect-edge: Cloudflare waitUntil requires Promise background tasks
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type { EmailVerificationResult } from '#universal/token-outcomes.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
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

export const executeVerifyEmailChange = Effect.fn(
	'verify-email-change.executeVerifyEmailChange',
)(function* ({
	request,
	env,
	token,
}: {
	request: Request
	env: Env
	token: string | null
}): Effect.fn.Return<EmailVerificationResult, unknown> {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const result = yield* verifyEmailChangeToken({
		db: env.APP_DB,
		token: token,
		allowExampleDomain: isNonProductionRuntime(env),
	})
	const requestIp = getRequestIp(request) ?? undefined

	if (!result.ok) {
		yield* logAuditEvent({
			db: auditDatabaseFromEnv(env),
			category: 'account',
			action: 'email_change_verify',
			result: 'failure',
			ip: requestIp,
			path: '/verify-email-change',
			reason: result.reason,
		}).pipe(Effect.forkDetach({ startImmediately: true }))
		return {
			title: 'Verify email change',
			status: 400 as const,
			ok: false as const,
			error: getVerifyEmailChangeError(result),
		}
	}

	const session = (yield* readLiveAuthSession(request, env)).parsed?.session
	const setCookie =
		session?.stableUserId === result.stableUserId
			? yield* createAuthCookie(
					{
						stableUserId: session.stableUserId,
						email: result.newEmail,
						rememberMe: session.rememberMe,
					},
					isSecureRequest(request),
				)
			: null

	// Newsletter subscribers keep their choice; the ledger learns the new address.
	waitUntil(
		runEdge(
			recordMarketingVerifiedAccount({
				env,
				stableUserId: result.stableUserId,
			}),
		),
	)
	yield* onEmailVerified({ env, stableUserId: result.stableUserId })

	yield* logAuditEvent({
		db: auditDatabaseFromEnv(env),
		category: 'account',
		action: 'email_change_verify',
		result: 'success',
		email: result.newEmail,
		ip: requestIp,
		path: '/verify-email-change',
		reason: `old_email=${result.oldEmail}`,
	}).pipe(Effect.forkDetach({ startImmediately: true }))

	// The change already committed; a slow security-notice send must not hold
	// up the success response, so the notice starts after this turn returns.
	waitUntil(
		runEdge(
			Effect.yieldNow.pipe(
				Effect.andThen(
					notifyFormerAddressOfEmailChange({
						env,
						requestUrl: request.url,
						oldEmail: result.oldEmail,
						newEmail: result.newEmail,
						ip: requestIp,
						userAgent: request.headers.get('user-agent'),
						country: getRequestCountry(request),
					}),
				),
			),
		),
	)

	return {
		title: 'Email changed',
		setCookie: setCookie ?? undefined,
		ok: true as const,
		kind: 'email_change' as const,
		message:
			'Your account email has been changed and verified. The previous address stays tied to this account until you release it from Account settings → Former addresses.',
	}
})
