import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	kv as callKv,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import {
	buildBillingSuccessEmail,
	buildCreditsAutoRefilledEmail,
	buildCreditsLowBalanceEmail,
	buildCreditsMonthlyCapEmail,
	buildPastDueEmail,
	buildPaymentFailedEmail,
} from '#app/email/messages.ts'
import {
	categoryForTransactionalEmailKind,
	sendGatedTransactionalEmail,
} from '#worker/email/transactional-send-policy.ts'
import { accountCreditsPath } from '#universal/compute-overage.ts'
import { orgBillingPath } from '#universal/org-pages.ts'
import { formatCents, formatMicroUsd } from '#universal/credits.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { kodyDiscordInviteUrl } from '#universal/community-links.ts'

export const userAccountEmailKvKeyPrefix = 'account-email-user:v1'
export const userAccountEmailClaimTtlSeconds = 30 * 24 * 60 * 60

/**
 * Billing and credit transactional mail. Connect-agent and other tips live in
 * the usage campaign.
 */
export type UserAccountEmailKind =
	| 'billing_success'
	| 'payment_failed'
	| 'past_due'
	| 'credits_auto_refilled'
	| 'credits_monthly_cap'
	| 'credits_low_balance'

export function userAccountEmailKvKey(input: {
	userId: string
	kind: UserAccountEmailKind
	suffix?: string
}) {
	const base = `${userAccountEmailKvKeyPrefix}:${input.userId}:${input.kind}`
	return input.suffix ? `${base}:${input.suffix}` : base
}

type EmailConfig = { appBaseUrl: string; fromEmail: string }

const claimAndSend = Effect.fn('user-account-emails.claimAndSend')(
	function* (input: {
		env: Env
		to: string
		userId: string
		kind: UserAccountEmailKind
		suffix?: string
		emailConfig?: EmailConfig
		build: (config: EmailConfig) =>
			| Promise<{
					subject: string
					html: string
					text: string
					headers?: Record<string, string>
			  }>
			| {
					subject: string
					html: string
					text: string
					headers?: Record<string, string>
			  }
	}): Effect.fn.Return<boolean, unknown> {
		const kv = input.env.BUNDLE_ARTIFACTS_KV
		const emailConfig =
			input.emailConfig ?? resolveTransactionalEmailConfig({ env: input.env })
		if (!kv || !emailConfig) return false

		const key = userAccountEmailKvKey({
			userId: input.userId,
			kind: input.kind,
			suffix: input.suffix,
		})
		if (
			yield* callKv('user-account-emails.claimAndSend.get', () =>
				kv.get(key),
			).pipe(Effect.mapError(outboundCause))
		)
			return false

		{
			const outcome1 = yield* Effect.gen(function* () {
				yield* Effect.gen(function* () {
					const arg1 = String(yield* Clock.currentTimeMillis)
					return yield* callKv('user-account-emails.claimAndSend.put', () =>
						kv.put(key, arg1, {
							expirationTtl: userAccountEmailClaimTtlSeconds,
						}),
					).pipe(Effect.mapError(outboundCause))
				})
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
						const error = Cause.squash(cause)
						console.warn('user-account-email-claim-failed', {
							kind: input.kind,
							error,
						})
						return ['return', false] as const
					}),
				),
			)
			if (outcome1) return outcome1[1]
		}

		const email = yield* outbound(
			'user-account-emails.claimAndSend.build',
			() => input.build(emailConfig),
			{ timeout: '30 seconds' },
		).pipe(Effect.mapError(outboundCause))
		let sendResult!: Awaited<ReturnType<typeof sendGatedTransactionalEmail>>
		{
			const outcome2 = yield* Effect.gen(function* () {
				sendResult = yield* legacy(
					'transactional-send-policy.sendGatedTransactionalEmail',
					() =>
						sendGatedTransactionalEmail({
							db: input.env.APP_DB,
							config: {
								accountId: input.env.CLOUDFLARE_ACCOUNT_ID,
								apiBaseUrl: input.env.CLOUDFLARE_API_BASE_URL,
								apiToken: input.env.CLOUDFLARE_API_TOKEN,
							},
							category: categoryForTransactionalEmailKind(input.kind),
							kind: input.kind,
							message: {
								to: input.to,
								from: emailConfig.fromEmail,
								subject: email.subject,
								html: email.html,
								text: email.text,
								headers: email.headers,
							},
						}),
				)
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.gen(function* () {
						if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
						const error = Cause.squash(cause)
						console.warn('user-account-email-send-failed', {
							kind: input.kind,
							error,
						})
						yield* releaseEmailClaim(kv, key)
						return ['return', false] as const
					}),
				),
			)
			if (outcome2) return outcome2[1]
		}
		if (!sendResult.ok) {
			console.warn('user-account-email-send-skipped', {
				kind: input.kind,
				reason: sendResult.error ?? 'unconfigured',
				hold: 'hold' in sendResult ? sendResult.hold : false,
			})
			yield* releaseEmailClaim(kv, key)
			return false
		}
		return true
	},
)

