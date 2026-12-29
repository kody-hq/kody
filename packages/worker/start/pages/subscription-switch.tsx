/** @jsxImportSource @emotion/react */
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { requestSubscriptionSwitch } from '#start/server/subscription-switch'
import { formatCents } from '#universal/credits.ts'
import {
	earlyAdopterMonthlyAllowanceCents,
	monthlyCreditCapCents,
	monthlyFreeAllowanceCents,
} from '#universal/usage-credit-policy.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { useNow } from '../lib/use-now.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import { AccountManagementPanel } from './account-management-components.tsx'

type Result = Awaited<ReturnType<typeof requestSubscriptionSwitch>>
type Preview = Extract<Result, { state: 'preview' }>

export function SubscriptionSwitch({
	orgSlug,
	recovering,
}: {
	orgSlug: string
	recovering: boolean
}) {
	const capture = useSubmitterScope()
	const [preview, setPreview] = useState<Preview | null>(null)
	const [message, setMessage] = useState('')
	const [completed, setCompleted] = useState(false)
	const mutation = useMutation({
		mutationFn: (quoteId?: string) =>
			requestSubscriptionSwitch({
				data: quoteId
					? { action: 'confirm', orgSlug, quoteId }
					: { action: 'preview', orgSlug },
			}),
		retry: false,
		gcTime: 0,
	})
	async function submit(quoteId?: string) {
		if (mutation.isPending) return
		const current = capture()
		try {
			const result = await mutation.mutateAsync(quoteId)
			if (!current()) return
			switch (result.state) {
				case 'preview':
					setPreview(result)
					break
				case 'unavailable':
					setMessage(
						'Switch unavailable. Refresh billing to check eligibility and get a new preview.',
					)
					break
				case 'pending':
					setMessage(
						'The switch is still pending. Check billing again in a minute.',
					)
					break
				case 'completed':
					setCompleted(true)
					setMessage(
						'Switched to usage billing. Your wallet received ' +
							formatCents(result.creditCents) +
							'.',
					)
			}
		} catch {
			if (current())
				setMessage(
					'We couldn’t verify the result. Refresh billing and try again.',
				)
		}
	}
	function close() {
		if (mutation.isPending) return
		if (completed) {
			window.location.reload()
			return
		}
		setPreview(null)
		setMessage('')
	}
	return (
		<AccountManagementPanel
			title={
				recovering ? 'Subscription switch pending' : 'Switch to usage billing'
			}
			description={
				recovering
					? 'Check whether your subscription ended and your wallet received the credit.'
					: `Keep your subscription with unlimited members or switch to usage billing. Under current pricing, organizations created before launch get ${formatCents(earlyAdopterMonthlyAllowanceCents)} in free credits each UTC month, even if they switch later. New organizations get ${formatCents(monthlyFreeAllowanceCents)}. Free credits don’t roll over. Usage draws down free credits first, then prepaid credits, at 5 times tracked cost. Usage stops when credits run out or spending reaches the ${formatCents(monthlyCreditCapCents)} monthly cap, including usage paid with manually added credits. Contact Enterprise for a higher cap.`
			}
		>
			<div>
				<Button
					type="button"
					variant="secondary"
					pending={mutation.isPending && !preview}
					pendingLabel="Checking…"
					onClick={() => void submit()}
				>
					{recovering ? 'Check switch' : 'Preview switch'}
				</Button>
			</div>
			{preview ? (
				<SwitchConfirmation
					preview={preview}
					orgSlug={orgSlug}
					busy={mutation.isPending}
					message={message}
					close={close}
					confirm={() => void submit(preview.quoteId)}
				/>
			) : message ? (
				<Dialog
					open
					title="Subscription switch"
					onClose={close}
					description={message}
				>
					<DialogActions>
						<Button type="button" onClick={close}>
							Close
						</Button>
					</DialogActions>
				</Dialog>
			) : null}
		</AccountManagementPanel>
	)
}

function SwitchConfirmation({
	preview,
	orgSlug,
	busy,
	message,
	close,
	confirm,
}: {
	preview: Preview
	orgSlug: string
	busy: boolean
	message: string
	close: () => void
	confirm: () => void
}) {
	const now = useNow(1000)
	const expires = new Date(preview.expiresAt)
	const expired = now >= expires.getTime()
	const expiry = expired
		? 'Preview expired. Close and preview again.'
		: 'Valid until ' + expires.toISOString().slice(11, 19) + ' UTC.'
	return (
		<Dialog
			open
			role="alertdialog"
			title="Switch to usage billing?"
			onClose={close}
			description={`This ends the subscription for ${orgSlug} immediately. You can’t return to this plan. Each unused dollar you paid adds $1 to the organization’s wallet. There is no card refund.`}
		>
			<div
				css={{
					display: 'flex',
					alignItems: 'baseline',
					justifyContent: 'space-between',
					gap: spacing.sm,
					flexWrap: 'wrap',
					paddingBlock: spacing.md,
					borderBlock: '1px solid ' + colors.border,
				}}
			>
				<span>Wallet credit</span>
				<strong css={{ fontSize: typography.fontSize.lg }}>
					{formatCents(preview.creditCents)}
				</strong>
			</div>
			<div
				role="status"
				css={{
					blockSize: '4.5em',
					overflowY: 'auto',
					color: colors.textMuted,
					fontVariantNumeric: 'tabular-nums',
				}}
			>
				{message || (busy ? 'Confirming switch…' : expiry)}
			</div>
			<DialogActions>
				<Button
					type="button"
					disabled={busy}
					variant="secondary"
					onClick={close}
				>
					Close
				</Button>
				<Button
					type="button"
					disabled={expired || Boolean(message)}
					variant="danger"
					pending={busy}
					pendingLabel="Switching…"
					onClick={confirm}
				>
					Confirm switch
				</Button>
			</DialogActions>
		</Dialog>
	)
}
