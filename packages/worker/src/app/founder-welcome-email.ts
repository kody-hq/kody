// effect-edge: Cloudflare waitUntil requires a Promise
import * as DateTime from 'effect/DateTime'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { waitUntil } from 'cloudflare:workers'
import {
	buildFounderWelcomeEmail,
	founderWelcomeFromName,
} from '#app/email/messages.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/** Replies to the founder welcome go to Kent, on the same domain as the sender. */
export function founderWelcomeReplyTo(fromEmail: string) {
	return `kent@${fromEmail.slice(fromEmail.lastIndexOf('@') + 1)}`
}

/**
 * Sends Kent's one-time welcome note when an account first becomes verified
 * (password verify, OAuth signup, or a guest claim into a new account).
 * `users.founder_welcome_sent_at` is the durable once-per-user claim: it is
 * stamped before the send and cleared only if the send fails, so retries,
 * merges into an already welcomed account, and existing accounts (NULL, but
 * never routed here) cannot produce a second copy.
 */
export const sendFounderWelcomeEmail = Effect.fn(
	'founder-welcome-email.sendFounderWelcomeEmail',
)(function* (input: {
	env: Env
	email: string
	stableUserId: string
	requestUrl?: string | URL | null
	now?: Date
}): Effect.fn.Return<boolean, unknown> {
	const db = input.env.APP_DB
	const emailConfig = resolveTransactionalEmailConfig({
		env: input.env,
		requestUrl: input.requestUrl,
	})
	if (!db || !emailConfig) return false

	const claimedAt = (input.now ?? (yield* DateTime.nowAsDate)).toISOString()
	const claim = yield* d1('founder-welcome-email.run', () =>
		db
			.prepare(
				`UPDATE users
			 SET founder_welcome_sent_at = ?
			 WHERE stable_user_id = ? AND founder_welcome_sent_at IS NULL
			   AND email_verified_at IS NOT NULL AND guest_expires_at IS NULL
			   AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
			)
			.bind(claimedAt, input.stableUserId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((claim.meta?.changes ?? 0) !== 1) return false

	const email = buildFounderWelcomeEmail({
		appBaseUrl: emailConfig.appBaseUrl,
		onboardingUrl: new URL('/onboarding', emailConfig.appBaseUrl).toString(),
	})
	let failure: unknown = null
	const attempt = yield* Effect.gen(function* () {
		const result = yield* legacy(
			'founder-welcome-email.sendGatedTransactionalEmail',
			() =>
				sendGatedTransactionalEmail({
					db,
					config: {
						accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
						apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
						apiToken: input.env.CLOUDFLARE_API_TOKEN,
					},
					category: 'essential',
					kind: 'founder_welcome',
					message: {
						to: input.email,
						from: emailConfig.fromEmail,
						fromName: founderWelcomeFromName,
						replyTo: founderWelcomeReplyTo(emailConfig.fromEmail),
						subject: email.subject,
						html: email.html,
						text: email.text,
					},
				}),
		)
		if (result.ok) return { kind: 'return', value: true } as const
		failure = result.error ?? 'unconfigured'

		return { kind: 'continue' } as const
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				failure = error

				return { kind: 'continue' } as const
			}),
		),
	)
	if (attempt.kind === 'return') return attempt.value

	console.warn('founder-welcome-email-send-failed', { error: failure })
	yield* Effect.gen(function* () {
		yield* d1('founder-welcome-email.run', () =>
			db
				.prepare(
					`UPDATE users SET founder_welcome_sent_at = NULL
				 WHERE stable_user_id = ? AND founder_welcome_sent_at = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.stableUserId, claimedAt)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.warn('founder-welcome-email-claim-release-failed', error)
			}),
		),
	)
	return false
})

/** Fire-and-forget wrapper for request paths that must not wait on the send. */
export function scheduleFounderWelcomeEmail(
	input: Parameters<typeof sendFounderWelcomeEmail>[0],
) {
	waitUntil(
		runEdge(
			sendFounderWelcomeEmail(input).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(() => {
						console.warn('founder-welcome-email-failed', Cause.squash(cause))
					}),
				),
			),
		),
	)
}
