import { css } from '@tokenami/css'
import { Button } from './button.tsx'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

type UndoToastProps = {
	message: string
	undoLabel?: string
	onUndo: () => void
}

export function UndoToast(props: UndoToastProps) {
	return (
		<div
			role="status"
			aria-live="polite"
			data-testid="undo-toast"
			{...css({
				'--position': 'fixed',
				'--left': '50%',
				'--bottom': spacing.xl,
				'--transform': 'translateX(-50%)',
				'--z-index': 1000,
				'--display': 'flex',
				'--align-items': 'center',
				'--gap': spacing.md,
				'--padding': `${spacing.sm} ${spacing.md}`,
				'--background-color': colors.surface,
				'--color': colors.text,
				'--box-shadow': shadows.md,
				'--border-radius': radius.lg,
				'--border': `1px solid ${colors.border}`,
				'--max-width': 'min(36rem, calc(100vw - 2rem))',
			})}
		>
			<p
				{...css({
					'--margin': 0,
					'--font-size': typography.fontSize.sm,
					'--min-width': '0',
				})}
			>
				{props.message}
			</p>
			<Button
				type="button"
				data-testid="undo-toast-undo"
				onClick={() => {
					props.onUndo()
				}}
				variant="primary"
			>
				{props.undoLabel ?? 'Undo'}
			</Button>
		</div>
	)
}
