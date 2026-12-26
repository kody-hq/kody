/** @jsxImportSource @emotion/react */
import { createContext, use } from 'react'
import { Button } from '../components/button.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'

/**
 * A viewer that has a file pane to itself sets this, so each
 * `WorkspaceFileStatus` inside it sits in the middle of the pane. Embeds and
 * lists stay compact.
 */
export const WorkspaceFileStatusPane = createContext(false)

export function WorkspaceFileStatus({
	message,
	action,
}: {
	message: string
	action?: { label: string; href: string } | { label: string; run: () => void }
}) {
	const pane = use(WorkspaceFileStatusPane)
	const control = {
		fontSize: 12,
		minHeight: 28,
		padding: `${spacing.xs} ${spacing.sm}`,
	}
	return (
		<div
			css={{
				display: 'grid',
				justifyItems: 'center',
				gap: spacing.md,
				padding: `${spacing.xl} ${spacing.md}`,
				textAlign: 'center',
				...(pane && {
					alignContent: 'center',
					minHeight: 'clamp(240px, 60vh, 520px)',
				}),
			}}
		>
			<p
				role="status"
				css={{ margin: 0, color: colors.textMuted, fontSize: 13 }}
			>
				{message}
			</p>
			{action &&
				('href' in action ? (
					<Button
						variant="secondary"
						size="md"
						reloadDocument
						css={control}
						href={action.href}
					>
						{action.label}
					</Button>
				) : (
					<Button
						type="button"
						variant="secondary"
						size="md"
						css={control}
						onClick={action.run}
					>
						{action.label}
					</Button>
				))}
		</div>
	)
}
