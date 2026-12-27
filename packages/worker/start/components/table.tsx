/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import type { ComponentProps } from 'react'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

const tableScrollerCss = {
	width: '100%',
	minWidth: 0,
	maxWidth: '100%',
	overflowX: 'auto',
	WebkitOverflowScrolling: 'touch',
	borderRadius: radius.sm,
	'&:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: '2px',
	},
} satisfies CSSObject

export type TableScrollerProps = ComponentProps<'div'>

/**
 * Horizontal scroll wrapper for a `Table` that can exceed narrow viewports.
 * Focusable by keyboard so arrow keys can scroll wide tables even when cells
 * have no focusable controls.
 */
export function TableScroller({
	tabIndex = 0,
	role,
	...props
}: TableScrollerProps) {
	const resolvedRole =
		role ??
		(props['aria-label'] || props['aria-labelledby'] ? 'region' : undefined)
	return (
		<div
			tabIndex={tabIndex}
			role={resolvedRole}
			{...props}
			css={tableScrollerCss}
		/>
	)
}

const tableCss = {
	width: '100%',
	borderCollapse: 'collapse',
	fontSize: typography.fontSize.sm,
	color: colors.text,
	// Zero specificity so a cell's own css always wins over these defaults.
	':where(&) :where(th, td)': {
		textAlign: 'start',
		verticalAlign: 'top',
		padding: `${spacing.xs} ${spacing.sm}`,
		borderBottom: `1px solid ${colors.border}`,
	},
	':where(&) :where(thead th)': {
		color: colors.textMuted,
		fontWeight: typography.fontWeight.semibold,
	},
	':where(&) :where(caption)': {
		captionSide: 'top',
		textAlign: 'start',
		color: colors.textMuted,
		paddingBottom: spacing.xs,
	},
} satisfies CSSObject

export type TableProps = ComponentProps<'table'>

/**
 * A native data table with the shared cell styling. Compose it with native
 * `caption`, `thead`, `tbody`, `tr`, `th scope`, and `td` children, and name it
 * with a `caption`, `aria-label`, or `aria-labelledby`.
 */
export function Table(props: TableProps) {
	// oxlint-disable-next-line kody-custom/no-raw-table -- this is the shared Table.
	return <table {...props} css={tableCss} />
}
