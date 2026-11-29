import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { personalOrgUsageRedirectUrl } from '#app/handlers/org-usage.ts'
import { operationResult } from '../operation-result.ts'
import { loadAccountCreditsUser } from '#app/account-credits-data.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { loadRequestOrgResolution } from '#app/org-request-binding.ts'
import {
	authorize,
	AuthorizationError,
} from '#worker/authorization/authorize.ts'
import { orgUsageCreditsPath } from '#universal/org-pages.ts'
import {
	validateCreditAutoRefillSettings,
	validateCreditTopUpCents,
	type CreditNotifySettings,
} from '#universal/credits.ts'
import { isBillingConfigured } from '#worker/billing/billing-config.ts'
import { startCreditTopUpCheckout } from '#worker/billing/credit-top-ups.ts'
import {
	ensureCreditWallet,
	updateCreditWalletSettings,
} from '#worker/billing/credit-wallet.ts'
import { StripeApiError } from '#worker/billing/stripe-client.ts'
import { getOrgById, loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import type { BillingPageOrg } from '#app/account-billing-data.ts'

/**
 * Where an old `/account/credits` link lands once the personal org slug is
 * known. Kept for unit tests that build the URL without auth.
 */
export function accountCreditsRedirectUrl(
	requestUrl: string,
	slug: string,
): string {
	const url = new URL(requestUrl)
	if (url.searchParams.has('topup'))
		return personalOrgUsageRedirectUrl({ requestUrl, slug, credits: true })
	url.pathname = `/@${slug}/-/credits`
	return url.toString()
}

function readNotifySettings(value: unknown): CreditNotifySettings | null {
	if (!value || typeof value !== 'object') return null
	const record = value as Record<string, unknown>
	const autoRefilled = record['autoRefilled']
	const monthlyCap = record['monthlyCap']
	const lowBalance = record['lowBalance']
	if (
		typeof autoRefilled !== 'boolean' ||
		typeof monthlyCap !== 'boolean' ||
		typeof lowBalance !== 'boolean'
	) {
		return null
	}
	return { autoRefilled, monthlyCap, lowBalance }
}

/**
 * Organization a credits mutation acts on. Path/Referer bind via
 * {@link loadRequestOrgResolution}; missing org falls back to the signup
 * organization. Requires `billing:write`.
 */
const resolveCreditsOrg = Effect.fn('account-credits.resolveCreditsOrg')(
	function* (input: {
		orgSlug?: string
		request: Request
		env: Env
		user: AuthenticatedAppUser
	}): Effect.fn.Return<
		| { ok: true; org: BillingPageOrg }
		| { ok: false; status: 403 | 404; error: string },
		unknown
	> {
		const resolution = input.orgSlug
			? ((yield* legacy(
					'account-credits.resolveCreditsOrg.loadOrgBindingForSlug',
					() =>
						loadOrgBindingForSlug(
							input.env.APP_DB,
							input.user.mcpUser.userId,
							input.orgSlug!,
						),
				)) ?? 'denied')
			: yield* legacy(
					'account-credits.resolveCreditsOrg.loadRequestOrgResolution',
					() =>
						loadRequestOrgResolution(
							input.request,
							input.env,
							input.user.mcpUser.userId,
						),
				)
		if (
			typeof resolution !== 'string' &&
			resolution.org.id !== input.user.request.org.id
		)
			return {
				ok: false as const,
				status: 404 as const,
				error: 'Organization unavailable.' as const,
			}
		if (resolution === 'denied') {
			return {
				ok: false as const,
				status: 404 as const,
				error: 'Organization unavailable.' as const,
			}
		}
		const outcome1 = yield* Effect.gen(function* () {
			yield* legacy('account-credits.resolveCreditsOrg.authorize', () =>
				authorize(
					{ env: input.env, request: input.user.request },
					'billing:write',
				),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (!(error instanceof AuthorizationError))
						return yield* Effect.fail(error)
					const slug =
						resolution === 'personal'
							? input.user.username
							: (resolution.org.slug ?? input.user.username)
					return {
						value: {
							ok: false as const,
							status: 403 as const,
							error: `Only owners and billing admins can manage credits for @${slug}.`,
						},
					}
				}),
			),
		)
		if (outcome1) return outcome1.value
		if (resolution === 'personal') {
			const id = personalOrgIdForPerson(input.user.mcpUser)
			const record = yield* legacy(
				'account-credits.resolveCreditsOrg.getOrgById',
				() => getOrgById(input.env.APP_DB, id),
			)
			return {
				ok: true as const,
				org: {
					id,
					slug: record?.slug?.trim() || input.user.username,
					displayName: record?.display_name ?? null,
					personal: true,
				},
			}
		}
		const record = yield* legacy(
			'account-credits.resolveCreditsOrg.getOrgById',
			() => getOrgById(input.env.APP_DB, resolution.org.id),
		)
		if (!record) {
			return yield* Effect.fail(
				new Error(`Cannot load credits: missing org ${resolution.org.id}.`),
			)
		}
		return {
			ok: true as const,
			org: {
				id: resolution.org.id,
				slug: record.slug,
				displayName: record.display_name,
				personal:
					resolution.org.id === personalOrgIdForPerson(input.user.mcpUser),
			},
		}
	},
)

