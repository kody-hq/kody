// effect-edge: Cloudflare waitUntil requires Promise background tasks
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { recordMarketingVerifiedAccount } from '#worker/newsletter/consent-outbox.ts'
import type { EmailVerificationResult } from '#universal/token-outcomes.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { verifyEmailToken } from '#app/email-verification.ts'
import { scheduleKitSubscriberSync } from '#worker/kit/subscriber-sync.ts'
import { sendFounderWelcomeEmail } from '#app/founder-welcome-email.ts'
import { openVerifiedNoMcpCampaignEvent } from '#app/user-usage-campaign-emails.ts'
import { resolveVerifyEmailSuccessCta } from '#universal/safe-redirect.ts'
import { waitUntil } from 'cloudflare:workers'
import { onEmailVerified } from '#worker/identity/email-verified.ts'
import { recordOnboardingFunnelEvent } from '#worker/identity/onboarding-funnel.ts'

function getVerifyEmailError(
	reason: 'missing_token' | 'invalid_token' | 'expired_token',
) {
	switch (reason) {
		case 'missing_token':
			return 'Verification token is required.'
		case 'invalid_token':
			return 'Verification link is invalid.'
		case 'expired_token':
			return 'Verification link has expired.'
		default: {
			const unreachable: never = reason
			return unreachable
		}
	}
}

export const executeVerifyEmail = Effect.fn('verify-email.executeVerifyEmail')(
	function* ({
		request,
		env,
		token,
		redirectTo,
	}: {
		request: Request
		env: Env
		token: string | null
		redirectTo?: string | null
	}): Effect.fn.Return<EmailVerificationResult, unknown> {
		const result = yield* legacy(
			'verify-email.executeVerifyEmail.verifyEmailToken',
			() =>
				verifyEmailToken({
					db: env.APP_DB,
					token: token,
				}),
		)
		const requestIp = getRequestIp(request) ?? undefined

		if (!result.ok) {
			yield* Effect.forkDetach(
				legacy('verify-email.executeVerifyEmail.logAuditEvent', () =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'auth',
						action: 'email_verify',
						result: 'failure',
						ip: requestIp,
						path: '/verify-email',
						reason: result.reason,
					}),
				),
				{ startImmediately: true },
			)
			return {
				title: 'Verify email',
				status: 400 as const,
				ok: false as const,
				kind: 'email_verify' as const,
				error: getVerifyEmailError(result.reason),
			}
		}

		yield* Effect.forkDetach(
			legacy('verify-email.executeVerifyEmail.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'email_verify',
					result: 'success',
					email: result.email,
					ip: requestIp,
					path: '/verify-email',
				}),
			),
			{ startImmediately: true },
		)
		if (result.newlyVerified) {
			recordOnboardingFunnelEvent(env, {
				stage: 'email_verified',
				userId: result.stableUserId,
			})
		}
		if (result.newlyVerified) {
			// The sign-up checkbox only makes a recipient once the address is verified.
			waitUntil(
				runEdge(
					legacy(
						'verify-email.executeVerifyEmail.recordMarketingVerifiedAccount',
						() =>
							recordMarketingVerifiedAccount({
								env,
								stableUserId: result.stableUserId,
							}),
					),
				),
			)
			// Kent's welcome goes out now; the connect-agent tip waits for the
			// usage campaign sweep's first-send dwell (about a day) so the two
			// do not land seconds apart.
			waitUntil(
				runEdge(
					legacy(
						'verify-email.executeVerifyEmail.sendFounderWelcomeEmail',
						() =>
							sendFounderWelcomeEmail({
								env,
								email: result.email,
								stableUserId: result.stableUserId,
								requestUrl: request.url,
							}),
					).pipe(
						Effect.catch((error) =>
							Effect.sync(() => {
								console.warn('founder-welcome-email-failed', error)
							}),
						),
					),
				),
			)
			waitUntil(
				runEdge(
					legacy(
						'verify-email.executeVerifyEmail.openVerifiedNoMcpCampaignEvent',
						() =>
							openVerifiedNoMcpCampaignEvent({
								env,
								userId: result.stableUserId,
							}),
					),
				),
			)
			scheduleKitSubscriberSync({
				env,
				email: result.email,
				stableUserId: result.stableUserId,
			})
			yield* legacy('verify-email.executeVerifyEmail.onEmailVerified', () =>
				onEmailVerified({ env, stableUserId: result.stableUserId }),
			)
		}
		const cta = resolveVerifyEmailSuccessCta(redirectTo ?? null)
		return {
			title: 'Email verified',
			ok: true as const,
			kind: 'email_verify' as const,
			message: cta.message,
			ctaHref: cta.href,
			ctaLabel: cta.label,
		}
	},
)
