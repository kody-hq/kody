import { css } from '@tokenami/css'
import { Badge } from '../components/badge.tsx'
import { Field } from '../components/field.tsx'
import { fieldDescriptionCss } from '#universal/styles/style-primitives.ts'
import { Button } from '../components/button.tsx'

import type { FormEvent } from 'react'
import type { EmailNotificationDestination } from '#universal/email-destinations.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { AccountManagementPanel } from './account-management-components.tsx'
import { Input } from '../components/input.tsx'

export type AccountEmailDestinationsPanelProps = {
	destinations: Array<EmailNotificationDestination>
	additionalRemaining: number
	additionalLimit: number
	draftEmail: string
	status: 'idle' | 'sending'
	message: string | null
	tone: 'error' | 'info'
	pendingId: string | null
	onDraftEmailInput: (event: FormEvent<HTMLInputElement>) => void
	onAddSubmit: (event: FormEvent<HTMLFormElement>) => void
	onResend: (id: string) => void
	onSetDefault: (id: string) => void
	onRemove: (id: string) => void
}

export function renderAccountEmailDestinationsPanel(
	props: AccountEmailDestinationsPanelProps,
) {
	const {
		destinations,
		additionalRemaining,
		additionalLimit,
		draftEmail,
		status,
		message,
		tone,
		pendingId,
		onDraftEmailInput,
		onAddSubmit,
		onResend,
		onSetDefault,
		onRemove,
	} = props
	const isSending = status === 'sending'

	return (
		<AccountManagementPanel
			title="Email destinations"
			description="Addresses emailSend may use. Mail comes from your Kody platform address. The account email is always available. Extra addresses need a verification link first."
		>
			<ul
				{...css({
					'--list-style': 'none',
					'--margin': 0,
					'--padding': 0,
					'--display': 'grid',
					'--gap': spacing.md,
				})}
			>
				{destinations.map((destination) => (
					<li
						key={destination.id}
						{...css({ '--display': 'grid', '--gap': spacing.sm })}
					>
						<div
							{...css({
								'--display': 'flex',
								'--flex-wrap': 'wrap',
								'--align-items': 'center',
								'--gap': spacing.sm,
							})}
						>
							<p {...css({ '--margin': 0 })}>{destination.email}</p>
							{destination.kind === 'identity' ? (
								<Badge>Account email</Badge>
							) : null}
							{destination.isDefault ? <Badge>Default</Badge> : null}
							{destination.verified ? (
								<Badge tone="accent">Verified</Badge>
							) : (
								<Badge tone="warning">Unverified</Badge>
							)}
						</div>
						<div
							{...css({
								'--display': 'flex',
								'--flex-wrap': 'wrap',
								'--gap': spacing.sm,
							})}
						>
							{destination.verified && !destination.isDefault ? (
								<Button
									type="button"
									disabled={isSending}
									onClick={() => {
										onSetDefault(destination.id)
									}}
									variant="primary"
								>
									{pendingId === destination.id && isSending
										? 'Saving…'
										: 'Set as default'}
								</Button>
							) : null}
							{!destination.verified && destination.kind === 'additional' ? (
								<Button
									type="button"
									disabled={isSending}
									onClick={() => {
										onResend(destination.id)
									}}
									variant="secondary"
								>
									{pendingId === destination.id && isSending
										? 'Sending…'
										: 'Resend verification'}
								</Button>
							) : null}
							{destination.canRemove ? (
								<Button
									type="button"
									disabled={isSending}
									onClick={() => {
										onRemove(destination.id)
									}}
									variant="secondary"
								>
									{pendingId === destination.id && isSending
										? 'Removing…'
										: 'Remove'}
								</Button>
							) : null}
						</div>
					</li>
				))}
			</ul>
			{additionalRemaining > 0 ? (
				<form
					method="post"
					onSubmit={onAddSubmit}
					{...css({ '--display': 'grid', '--gap': spacing.md })}
				>
					<Field
						label="Add an address"
						description={
							<>
								Up to {additionalLimit} extra addresses besides your account
								email. We send a verification link before emailSend can use this
								address. New accounts can request that link 24 hours after
								signup.
							</>
						}
					>
						<Input
							type="email"
							name="email"
							autoComplete="email"
							value={draftEmail}
							disabled={isSending}
							onInput={onDraftEmailInput}
							{...css({ '--max-width': '28rem' })}
						/>
					</Field>
					<Button
						type="submit"
						disabled={isSending || draftEmail.trim().length === 0}
						variant="primary"
						mobileFullWidth
						{...css({ '--justify-self': 'start' })}
					>
						{isSending && pendingId === null
							? 'Sending…'
							: 'Send verification link'}
					</Button>
				</form>
			) : (
				<p {...css(fieldDescriptionCss)}>
					You have reached the {additionalLimit} extra-address limit.
				</p>
			)}
			{message ? (
				<p
					role={tone === 'error' ? 'alert' : 'status'}
					{...css({
						'--margin': 0,
						'--color': tone === 'error' ? colors.error : colors.textMuted,
						'--font-size': typography.fontSize.sm,
					})}
				>
					{message}
				</p>
			) : null}
		</AccountManagementPanel>
	)
}
