/** @jsxImportSource @emotion/react */
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { createUiFeedback, type UiFeedback } from '#client/ui-feedback.ts'
import {
	startCreditTopUp,
	saveCreditSettings,
} from '#start/server/billing-mutations'
import {
	useMutation,
	useQueryClient,
	type QueryKey,
} from '@tanstack/react-query'
import { creditSettingsMutationOptions } from '../credit-settings-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { useState, type FormEvent } from 'react'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import { giftTrialCheckoutCopy } from './gift-trial-checkout-copy.tsx'
import {
	accountActionsCss,
	AccountManagementMessage,
	AccountManagementPanel,
} from './account-management-components.tsx'
import { renderCreditsDebitRateCard } from './account-credits-rate-card.tsx'
import { RecordTable } from './record-table.tsx'
import { useServerFn } from '@tanstack/react-start'
import { requestProCheckout } from '../billing-checkout.ts'
import {
	formatCentsForInput,
	formatWholeDollars,
	parseDollarsToCents,
} from '#client/routes/credit-amount-input.ts'
import { formatIntegerNumber } from '#client/charts/chart-theme.ts'
import {
	creditLowBalanceCents,
	formatLedgerAmount,
	formatCents,
	formatMicroUsd,
	proCreditRatesSummary,
	validateCreditAutoRefillSettings,
	validateCreditTopUpCents,
	type CreditAutoRefillSettings,
	type CreditNotifySettings,
} from '#universal/credits.ts'
import { buyCreditsUnavailableGuidance } from '#universal/usage-presentation.ts'
import { chatRateSummary } from '#universal/chat-pricing.ts'
import type {
	AccountUsageCredits,
	AccountUsageCreditsWallet,
	GiftTrialCheckout,
} from '#universal/loader-data.ts'
import { orgCreditsPath } from '#universal/org-pages.ts'
import { colors, mq, spacing, typography } from '#universal/styles/tokens.ts'
import {
	descriptionCss,
	fieldCss,
	fieldLabelCss,
	fieldDescriptionCss,
} from '#universal/styles/style-primitives.ts'
import { Input } from '../components/input.tsx'
import { Checkbox, Radio } from '../components/choice-controls.tsx'

/** Anchor for `/account/usage#credits` (`accountCreditsPath`). */
const creditsSectionId = 'credits'

type SettingsDraft = {
	autoRefillEnabled: boolean
	thresholdText: string
	amountText: string
	monthlyCapText: string
	notify: CreditNotifySettings
}

function draftFromWallet(wallet: AccountUsageCreditsWallet): SettingsDraft {
	return {
		autoRefillEnabled: wallet.autoRefill.enabled,
		thresholdText: formatCentsForInput(wallet.autoRefill.thresholdCents),
		amountText: formatCentsForInput(wallet.autoRefill.amountCents),
		monthlyCapText: formatCentsForInput(wallet.autoRefill.monthlyCapCents),
		notify: { ...wallet.notify },
	}
}

function readAutoRefillDraft(draft: SettingsDraft): CreditAutoRefillSettings {
	return {
		enabled: draft.autoRefillEnabled,
		thresholdCents: parseDollarsToCents(draft.thresholdText),
		amountCents: parseDollarsToCents(draft.amountText),
		monthlyCapCents: parseDollarsToCents(draft.monthlyCapText),
	}
}

type AccountUsageCreditsSectionProps = {
	queryKey: QueryKey
	credits: AccountUsageCredits
	/** Organization this usage page is showing (checkout + top-up target). */
	orgSlug: string
	/** No Stripe subscription yet, so Switch to Pro takes a promo code. */
	usageBilling?: boolean
	newSubscription?: boolean
	giftTrialCheckout?: GiftTrialCheckout
	/** Page-load outcome for credits (top-up added, top-up failed). */
	notice?: string
	error?: string
}

/**
 * The Credits section at the end of `/account/usage`. Activity, included
 * compute, and the credits alarm render once above it, so this section is
 * only the wallet: balance, add credits, auto-refill, how far credits go,
 * the debit rate card, and credit history. Without a wallet it is one
 * switch-to-Pro prompt with no purchase UI.
 */
