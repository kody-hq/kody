import { layoutMaxWidths, pageGutter } from '#universal/styles/tokens.ts'
import '../../public/feature-pages.css'
import type { ReactNode } from 'react'

export function FeaturePage({
	children,
	overview = false,
}: {
	children: ReactNode
	overview?: boolean
}) {
	return (
		<div
			className={overview ? 'feature-overview' : 'feature-detail'}
			style={
				{
					'--feature-max-width': layoutMaxWidths.extended,
					'--feature-gutter': pageGutter,
				} as React.CSSProperties
			}
		>
			{children}
		</div>
	)
}
