import { css } from '@tokenami/css'
import type { ReactNode } from 'react'
import { Button } from '../components/button.tsx'
import { createPortal } from 'react-dom'
import { formatForDisplay } from '@tanstack/react-hotkeys'
import { colors } from '#universal/styles/tokens.ts'

export function CommentSelectionToolbar({
	rect,
	onComment,
	children,
}: {
	rect: { left: number; top: number; bottom: number; width: number }
	onComment?: () => void
	children?: ReactNode
}) {
	return createPortal(
		<div
			role="toolbar"
			aria-label="Text selection"
			{...css({
				'--position': 'fixed',
				'--display': 'flex',
				'--left': `${Math.max(
					8,
					Math.min(
						window.innerWidth - (children ? 320 : 178),
						rect.left + rect.width / 2 - (children ? 155 : 82),
					),
				)}px`,
				'--top': rect.top > 46 ? `${rect.top - 40}px` : `${rect.bottom + 7}px`,
				'--z-index': 80,
				'--background': colors.surface,
				'--border': `1px solid ${colors.border}`,
				'--border-radius': '7px',
				'--box-shadow': '0 3px 12px #0002',
				'--animation': 'var(--anim_comment-toolbar-enter) 100ms ease-out',
				'--reduce-motion_animation': 'none',
			})}
		>
			{children}
			{onComment && (
				<Button
					type="button"
					variant="ghost"
					size="sm"
					aria-label="Comment on selection"
					onMouseDown={(event) => event.preventDefault()}
					onClick={onComment}
				>
					<svg
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.7"
						aria-hidden="true"
					>
						<path d="M21 15a3 3 0 0 1-3 3H7l-5 4V5a3 3 0 0 1 3-3h13a3 3 0 0 1 3 3Z" />
					</svg>
					Comment
					<kbd
						{...css({
							'--color': colors.textMuted,
							'--font-size': '10px',
							'--font-weight': 400,
						})}
					>
						{formatForDisplay('Mod+Alt+M')}
					</kbd>
				</Button>
			)}
		</div>,
		document.body,
	)
}
