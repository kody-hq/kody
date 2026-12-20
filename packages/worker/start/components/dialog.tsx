import { controlCorners } from './control-corners.ts'
import { css } from '@tokenami/css'
import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import type { ComponentProps, ReactNode } from 'react'
import { colors } from '#universal/styles/tokens.ts'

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
		open: boolean
		/** Escape, an outside click, or `DialogClose` asked to close. */
		onClose: () => void
		size?: 'sm' | 'md' | 'lg'
		/** `side` slides in from the inline end at full height. */
		placement?: 'center' | 'side'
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
	const [className, style] = popup(
		{ size, placement, flush },
		{
			className: props.className,
			style: props.style,
		},
	)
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
					{...css({
						'--position': 'fixed',
						'--inset': '0',
						'--z-index': 1000,
						'--background':
							placement === 'side'
								? 'oklch(0 0 0 / 0.13)'
								: 'oklch(0 0 0 / 0.27)',
					})}
				/>
				<Primitive.Popup {...props} className={className} style={style}>
					{title === undefined ? (
						children
					) : (
						<div className={stackClass}>
							<Primitive.Title {...css(titleCss)}>{title}</Primitive.Title>
							{description ? (
								<Primitive.Description {...css(descriptionCss)}>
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
	const [className, style] = actions(props)
	return <div {...props} className={className} style={style} />
}

const [, center] = css.compose({
	includes: [controlCorners],
	'--top': '50%',
	'--left': '50%',
	'--transform': 'translate(-50%, -50%)',
	'--width': 'min(var(---dialog-width), calc(100vw - 32px))',
	'--max-height': 'calc(100dvh - 32px)',
	'--border': '1px solid var(--color_border)',
})()

const [, side] = css.compose({
	'--inset': '0 0 0 auto',
	'--width': 'min(var(---dialog-width), 100vw)',
	'--height': '100dvh',
	'--max-height': '100dvh',
	'--display': 'flex',
	'--flex-direction': 'column',
	'--border-inline-start': '1px solid var(--color_border)',
	'--transition': 'transform 180ms ease-out',
	'--opening_transform': 'translateX(100%)',
	'--reduce-motion_transition': 'none',
})()

const popup = css.compose({
	'--position': 'fixed',
	'--z-index': 1000,
	'--box-sizing': 'border-box',
	'--overflow-y': 'auto',
	'--color': 'var(--color_text)',
	'--background': 'var(--color_surface)',
	'--box-shadow': 'var(--shadow_md)',
	'--outline': 'none',
	'--padding': 'clamp(var(--space_md), 4vw, var(--space_lg))',
	variants: {
		placement: { center, side },
		size: {
			sm: { '---dialog-width': '448px' },
			md: { '---dialog-width': '512px' },
			lg: { '---dialog-width': '640px' },
		},
		flush: { true: { '--padding': 0 } },
	},
})

const [stackClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--min-width': '0',
})()

const titleCss = {
	'--margin': 0,
	'--font-size': '1.2rem',
	'--font-weight': 720,
	'--letter-spacing': '-0.014em',
	'--line-height': 1.2,
} as const

const descriptionCss = {
	'--margin': 0,
	'--font-size': '0.92rem',
	'--color': colors.textMuted,
} as const

const actions = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--justify-content': 'flex-end',
	'--gap': 'var(--space_sm)',
})
