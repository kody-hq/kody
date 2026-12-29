/** @jsxImportSource @emotion/react */
import { Disclosure } from '../components/disclosure.tsx'
import { Badge, type BadgeTone } from '../components/badge.tsx'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import { sendCancellationFeedback } from '#start/server/billing-mutations'
import { ErrorAgentPromptButton } from '../components/error-agent-prompt-button.tsx'
import { buildBillingFailureAgentPrompt } from '#universal/error-agent-prompt-presets.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { formatTimestampDate as formatCancelDate } from '../components/local-timestamp.tsx'
import { giftTrialCheckoutCopy } from './gift-trial-checkout-copy.tsx'
import { lazy, Suspense, useState } from 'react'
import { LoadingIndicator } from '../components/loading-indicator.tsx'
import { filePackBytes, filePackPriceCents } from '#universal/file-storage.ts'
import { useMutation } from '@tanstack/react-query'
import {
	orgBillingPath,
	orgIdentity,
	workspaceStartPath,
} from '#universal/org-pages.ts'
import { adminGrantDiffersFromSubscription } from '#universal/account-plan-display.ts'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import type {
	AccountBillingLoaderData,
	AdminPlanName,
} from '#universal/loader-data.ts'
import {
	AccountManagementMessage,
	AccountManagementPanel,
	AccountManagementShell,
	AccountPageHeader,
	MetadataGrid,
} from './account-management-components.tsx'
import {
	type BillingInterval,
	type CheckoutPending,
	type PaidTier,
	isRetiredPaidSubscription,
	renderAccountBillingPlans,
	resolveActiveStripePlan,
} from './account-billing-plans.tsx'
import {
	billingCheckoutMutationOptions,
	billingPortalMutationOptions,
} from '../billing-checkout.ts'
import { ReferredByPanel } from './account-billing-referred-by.tsx'
import { loadBillingReferrals } from '#start/server/account-collections'
import { PageSection } from '../components/page-section.tsx'
import { createPageQuery } from '../page-query.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'

