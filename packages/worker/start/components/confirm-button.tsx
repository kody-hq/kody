/** @jsxImportSource @emotion/react */
import { useState, type ComponentProps, type ReactNode } from 'react'
import { Button } from './button.tsx'

type ConfirmButtonProps = Omit<
	ComponentProps<'button'>,
	'type' | 'onClick' | 'children'
> &
	Pick<
		Extract<ComponentProps<typeof Button>, { href?: undefined }>,
		'variant' | 'size' | 'mobileFullWidth'
	> & {
		/** The resting label, with its icon: "Remove". */
		children: ReactNode
		/** The label once armed: "Confirm remove". Keeps the resting icon. */
		confirmLabel: ReactNode
		/** Icon shown before both labels. */
		icon?: ReactNode
		/** Accessible name once armed, when the resting one comes from `aria-label`. */
		confirmAriaLabel?: string
		/** Runs on the second press. */
		onConfirm: () => void
		/** The action is running: the button is disabled and shows `pendingLabel`. */
		pending?: boolean
		/** Label while pending: "Removing…". Defaults to the resting label. */
		pendingLabel?: ReactNode
	}

/**
 * A destructive action confirmed in place. The first press arms the button
 * and changes its label, the second runs `onConfirm`. Moving focus away or
 * pressing Escape disarms it. Use it for a row action that is easy to redo or
 * small in effect; use an alert `Dialog` when the user must read consequences.
 */
export function ConfirmButton({
	children,
	confirmLabel,
	icon,
	confirmAriaLabel,
	onConfirm,
	pending = false,
	pendingLabel,
	variant = 'danger',
	disabled,
	onBlur,
	onKeyDown,
	'aria-label': ariaLabel,
	...props
}: ConfirmButtonProps) {
	const [armedState, setArmed] = useState(false)
	const armed = armedState && !pending && !disabled
	return (
		<Button
			{...props}
			type="button"
			variant={variant}
			disabled={disabled || pending}
			aria-busy={pending || undefined}
			aria-label={armed ? (confirmAriaLabel ?? ariaLabel) : ariaLabel}
			data-armed={armed ? '' : undefined}
			onBlur={(event) => {
				onBlur?.(event)
				setArmed(false)
			}}
			onKeyDown={(event) => {
				onKeyDown?.(event)
				if (event.key !== 'Escape' || !armed) return
				// Disarm only: a dialog or menu around the button stays open.
				event.stopPropagation()
				setArmed(false)
			}}
			onClick={() => {
				if (!armed) {
					setArmed(true)
					return
				}
				setArmed(false)
				onConfirm()
			}}
		>
			{icon}
			{pending ? (pendingLabel ?? children) : armed ? confirmLabel : children}
		</Button>
	)
}
