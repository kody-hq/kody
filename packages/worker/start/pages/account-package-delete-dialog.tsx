import { css, type TokenamiProperties } from '@tokenami/css'
import { Field } from '../components/field.tsx'
import { Button } from '../components/button.tsx'
import { Dialog } from '../components/dialog.tsx'
import { deletePackage } from '#start/server/package-mutations'
import { usePackageMutation } from '../package-mutation.ts'
import { useSubmitterScope } from '../use-submitter-scope.ts'

import {
	useState,
	useRef,
	type FormEvent,
	type ChangeEvent,
	useCallback,
} from 'react'

import { writeClipboardText } from '#client/clipboard.ts'
import { useRouter } from '@tanstack/react-router'
import { Tooltip } from '../components/tooltip.tsx'
import { renderIcon } from '../components/icon.tsx'
import { ownerWorkspaceHref } from '#client/routes/account-rail.ts'
import { useShellData } from '../routes/__root.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import {
	getAccentCalloutCss,
	fieldDescriptionCss,
} from '#universal/styles/style-primitives.ts'
import { accountActionsCss } from './account-management-components.tsx'
import type { AccountPackageDetail } from '#universal/loader-data.ts'
import { Input } from '../components/input.tsx'

const packageDeleteCopyTooltip = 'Copy'
const packageDeleteCopyTooltipId = 'package-delete-copy-name-tooltip'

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
	const busyRef = useRef(false),
		mounted = useRef(false)
	const [copyFeedback, setCopyFeedback] = useState<string | null>(null)
	const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
	const trackMounted = useCallback((node: HTMLDivElement | null) => {
		if (!node) return
		mounted.current = true
		return () => {
			mounted.current = false
			clearTimeout(copyFeedbackTimer.current)
		}
	}, [])
	function showCopyFeedback(message: string) {
		setCopyFeedback(message)
		clearTimeout(copyFeedbackTimer.current)
		copyFeedbackTimer.current = setTimeout(() => setCopyFeedback(null), 2000)
	}
	async function copyName() {
		try {
			await writeClipboardText(props.packageDetail.name)
			if (mounted.current) showCopyFeedback('Copied')
		} catch {
			if (mounted.current) showCopyFeedback('Copy failed')
		}
	}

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
				ref={trackMounted}
				{...css({ '--display': 'grid', '--gap': spacing.sm })}
				data-testid="package-delete-controls"
			>
				<p {...css(fieldDescriptionCss)}>
					Permanently delete this package, its jobs, storage, secrets, tokens,
					and public listing if it has one. Existing forks keep their copies.
					This cannot be undone.
				</p>
				<div {...css(accountActionsCss)}>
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
					flush
					aria-label={`Delete ${packageName}`}
					size="md"
					data-testid="package-delete-dialog"
					onClose={closeDialog}
				>
					<form {...css(deleteDialogFormCss)} onSubmit={handleDeleteSubmit}>
						<h3 id="delete-package-title" {...css(deleteDialogTitleCss)}>
							Delete {packageName}
							<Button
								type="button"
								variant="ghost"
								size="xs"
								iconOnly
								// Copy feedback belongs to this button.
								data-testid="package-delete-copy-name"
								data-copy-prompt=""
								data-copy-text={packageName}
								data-copy-tooltip={copyFeedback ?? packageDeleteCopyTooltip}
								aria-label="Copy package name"
								aria-describedby={packageDeleteCopyTooltipId}
								{...css(packageDeleteCopyButtonCss)}
								onClick={() => void copyName()}
							>
								{renderIcon('copy', { size: '0.85em' })}
								<Tooltip id={packageDeleteCopyTooltipId}>
									{copyFeedback ?? packageDeleteCopyTooltip}
								</Tooltip>
							</Button>
							?
						</h3>
						<div
							{...css(
								getAccentCalloutCss({
									accentColor: colors.error,
								}),
							)}
						>
							<p {...css({ '--margin': 0 })}>
								This cannot be undone. Type <strong>{packageName}</strong> to
								confirm.
							</p>
						</div>
						<Field label="Type the name of the package">
							<Input
								type="text"
								name="confirmation"
								data-testid="package-delete-confirmation"
								autoComplete="off"
								spellCheck={false}
								required
								placeholder={packageName}
								value={confirmation}
								onChange={updateConfirmation}
							/>
						</Field>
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
								data-testid="package-delete-confirm"
								variant="danger"
							>
								{isDeleting ? 'Deleting…' : 'Delete package'}
							</Button>
						</div>
					</form>
				</Dialog>
			)}
		</>
	)
}

const deleteDialogFormCss = {
	'--display': 'grid',
	'--gap': spacing.md,
	'--padding': spacing.lg,
} satisfies TokenamiProperties

const deleteDialogTitleCss = {
	'--margin': 0,
	'--font-size': '1.2rem',
	'--font-weight': 720,
	'--letter-spacing': '-0.014em',
	'--line-height': 1.2,
	'--overflow-wrap': 'anywhere',
} satisfies TokenamiProperties

const packageDeleteCopyButtonCss = {
	'--position': 'relative',
	'--vertical-align': 'middle',
	'--margin-inline-start': spacing.xs,
} satisfies TokenamiProperties
