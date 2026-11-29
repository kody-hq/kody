// effect-edge: Promise callback for a framework or external API
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as DateTime from 'effect/DateTime'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { orgUsageCreditsPath, orgUsagePath } from '#universal/org-pages.ts'
import type { AccountBillingLoaderData } from '#universal/loader-data.ts'
import { getCanonicalAppBaseUrl } from '#worker/app-base-url.ts'
import {
	getPurchasablePlans,
	isBillingConfigured,
	type BillingInterval,
} from '#worker/billing/billing-config.ts'
import { scheduleStripePlanRefreshBackstop } from '#worker/billing/stripe-plan-refresh-client.ts'
import {
	refreshStripePlanForOrg,
	refreshStripePlanForUser,
} from '#worker/billing/subscription-sync.ts'
import {
	parseStoredPlanName,
	parseStripePlanName,
	type PlanName,
} from '#universal/plans.ts'
import { laterIsoTimestamp } from '#universal/referral-program.ts'
import { resolveEffectivePlanWithSecondAgentGift } from '#universal/second-agent-standard-gift.ts'
import {
	loadReferralProgramSummary,
	personHasPaidKodyInvoice,
	type ListCustomerPaidInvoices,
} from '#worker/entitlements/referral-program.ts'
import { listPaidInvoicesForCustomer } from '#worker/billing/stripe-client.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/**
 * Paid-invoice lookup for the referral entry. Without Stripe configured a
 * linked customer is treated as already paid so the entry stays closed.
 */
export function referralPaidInvoiceLister(env: Env): ListCustomerPaidInvoices {
	return (customerId: string) => {
		return runEdge(
			Effect.gen(function* () {
				return isBillingConfigured(env)
					? yield* legacy(
							'account-billing-data.listPaidInvoicesForCustomer',
							() => listPaidInvoicesForCustomer(env, customerId),
						)
					: { invoices: [], hasMore: true }
			}),
		)
	}
}

const billingErrorMessages: Record<string, string> = {
	billing_not_configured: 'Billing is not configured on this deployment.',
	no_customer:
		'No Stripe customer is linked to this account yet. Subscribe first, then manage billing.',
	missing_session: 'Checkout session id is missing.',
	client_reference_mismatch:
		'That checkout session does not belong to your account.',
	missing_customer: 'The checkout session did not include a Stripe customer.',
	customer_already_linked:
		'This Stripe customer is already linked to another Kody account.',
	account_already_linked:
		'Your account is already linked to a different Stripe customer. Contact the operator to relink it.',
	link_failed: 'Unable to link the Stripe checkout session.',
	stripe_error: 'Unable to reach Stripe right now. Try again shortly.',
	portal_failed: 'Unable to open the Stripe billing portal.',
}

/**
 * Personal/team plan row is missing (soft-deleted person/org, or race). Handlers
 * map this to 404 rather than an unhandled 500. Session auth should already
 * refuse soft-deleted people; this is defense in depth for billing loaders.
 */
export class BillingPlanUnavailableError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'BillingPlanUnavailableError'
	}
}

export function resolveBillingErrorMessage(
	errorCode: string | null | undefined,
): string | undefined {
	const trimmed = errorCode?.trim()
	if (!trimmed) return undefined
	return billingErrorMessages[trimmed] ?? trimmed
}

/**
 * `?billing=<code>` success notices. The Stripe portal's subscription-update
 * flow redirects back with `billing=updated`; unknown codes render nothing
 * (unlike error codes, which fall back to the raw code).
 */
const billingNoticeMessages: Record<string, string> = {
	updated:
		'Your plan change is complete. Limits update within a minute. Add credits from Usage & credits.',
}

export function resolveBillingNoticeMessage(
	noticeCode: string | null | undefined,
): string | undefined {
	const trimmed = noticeCode?.trim()
	if (!trimmed) return undefined
	return billingNoticeMessages[trimmed]
}

type BillingUserRow = {
	plan: string
	username: string | null
	stripe_plan: string | null
	stripe_credits_eligible: number | null
	stripe_customer_id: string | null
	stripe_plan_refreshed_at: string | null
	stable_user_id: OwnerId
	org_id: OwnerId
	second_agent_standard_gift_expires_at: string | null
	referral_standard_credit_expires_at: string | null
}

type BillingOrgRow = {
	plan: string
	slug: string
	stripe_plan: string | null
	stripe_credits_eligible: number | null
	stripe_customer_id: string | null
	second_agent_standard_gift_expires_at: string | null
	referral_standard_credit_expires_at: string | null
}

