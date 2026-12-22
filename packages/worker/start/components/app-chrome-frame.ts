import type { CSSObject } from '@emotion/react'

/**
 * Page frame for an app window with its own bar at the top: the bar takes its
 * height, and pages that fill the window (Files, Chat) fill what is left.
 */
export function appChromeFrame(root = ''): Record<string, CSSObject> {
	return {
		[`${root} body`]: {
			display: 'flex',
			flexDirection: 'column',
			minHeight: '100dvh',
		},
		[`${root} body:has([data-workspace-files])`]: {
			height: '100dvh',
			'& [data-workspace-content]': {
				display: 'flex',
				flexDirection: 'column',
				minHeight: 0,
			},
			'& [data-workspace-files]': {
				flex: 1,
				minHeight: 0,
				gridTemplateRows: 'minmax(0, 1fr)',
				'@media (max-width: 600px)': {
					gridTemplateRows: 'auto minmax(0, 1fr)',
				},
				'& > aside': { height: 'auto' },
				'& > [data-workspace-panel]': {
					minHeight: 0,
					flexDirection: 'column',
					'&::before': { maxHeight: 'calc(100% + 3rem)' },
				},
			},
			'& [data-workspace-files-content]': {
				height: 'auto',
				minHeight: 0,
				flex: 1,
			},
		},
	}
}
