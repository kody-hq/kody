/** @jsxImportSource @emotion/react */
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import type {
	AccountBillingLoaderData,
	AdminPlanName,
} from '#universal/loader-data.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
} from './account-management-components.tsx'
import type { BillingInterval } from '../billing-checkout.ts'
import {
	colors,
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	descriptionCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'
import { Input } from '../components/input.tsx'
import { Radio } from '../components/choice-controls.tsx'
export type PaidTier = 'pro'
type PlanTier = 'free' | PaidTier
export type { BillingInterval }
export type CheckoutPending = {
	plan: PaidTier
	interval: BillingInterval
} | null
/** Stripe subscription tiers, including retired Standard and $49 Pro. */
export type StripePaidPlan = 'standard' | 'pro'
const proratedSwitchNote =
	'Switching plans is prorated: Stripe shows the exact charge or credit and asks you to confirm before anything changes.'
function describePlanSwitch(input: {
	interval: BillingInterval
	onPurchasablePro: boolean
}) {
	if (input.onPurchasablePro) {
		return input.interval === 'year'
			? 'Switch to annual (prorated)'
			: 'Switch to monthly (prorated)'
	}
	return 'Switch to Pro (prorated)'
}
const planTiers: Array<{
	id: PlanTier
	name: string
	price: string
	annualPrice?: string
	description: string
}> = [
	{
		id: 'free',
		name: 'Free',
		price: '$0',
		description:
			'Room to build real automations. Capped on daily volume, not on how much you build.',
	},
	{
		id: 'pro',
		name: 'Pro',
		price: '$12/month',
		annualPrice: '$120/year',
		description:
			'More room for jobs and workflows. Prepaid credits cover unique worker-days, rows read and hosted CPU time past each monthly include.',
	},
]
/** Mirrors server rank: free < standard < pro < max. */
function getPlanRank(plan: AdminPlanName): number {
	switch (plan) {
		case 'free':
			return 0
		case 'standard':
			return 1
		case 'pro':
			return 2
		case 'max':
			return 3
		default: {
			const exhaustive: never = plan
			throw new Error(`Unknown plan: ${String(exhaustive)}`)
		}
	}
}
function planCoversTier(effectivePlan: AdminPlanName, tier: PlanTier): boolean {
	return getPlanRank(effectivePlan) >= getPlanRank(tier)
}
/**
 * The tier the customer's Stripe subscription is on. Their plan changes are
 * prorated updates to that subscription (confirmed in the portal), not new
 * checkouts, so the buttons say "Switch" instead of "Subscribe".
 */
export function resolveActiveStripePlan(
	billing: AccountBillingLoaderData | null,
): StripePaidPlan | null {
	return billing?.hasStripeCustomer &&
		(billing.stripePlan === 'standard' || billing.stripePlan === 'pro')
		? billing.stripePlan
		: null
}
/**
 * Subscribed to retired Standard or $49 Pro: kept as-is, no credit wallet,
 * and offered a prorated switch to the purchasable Pro.
 */
export function isRetiredPaidSubscription(
	billing: AccountBillingLoaderData | null,
): boolean {
	const active = resolveActiveStripePlan(billing)
	if (!billing || active === null) return false
	return active === 'standard' || !billing.creditsEligible
}
/** "3 seats · $36/month" for organizations with more than the signup seat. */
function describeSeatPricing(seats: number, interval: BillingInterval) {
	const label = seats === 1 ? '1 seat' : `${seats} seats`
	return interval === 'year'
		? `${label} · $${120 * seats}/year`
		: `${label} · $${12 * seats}/month`
}
export function renderAccountBillingPlans(input: {
	billing: AccountBillingLoaderData
	activeStripePlan: StripePaidPlan | null
	paymentActionNeeded: boolean
	checkoutPending: CheckoutPending
	selectedIntervalByPlan: Record<PaidTier, BillingInterval>
	promoCode: string
	checkoutError: string | null
	onIntervalChange: (plan: PaidTier, interval: BillingInterval) => void
	onPromoCodeChange: (value: string) => void
	onStartCheckout: (plan: PaidTier, interval: BillingInterval) => void
}) {
	const {
		billing,
		activeStripePlan,
		paymentActionNeeded,
		checkoutPending,
		selectedIntervalByPlan,
	} = input
	const retired = isRetiredPaidSubscription(billing)
	const { personal, seats } = billing.org
	// Nothing is sold once Kody is free, so an org on Free sees only its own
	// plan. A subscriber keeps the Pro card until their plan is migrated.
	const tiers =
		billing.purchasablePlans.length === 0 && billing.effectivePlan === 'free'
			? planTiers.filter((tier) => tier.id === 'free')
			: planTiers
	return (
		<AccountManagementPanel title="Plans">
			<div
				css={{
					display: 'grid',
					gridTemplateColumns: `repeat(${tiers.length}, minmax(0, 1fr))`,
					gap: spacing.md,
					[mq.mobile]: {
						gridTemplateColumns: '1fr',
					},
				}}
			>
				{tiers.map((tier) => {
					const paidTier: PaidTier | null = tier.id === 'free' ? null : tier.id
					// Retired Standard/Pro subscribers are not on the Pro sold
					// here, so the Pro card offers the switch instead of
					// reading "Current plan".
					// A temporary Pro overlay is not a subscription: the Pro card
					// offers checkout and a promo code, as on Free.
					const unpaidPro =
						paidTier != null && billing.temporaryProEndsAt != null
					const isCurrent =
						billing.effectivePlan === tier.id &&
						!(paidTier && retired) &&
						!unpaidPro
					const isIncluded =
						!isCurrent &&
						!(paidTier && retired) &&
						!unpaidPro &&
						planCoversTier(billing.effectivePlan, tier.id)
					const purchasable =
						paidTier != null &&
						billing.purchasablePlans.includes(paidTier) &&
						!paymentActionNeeded
					const showSubscribe = purchasable && !isCurrent && !isIncluded
					// On the purchasable Pro: offer the other billing interval
					// when the current one is known.
					const intervalSwitch: BillingInterval | null =
						purchasable &&
						billing.creditsEligible &&
						billing.stripeInterval != null
							? billing.stripeInterval === 'month'
								? 'year'
								: 'month'
							: null
					return (
						<div
							key={tier.id}
							css={{
								display: 'grid',
								gap: spacing.sm,
								alignContent: 'start',
								padding: spacing.md,
								borderRadius: radius.md,
								border: `1px solid ${colors.border}`,
								backgroundColor: colors.background,
							}}
						>
							<strong
								css={{
									fontSize: typography.fontSize.base,
									fontWeight: typography.fontWeight.semibold,
									color: colors.text,
								}}
							>
								{tier.name}
							</strong>
							<span
								css={{
									fontSize: typography.fontSize.lg,
									fontWeight: typography.fontWeight.semibold,
									color: colors.text,
								}}
							>
								{tier.price}
							</span>
							{tier.annualPrice ? (
								<span
									css={{
										fontSize: typography.fontSize.sm,
										color: colors.textMuted,
									}}
								>
									{tier.annualPrice}
								</span>
							) : null}
							<p css={descriptionCss}>{tier.description}</p>
							{paidTier && !personal ? (
								<p
									css={{ margin: 0, color: colors.text }}
									data-testid="billing-seat-pricing"
								>
									{describeSeatPricing(
										seats,
										activeStripePlan && billing.stripeInterval
											? billing.stripeInterval
											: selectedIntervalByPlan[paidTier],
									)}
								</p>
							) : null}
							{billing.usageHref ? (
								<p css={{ margin: 0 }}>
									<TextLink href={billing.usageHref}>
										See your current usage
									</TextLink>
								</p>
							) : null}
							{intervalSwitch && paidTier ? (
								<div
									css={{
										display: 'flex',
										flexWrap: 'wrap',
										gap: spacing.sm,
									}}
								>
									<Button type="button" disabled variant="secondary">
										{isCurrent ? 'Current plan' : 'Your subscription'}
									</Button>
									<Button
										type="button"
										disabled={checkoutPending !== null}
										onClick={() =>
											input.onStartCheckout(paidTier, intervalSwitch)
										}
										variant="primary"
									>
										{checkoutPending?.plan === paidTier
											? 'Opening Stripe…'
											: describePlanSwitch({
													interval: intervalSwitch,
													onPurchasablePro: true,
												})}
									</Button>
								</div>
							) : isCurrent || isIncluded ? (
								<div>
									<Button type="button" disabled variant="secondary">
										{isCurrent ? 'Current plan' : 'Included in your plan'}
									</Button>
								</div>
							) : showSubscribe && paidTier ? (
								<div
									css={{
										display: 'grid',
										gap: spacing.sm,
									}}
								>
									<fieldset
										css={{
											margin: 0,
											padding: 0,
											border: 'none',
											display: 'grid',
											gap: spacing.xs,
										}}
									>
										<legend css={visuallyHiddenCss}>
											{tier.name} billing interval
										</legend>
										<label
											css={{
												display: 'flex',
												gap: spacing.sm,
												alignItems: 'center',
											}}
										>
											<Radio
												name={`${paidTier}-interval`}
												checked={selectedIntervalByPlan[paidTier] === 'month'}
												onChange={() =>
													input.onIntervalChange(paidTier, 'month')
												}
											/>
											<span>Monthly</span>
										</label>
										<label
											css={{
												display: 'flex',
												gap: spacing.sm,
												alignItems: 'center',
											}}
										>
											<Radio
												name={`${paidTier}-interval`}
												checked={selectedIntervalByPlan[paidTier] === 'year'}
												onChange={() =>
													input.onIntervalChange(paidTier, 'year')
												}
											/>
											<span>Annual</span>
										</label>
									</fieldset>
									{activeStripePlan ? null : (
										<label css={{ display: 'grid', gap: spacing.xs }}>
											<span
												css={{
													fontSize: typography.fontSize.sm,
													color: colors.text,
												}}
											>
												Promo code (optional)
											</span>
											<Input
												type="text"
												name="promo-code"
												autoComplete="off"
												spellCheck={false}
												maxLength={64}
												value={input.promoCode}
												css={promoInputCss}
												onChange={(event) =>
													input.onPromoCodeChange(event.currentTarget.value)
												}
											/>
											<span css={descriptionCss}>
												A Stripe discount on your Pro price. Each code works
												with monthly or annual billing, not both. Referral links
												and usernames are not promo codes; a referral goes under
												Referred by.
											</span>
										</label>
									)}
									<div>
										<Button
											type="button"
											disabled={checkoutPending !== null}
											onClick={() =>
												input.onStartCheckout(
													paidTier,
													selectedIntervalByPlan[paidTier],
												)
											}
											variant="primary"
										>
											{checkoutPending?.plan === paidTier
												? activeStripePlan
													? 'Opening Stripe…'
													: 'Starting checkout…'
												: activeStripePlan
													? describePlanSwitch({
															interval: selectedIntervalByPlan[paidTier],
															onPurchasablePro: false,
														})
													: selectedIntervalByPlan[paidTier] === 'year'
														? 'Subscribe annually'
														: 'Subscribe monthly'}
										</Button>
									</div>
									{input.checkoutError ? (
										<AccountManagementMessage tone="error">
											{input.checkoutError}
										</AccountManagementMessage>
									) : null}
								</div>
							) : null}
						</div>
					)
				})}
			</div>
			{activeStripePlan && !paymentActionNeeded ? (
				<p css={descriptionCss}>{proratedSwitchNote}</p>
			) : null}
		</AccountManagementPanel>
	)
}
const promoInputCss = { maxWidth: '16rem' }
