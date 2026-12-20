import { css } from '@tokenami/css'
import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Dialog } from '@base-ui/react/dialog'
import { HotkeysProvider } from '@tanstack/react-hotkeys'
import { useId, type ReactNode, type RefObject } from 'react'
import { colors, radius, shadows } from '#universal/styles/tokens.ts'

/** A mount-controlled modal or alert dialog with its own hotkey scope. */
export function ModalDialog({
	label,
	alert = false,
	onClose,
	width,
	sidePanel = false,
	flush = false,
	dismissOnOutside = false,
	testId,
	finalFocus,
	children,
}: {
	label: string
	alert?: boolean
	onClose: () => void
	width: number
	sidePanel?: boolean
	flush?: boolean
	dismissOnOutside?: boolean
	testId?: string
	finalFocus?: RefObject<HTMLElement | null>
	children: ReactNode
}) {
	const scope = useId()
	const Primitive = alert ? AlertDialog : Dialog
	return (
		<Primitive.Root
			open
			{...(!alert && { disablePointerDismissal: !dismissOnOutside })}
			onOpenChange={(open) => {
				if (!open) onClose()
			}}
		>
			<Primitive.Portal>
				<Primitive.Backdrop
					{...css({
						'--position': 'fixed',
						'--inset': '0',
						'--background': sidePanel ? '#0002' : '#0004',
						'--z-index': 1000,
					})}
				/>
				<Primitive.Popup
					finalFocus={finalFocus}
					aria-label={label}
					data-testid={testId}
					{...css(
						{
							'--position': 'fixed',
							'--top': '50%',
							'--left': '50%',
							'--transform': 'translate(-50%, -50%)',
							'--z-index': 1000,
							'--width': `min(${width}px, calc(100vw - 32px))`,
							'--box-sizing': 'border-box',
							'--padding': flush
								? 0
								: 'clamp(var(--space_md), 4vw, var(--space_lg))',
							'--max-height': 'calc(100dvh - 32px)',
							'--overflow-y': 'auto',
							'--color': colors.text,
							'--background': colors.surface,
							'--border': `1px solid ${colors.border}`,
							'--border-radius': radius.lg,
							'--box-shadow': shadows.md,
						},
						sidePanel
							? {
									'--inset': '0 0 0 auto',
									'--transform': 'none',
									'--width': `min(${width}px, 100vw)`,
									'--height': '100dvh',
									'--max-height': '100dvh',
									'--padding': 0,
									'--display': 'flex',
									'--flex-direction': 'column',
									'--border': '0',
									'--border-inline-start': `1px solid ${colors.border}`,
									'--border-radius': '0',
									'--transition': 'transform 180ms ease-out',
									'--opening_transform': 'translateX(100%)',
									'--reduce-motion_transition': 'none',
								}
							: {},
						{ '--outline': 'none' },
					)}
				>
					<HotkeysProvider scope={'dialog-' + scope} exclusive>
						{children}
					</HotkeysProvider>
				</Primitive.Popup>
			</Primitive.Portal>
		</Primitive.Root>
	)
}
