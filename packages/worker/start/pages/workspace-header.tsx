import { css } from '@tokenami/css'
import type { ReactNode } from 'react'
import { spacing } from '#universal/styles/tokens.ts'

export function WorkspaceHeader({
	children,
	document = false,
}: {
	children: ReactNode
	document?: boolean
}) {
	return (
		<div
			data-workspace-toolbar={document ? '' : undefined}
			{...css(
				{
					'--display': 'flex',
					'--align-items': 'center',
					'--flex-wrap': 'nowrap',
					'--gap': spacing.sm,
					'--min-width': '0',
					'--min-height': '36px',
					'--flex-shrink': 0,
					'--box-sizing': 'border-box',
				},
				document
					? { '--width': '100%', '--order': -1, '--padding-bottom': spacing.sm }
					: {
							'--margin-bottom': spacing.sm,
							'--flex-wrap': 'wrap',
							'--row-gap': spacing.xs,
						},
				{
					'--max-600_flex-wrap': 'wrap',
					'--max-600_row-gap': spacing.xs,
					'--max-600_padding-block-end': spacing.sm,
					'--max-600_overflow-x': 'visible',
				},
			)}
		>
			{children}
		</div>
	)
}
