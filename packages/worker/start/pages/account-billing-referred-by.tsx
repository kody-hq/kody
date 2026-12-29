/** @jsxImportSource @emotion/react */
import { Disclosure } from '../components/disclosure.tsx'
import { Button } from '../components/button.tsx'
import { useState } from 'react'
import type { ReferredByState } from '#universal/referral-program.ts'
import { spacing } from '#universal/styles/tokens.ts'
import {
	descriptionCss,
	fieldCss,
	fieldLabelCss,
} from '#universal/styles/style-primitives.ts'
import { requestAddReferrer } from '../billing-checkout.ts'
import {
	AccountManagementStatusToast,
	AccountManagementPanel,
} from './account-management-components.tsx'
import { Input } from '../components/input.tsx'

/**
 * "Referred by" for an existing account. A referral, not a discount: it
 * credits whoever sent you once your first invoice is paid. Hidden after the
 * 72-hour signup window or once the person has paid (`closed`) so it never
 * implies a retroactive reward.
 */
export function ReferredByPanel(props: {
	orgSlug: string
	offersPro: boolean
	referredBy: ReferredByState
}) {
	const [state, setState] = useState<ReferredByState>(props.referredBy)
	const [referrer, setReferrer] = useState('')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)

	if (state.state === 'closed') return null

	if (state.state === 'attributed') {
		const who = state.referrerHandle
			? `@${state.referrerHandle}`
			: 'Another Kody user'
		return (
			<AccountManagementPanel title="Referred by">
				<p css={descriptionCss}>
					{state.status === 'rewarded'
						? `${who} referred you. You both received one month of Pro.`
						: props.offersPro
							? `${who} referred you. Once both of your emails are verified and your first invoice is paid, you each get one month of Pro.`
							: `${who} referred you.`}
				</p>
			</AccountManagementPanel>
		)
	}

	async function submit() {
		if (!referrer.trim() || pending) return
		setPending(true)
		setError(null)
		const result = await requestAddReferrer({
			orgSlug: props.orgSlug,
			referrer,
		})
		setPending(false)
		if (!result.ok) {
			setError(result.error)
			return
		}
		setState({
			state: 'attributed',
			referrerHandle: result.referrerHandle,
			status: 'pending',
		})
	}

	return (
		<AccountManagementPanel
			title="Referred by"
			description={
				props.offersPro
					? 'Did someone send you to Kody? Add them within 72 hours of signing up and you both get a month of Pro after your first paid invoice.'
					: 'You can add a referrer once within 72 hours of signing up.'
			}
		>
			<form
				css={{ display: 'grid', gap: spacing.sm }}
				onSubmit={(event) => {
					event.preventDefault()
					void submit()
				}}
			>
				<div css={fieldCss}>
					<label htmlFor="referred-by" css={fieldLabelCss}>
						Referrer's username, organization, or link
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
							id="referred-by"
							type="text"
							name="referred-by"
							autoComplete="off"
							spellCheck={false}
							maxLength={256}
							placeholder="@username or kody.codes/?ref=username"
							value={referrer}
							css={{ flex: '1 1 16rem' }}
							onChange={(event) => setReferrer(event.currentTarget.value)}
						/>
						<Button
							type="submit"
							disabled={pending || !referrer.trim()}
							variant="primary"
							pending={pending}
							pendingLabel="Saving…"
						>
							Save referrer
						</Button>
					</div>
				</div>
				<AccountManagementStatusToast
					tone="error"
					onDismiss={() => setError(null)}
				>
					{error}
				</AccountManagementStatusToast>
			</form>
			{props.offersPro && (
				<Disclosure summary="Rules" tone="muted">
					<p css={descriptionCss}>
						Add a username, organization handle, or referral link before your
						first paid invoice. Once you both verify your email and that invoice
						is paid, you get one month of Pro on your personal account, and so
						does the referrer: a username credits that person&apos;s personal
						account, an organization handle credits that organization. It is not
						a promo code and takes nothing off your price. It can be set once.
					</p>
				</Disclosure>
			)}
		</AccountManagementPanel>
	)
}
