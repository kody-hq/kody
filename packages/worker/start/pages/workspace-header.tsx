/** @jsxImportSource @emotion/react */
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
			css={{
				display: 'flex',
				alignItems: 'center',
				flexWrap: 'nowrap',
				gap: spacing.sm,
				minWidth: 0,
				minHeight: 36,
				flexShrink: 0,
				boxSizing: 'border-box',
				...(document
					? { width: '100%', order: -1, paddingBottom: spacing.sm }
					: // `clip`, unlike `auto`, keeps toolbar tooltips visible below the row.
						{ marginBottom: spacing.sm, overflowX: 'clip' }),
				'@media (max-width: 600px)': {
					flexWrap: 'wrap',
					rowGap: spacing.xs,
					paddingBlockEnd: spacing.sm,
					overflowX: 'visible',
				},
			}}
		>
			{children}
		</div>
	)
}