export const startWebsiteCreditTopUp = Effect.fn(
	'account-credits.startWebsiteCreditTopUp',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug?: string
	body: unknown
}) {
	const { env, request, user } = input
	const access = yield* resolveCreditsOrg({
		request,
		env,
		user,
		orgSlug: input.orgSlug,
	})
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	const body = input.body as {
		amountCents?: unknown
	} | null
	const amount = validateCreditTopUpCents(body?.amountCents)
	if (!amount.ok) {
		return operationResult({ ok: false as const, error: amount.error }, 400)
	}
	if (!isBillingConfigured(env)) {
		return operationResult(
			{
				ok: false as const,
				error: 'Billing is not configured on this deployment.' as const,
			},
			409,
		)
	}
	const now = new Date(yield* Clock.currentTimeMillis)
	const creditsUser = yield* legacy(
		'account-credits.startWebsiteCreditTopUp.loadAccountCreditsUser',
		() =>
			loadAccountCreditsUser({
				env,
				userId: user.userId,
				orgId: access.org.id,
				now,
			}),
	)
	if (!creditsUser?.canBuyCredits || !creditsUser.stripeCustomerId) {
		return operationResult(
			{
				ok: false as const,
				error: creditsUser?.hasPaidProSubscription
					? 'Buying credits is currently unavailable for this account.'
					: 'Buying credits requires a paid Pro subscription.',
			},
			409,
		)
	}
	yield* legacy(
		'account-credits.startWebsiteCreditTopUp.ensureCreditWallet',
		() =>
			ensureCreditWallet({
				db: env.APP_DB,
				userId: creditsUser.orgId,
				entitlement: creditsUser.entitlement,
				now,
			}),
	)
	return yield* Effect.gen(function* () {
		const checkout = yield* legacy(
			'account-credits.startWebsiteCreditTopUp.startCreditTopUpCheckout',
			() =>
				startCreditTopUpCheckout({
					env,
					orgId: creditsUser.orgId,
					stripeCustomerId: creditsUser.stripeCustomerId!,
					amountCents: amount.cents,
					creditsUrl: new URL(
						orgUsageCreditsPath(access.org.slug),
						request.url,
					).toString(),
				}),
		)
		yield* Effect.forkDetach(
			legacy('account-credits.startWebsiteCreditTopUp.logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'account',
					action: 'credits_top_up_started',
					result: 'success',
					email: user.email,
					ip: getRequestIp(request) ?? undefined,
					path: new URL(request.url).pathname,
					reason: `amount_cents=${amount.cents}`,
				}),
			),
			{ startImmediately: true },
		)
		return operationResult({ ok: true as const, url: checkout.url })
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof StripeApiError) {
					console.error('credit_top_up_checkout_failed', {
						status: error.status,
					})
					return operationResult(
						{
							ok: false as const,
							error: 'Unable to start checkout. Try again shortly.' as const,
						},
						502,
					)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})

export const saveWebsiteCreditSettings = Effect.fn(
	'account-credits.saveWebsiteCreditSettings',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug?: string
	body: unknown
}) {
	const { env, request, user } = input
	const access = yield* resolveCreditsOrg({
		request,
		env,
		user,
		orgSlug: input.orgSlug,
	})
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	const body = input.body as {
		autoRefill?: unknown
		notify?: unknown
	} | null
	const autoRefill = validateCreditAutoRefillSettings(body?.autoRefill)
	if (!autoRefill.ok) {
		return operationResult({ ok: false as const, error: autoRefill.error }, 400)
	}
	const notify = readNotifySettings(body?.notify)
	if (!notify) {
		return operationResult(
			{
				ok: false as const,
				error: 'Notification settings are required.' as const,
			},
			400,
		)
	}
	const now = new Date(yield* Clock.currentTimeMillis)
	const creditsUser = yield* legacy(
		'account-credits.saveWebsiteCreditSettings.loadAccountCreditsUser',
		() =>
			loadAccountCreditsUser({
				env,
				userId: user.userId,
				orgId: access.org.id,
				now,
			}),
	)
	if (!creditsUser?.canBuyCredits) {
		return operationResult(
			{
				ok: false as const,
				error: creditsUser?.hasPaidProSubscription
					? 'Changing credit settings is currently unavailable for this account.'
					: 'Changing credit settings requires a paid Pro subscription.',
			},
			409,
		)
	}
	yield* legacy(
		'account-credits.saveWebsiteCreditSettings.ensureCreditWallet',
		() =>
			ensureCreditWallet({
				db: env.APP_DB,
				userId: creditsUser.orgId,
				entitlement: creditsUser.entitlement,
				now,
			}),
	)
	yield* legacy(
		'account-credits.saveWebsiteCreditSettings.updateCreditWalletSettings',
		() =>
			updateCreditWalletSettings({
				db: env.APP_DB,
				userId: creditsUser.orgId,
				autoRefill: autoRefill.value,
				notify,
				now,
			}),
	)
	return operationResult({ ok: true as const })
})
