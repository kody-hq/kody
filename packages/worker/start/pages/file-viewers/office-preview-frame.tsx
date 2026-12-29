/** @jsxImportSource @emotion/react */
import type { ReactNode } from 'react'
import { LoadingIndicator } from '../../components/loading-indicator.tsx'

/**
 * The box of an Office preview. It has its final size from the first paint and
 * shows one loading state over it, both while the viewer's code loads and
 * while the document is drawn, so there is one loader and nothing moves.
 */
export function OfficePreviewFrame({
	inline,
	loading,
	children,
}: {
	inline: boolean
	loading: boolean
	children?: ReactNode
}) {
	return (
		<div
			css={{
				position: 'relative',
				display: 'flex',
				flexDirection: 'column',
				flex: 1,
				width: '100%',
				height: inline ? 460 : '100%',
				minHeight: inline ? 460 : 0,
			}}
		>
			{loading && (
				<div css={{ position: 'absolute', inset: 0, display: 'flex' }}>
					<LoadingIndicator label="Loading preview…" />
				</div>
			)}
			{children}
		</div>
	)
}