import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import {
	descriptionCss,
	layoutMaxWidths,
	visuallyHiddenCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { Input, Textarea } from '../components/input.tsx'

type SubscriptionStatusTone = 'ok' | 'warn' | 'action' | 'muted'

const multipleSubscriptionsMessage =
	'You have more than one active Stripe subscription, so plan changes are handled in the Stripe portal. Opening Stripe…'

/**
 * Stripe missing → "None"; manual/effective compatibility missing → "Free".
 * Remove when: issue #3836 phase 3 enforces credential stamps on every package.
 */
function formatPlanLabel(
	plan: AdminPlanName | null,
	missingLabel: 'None' | 'Free',
) {
	if (plan == null) return missingLabel
	return plan.charAt(0).toUpperCase() + plan.slice(1)
}

function describeSubscriptionStatus(status: string): {
	label: string
	detail: string
	tone: SubscriptionStatusTone
} {
	switch (status) {
		case 'active':
			return {
				label: 'Active',
				detail: 'Your Stripe subscription is active.',
				tone: 'ok',
			}
		case 'trialing':
			return {
				label: 'Trialing',
				detail: 'You are on a Stripe trial.',
				tone: 'ok',
			}
		case 'past_due':
			return {
				label: 'Past due',
				detail:
					'Payment is past due. Your paid plan limits stay in place while Stripe retries the charge, but update your payment method in Manage subscription so the subscription does not end.',
				tone: 'action',
			}
		case 'unpaid':
			return {
				label: 'Unpaid',
				detail:
					'Stripe reports this subscription as unpaid, so paid plan limits are not active. Open Manage subscription to restore billing.',
				tone: 'action',
			}
		case 'canceled':
			return {
				label: 'Canceled',
				detail: 'This Stripe subscription is canceled.',
				tone: 'muted',
			}
		case 'incomplete':
			return {
				label: 'Incomplete',
				detail: 'Checkout did not finish.',
				tone: 'warn',
			}
		case 'incomplete_expired':
			return {
				label: 'Incomplete (expired)',
				detail: 'An incomplete checkout expired.',
				tone: 'muted',
			}
		case 'paused':
			return {
				label: 'Paused',
				detail: 'This Stripe subscription is paused.',
				tone: 'warn',
			}
		default:
			return {
				label: status.replaceAll('_', ' '),
				detail: `Stripe subscription status: ${status}.`,
				tone: 'muted',
			}
	}
}

const subscriptionStatusBadgeTone = {
	action: 'danger',
	warn: 'warning',
	ok: 'accent',
	muted: 'neutral',
} satisfies Record<SubscriptionStatusTone, BadgeTone>

const billingReferralsQuery = createPageQuery(
	'loadBillingReferrals',
	loadBillingReferrals,
)

const BillingStoragePlan = import.meta.env.SSR
	? null
	: lazy(() =>
			import('./file-storage-plan.tsx').then(({ BillingStoragePlan }) => ({
				default: BillingStoragePlan,
			})),
		)

export function AccountBillingPage({
	payload,
	currentHref,
}: {
	payload: AccountBillingLoaderData
	currentHref: string
}) {
	const capture = useSubmitterScope()
	const { actorKey } = useMatchedPageScope()
	const [promoCode, setPromoCode] = useState('')
	const [storageOpen, setStorageOpen] = useState(false)
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(
			payload.error ?? payload.notice ?? null,
			payload.error ? 'error' : 'info',
		),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'

	const [planCheckoutError, setPlanCheckoutError] = useState<string | null>(
		null,
	)
	const orgName = orgIdentity(payload.org, {
		displayName: '',
		avatarUrl: null,
	}).name
	const rewardRecipient = payload.org.personal ? 'you' : orgName
	const portalMutation = useMutation(billingPortalMutationOptions)
	const portalPending = portalMutation.isPending
	const checkoutMutation = useMutation(billingCheckoutMutationOptions)
	const checkoutPending: CheckoutPending = checkoutMutation.isPending
		? {
				plan: checkoutMutation.variables.plan,
				interval: checkoutMutation.variables.interval,
			}
		: null
	const [cancellationFeedbackText, setCancellationFeedbackText] = useState('')
	const feedbackMutation = useMutation({
		mutationFn: async (details: string) => {
			const result = await sendCancellationFeedback({ data: { details } })
			if (result instanceof Response) {
				const data = (await result.json()) as { error: string }
				throw new Error(data.error)
			}
			return result
		},
		retry: false,
		gcTime: 0,
	})
	const cancellationFeedbackPending = feedbackMutation.isPending
	const [cancellationFeedbackSent, setCancellationFeedbackSent] =
		useState(false)
	const [cancellationFeedbackError, setCancellationFeedbackError] = useState<
		string | null
	>(null)
	const [selectedIntervalByPlan, setSelectedIntervalByPlan] = useState<
		Record<PaidTier, BillingInterval>
	>({ pro: 'month' })
	function applyPayload(payload: AccountBillingLoaderData) {
		setFeedback(
			createUiFeedback(
				payload.error ?? payload.notice ?? null,
				payload.error ? 'error' : 'info',
			),
		)
	}

	async function startCheckout(
		plan: PaidTier,
		interval: BillingInterval,
		errorPlacement: 'page' | 'plan-card' = 'plan-card',
	) {
		if (checkoutPending) return
		setFeedback(createUiFeedback(null))
		setPlanCheckoutError(null)
		const isCurrent = capture()
		const result = await checkoutMutation.mutateAsync({
			plan,
			orgSlug: payload.org.slug,
			interval,
			promoCode: errorPlacement === 'plan-card' ? promoCode : '',
		})
		if (!isCurrent()) return
		if (result.ok) {
			if (result.mode === 'portal') {
				// More than one active subscription: the portal update flow
				// cannot pick one, so the customer manages them in Stripe.
				setFeedback(createUiFeedback(multipleSubscriptionsMessage, 'info'))
			}
			window.location.assign(result.url)
			return
		}
		if (errorPlacement === 'plan-card') {
			setPlanCheckoutError(result.error)
		} else {
			setFeedback(createUiFeedback(result.error, 'error'))
		}
	}

	async function submitCancellationFeedback() {
		const sendFallback = 'Unable to send feedback. Try again shortly.'
		if (cancellationFeedbackPending) return
		const details = cancellationFeedbackText.trim()
		if (!details) {
			setCancellationFeedbackError('Share a sentence or two before sending.')
			return
		}
		const isCurrent = capture()
		setCancellationFeedbackError(null)
		try {
			await feedbackMutation.mutateAsync(details)
			if (isCurrent()) setCancellationFeedbackSent(true)
		} catch (error) {
			if (isCurrent())
				setCancellationFeedbackError(
					error instanceof Error ? error.message : sendFallback,
				)
		}
	}

	const billing = payload
	const [lastPayload, setLastPayload] = useState(payload)
	if (lastPayload !== payload) {
		setLastPayload(payload)
		applyPayload(payload)
	}

	const subscriptionStatus = billing?.subscriptionStatus?.trim() || null
	const statusInfo = subscriptionStatus
		? describeSubscriptionStatus(subscriptionStatus)
		: null
	const paymentActionNeeded =
		subscriptionStatus === 'past_due' || subscriptionStatus === 'unpaid'
	const activeStripePlan = resolveActiveStripePlan(billing)
	const retiredPlan = isRetiredPaidSubscription(billing)
	const offersPro = billing?.purchasablePlans.includes('pro') ?? false
	const canSwitchToPro = retiredPlan && offersPro && !paymentActionNeeded
	const showManageCta = Boolean(
		billing?.configured && billing.hasStripeCustomer,
	)
	const planSourcesDiffer =
		billing != null &&
		adminGrantDiffersFromSubscription(billing.manualPlan, billing.stripePlan)
	const currentPlanItems = planSourcesDiffer
		? [
				{
					label: 'Granted plan',
					value: formatPlanLabel(billing.manualPlan, 'Free'),
				},
				{
					label: 'Subscription plan',
					value: formatPlanLabel(billing.stripePlan, 'None'),
				},
			]
		: []

	return (
		<AccountManagementShell
			layout="form"
			currentHref={currentHref}
			maxWidth={layoutMaxWidths.content}
			busy={false}
		>
			<AccountPageHeader
				entity="billing"
				title="Billing"
				currentHref={currentHref}
			/>

			{message ? (
				<AccountManagementMessage tone={messageTone}>
					{message}
				</AccountManagementMessage>
			) : null}

			{billing ? (
				<>
					{!billing.configured ? (
						<AccountManagementMessage tone="info">
							Billing is not configured on this deployment. Plans can still be
							granted by an administrator.
						</AccountManagementMessage>
					) : null}
					{billing.configured &&
					!billing.hasStripeCustomer &&
					billing.purchasablePlans.length > 0 &&
					!billing.fileStorage ? (
						<AccountManagementMessage tone="info">
							No Stripe customer is linked yet. Subscribe to Pro to create one
							and manage billing in Stripe.
						</AccountManagementMessage>
					) : null}
					{billing.configured && billing.hasStripeCustomer ? (
						<p css={descriptionCss}>
							Stripe customer linked. Use Manage subscription for payment
							methods, invoices, and cancellation.
						</p>
					) : null}
					{statusInfo?.tone === 'action' ? (
						<>
							<AccountManagementMessage tone="error">
								{statusInfo.detail}
							</AccountManagementMessage>
							<ErrorAgentPromptButton
								prompt={buildBillingFailureAgentPrompt({
									kind:
										subscriptionStatus === 'past_due'
											? 'past_due'
											: 'payment_failed',
									errorMessage: statusInfo.detail,
									orgSlug: payload.org.slug,
									path: currentHref,
								})}
							/>
						</>
					) : null}

					<AccountManagementPanel title="Current plan">
						<div
							css={{
								display: 'flex',
								flexWrap: 'wrap',
								alignItems: 'baseline',
								gap: `${spacing.sm} ${spacing.md}`,
							}}
						>
							<p
								css={{
									margin: 0,
									fontSize: typography.fontSize.lg,
									fontWeight: typography.fontWeight.semibold,
									color: colors.text,
								}}
							>
								{formatPlanLabel(billing.effectivePlan, 'Free')}
							</p>
							{statusInfo ? (
								<Badge
									tone={subscriptionStatusBadgeTone[statusInfo.tone]}
									css={{ textTransform: 'capitalize' }}
								>
									{statusInfo.label}
								</Badge>
							) : null}
							<TextLink
								tone="muted"
								href={billing.usageHref ?? workspaceStartPath(billing.org.slug)}
							>
								View usage
							</TextLink>
						</div>
						{statusInfo && statusInfo.tone !== 'action' ? (
							<p css={descriptionCss}>{statusInfo.detail}</p>
						) : null}
						{currentPlanItems.length > 0 ? (
							<>
								<p css={descriptionCss}>
									Your effective plan is the higher of any admin grant and your
									Stripe subscription.
								</p>
								<MetadataGrid items={currentPlanItems} />
							</>
						) : null}
						{billing.cancelAt ? (
							<p css={descriptionCss}>
								Your subscription is scheduled to cancel on{' '}
								{formatCancelDate(billing.cancelAt)}.
							</p>
						) : null}
						{offersPro && billing.giftTrialCheckout ? (
							<p css={descriptionCss}>
								{giftTrialCheckoutCopy(
									billing.giftTrialCheckout,
									selectedIntervalByPlan.pro === 'year' ||
										Boolean(promoCode.trim()),
								)}
							</p>
						) : offersPro && billing.temporaryProEndsAt ? (
							<p css={descriptionCss}>
								Your temporary Pro access ends on{' '}
								{formatCancelDate(billing.temporaryProEndsAt)}. Subscribe below
								to keep Pro.
							</p>
						) : null}
						{billing.fileStorage && (
							<div
								css={{
									display: 'grid',
									gap: spacing.sm,
									justifyItems: 'start',
								}}
							>
								<p css={descriptionCss}>
									{(
										(billing.fileStorage.packs * filePackBytes) /
										1_000_000_000
									).toLocaleString('en-US')}{' '}
									GB of extra file storage
									{billing.fileStorage.endsAt ? (
										<> until {formatCancelDate(billing.fileStorage.endsAt)}</>
									) : (
										` for $${((billing.fileStorage.packs * filePackPriceCents[billing.fileStorage.interval]) / 100).toLocaleString('en-US')}/${billing.fileStorage.interval}`
									)}
									.
								</p>
								{billing.fileStorage.owner &&
									(storageOpen && BillingStoragePlan ? (
										<Suspense
											fallback={
												<LoadingIndicator label="Checking storage plan" />
											}
										>
											<BillingStoragePlan
												key={billing.org.slug}
												orgSlug={billing.org.slug}
												onDone={() => setStorageOpen(false)}
											/>
										</Suspense>
									) : (
										<Button
											type="button"
											size="sm"
											variant="secondary"
											onClick={() => setStorageOpen(true)}
										>
											Manage file storage
										</Button>
									))}
							</div>
						)}
						{billing.creditsEligible && billing.creditsHref ? (
							<p css={{ margin: 0 }}>
								<TextLink href={billing.creditsHref}>Manage credits</TextLink>
							</p>
						) : null}
						{offersPro && retiredPlan ? (
							<>
								<p css={descriptionCss}>Credits are available on Pro.</p>
								{canSwitchToPro ? (
									<div>
										<Button
											type="button"
											disabled={checkoutPending !== null}
											onClick={() =>
												void startCheckout(
													'pro',
													billing.stripeInterval ?? 'month',
													'page',
												)
											}
											variant="primary"
										>
											{checkoutPending ? 'Opening Stripe…' : 'Switch to Pro'}
										</Button>
									</div>
								) : null}
							</>
						) : null}
					</AccountManagementPanel>

					<PageSection
						query={billingReferralsQuery(actorKey, {
							orgSlug: payload.org.slug,
						})}
						label="Referrals"
						loadWhenVisible
						minBlockSize={
							offersPro
								? 'clamp(32rem, calc(46.8rem - 16.3vw), 43rem)'
								: '10rem'
						}
						placeholder={<AccountManagementPanel title="Refer a friend" />}
					>
						{(referralProgram) =>
							referralProgram ? (
								<div
									css={{
										display: 'grid',
										gap: spacing.md,
										alignContent: 'start',
									}}
								>
									<AccountManagementPanel
										title="Refer a friend"
										description={
											!offersPro
												? undefined
												: payload.org.personal
													? 'Share your link. When someone you refer pays their first invoice, you both get a month of Pro.'
													: `Share ${orgName}'s link. When someone you refer pays their first invoice, ${orgName} and they each get a month of Pro.`
										}
									>
										<div
											css={{
												display: 'grid',
												gap: spacing.sm,
											}}
										>
											<div css={fieldCss}>
												<label htmlFor="referral-share-url" css={fieldLabelCss}>
													{payload.org.personal
														? 'Your referral link'
														: `${orgName}'s referral link`}
												</label>
												<div
													css={{
														display: 'flex',
														flexWrap: 'wrap',
														gap: spacing.sm,
														alignItems: 'center',
													}}
												>
													<Input
														id="referral-share-url"
														type="url"
														readOnly
														value={referralProgram.shareUrl}
														css={{
															flex: '1 1 16rem',
														}}
													/>
													<CopyTextButton
														value={referralProgram.shareUrl}
														idleLabel="Copy link"
														variant="ghost"
														size="sm"
														ariaLabel="Copy referral link"
													/>
												</div>
											</div>
											{(offersPro ||
												referralProgram.rewardedCount > 0 ||
												referralProgram.creditExpiresAt != null) && (
												<MetadataGrid
													items={[
														{
															label: 'Rewarded',
															value: String(referralProgram.rewardedCount),
														},
														{
															label: offersPro
																? 'Pending first payment'
																: 'Pending',
															value: String(referralProgram.pendingCount),
														},
														{
															label: 'Pro credit through',
															value: referralProgram.creditExpiresAt
																? formatCancelDate(
																		referralProgram.creditExpiresAt,
																	)
																: 'None yet',
														},
													]}
												/>
											)}
											{referralProgram.referrals.length > 0 ? (
												<ul
													css={{
														margin: 0,
														padding: 0,
														listStyle: 'none',
														display: 'grid',
														gap: spacing.xs,
													}}
												>
													{referralProgram.referrals.map((item) => (
														<li
															key={`${item.createdAt}:${item.refereeUsername ?? 'unknown'}`}
															css={descriptionCss}
														>
															{item.refereeUsername
																? `@${item.refereeUsername}`
																: 'A referred account'}{' '}
															{item.status === 'rewarded' ? (
																item.rewardedAt ? (
																	<>
																		earned {rewardRecipient} a month on{' '}
																		{formatCancelDate(item.rewardedAt)}
																	</>
																) : (
																	`earned ${rewardRecipient} a month`
																)
															) : offersPro ? (
																'is referred and has not paid yet'
															) : (
																'was referred'
															)}
														</li>
													))}
												</ul>
											) : offersPro ? (
												<p css={descriptionCss}>
													No one has used this link yet.
												</p>
											) : null}
											{offersPro && (
												<Disclosure summary="How referrals work" tone="muted">
													<p css={descriptionCss}>
														{payload.org.personal
															? 'A referral counts when someone signs up with your link, or when an existing Free user adds you under Referred by within 72 hours of signing up and before their first payment. The month of Pro arrives once they verify their email and pay their first invoice. There is no cap. This link credits your personal account; each organization has its own link on its billing page.'
															: `A referral counts when someone signs up with this link, or when an existing Free user adds @${payload.org.slug} under Referred by within 72 hours of signing up and before their first payment. The month of Pro arrives once they verify their email and pay their first invoice, and an owner of ${orgName} also needs a verified email. There is no cap. Rewards go to ${orgName}, not your personal account; your personal link is on your personal billing page.`}
													</p>
												</Disclosure>
											)}
										</div>
									</AccountManagementPanel>

									<ReferredByPanel
										key={payload.org.slug}
										orgSlug={payload.org.slug}
										offersPro={offersPro}
										referredBy={referralProgram.referredBy}
									/>
								</div>
							) : null
						}
					</PageSection>

					{billing.cancelAt ? (
						<AccountManagementPanel
							title="Cancellation feedback"
							description="What led you to cancel? A sentence or two goes straight to the operator and shapes what gets fixed."
						>
							{cancellationFeedbackSent ? (
								<p css={descriptionCss}>
									Thank you. Your feedback is on its way.
								</p>
							) : (
								<div css={{ display: 'grid', gap: spacing.sm }}>
									<label css={{ display: 'grid', gap: spacing.xs }}>
										<span css={visuallyHiddenCss}>Cancellation feedback</span>
										<Textarea
											rows={3}
											maxLength={8000}
											placeholder="Too expensive, missing a feature, not useful enough…"
											value={cancellationFeedbackText}
											onInput={(event) => {
												setCancellationFeedbackText(
													(event.currentTarget as HTMLTextAreaElement).value,
												)
											}}
											css={{
												padding: spacing.sm,
												borderRadius: radius.md,
												border: `1px solid ${colors.border}`,
												backgroundColor: colors.background,
												color: colors.text,
												fontFamily: 'inherit',
												fontSize: typography.fontSize.sm,
												resize: 'vertical' as const,
											}}
										/>
									</label>
									{cancellationFeedbackError ? (
										<AccountManagementMessage tone="error">
											{cancellationFeedbackError}
										</AccountManagementMessage>
									) : null}
									<div>
										<Button
											type="button"
											disabled={cancellationFeedbackPending}
											onClick={() => void submitCancellationFeedback()}
											variant="secondary"
											pending={cancellationFeedbackPending}
											pendingLabel="Sending…"
										>
											Send feedback
										</Button>
									</div>
								</div>
							)}
						</AccountManagementPanel>
					) : null}

					{showManageCta ? (
						<AccountManagementPanel
							title="Actions"
							description="Open the Stripe portal for payment methods, invoices, and cancellation."
						>
							<div
								css={{
									display: 'flex',
									flexWrap: 'wrap',
									gap: spacing.sm,
									alignItems: 'center',
								}}
							>
								<Button
									type="button"
									disabled={portalPending}
									onClick={async () => {
										if (portalPending) return
										const isCurrent = capture()
										try {
											const result = await portalMutation.mutateAsync(
												payload.org.slug,
											)
											if (isCurrent()) window.location.assign(result.url)
										} catch (error) {
											if (!isCurrent()) return
											setFeedback(
												createUiFeedback(
													error instanceof Error
														? error.message
														: 'Unable to open billing portal.',
													'error',
												),
											)
										}
									}}
									variant={
										statusInfo?.tone === 'action' ? 'primary' : 'secondary'
									}
									css={{
										display: 'inline-block',
										textDecoration: 'none',
										textAlign: 'center',
									}}
								>
									Manage subscription
								</Button>
								{offersPro &&
								billing.creditsEligible &&
								billing.manualPlan === 'free' &&
								billing.stripePlan === 'pro' &&
								!billing.cancelAt ? (
									<TextLink
										tone="muted"
										href={`${orgBillingPath(payload.org.slug)}/move-plan`}
									>
										Move this plan to another organization
									</TextLink>
								) : null}
							</div>
						</AccountManagementPanel>
					) : null}
					{renderAccountBillingPlans({
						promoCode,
						checkoutError: planCheckoutError,
						onPromoCodeChange: (value) => {
							setPromoCode(value)
							setPlanCheckoutError(null)
						},
						billing,
						activeStripePlan,
						paymentActionNeeded,
						checkoutPending,
						selectedIntervalByPlan,
						onIntervalChange: (plan, interval) => {
							setPlanCheckoutError(null)
							setSelectedIntervalByPlan((previous) => ({
								...previous,
								[plan]: interval,
							}))
						},
						onStartCheckout: (plan, interval) =>
							void startCheckout(plan, interval),
					})}
				</>
			) : null}

			<p css={{ margin: 0 }}>
				<TextLink
					href={
						payload.org.personal
							? '/account'
							: workspaceStartPath(payload.org.slug)
					}
				>
					{payload.org.personal ? 'Back to account' : `Back to ${orgName}`}
				</TextLink>
			</p>
		</AccountManagementShell>
	)
}
