/** @jsxImportSource @emotion/react */
import { Button } from './button.tsx'
import { useState } from 'react'
import type { ForkTargetChoice } from '../fork-target.ts'
import { installOrgOptionLabel } from './community-install-org-select.tsx'
import { renderIcon } from './icon.tsx'
import { spacing } from '#universal/styles/tokens.ts'
import { Dialog, DialogActions } from './dialog.tsx'
import { Field } from './field.tsx'
import { Select } from './input.tsx'

/**
 * Confirms the fork destination when several are available or the linked
 * workspace is unavailable. Escape and an outside click cancel, and closing returns focus to the
 * Fork button.
 */
export function ForkTargetDialog(props: {
	choice: ForkTargetChoice
	onConfirm: (slug: string) => void
	onDismiss: () => void
}) {
	return (
		<Dialog
			open
			onClose={props.onDismiss}
			dismissOnOutsideClick
			title="Fork into"
			description={
				props.choice.unavailableOrg
					? `You can’t fork into @${props.choice.unavailableOrg} with this account. Choose another workspace or cancel and switch accounts.`
					: 'The fork runs and bills in the workspace you pick.'
			}
			data-testid="fork-target-dialog"
		>
			<ForkTargetForm {...props} />
		</Dialog>
	)
}

function ForkTargetForm(props: {
	choice: ForkTargetChoice
	onConfirm: (slug: string) => void
	onDismiss: () => void
}) {
	const [selected, setSelected] = useState(props.choice.selected)
	return (
		<form
			css={formCss}
			onSubmit={(event) => {
				event.preventDefault()
				props.onConfirm(selected)
				props.onDismiss()
			}}
		>
			<Field label="Workspace">
				<Select
					data-testid="fork-target-org"
					autoFocus
					value={selected}
					onChange={(event) => setSelected(event.currentTarget.value)}
				>
					{props.choice.owners.map((owner) => (
						<option key={owner.slug} value={owner.slug}>
							{owner.personal && props.choice.unavailableOrg
								? `Personal workspace (@${owner.slug})`
								: installOrgOptionLabel(owner)}
						</option>
					))}
				</Select>
			</Field>
			<DialogActions>
				<Button
					type="button"
					data-testid="fork-target-cancel"
					variant="secondary"
					onClick={props.onDismiss}
				>
					Cancel
				</Button>
				<Button
					type="submit"
					data-testid="fork-target-confirm"
					variant="primary"
				>
					{renderIcon('git-fork', { size: '1.05em' })}
					Fork
				</Button>
			</DialogActions>
		</form>
	)
}

const formCss = { display: 'grid', gap: spacing.md } as const