export function AccountUsageCreditsSection(
	props: AccountUsageCreditsSectionProps,
) {
	const checkout = useServerFn(requestProCheckout)
	const capture = useSubmitterScope()
	const settingsMutation = useMutation(
		creditSettingsMutationOptions(
			useQueryClient(),
			props.queryKey,
			saveCreditSettings,
		),
	)
	const [appliedCredits, setAppliedCredits] = useState(props.credits)
	const [feedback, setFeedback] = useState<UiFeedback | null>(() =>
		createUiFeedback(
			props.error ?? props.notice ?? null,
			props.error ? 'error' : 'info',
		),
	)
	const message = feedback?.message ?? null
	const messageTone = feedback?.tone ?? 'info'
	const [incomingNotice, setIncomingNotice] = useState({
		error: props.error,
		notice: props.notice,
	})

	if (
		incomingNotice.error !== props.error ||
		incomingNotice.notice !== props.notice
	) {
		setIncomingNotice({ error: props.error, notice: props.notice })
		setFeedback(
			createUiFeedback(
				props.error ?? props.notice ?? null,
				props.error ? 'error' : 'info',
			),
		)
	}
	const [draft, setDraft] = useState<SettingsDraft | null>(
		props.credits.eligible ? draftFromWallet(props.credits) : null,
	)
	const [customAmountText, setCustomAmountText] = useState('')
	const [topUpPendingCents, setTopUpPendingCents] = useState<number | null>(
		null,
	)
	const saving = settingsMutation.isPending
	const [switchPending, setSwitchPending] = useState(false)
	const [switchInterval, setSwitchInterval] = useState<'month' | 'year'>(
		'month',
	)
	const [switchPromoCode, setSwitchPromoCode] = useState('')

	function applyCredits(credits: AccountUsageCredits) {
		setAppliedCredits(credits)
		setDraft(credits.eligible ? draftFromWallet(credits) : null)
	}

	function showMessage(text: string, tone: 'info' | 'error') {
		setFeedback(createUiFeedback(text, tone))
	}

	async function startTopUp(amountCents: number) {
		if (topUpPendingCents !== null) return
		const amount = validateCreditTopUpCents(amountCents)
		if (!amount.ok) {
			showMessage(amount.error, 'error')
			return
		}
		const isCurrent = capture()
		setTopUpPendingCents(amount.cents)
		setFeedback(createUiFeedback(null))
		try {
			const result = await startCreditTopUp({
				data: { orgSlug: props.orgSlug, amountCents: amount.cents },
			})
			if (!isCurrent()) return
			if (result.url) window.location.assign(result.url)
			return
		} catch (error) {
			if (!isCurrent()) return
			showMessage(
				error instanceof Error
					? error.message
					: 'Unable to start checkout. Try again shortly.',
				'error',
			)
		}
		setTopUpPendingCents(null)
	}

	async function saveSettings() {
		if (saving || !draft) return
		const autoRefill = validateCreditAutoRefillSettings(
			readAutoRefillDraft(draft),
		)
		if (!autoRefill.ok) {
			showMessage(autoRefill.error, 'error')
			return
		}
		const isCurrent = capture()
		setFeedback(createUiFeedback(null))
		try {
			await settingsMutation.mutateAsync({
				orgSlug: props.orgSlug,
				autoRefill: autoRefill.value,
				notify: draft.notify,
			})
			if (!isCurrent()) return
			showMessage('Credit settings saved.', 'info')
			return
		} catch (error) {
			if (!isCurrent()) return
			showMessage(
				error instanceof Error
					? error.message
					: 'Unable to save credit settings.',
				'error',
			)
		}
	}

	async function switchToPro() {
		if (switchPending) return
		setSwitchPending(true)
		setFeedback(createUiFeedback(null))
		const orgSlug = props.orgSlug
		if (!orgSlug) {
			setSwitchPending(false)
			showMessage('Open billing to switch plans.', 'error')
			return
		}
		const isCurrent = capture()
		const result = await checkout({
			orgSlug,
			interval: switchInterval,
			promoCode: props.newSubscription ? switchPromoCode : '',
		})
		if (!result) return
		if (!isCurrent()) return
		if (result.ok) {
			window.location.assign(result.url)
			return
		}
		setSwitchPending(false)
		showMessage(result.error, 'error')
	}

	function updateDraft(patch: Partial<SettingsDraft>) {
		if (!draft) return
		setDraft({ ...draft, ...patch })
	}

	function updateNotify(key: keyof CreditNotifySettings, value: boolean) {
		if (!draft) return
		updateDraft({ notify: { ...draft.notify, [key]: value } })
	}

	function renderMessage() {
		return message ? (
			<AccountManagementMessage tone={messageTone}>
				{message}
			</AccountManagementMessage>
		) : null
	}

	function renderSwitchToProChoices() {
		return (
			<div css={{ display: 'grid', gap: spacing.sm }}>
				<fieldset
					css={{
						border: 0,
						margin: 0,
						padding: 0,
						display: 'flex',
						flexWrap: 'wrap',
						gap: spacing.md,
					}}
				>
					<legend css={fieldLabelCss}>Billing</legend>
					{(['month', 'year'] as const).map((interval) => (
						<label
							key={interval}
							css={{ display: 'flex', gap: spacing.sm, alignItems: 'center' }}
						>
							<Radio
								name="switch-to-pro-interval"
								checked={switchInterval === interval}
								disabled={switchPending}
								onChange={() => setSwitchInterval(interval)}
							/>
							<span>{interval === 'year' ? 'Annual' : 'Monthly'}</span>
						</label>
					))}
				</fieldset>
				{props.newSubscription ? (
					<div css={fieldCss}>
						<label htmlFor="switch-to-pro-promo-code" css={fieldLabelCss}>
							Promo code (optional)
						</label>
						<Input
							id="switch-to-pro-promo-code"
							type="text"
							autoComplete="off"
							spellCheck={false}
							maxLength={64}
							value={switchPromoCode}
							disabled={switchPending}
							onInput={(event) => {
								setSwitchPromoCode(
									(event.currentTarget as HTMLInputElement).value,
								)
							}}
							css={{ maxWidth: '16rem' }}
						/>
					</div>
				) : null}
			</div>
		)
	}

	function renderSwitchToProButton(label: string) {
		return (
			<Button
				type="button"
				disabled={switchPending}
				onClick={() => void switchToPro()}
				variant="primary"
			>
				{switchPending ? 'Opening Stripe…' : label}
			</Button>
		)
	}

	function renderAmountField(input: {
		id: string
		label: string
		value: string
		onInput: (value: string) => void
	}) {
		return (
			<div css={fieldCss}>
				<label htmlFor={input.id} css={fieldLabelCss}>
					{input.label}
				</label>
				<Input
					id={input.id}
					type="text"
					inputMode="decimal"
					autoComplete="off"
					value={input.value}
					disabled={saving}
					onInput={(event) => {
						input.onInput((event.currentTarget as HTMLInputElement).value)
					}}
					css={{ maxWidth: '10rem' }}
				/>
			</div>
		)
	}

	function renderCheckbox(input: {
		label: string
		checked: boolean
		onChange: (checked: boolean) => void
	}) {
		return (
			<label
				css={{
					display: 'flex',
					gap: spacing.sm,
					alignItems: 'center',
					color: colors.text,
				}}
			>
				<Checkbox
					checked={input.checked}
					disabled={saving}
					onChange={(event) => {
						input.onChange((event.currentTarget as HTMLInputElement).checked)
					}}
					css={{
						width: '1.1rem',
						height: '1.1rem',
						accentColor: colors.primary,
					}}
				/>
				<span>{input.label}</span>
			</label>
		)
	}

	function renderLedgerLink(label: string) {
		return props.orgSlug ? (
			<p css={descriptionCss}>
				<TextLink href={orgCreditsPath(props.orgSlug)} data-credits-ledger-link>
					{label}
				</TextLink>
			</p>
		) : null
	}

	function renderIneligible(
		credits: Extract<AccountUsageCredits, { eligible: false }>,
	) {
		if (!credits.canSwitchToPro) {
			return (
				<AccountManagementPanel id={creditsSectionId} title="Credits">
					<TextLink href={credits.billingHref}>Go to billing</TextLink>
					{renderLedgerLink('See your balance and credit history')}
				</AccountManagementPanel>
			)
		}
		return (
			<AccountManagementPanel
				id={creditsSectionId}
				title="Credits"
				description="Credits are available on Pro. Pro usage past its monthly include runs on prepaid credits and stops when they run out."
			>
				<p css={descriptionCss}>{proCreditRatesSummary}</p>
				<p css={descriptionCss}>{chatRateSummary}</p>
				{renderSwitchToProChoices()}
				{props.giftTrialCheckout ? (
					<p css={descriptionCss}>
						{giftTrialCheckoutCopy(
							props.giftTrialCheckout,
							switchInterval === 'year' || Boolean(switchPromoCode.trim()),
						)}
					</p>
				) : null}
				<div css={accountActionsCss}>
					{renderSwitchToProButton('Switch to Pro')}
				</div>
				{renderMessage()}
				{renderLedgerLink('See your balance and credit history')}
			</AccountManagementPanel>
		)
	}

	function renderPurchase(
		credits: AccountUsageCreditsWallet,
		settings: SettingsDraft,
	) {
		const topUpDisabled = !credits.configured || topUpPendingCents !== null
		const customCents = parseDollarsToCents(customAmountText)
		return (
			<>
				<AccountManagementPanel title="Add credits">
					{!credits.configured ? (
						<AccountManagementMessage tone="info">
							Billing is not configured on this deployment.
						</AccountManagementMessage>
					) : null}
					<div css={accountActionsCss}>
						{credits.packsCents.map((cents) => (
							<Button
								key={cents}
								type="button"
								disabled={topUpDisabled}
								onClick={() => void startTopUp(cents)}
								variant="secondary"
							>
								{topUpPendingCents === cents
									? 'Opening Stripe…'
									: formatWholeDollars(cents)}
							</Button>
						))}
					</div>
					<form
						method="post"
						noValidate
						onSubmit={(event: FormEvent<HTMLFormElement>) => {
							event.preventDefault()
							void startTopUp(customCents ?? Number.NaN)
						}}
						css={{
							display: 'flex',
							flexWrap: 'wrap',
							gap: spacing.sm,
							alignItems: 'end',
						}}
					>
						<div css={fieldCss}>
							<label htmlFor="credits-custom-amount" css={fieldLabelCss}>
								Custom amount ($)
							</label>
							<Input
								id="credits-custom-amount"
								type="text"
								inputMode="decimal"
								autoComplete="off"
								placeholder={`${formatWholeDollars(credits.customMinCents)}–${formatWholeDollars(credits.customMaxCents)}`}
								value={customAmountText}
								disabled={topUpDisabled}
								onInput={(event) => {
									setCustomAmountText(
										(event.currentTarget as HTMLInputElement).value,
									)
								}}
								css={{ maxWidth: '10rem' }}
							/>
						</div>
						<Button
							type="submit"
							disabled={topUpDisabled || customCents === null}
							variant="primary"
						>
							{topUpPendingCents !== null &&
							!credits.packsCents.includes(topUpPendingCents)
								? 'Opening Stripe…'
								: 'Add'}
						</Button>
					</form>
				</AccountManagementPanel>

				<AccountManagementPanel
					title="Auto-refill"
					asForm
					onSubmit={(event) => {
						event.preventDefault()
						void saveSettings()
					}}
				>
					{renderCheckbox({
						label: 'Auto-refill',
						checked: settings.autoRefillEnabled,
						onChange: (checked) => updateDraft({ autoRefillEnabled: checked }),
					})}
					{settings.autoRefillEnabled ? (
						<>
							<div
								css={{
									display: 'grid',
									gridTemplateColumns: 'repeat(3, minmax(0, max-content))',
									gap: spacing.md,
									[mq.mobile]: { gridTemplateColumns: '1fr' },
								}}
							>
								{renderAmountField({
									id: 'credits-refill-threshold',
									label: 'When balance is at ($)',
									value: settings.thresholdText,
									onInput: (value) => updateDraft({ thresholdText: value }),
								})}
								{renderAmountField({
									id: 'credits-refill-amount',
									label: 'Refill ($)',
									value: settings.amountText,
									onInput: (value) => updateDraft({ amountText: value }),
								})}
								{renderAmountField({
									id: 'credits-refill-cap',
									label: 'Monthly cap ($)',
									value: settings.monthlyCapText,
									onInput: (value) => updateDraft({ monthlyCapText: value }),
								})}
							</div>
							<p css={fieldDescriptionCss}>
								Threshold at least{' '}
								{formatWholeDollars(credits.autoRefill.minThresholdCents)}.
								Refilled this month:{' '}
								{formatCents(credits.autoRefill.refilledThisMonthCents)}.
							</p>
							{!credits.autoRefill.hasPaymentMethod ? (
								<p css={fieldDescriptionCss}>
									Auto-refill starts after your first top-up saves a card.
								</p>
							) : null}
						</>
					) : null}
					<fieldset
						css={{
							margin: 0,
							padding: 0,
							border: 'none',
							display: 'grid',
							gap: spacing.xs,
						}}
					>
						<legend css={{ ...fieldLabelCss, marginBottom: spacing.xs }}>
							Email me when
						</legend>
						{settings.autoRefillEnabled ? (
							<>
								{renderCheckbox({
									label: 'Auto-refilled',
									checked: settings.notify.autoRefilled,
									onChange: (checked) => updateNotify('autoRefilled', checked),
								})}
								{renderCheckbox({
									label: 'Hit monthly cap',
									checked: settings.notify.monthlyCap,
									onChange: (checked) => updateNotify('monthlyCap', checked),
								})}
							</>
						) : (
							renderCheckbox({
								label: `Balance at or below ${formatWholeDollars(creditLowBalanceCents)}`,
								checked: settings.notify.lowBalance,
								onChange: (checked) => updateNotify('lowBalance', checked),
							})
						)}
					</fieldset>
					<div>
						<Button
							type="submit"
							disabled={saving}
							variant="primary"
							pending={saving}
							pendingLabel="Saving…"
						>
							Save
						</Button>
					</div>
				</AccountManagementPanel>
			</>
		)
	}

	function renderPurchaseUnavailable(credits: AccountUsageCreditsWallet) {
		const unavailable = buyCreditsUnavailableGuidance(
			credits.hasPaidProSubscription,
		)
		const detail = !credits.configured
			? 'Billing is not configured on this deployment.'
			: credits.hasPaidProSubscription
				? 'Top-ups need a linked Stripe customer on your Pro subscription.'
				: 'A plan grant covers Pro limits and an eligible wallet, but not self-serve top-ups or auto-refill.'
		return (
			<AccountManagementPanel title="Add credits">
				<p css={descriptionCss}>
					{unavailable} {detail}
				</p>
				{credits.configured &&
				!credits.hasPaidProSubscription &&
				credits.canSwitchToPro ? (
					<>
						<p css={descriptionCss}>
							Start a Pro subscription if you want to buy credits yourself.
						</p>
						{props.giftTrialCheckout ? (
							<p css={descriptionCss}>
								{giftTrialCheckoutCopy(
									props.giftTrialCheckout,
									switchInterval === 'year' || Boolean(switchPromoCode.trim()),
								)}
							</p>
						) : null}
						<div css={accountActionsCss}>
							{renderSwitchToProButton('Start a Pro subscription')}
						</div>
					</>
				) : null}
			</AccountManagementPanel>
		)
	}

	function renderWallet(
		credits: AccountUsageCreditsWallet,
		settings: SettingsDraft,
	) {
		return (
			<>
				<AccountManagementPanel
					id={creditsSectionId}
					title="Credits"
					description="Your prepaid Pro balance covers compute past the monthly include and Chat attachments."
				>
					{renderMessage()}
					<p
						data-credits-balance
						css={{
							margin: 0,
							fontSize: 'clamp(2rem, 4vw, 2.6rem)',
							fontWeight: 760,
							letterSpacing: '-0.02em',
							fontVariantNumeric: 'tabular-nums',
							color: credits.balanceMicroUsd < 0 ? colors.error : colors.text,
						}}
					>
						{formatMicroUsd(credits.balanceMicroUsd)}
					</p>
					<p css={descriptionCss} data-credits-balance-note>
						{credits.hasCredits
							? 'Usage past your monthly include is charged from these credits.'
							: credits.canBuyCredits
								? 'With no credits left, usage past your monthly include stops. Add credits to keep going.'
								: 'With no credits left, usage past your monthly include stops.'}
					</p>
				</AccountManagementPanel>

				{credits.canBuyCredits
					? renderPurchase(credits, settings)
					: !credits.configured || credits.canSwitchToPro
						? renderPurchaseUnavailable(credits)
						: null}

				<AccountManagementPanel title="How far credits go">
					<p css={descriptionCss}>
						Pro includes the first column. Past it, usage runs on credits up to
						the second column, and stops when credits run out.
					</p>
					<RecordTable
						ariaLabel="Included limits and how far credits go"
						scrollHeight="none"
						stackWhenNarrow
						columns={[
							{ key: 'label', label: 'Limit', primary: true },
							{ key: 'included', label: 'Included', align: 'end' },
							{
								key: 'creditsCeiling',
								label: 'On credits, up to',
								align: 'end',
							},
						]}
						rows={credits.limits.map((limit) => ({
							id: limit.resource,
							cells: {
								label: limit.label,
								included: formatIntegerNumber(limit.included),
								creditsCeiling: (
									<span
										css={
											credits.hasCredits
												? {
														color: colors.primaryText,
														fontWeight: typography.fontWeight.semibold,
													}
												: {}
										}
									>
										{formatIntegerNumber(limit.creditsCeiling)}
									</span>
								),
							},
						}))}
					/>
				</AccountManagementPanel>

				{renderCreditsDebitRateCard(credits.debitMeters, {
					pastIncludeNeedsAttention: !credits.hasCredits,
					chatDebitedMicroUsd: credits.chatDebitedMicroUsd,
				})}

				<AccountManagementPanel title="Credit history">
					{renderLedgerLink('View the full ledger')}
					{credits.recent.length === 0 ? (
						<p css={descriptionCss}>No credit activity yet.</p>
					) : (
						<ul
							css={{
								margin: 0,
								padding: 0,
								listStyle: 'none',
								display: 'grid',
								gap: spacing.xs,
							}}
						>
							{credits.recent.map((item) => (
								<li
									key={item.id}
									data-credits-ledger-kind={item.kind}
									css={{
										display: 'grid',
										gridTemplateColumns: 'minmax(0, 1fr) auto auto',
										gap: spacing.md,
										alignItems: 'baseline',
										fontSize: typography.fontSize.sm,
									}}
								>
									<span css={{ color: colors.text, minWidth: 0 }}>
										{item.description}
									</span>
									<span
										css={{
											fontVariantNumeric: 'tabular-nums',
											color:
												item.amountMicroUsd > 0
													? colors.primaryText
													: colors.text,
										}}
									>
										{formatLedgerAmount(item.amountMicroUsd)}
									</span>
									<span
										css={{
											color: colors.textMuted,
											fontVariantNumeric: 'tabular-nums',
											whiteSpace: 'nowrap',
										}}
									>
										{formatTimestampDate(item.createdAt)}
									</span>
								</li>
							))}
						</ul>
					)}
				</AccountManagementPanel>
			</>
		)
	}

	const { credits } = props
	if (credits !== appliedCredits && !saving) {
		const previousDraft = appliedCredits.eligible
			? draftFromWallet(appliedCredits)
			: null
		if (JSON.stringify(draft) === JSON.stringify(previousDraft))
			applyCredits(credits)
		else setAppliedCredits(credits)
	}
	if (props.usageBilling) {
		return (
			<AccountManagementPanel
				id={creditsSectionId}
				title="Credits"
				description="Each organization gets $5 of tracked usage per UTC month. Unused allowance expires. Add prepaid credits to keep going after the allowance runs out."
			>
				{renderMessage()}
				{renderLedgerLink('Buy prepaid credits or manage auto-refill')}
			</AccountManagementPanel>
		)
	}
	if (!credits.eligible) return renderIneligible(credits)
	return draft ? renderWallet(credits, draft) : null
}
