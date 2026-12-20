import { css, type TokenamiProperties } from '@tokenami/css'
import { useMutation, useQuery } from '@tanstack/react-query'
import { loadAccountDeleteConfirmation } from '#start/server/account-page'
import { createPageQuery } from '../page-query.ts'
import { useMatchedPageScope } from '../use-matched-page-scope.ts'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { Dialog } from '../components/dialog.tsx'
import { PasswordRevealInput } from '../components/password-reveal-input.tsx'

import { useState, type FormEvent } from 'react'
import {
	accountDeletedHomePath,
	accountDeletionConfirmationPhrase,
} from '#universal/account-deletion-confirmation.ts'
import { passwordManagerIgnoreProps } from '#client/password-manager-ignore.ts'
import { deleteOwnAccount } from '#start/server/security-mutations'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	getAccentCalloutCss,
	fieldCss,
	fieldLabelCss,
	fieldDescriptionCss,
} from '#universal/styles/style-primitives.ts'
import { accountActionsCss } from './account-management-components.tsx'
import { Input } from '../components/input.tsx'

const deleteConfirmationQuery = createPageQuery(
	'loadAccountDeleteConfirmation',
	loadAccountDeleteConfirmation,
	{ staleTime: 0 },
)

export function AccountDeletePanel() {
	const [confirmation, setConfirmation] = useState('')
	const [password, setPassword] = useState('')
	const [open, setOpen] = useState(false)
	const { actorKey } = useMatchedPageScope()
	const requirements = useQuery({
		...deleteConfirmationQuery(actorKey, undefined),
		enabled: open,
	})
	const ready = requirements.isSuccess && !requirements.isFetching
	const hasUsablePassword = requirements.data?.hasUsablePassword === true

	function closeDialog() {
		if (deletion.isPending) return
		setConfirmation('')
		setPassword('')
		deletion.reset()
		setOpen(false)
	}

	function openDialog() {
		setConfirmation('')
		setPassword('')
		deletion.reset()
		setOpen(true)
	}

	function updateConfirmation(event: FormEvent<HTMLInputElement>) {
		if (!(event.currentTarget instanceof HTMLInputElement)) return
		setConfirmation(event.currentTarget.value)
	}

	function updatePassword(event: FormEvent<HTMLInputElement>) {
		if (!(event.currentTarget instanceof HTMLInputElement)) return
		setPassword(event.currentTarget.value)
	}

	const deletion = useMutation({
		retry: false,
		mutationFn: async (input: { confirmation: string; password?: string }) => {
			const payload = await deleteOwnAccount({ data: input })
			if ('error' in payload) throw new Error(payload.error)

			return accountDeletedHomePath()
		},
		onSuccess: (href) => {
			// A new document drops the old cache. Clearing it while this page is
			// mounted can start protected reads after the session has been revoked.
			window.location.assign(href)
		},
	})

	function handleDeleteSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		if (
			!ready ||
			deletion.isPending ||
			confirmation.trim() !== accountDeletionConfirmationPhrase ||
			(hasUsablePassword && !password)
		)
			return
		deletion.mutate({
			confirmation,
			...(hasUsablePassword ? { password } : {}),
		})
	}

	{
		const isDeleting = deletion.isPending
		const error = deletion.error?.message
		const confirmationMatches =
			confirmation.trim() === accountDeletionConfirmationPhrase
		const canSubmit =
			ready &&
			confirmationMatches &&
			(!hasUsablePassword || password.length > 0) &&
			!isDeleting

		return (
			<>
				<div
					{...css({
						'--display': 'grid',
						'--gap': spacing.md,
						'--max-width': '36rem',
					})}
				>
					<p {...css(fieldDescriptionCss)}>
						This permanently deletes your account, packages, jobs, email,
						secrets, and stored data. Download an export first if you want a
						copy.
					</p>
					<div {...css(accountActionsCss)}>
						<Button
							type="button"
							data-testid="delete-account"
							variant="danger"
							onClick={openDialog}
						>
							Delete account
						</Button>
					</div>
				</div>
				{open && (
					<Dialog
						open
						role="alertdialog"
						flush
						aria-label="Delete your Kody account?"
						size="md"
						data-testid="delete-account-dialog"
						onClose={closeDialog}
					>
						<form {...css(deleteDialogFormCss)} onSubmit={handleDeleteSubmit}>
							<h3 id="delete-account-title" {...css(deleteDialogTitleCss)}>
								Delete your Kody account?
							</h3>
							<div
								{...css(
									getAccentCalloutCss({
										accentColor: colors.error,
									}),
								)}
							>
								<p {...css({ '--margin': 0 })}>
									This cannot be undone. Type{' '}
									<strong>{accountDeletionConfirmationPhrase}</strong> to
									confirm.
								</p>
							</div>
							{requirements.isError ? (
								<p role="alert">
									Couldn’t load confirmation requirements.{' '}
									<Button
										type="button"
										onClick={() => void requirements.refetch()}
									>
										Retry
									</Button>
								</p>
							) : !ready ? (
								<p role="status">Loading confirmation requirements…</p>
							) : null}
							<Field label={<>Type {accountDeletionConfirmationPhrase}</>}>
								<Input
									type="text"
									name="confirmation"
									data-testid="delete-account-confirmation"
									autoComplete="off"
									spellCheck={false}
									required
									value={confirmation}
									onInput={updateConfirmation}
								/>
							</Field>
							{hasUsablePassword ? (
								<div {...css(fieldCss)}>
									<label
										htmlFor="delete-account-current-password"
										{...css(fieldLabelCss)}
									>
										Current password
									</label>
									<PasswordRevealInput
										id="delete-account-current-password"
										name="password"
										data-testid="delete-account-password"
										data-field-ring
										required
										{...passwordManagerIgnoreProps}
										value={password}
										onInput={updatePassword}
									/>
								</div>
							) : null}
							{error ? (
								<p
									role="alert"
									{...css({
										'--margin': 0,
										'--color': colors.error,
										'--font-size': typography.fontSize.sm,
									})}
								>
									{error}
								</p>
							) : null}
							<div {...css(accountActionsCss)}>
								<Button
									type="button"
									disabled={isDeleting}
									variant="secondary"
									onClick={closeDialog}
								>
									Cancel
								</Button>
								<Button
									type="submit"
									disabled={!canSubmit}
									data-testid="delete-account-confirm"
									variant="danger"
								>
									{isDeleting ? 'Deleting…' : 'Delete account'}
								</Button>
							</div>
						</form>
					</Dialog>
				)}
			</>
		)
	}
}

const deleteDialogFormCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.md,
	'--padding': spacing.lg,
}

const deleteDialogTitleCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': '1.2rem',
	'--font-weight': 720,
	'--letter-spacing': '-0.014em',
	'--line-height': 1.2,
}
