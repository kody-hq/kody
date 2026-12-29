/** @jsxImportSource @emotion/react */
import { useId, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
	formatCentsForInput,
	parseDollarsToCents,
} from '#client/routes/credit-amount-input.ts'
import { formatCents, validateCreditTopUpCents } from '#universal/credits.ts'
import {
	usageRefillError,
	type UsagePaymentControls,
	type UsageRefill,
} from '#universal/usage-refill.ts'
import {
	descriptionCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Field } from '../components/field.tsx'
import { Input } from '../components/input.tsx'
import { Stack, Inline } from '../components/layout.tsx'
import { startCreditTopUp } from '#start/server/billing-mutations'
import { saveUsageRefillSettings } from '#start/server/org-credits'
import { invalidatePageResources } from '../page-invalidation-cache.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { AccountManagementPanel } from './account-management-components.tsx'

const refillFields = [
	['thresholdCents', 'Refill below ($)'],
	['targetCents', 'Refill to ($)'],
	['monthlyCapCents', 'Monthly maximum ($)'],
] as const

function readAmount(form: FormData, name: string) {
	return parseDollarsToCents(String(form.get(name) ?? '')) ?? Number.NaN
}

function refillStatus(controls: UsagePaymentControls) {
	if (controls.pending)
		return 'A refill is pending. Further refills are paused until it settles.'
	if (controls.enabled && controls.checkoutCents !== null)
		return 'Auto-refill is paused until you complete or cancel checkout.'
	if (controls.failed)
		return 'The last payment failed. Auto-refill is off. Check your card before enabling it again.'
	if (!controls.hasCard)
		return 'Buy credits once to save a card for auto-refill.'
	return controls.enabled ? 'Auto-refill is on.' : 'Auto-refill is off.'
}

type Action =
	| ({ action: 'refill' } & Parameters<
			typeof saveUsageRefillSettings
	  >[0]['data'])
	| ({ action: 'checkout' | 'cancel' } & Parameters<
			typeof startCreditTopUp
	  >[0]['data'])

