import type { CSSObject } from '@emotion/react'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'

// The document rhythm belongs to the content, not its renderer or edit state.
export const workspaceProse = {
	width: 840,
	body: {
		fontSize: typography.fontSize.sm,
		lineHeight: 1.65,
		overflowWrap: 'anywhere',
	},
	text: {
		boxSizing: 'border-box',
		margin: 0,
		padding: '2px 0',
		minHeight: 'calc(1lh + 4px)',
	},
	block: { marginBottom: spacing.xs },
	heading: {
		fontFamily: 'inherit',
		fontSize: '1.45rem',
		fontWeight: 660,
		lineHeight: 1.3,
		letterSpacing: '-0.02em',
		marginTop: spacing.md,
	},
	quote: {
		borderInlineStart: `3px solid ${colors.border}`,
		paddingInlineStart: spacing.md,
		color: colors.textMuted,
	},
	code: {
		fontFamily: typography.fontFamilyMono,
		background: `color-mix(in srgb, ${colors.text} 5%, transparent)`,
		padding: `${spacing.sm} ${spacing.md}`,
		borderRadius: 6,
	},
} satisfies Record<string, number | CSSObject>

export const workspaceMarkdownCss: CSSObject = {
	...workspaceProse.body,
	'& p, & li': { ...workspaceProse.text, ...workspaceProse.block },
	'& h2, & h3, & h4, & h5, & h6': {
		...workspaceProse.text,
		...workspaceProse.block,
		...workspaceProse.heading,
	},
	'& h3': { fontSize: '1.25rem' },
	'& h4, & h5, & h6': { fontSize: '1.1rem' },
	'& ul, & ol': { margin: 0, paddingInlineStart: spacing.lg },
	'& li > p': { padding: 0, margin: 0, minHeight: 0 },
	// A task item shows its checkbox where the bullet would be, and wrapped
	// lines and nested lists hang under its text.
	'& li:has(> input[type="checkbox"])': {
		listStyle: 'none',
		display: 'grid',
		gridTemplateColumns: 'auto minmax(0, 1fr)',
		columnGap: spacing.sm,
		marginInlineStart: `calc(-1 * ${spacing.lg})`,
	},
	'& li:has(> input[type="checkbox"]) > :not(input)': { gridColumn: 2 },
	'& li > input[type="checkbox"]': {
		width: '1.15em',
		height: '1.15em',
		// Centered on the first line of text; inputs do not inherit line height.
		lineHeight: 'inherit',
		position: 'relative',
		top: 'calc((1lh - 1.15em) / 2)',
	},
	'& blockquote': {
		...workspaceProse.text,
		...workspaceProse.block,
		...workspaceProse.quote,
		paddingBlock: 0,
	},
	'& blockquote > :last-child': { marginBottom: 0 },
	'& pre': {
		...workspaceProse.block,
		...workspaceProse.code,
		marginTop: 0,
		whiteSpace: 'pre-wrap',
	},
	'& code': { fontFamily: typography.fontFamilyMono, fontSize: '0.9em' },
	'& pre code': { fontSize: 'inherit' },
	'& hr': {
		border: 0,
		borderTop: `1px solid ${colors.border}`,
		margin: `${spacing.md} 0`,
	},
	// A table is as wide as its content needs and scrolls sideways past the
	// column, so a narrow screen never breaks a word across lines.
	'& table': {
		display: 'block',
		borderCollapse: 'collapse',
		width: 'max-content',
		maxWidth: '100%',
		overflowX: 'auto',
		marginBlock: spacing.xs,
	},
	'& th, & td': {
		border: `1px solid ${colors.border}`,
		padding: `${spacing.sm} ${spacing.sm}`,
		textAlign: 'start',
		overflowWrap: 'break-word',
		maxWidth: '48ch',
	},
	'& a': { color: colors.primary, textUnderlineOffset: 3 },
}