const releaseEmailClaim = Effect.fn('user-account-emails.releaseEmailClaim')(
	function* (kv: KVNamespace, key: string) {
		yield* Effect.gen(function* () {
			yield* callKv('user-account-emails.releaseEmailClaim.delete', () =>
				kv.delete(key),
			).pipe(Effect.mapError(outboundCause))
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
					const error = Cause.squash(cause)
					console.warn('user-account-email-claim-release-failed', {
						key,
						error,
					})
				}),
			),
		)
	},
)

function orgBillingUrl(appBaseUrl: string, orgSlug: string) {
	return new URL(orgBillingPath(orgSlug), appBaseUrl).toString()
}

export const sendBillingSuccessEmail = Effect.fn(
	'user-account-emails.sendBillingSuccessEmail',
)(function* (input: {
	env: Env
	email: string
	userId: string
	orgSlug: string
	planLabel: string
}): Effect.fn.Return<boolean, unknown> {
	return yield* claimAndSend({
		env: input.env,
		to: input.email,
		userId: input.userId,
		kind: 'billing_success',
		suffix: input.planLabel.toLowerCase(),
		build: (config) =>
			buildBillingSuccessEmail({
				appBaseUrl: config.appBaseUrl,
				billingUrl: orgBillingUrl(config.appBaseUrl, input.orgSlug),
				discordUrl: kodyDiscordInviteUrl,
				planLabel: input.planLabel,
			}),
	})
})

export const sendPaymentFailedEmail = Effect.fn(
	'user-account-emails.sendPaymentFailedEmail',
)(function* (input: {
	env: Env
	email: string
	userId: string
	orgSlug: string
	day: string
}): Effect.fn.Return<boolean, unknown> {
	return yield* claimAndSend({
		env: input.env,
		to: input.email,
		userId: input.userId,
		kind: 'payment_failed',
		suffix: input.day,
		build: (config) =>
			buildPaymentFailedEmail({
				appBaseUrl: config.appBaseUrl,
				billingUrl: orgBillingUrl(config.appBaseUrl, input.orgSlug),
			}),
	})
})

export const sendPastDueEmail = Effect.fn(
	'user-account-emails.sendPastDueEmail',
)(function* (input: {
	env: Env
	email: string
	userId: string
	orgSlug: string
	day: string
}): Effect.fn.Return<boolean, unknown> {
	return yield* claimAndSend({
		env: input.env,
		to: input.email,
		userId: input.userId,
		kind: 'past_due',
		suffix: input.day,
		build: (config) =>
			buildPastDueEmail({
				appBaseUrl: config.appBaseUrl,
				billingUrl: orgBillingUrl(config.appBaseUrl, input.orgSlug),
			}),
	})
})

export const sendCreditAutoRefilledEmail = Effect.fn(
	'user-account-emails.sendCreditAutoRefilledEmail',
)(function* (input: {
	env: Env
	email: string
	userId: string
	paymentIntentId: string
	amountCents: number
	balanceMicroUsd: number
}): Effect.fn.Return<boolean, unknown> {
	return yield* claimAndSend({
		env: input.env,
		to: input.email,
		userId: input.userId,
		kind: 'credits_auto_refilled',
		suffix: input.paymentIntentId,
		build: (config) =>
			buildCreditsAutoRefilledEmail({
				appBaseUrl: config.appBaseUrl,
				creditsUrl: new URL(accountCreditsPath, config.appBaseUrl).toString(),
				amountLabel: formatCents(input.amountCents),
				balanceLabel: formatMicroUsd(input.balanceMicroUsd),
			}),
	})
})

export const sendCreditMonthlyCapEmail = Effect.fn(
	'user-account-emails.sendCreditMonthlyCapEmail',
)(function* (input: {
	env: Env
	email: string
	userId: string
	month: string
}): Effect.fn.Return<boolean, unknown> {
	return yield* claimAndSend({
		env: input.env,
		to: input.email,
		userId: input.userId,
		kind: 'credits_monthly_cap',
		suffix: input.month,
		build: (config) =>
			buildCreditsMonthlyCapEmail({
				appBaseUrl: config.appBaseUrl,
				creditsUrl: new URL(accountCreditsPath, config.appBaseUrl).toString(),
			}),
	})
})

export const sendCreditLowBalanceEmail = Effect.fn(
	'user-account-emails.sendCreditLowBalanceEmail',
)(function* (input: {
	env: Env
	email: string
	userId: string
	balanceMicroUsd: number
	now: Date
}): Effect.fn.Return<boolean, unknown> {
	return yield* claimAndSend({
		env: input.env,
		to: input.email,
		userId: input.userId,
		kind: 'credits_low_balance',
		suffix: input.now.toISOString().slice(0, 'YYYY-MM-DDTHH'.length),
		build: (config) =>
			buildCreditsLowBalanceEmail({
				appBaseUrl: config.appBaseUrl,
				creditsUrl: new URL(accountCreditsPath, config.appBaseUrl).toString(),
				balanceLabel: formatMicroUsd(input.balanceMicroUsd),
			}),
	})
})
