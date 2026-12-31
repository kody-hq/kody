/** @jsxImportSource @emotion/react */
import type { Ref } from 'react'
import type { CSSObject } from '@emotion/react'
import type { HighlightedCode } from '#universal/highlighted-code.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { renderHighlightedCode } from './syntax-highlight.tsx'

export function PackageSourceLines({
	ref,
	highlighted,
	line,
	wrapLines = false,
}: {
	ref?: Ref<HTMLDivElement>
	highlighted: HighlightedCode
	line?: number
	wrapLines?: boolean
}) {
	return (
		<div
			ref={ref}
			css={[codeCss, wrapLines && wrappedCodeCss]}
			data-testid="package-files-code"
		>
			{renderHighlightedCode(highlighted, undefined, line)}
		</div>
	)
}

// Line numbers ride Shiki's own `.line` spans as a CSS counter, so the
// highlighter keeps emitting one flat token tree.
const packageFileLineNumberWidth = '2.5rem'

const codeCss = {
	width: '100%',
	minWidth: 0,
	overflow: 'hidden',
	'& pre': {
		maxWidth: '100%',
		boxSizing: 'border-box',
		margin: 0,
		padding: `${spacing.md} 0`,
		overflowX: 'auto' as const,
		fontFamily: typography.fontFamilyMono,
		fontSize: '0.8125rem',
		lineHeight: 1.55,
	},
	// Padding lives on `code`, not the .line spans, so the fallback output
	// (plaintext before the Shiki chunk resolves, or an oversized file) gets
	// the same gutters as highlighted lines.
	//
	// `fit-content` + min-width: 100% sizes `code` to the longest line (and
	// at least the pane). Block `.line` children stretch to that box so
	// hover paint covers the full scroll width, not just the tokens.
	'& code': {
		display: 'block',
		width: 'fit-content',
		minWidth: '100%',
		boxSizing: 'border-box',
		paddingInline: spacing.md,
		counterReset: 'package-file-line',
	},
	'& .line': {
		display: 'block',
		position: 'relative' as const,
		// Tab stops start at the content edge. An in-flow number + gap ate
		// into the first tab stop, so a leading tab was shorter than later
		// tabs on the same line. Keep the gutter as padding and paint the
		// number on top so every tab is a full `tab-size`.
		paddingInlineStart: `calc(${packageFileLineNumberWidth} + ${spacing.md})`,
		minHeight: '1.55em',
		counterIncrement: 'package-file-line',
	},
	'& .line:hover': {
		backgroundColor: colors.primarySoftest,
	},
	'& [data-source-line], & [data-source-line]:hover': {
		// The dark syntax theme owns background-color on every token.
		backgroundImage: `linear-gradient(${colors.primarySoft}, ${colors.primarySoft})`,
		boxShadow: 'inset 3px 0 ' + colors.primary,
	},
	'& [data-source-line]:not(.line)': {
		display: 'inline-block',
		minWidth: '100%',
		minHeight: '1.55em',
		verticalAlign: 'top',
		marginInlineStart: `calc(-1 * ${spacing.sm})`,
		paddingInlineStart: spacing.sm,
	},
	'& .line::before': {
		content: 'counter(package-file-line)',
		position: 'absolute' as const,
		insetInlineStart: 0,
		width: packageFileLineNumberWidth,
		textAlign: 'right' as const,
		color: colors.textMuted,
		opacity: 0.65,
		userSelect: 'none' as const,
	},
} satisfies CSSObject

const wrappedCodeCss = {
	'& code': {
		width: '100%',
		whiteSpace: 'pre-wrap',
		overflowWrap: 'anywhere',
	},
} satisfies CSSObject