/** The organization whose subscription the billing page shows. */
export type BillingPageOrg = {
	id: OwnerId
	slug: string
	displayName: string | null
	/** Signup organization: its plan columns live on the personal org row. */
	personal: boolean
}

type PlanState = {
	manualPlan: PlanName
	stripePlan: PlanName | null
	creditsEligible: boolean
	customerId: string | null
	overlayExpiresAt: string | null
	/**
	 * The referral link this page shows: it credits `orgId`. `refereeStableUserId`
	 * is set on personal billing only, where the person can add who referred them.
	 */
	referral: {
		orgId: OwnerId
		handle: string
		refereeStableUserId: OwnerId | null
	} | null
}

type RefreshedPlan = {
	stripePlan: PlanName | null
	creditsEligible: boolean
	stripeInterval: BillingInterval | null
	cancelAt: string | null
	subscriptionStatus: string | null
}

const readPersonalPlanState = Effect.fn(
	'account-billing-data.readPersonalPlanState',
)(function* (
	env: Env,
	userId: number,
): Effect.fn.Return<PlanState & { stableUserId: OwnerId | null }, unknown> {
	const row = yield* d1('account-billing-data.first', () =>
		env.APP_DB.prepare(
			`SELECT o.id AS org_id, o.plan, u.username, o.stripe_plan, o.stripe_credits_eligible,
		        o.stripe_customer_id, o.stripe_plan_refreshed_at,
		        u.stable_user_id, o.second_agent_standard_gift_expires_at,
		        o.referral_standard_credit_expires_at
		 FROM users u
		 INNER JOIN orgs o ON o.id = COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id)
		 WHERE u.id = ?${andLiveDeletedAtSql('u')}${andLiveDeletedAtSql('o')}`,
		)
			.bind(userId)
			.first<BillingUserRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) {
		return yield* Effect.fail(
			new BillingPlanUnavailableError(
				`Cannot load billing: missing personal org for user ${String(userId)}.`,
			),
		)
	}
	return {
		manualPlan: parseStoredPlanName(row.plan),
		stripePlan: parseStripePlanName(row.stripe_plan),
		creditsEligible: Number(row.stripe_credits_eligible) === 1,
		customerId: row.stripe_customer_id?.trim() || null,
		overlayExpiresAt: laterIsoTimestamp(
			row.second_agent_standard_gift_expires_at,
			row.referral_standard_credit_expires_at,
		),
		referral:
			row.stable_user_id && row.username
				? {
						orgId: row.org_id,
						handle: row.username,
						refereeStableUserId: row.stable_user_id,
					}
				: null,
		stableUserId: row.stable_user_id ?? null,
	}
})

const readTeamPlanState = Effect.fn('account-billing-data.readTeamPlanState')(
	function* (env: Env, orgId: OwnerId): Effect.fn.Return<PlanState, unknown> {
		const row = yield* d1('account-billing-data.first', () =>
			env.APP_DB.prepare(
				`SELECT plan, slug, stripe_plan, stripe_credits_eligible, stripe_customer_id,
		        second_agent_standard_gift_expires_at,
		        referral_standard_credit_expires_at
		 FROM orgs
		 WHERE id = ?${andLiveDeletedAtSql()}`,
			)
				.bind(orgId)
				.first<BillingOrgRow>(),
		).pipe(Effect.mapError(outboundCause))
		if (!row) {
			return yield* Effect.fail(
				new BillingPlanUnavailableError(
					`Cannot load billing: missing org ${orgId}.`,
				),
			)
		}
		return {
			manualPlan: parseStoredPlanName(row.plan),
			stripePlan: parseStripePlanName(row.stripe_plan),
			creditsEligible: Number(row.stripe_credits_eligible) === 1,
			customerId: row.stripe_customer_id?.trim() || null,
			overlayExpiresAt: laterIsoTimestamp(
				row.second_agent_standard_gift_expires_at,
				row.referral_standard_credit_expires_at,
			),
			referral: { orgId, handle: row.slug, refereeStableUserId: null },
		}
	},
)

