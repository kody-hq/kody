/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'

export function WorkspaceEmptyFolder() {
	return (
		<div
			css={{
				display: 'grid',
				justifyItems: 'center',
				gap: spacing.sm,
				padding: `${spacing.xl} ${spacing.md}`,
				textAlign: 'center',
				color: colors.textMuted,
				fontSize: 13,
			}}
		>
			<svg
				aria-hidden="true"
				width="28"
				height="28"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.4"
				strokeLinejoin="round"
			>
				<path d="M3 6h7l2 2h9v11H3z" />
			</svg>
			<p css={{ margin: 0 }}>This folder is empty</p>
		</div>
	)
}

/** Fills the preview pane while no file is selected. */
export function WorkspaceEmptyPreview({
	newFileHref,
}: {
	newFileHref?: string
}) {
	return (
		<div
			css={{
				display: 'grid',
				justifyItems: 'center',
				alignContent: 'center',
				gap: spacing.md,
				flex: 1,
				padding: `${spacing.xl} ${spacing.md}`,
				textAlign: 'center',
				color: colors.textMuted,
				fontSize: 13,
			}}
		>
			<p css={{ margin: 0 }}>
				{newFileHref ? 'Pick a file or create one.' : 'Pick a file.'}
			</p>
			{newFileHref ? (
				<Button href={newFileHref} variant="secondary" size="sm">
					New file
				</Button>
			) : null}
		</div>
	)
}
