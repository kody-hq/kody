/** @jsxImportSource @emotion/react */
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { Dialog, DialogActions } from '../components/dialog.tsx'
import { deletePackage } from '#start/server/package-mutations'
import { usePackageMutation } from '../package-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'
import type { CSSObject } from '@emotion/react'
import { useState, useRef, type FormEvent, type ChangeEvent } from 'react'

import { useRouter } from '@tanstack/react-router'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { ownerWorkspaceHref } from '#client/routes/account-rail.ts'
import { useShellData } from '../routes/__root.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { fieldDescriptionCss } from '#universal/styles/style-primitives.ts'
import { accountActionsCss } from './account-management-components.tsx'
import type { AccountPackageDetail } from '#universal/loader-data.ts'
import { Input } from '../components/input.tsx'

export function AccountPackageDeleteDialog(props: {
	ownerUsername: string
	packageDetail: AccountPackageDetail
}) {
	const [confirmation, setConfirmation] = useState('')
	const [open, setOpen] = useState(false)
	const mutation = usePackageMutation(
		props.packageDetail.id,
		async ({
			data,
		}: {
			data: {
				packageId: string
				confirmName: string
				isCurrent: () => boolean
			}
		}) => {
			const result = await deletePackage({
				data: { packageId: data.packageId, confirmName: data.confirmName },
			})
			if (result.ok && !result.deleted)
				throw new Error('Unable to delete this package.')
			return result
		},
		'delete',
		'deleted',
	)
	const error =
		mutation.isError && mutation.variables?.isCurrent()
			? mutation.error.message
			: null
	const capture = useSubmitterScope()
	const router = useRouter()
	const { session } = useShellData()
	const busyRef = useRef(false)
	function closeDialog() {
		if (busyRef.current) return
		setConfirmation('')
		mutation.reset()
		setOpen(false)
	}

	function openDialog() {
		setConfirmation('')
		mutation.reset()

		setOpen(true)
	}

	function updateConfirmation(event: ChangeEvent<HTMLInputElement>) {
		if (!(event.currentTarget instanceof HTMLInputElement)) return
		setConfirmation(event.currentTarget.value)
	}

	async function handleDeleteSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const packageDetail = props.packageDetail
		if (busyRef.current || confirmation.trim() !== packageDetail.name) return
		busyRef.current = true

		mutation.reset()

		const isCurrent = capture()
		try {
			await mutation.submit({
				packageId: props.packageDetail.id,
				confirmName: confirmation.trim(),
				isCurrent,
			})
			if (!isCurrent()) return
			busyRef.current = false
			closeDialog()
			void router.navigate({
				to: ownerWorkspaceHref({
					ownerHandle: props.ownerUsername,
					ownerIsPersonal: packageDetail.ownerIsPersonal,
					organizations: session?.organizations ?? [],
				}),
			})
		} catch {
			if (!isCurrent()) return
		} finally {
			busyRef.current = false
		}
	}

	const packageName = props.packageDetail.name
	const isDeleting = mutation.isPending
	const canSubmit = confirmation.trim() === packageName && !isDeleting
	return (
		<>
			<div
				css={{ display: 'grid', gap: spacing.sm }}
				data-testid="package-delete-controls"
			>
				<p css={fieldDescriptionCss}>
					Permanently delete this package, its jobs, storage, secrets, tokens,
					and public listing if it has one. Existing forks keep their copies.
					This cannot be undone.
				</p>
				<div css={accountActionsCss}>
					<Button
						type="button"
						data-testid="package-delete"
						variant="danger"
						onClick={openDialog}
					>
						Delete package
					</Button>
				</div>
			</div>
			{open && (
				<Dialog
					open
					role="alertdialog"
					title={`Delete ${packageName}?`}
					size="md"
					data-testid="package-delete-dialog"
					onClose={closeDialog}
				>
					<form css={deleteDialogFormCss} onSubmit={handleDeleteSubmit}>
						<p css={deleteDialogConsequenceCss}>
							This permanently deletes the package, its jobs, storage, secrets,
							tokens, and public listing if it has one. Existing forks keep
							their copies. You cannot undo this.
						</p>
						{/* The field comes before the copy button, so focus lands in it
						    when the dialog opens. */}
						<div css={deleteDialogFieldRowCss}>
							<Field
								label={
									<>
										Type{' '}
										<strong css={deleteDialogNameCss}>{packageName}</strong> to
										confirm
									</>
								}
							>
								<Input
									type="text"
									name="confirmation"
									size="sm"
									data-testid="package-delete-confirmation"
									autoComplete="off"
									spellCheck={false}
									required
									placeholder={packageName}
									value={confirmation}
									onChange={updateConfirmation}
								/>
							</Field>
							<CopyTextButton
								value={packageName}
								iconOnly
								ariaLabel="Copy package name"
							/>
						</div>
						{error ? (
							<p
								role="alert"
								css={{
									margin: 0,
									color: colors.error,
									fontSize: typography.fontSize.sm,
								}}
							>
								{error}
							</p>
						) : null}
						<DialogActions>
							<Button
								type="button"
								size="sm"
								disabled={isDeleting}
								variant="secondary"
								onClick={closeDialog}
							>
								Cancel
							</Button>
							<Button
								type="submit"
								size="sm"
								disabled={!canSubmit}
								data-testid="package-delete-confirm"
								variant="danger"
								pending={isDeleting}
								pendingLabel="Deleting…"
							>
								Delete package
							</Button>
						</DialogActions>
					</form>
				</Dialog>
			)}
		</>
	)
}

const deleteDialogFormCss = {
	display: 'grid',
	gap: spacing.md,
} satisfies CSSObject

const deleteDialogConsequenceCss = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.5,
} satisfies CSSObject

const deleteDialogNameCss = {
	overflowWrap: 'anywhere',
	userSelect: 'all',
} satisfies CSSObject

const deleteDialogFieldRowCss = {
	display: 'flex',
	alignItems: 'end',
	gap: spacing.xs,
	'& > :not(button)': { flex: 1, minWidth: 0 },
	// Centers the small copy button on the taller input beside it.
	'& > button': { marginBottom: spacing.xs },
} satisfies CSSObject