export function UsageCreditControls({
	controls,
	actorKey,
	orgSlug,
}: {
	controls: UsagePaymentControls
	actorKey: string
	orgSlug: string
}) {
	const client = useQueryClient()
	const capture = useSubmitterScope()
	const [busy, setBusy] = useState(false)
	// Reuse the reserved status rows so validation cannot move the controls.
	const purchaseStatusId = useId()
	const refillStatusId = useId()
	const [error, setError] = useState<{
		action: Action['action']
		field?: 'purchase' | keyof UsageRefill
		message: string
	} | null>(null)
	const [enabled, setEnabled] = useState(controls.enabled)
	const canEnable = controls.hasCard && controls.configured && !controls.pending

	async function send(data: Action) {
		if (busy) return
		const current = capture()
		setBusy(true)
		setError(null)
		try {
			if (data.action === 'refill') {
				await saveUsageRefillSettings({ data })
			} else {
				const { url } = await startCreditTopUp({
					data: { ...data, cancel: data.action === 'cancel' },
				})
				if (url) {
					if (current()) window.location.assign(url)
					return
				}
			}
			await invalidatePageResources(
				client,
				actorKey,
				['loadCreditsPage', 'loadUsagePage', 'loadBillingPage'],
				'active',
				{ orgSlug },
			)
		} catch {
			if (current())
				setError({
					action: data.action,
					message:
						'Could not confirm. Refresh credits to check the latest status.',
				})
		} finally {
			if (current()) setBusy(false)
		}
	}

	function checkout(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const amount = validateCreditTopUpCents(
			controls.checkoutCents ??
				readAmount(new FormData(event.currentTarget), 'purchase'),
		)
		if (!amount.ok) {
			setError({ action: 'checkout', field: 'purchase', message: amount.error })
			return
		}
		void send({
			orgSlug,
			action: 'checkout',
			amountCents: amount.cents,
			checkoutVersion: controls.checkoutVersion,
		})
	}

	function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const form = new FormData(event.currentTarget)
		const settings = enabled
			? {
					thresholdCents: readAmount(form, 'thresholdCents'),
					targetCents: readAmount(form, 'targetCents'),
					monthlyCapCents: readAmount(form, 'monthlyCapCents'),
				}
			: null
		const validation = settings && usageRefillError(settings)
		if (validation) {
			setError({ action: 'refill', ...validation })
			return
		}
		void send({
			orgSlug,
			action: 'refill',
			version: controls.version,
			settings,
		})
	}

	const { checkoutCents } = controls
	const canBuy = controls.configured && !controls.pending
	const purchaseError =
		error && error.action !== 'refill' ? error.message : null
	const refillError = error?.action === 'refill' ? error.message : null
	return (
		<>
			<AccountManagementPanel
				title="Buy prepaid credits"
				description="Add $5 to $2,500. Confirm a one-time payment in Stripe with a saved or new card. Changing cards turns off auto-refill."
			>
				<form
					onSubmit={checkout}
					onInput={() => {
						if (purchaseError) setError(null)
					}}
				>
					<Stack gap="xs">
						<div
							css={{
								display: 'flex',
								alignItems: 'end',
								flexWrap: 'wrap',
								gap: spacing.md,
							}}
						>
							<Field label="Amount ($)" css={{ width: '9em' }}>
								<Input
									name="purchase"
									aria-invalid={error?.field === 'purchase' || undefined}
									aria-describedby={
										error?.field === 'purchase' ? purchaseStatusId : undefined
									}
									inputMode="decimal"
									defaultValue={formatCentsForInput(checkoutCents ?? 2500)}
									readOnly={checkoutCents !== null}
									disabled={busy || !canBuy}
								/>
							</Field>
							<Button type="submit" disabled={busy || !canBuy}>
								Continue to Stripe
							</Button>
							{checkoutCents !== null ? (
								<Button
									type="button"
									variant="secondary"
									disabled={busy || !canBuy}
									onClick={() =>
										void send({
											orgSlug,
											action: 'cancel',
											amountCents: checkoutCents,
											checkoutVersion: controls.checkoutVersion,
										})
									}
								>
									Cancel checkout
								</Button>
							) : null}
						</div>
						<p
							id={error?.field === 'purchase' ? purchaseStatusId : undefined}
							role="status"
							css={[
								descriptionCss,
								{
									minHeight: '3lh',
									color: purchaseError ? colors.error : undefined,
								},
							]}
						>
							{purchaseError ??
								(!controls.configured
									? 'Billing is unavailable on this deployment.'
									: controls.pending
										? 'Purchases are paused until the pending refill settles.'
										: checkoutCents !== null
											? 'Resume your existing checkout or cancel to change the amount.'
											: 'Your card will be saved. Auto-refill requires separate authorization.')}
						</p>
					</Stack>
				</form>
			</AccountManagementPanel>
			<AccountManagementPanel
				title="Auto-refill"
				description="Auto-refill starts off. With the suggested settings, a balance below $25 refills to $500, up to $2,500 per UTC month. At $25 there is no charge. At $24.99 the charge is $475.01. Charges round up to the next cent. The last refill uses the remaining maximum and stops if less than $0.50 remains."
			>
				<form onSubmit={save}>
					<Stack gap="md">
						<div
							css={{
								display: 'grid',
								gridTemplateColumns:
									'repeat(auto-fit,minmax(min(100%, 12em),1fr))',
								gap: spacing.md,
							}}
						>
							{refillFields.map(([name, label]) => (
								<Field key={name} label={label}>
									<Input
										name={name}
										aria-invalid={error?.field === name || undefined}
										aria-describedby={
											error?.field === name ? refillStatusId : undefined
										}
										onInput={() => {
											if (refillError) setError(null)
										}}
										inputMode="decimal"
										defaultValue={formatCentsForInput(controls[name])}
										disabled={busy || !canEnable}
									/>
								</Field>
							))}
						</div>
						<label
							css={[
								fieldLabelCss,
								{ display: 'flex', gap: spacing.sm, alignItems: 'center' },
							]}
						>
							<Checkbox
								checked={enabled}
								disabled={busy || (!canEnable && !controls.enabled)}
								onChange={(event) => {
									setEnabled(event.currentTarget.checked)
									if (refillError) setError(null)
								}}
							/>
							Authorize automatic charges to the saved card at these amounts
						</label>
						<Inline>
							<Button
								type="submit"
								variant="secondary"
								disabled={busy || (enabled ? !canEnable : !controls.enabled)}
							>
								Save auto-refill
							</Button>
							<span css={descriptionCss}>
								{formatCents(controls.refilledCents)} refilled this UTC month
							</span>
						</Inline>
						<p
							id={
								error?.action === 'refill' && error.field
									? refillStatusId
									: undefined
							}
							role="status"
							css={[
								descriptionCss,
								{
									minHeight: '3lh',
									color:
										refillError || controls.failed ? colors.error : undefined,
								},
							]}
						>
							{refillError ?? refillStatus(controls)}
						</p>
					</Stack>
				</form>
			</AccountManagementPanel>
		</>
	)
}