export const loadAccountBillingData = Effect.fn(
	'account-billing-data.loadAccountBillingData',
)(function* (input: {
	env: Env
	/** `users.id` of the signed-in person (signup-organization plan columns). */
	userId: number
	org: BillingPageOrg
	seats: number
	errorCode?: string | null
	noticeCode?: string | null
	now?: Date
}): Effect.fn.Return<AccountBillingLoaderData, unknown> {
	const now = input.now ?? (yield* DateTime.nowAsDate)
	const configured = isBillingConfigured(input.env)
	const error = resolveBillingErrorMessage(input.errorCode)
	const notice = resolveBillingNoticeMessage(input.noticeCode)
	const { org } = input

	const personal = org.personal
		? yield* readPersonalPlanState(input.env, input.userId)
		: null
	const state = personal ?? (yield* readTeamPlanState(input.env, org.id))
	let refreshed: RefreshedPlan = {
		stripePlan: state.stripePlan,
		creditsEligible: state.creditsEligible,
		stripeInterval: null,
		cancelAt: null,
		subscriptionStatus: null,
	}
	const { customerId } = state

	if (configured && customerId) {
		const backstopId = personal ? personal.stableUserId : org.id
		if (backstopId) {
			yield* legacy(
				'account-billing-data.scheduleStripePlanRefreshBackstop',
				() =>
					scheduleStripePlanRefreshBackstop({
						env: input.env,
						userId: backstopId,
						now,
					}),
			)
		}
		// Always refresh on page view: cancel_at and subscriptionStatus are not
		// persisted, so serving the stored stripe_plan would hide a scheduled
		// cancellation or past_due state. Billing page loads are rare enough
		// that one Stripe call per view is fine; failures fall back to the
		// stored plan with null status.
		{
			const attempt = yield* Effect.exit(
				Effect.gen(function* () {
					return personal
						? yield* legacy(
								'account-billing-data.refreshStripePlanForUser',
								() =>
									refreshStripePlanForUser({
										env: input.env,
										userId: input.userId,
										customerId,
										now,
									}),
							)
						: yield* legacy(
								'account-billing-data.refreshStripePlanForOrg',
								() =>
									refreshStripePlanForOrg({
										env: input.env,
										orgId: org.id,
										customerId,
										now,
									}),
							)
				}),
			)
			if (Exit.isFailure(attempt)) {
				const refreshError = Cause.squash(attempt.cause)

				console.error('account_billing_refresh_failed', {
					userId: input.userId,
					orgId: org.id,
					error:
						refreshError instanceof Error
							? refreshError.message
							: String(refreshError),
				})
			} else {
				refreshed = attempt.value
			}
		}
	}

	const purchasablePlans = configured ? getPurchasablePlans(input.env) : []
	const origin = getCanonicalAppBaseUrl({ env: input.env })
	const referral = state.referral
	const refereeStableUserId = referral?.refereeStableUserId ?? null
	const referralProgram = referral
		? yield* legacy('account-billing-data.loadReferralProgramSummary', () =>
				loadReferralProgramSummary({
					db: input.env.APP_DB,
					orgId: referral.orgId,
					handle: referral.handle,
					origin,
					referee: refereeStableUserId
						? {
								stableUserId: refereeStableUserId,
								personHasPaid: () =>
									personHasPaidKodyInvoice({
										db: input.env.APP_DB,
										stableUserId: refereeStableUserId,
										listPaidInvoices: referralPaidInvoiceLister(input.env),
									}),
							}
						: undefined,
					now,
				}),
			).pipe(
				Effect.catch((referralError) =>
					Effect.sync(() => {
						console.error('account_billing_referral_failed', {
							userId: input.userId,
							error:
								referralError instanceof Error
									? referralError.message
									: String(referralError),
						})
						return null
					}),
				),
			)
		: null

	return {
		ok: true,
		configured,
		manualPlan: state.manualPlan,
		stripePlan: refreshed.stripePlan,
		stripeInterval: refreshed.stripeInterval,
		effectivePlan: resolveEffectivePlanWithSecondAgentGift(
			state.manualPlan,
			refreshed.stripePlan,
			state.overlayExpiresAt,
			now,
		),
		hasStripeCustomer: Boolean(customerId),
		cancelAt: refreshed.cancelAt,
		subscriptionStatus: refreshed.subscriptionStatus,
		purchasablePlans,
		creditsEligible:
			refreshed.stripePlan === 'pro' && refreshed.creditsEligible,
		creditsHref: orgUsageCreditsPath(org.slug),
		usageHref: orgUsagePath(org.slug),
		referralProgram,
		org: {
			slug: org.slug,
			displayName: org.displayName,
			personal: org.personal,
			seats: input.seats,
		},
		...(error ? { error } : {}),
		...(notice ? { notice } : {}),
	}
})
