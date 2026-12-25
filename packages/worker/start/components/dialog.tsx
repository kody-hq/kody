/** @jsxImportSource @emotion/react */
import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import type { ComponentProps, ReactNode } from 'react'
import { colors, shadows, spacing } from '#universal/styles/tokens.ts'
import { getControlCornerCss } from '#universal/styles/style-primitives.ts'

const dialogWidths = { sm: 448, md: 512, lg: 640 } as const

type DialogName =
	| {
			/** Visible heading; also the dialog's accessible name. */
			title: ReactNode
			/** Announced with the title when the dialog opens. */
			description?: ReactNode
			'aria-label'?: never
	  }
	| { 'aria-label': string; title?: never; description?: never }

type DialogKind =
	| {
			/** Close on a click outside. Escape always closes. */
			dismissOnOutsideClick?: boolean
			role?: 'dialog'
	  }
	/** Confirms a destructive or irreversible action: only Escape or a button closes it. */
	| { role: 'alertdialog'; dismissOnOutsideClick?: never }

export type DialogProps = Omit<
	ComponentProps<'div'>,
	'title' | 'role' | 'aria-label' | 'children'
> &
	DialogName &
	DialogKind & {
		/** Return to a persistent control when a menu item opens the dialog. */
		finalFocus?: ComponentProps<typeof BaseDialog.Popup>['finalFocus']
		open: boolean
		/** Escape, an outside click, or `DialogClose` asked to close. */
		onClose: () => void
		size?: keyof typeof dialogWidths
		/**
		 * `side` slides in from the inline end at full height. `bottom` is a
		 * phone's action sheet, within reach of a thumb.
		 */
		placement?: 'center' | 'side' | 'bottom'
		/** The content draws its own padding (sections, headers, footers). */
		flush?: boolean
		children: ReactNode
	}

/**
 * Modal dialog. Focus moves inside on open, Tab stays inside, and focus
 * returns to the opener on close.
 */
export function Dialog({
	open,
	onClose,
	size = 'sm',
	placement = 'center',
	flush = false,
	title,
	description,
	role,
	dismissOnOutsideClick,
	children,
	...props
}: DialogProps) {
	const Primitive = role === 'alertdialog' ? AlertDialog : BaseDialog
	const width = dialogWidths[size]
	const padding = flush ? '0px' : 'clamp(16px, 4vw, 24px)'
	return (
		<Primitive.Root
			open={open}
			{...(role !== 'alertdialog' && {
				disablePointerDismissal: !dismissOnOutsideClick,
			})}
			onOpenChange={(next) => {
				if (!next) onClose()
			}}
		>
			<Primitive.Portal>
				<Primitive.Backdrop
					css={{
						position: 'fixed',
						inset: 0,
						zIndex: 1000,
						background:
							placement === 'side'
								? 'oklch(0 0 0 / 0.13)'
								: 'oklch(0 0 0 / 0.27)',
					}}
				/>
				<Primitive.Popup
					data-modal-dialog=""
					css={[
						popupCss,
						{
							width: `min(${width}px, calc(100vw - 32px))`,
							padding,
						},
						placement === 'side' && {
							inset: '0 0 0 auto',
							transform: 'none',
							width: `min(${width}px, 100vw)`,
							height: '100dvh',
							maxHeight: '100dvh',
							paddingBlock: `calc(${padding} + env(safe-area-inset-top, 0px)) calc(${padding} + env(safe-area-inset-bottom, 0px))`,
							display: 'flex',
							flexDirection: 'column',
							border: 0,
							borderInlineStart: `1px solid ${colors.border}`,
							borderRadius: 0,
							transition: 'transform 180ms ease-out',
							'&[data-starting-style]': { transform: 'translateX(100%)' },
							'@media (prefers-reduced-motion: reduce)': {
								transition: 'none',
							},
						},
						placement === 'bottom' && {
							inset: 'auto 0 0 0',
							marginInline: 'auto',
							transform: 'none',
							width: `min(${width}px, 100vw)`,
							border: 0,
							borderEndStartRadius: 0,
							borderEndEndRadius: 0,
							paddingBottom: `max(${spacing.md}, env(safe-area-inset-bottom, 0px))`,
							transition: 'transform 200ms cubic-bezier(.22,1,.36,1)',
							'&[data-starting-style]': { transform: 'translateY(100%)' },
							'@media (prefers-reduced-motion: reduce)': {
								transition: 'none',
							},
						},
					]}
					{...props}
				>
					{title === undefined ? (
						children
					) : (
						<div css={stackCss}>
							<Primitive.Title css={titleCss}>{title}</Primitive.Title>
							{description ? (
								<Primitive.Description css={descriptionCss}>
									{description}
								</Primitive.Description>
							) : null}
							{children}
						</div>
					)}
				</Primitive.Popup>
			</Primitive.Portal>
		</Primitive.Root>
	)
}

/** Right-aligned row for a dialog's buttons. */
export function DialogActions(props: ComponentProps<'div'>) {
	return <div css={actionsCss} {...props} />
}

const popupCss = {
	position: 'fixed',
	top: '50%',
	left: '50%',
	transform: 'translate(-50%, -50%)',
	zIndex: 1000,
	boxSizing: 'border-box',
	maxHeight: 'calc(100dvh - 32px)',
	overflowY: 'auto',
	// The popup renders outside the app frame, so it sets its own text scale.
	fontSize: 'var(--dialog-font-size, inherit)',
	lineHeight: 1.5,
	color: colors.text,
	background: colors.surface,
	border: `1px solid ${colors.border}`,
	...getControlCornerCss('lg'),
	boxShadow: shadows.md,
	outline: 'none',
} as const

const stackCss = { display: 'grid', gap: spacing.md, minWidth: 0 } as const

const titleCss = {
	margin: 0,
	fontSize: 'var(--dialog-title-size, 1.2rem)',
	fontWeight: 720,
	letterSpacing: '-0.014em',
	lineHeight: 1.2,
} as const

const descriptionCss = {
	margin: 0,
	fontSize: 'var(--dialog-description-size, 0.92rem)',
	color: colors.textMuted,
} as const

const actionsCss = {
	display: 'flex',
	flexWrap: 'wrap',
	justifyContent: 'flex-end',
	gap: spacing.sm,
} as const
