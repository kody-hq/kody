/** @jsxImportSource @emotion/react */
import type { ReactNode } from 'react'
import { Button } from '../components/button.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'

export function WorkspaceEmptyFolder({
	actions,
}: {
	/** What to do next, for people who can add to this folder. */
	actions?: ReactNode
}) {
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
			{actions ? (
				<div
					css={{
						display: 'flex',
						flexWrap: 'wrap',
						justifyContent: 'center',
						gap: spacing.sm,
						marginTop: spacing.xs,
					}}
				>
					{actions}
				</div>
			) : null}
		</div>
	)
}

/** The create and upload entry points an empty folder offers. */
export function WorkspaceEmptyFolderActions({
	newPageHref,
	onUpload,
}: {
	newPageHref: string
	onUpload?: () => void
}) {
	return (
		<>
			<Button href={newPageHref} variant="secondary" size="sm">
				New page
			</Button>
			{onUpload ? (
				<Button variant="secondary" size="sm" onClick={onUpload}>
					Upload files
				</Button>
			) : null}
		</>
	)
}

export function WorkspaceEmptyTrash() {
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
				viewBox="0 0 16 16"
				fill="none"
				stroke="currentColor"
				strokeWidth="1"
				strokeLinejoin="round"
				strokeLinecap="round"
			>
				<path d="M2 4h12M6 2h4M4 4l.5 10h7L12 4M6.5 6v5.5M9.5 6v5.5" />
			</svg>
			<p role="status" css={{ margin: 0, color: colors.text }}>
				Trash is empty
			</p>
			<p css={{ margin: 0, maxWidth: '36ch' }}>
				Items you move to trash wait here until you restore them.
			</p>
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
