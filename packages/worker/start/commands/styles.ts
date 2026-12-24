import type { CSSObject } from '@emotion/react'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
import { getControlCornerCss } from '#universal/styles/style-primitives.ts'
export const dialogCss: CSSObject = {
	padding: 0,
	width: 'min(720px, calc(100vw - 24px))',
	maxWidth: 'none',
	maxHeight: 'calc(100dvh - 40px)',
	margin: `min(15vh, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm})) auto auto`,
	border: `1px solid ${colors.border}`,
	borderRadius: 16,
	background: colors.surface,
	color: colors.text,
	fontFamily: typography.fontFamily,
	fontSize: 14,
	boxShadow: '0 24px 100px #0005',
	overflow: 'auto',
	'&::backdrop': { background: '#0006', backdropFilter: 'blur(4px)' },
	'& button:focus-visible, & select:focus-visible': {
		outline: `2px solid ${colors.primary}`,
		outlineOffset: 2,
	},
	'@media (max-width:600px)': {
		margin: `${spacing.md} auto`,
		borderRadius: 12,
	},
}
export const rowCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.md,
	padding: `${spacing.sm} ${spacing.md}`,
	borderRadius: 9,
	cursor: 'pointer',
	minHeight: 50,
	boxSizing: 'border-box',
	'&[aria-selected="true"]': {
		background: colors.primarySoft,
		color: colors.primaryText,
	},
}
export const footerCss: CSSObject = {
	display: 'flex',
	gap: spacing.sm,
	alignItems: 'center',
	borderTop: `1px solid ${colors.border}`,
	padding: `${spacing.sm} ${spacing.md}`,
	fontSize: 12,
	color: colors.textMuted,
	flexWrap: 'wrap',
}
export const compactSelectCss: CSSObject = {
	...getControlCornerCss('xs'),
	border: `1px solid ${colors.border}`,
	padding: `${spacing.xs} ${spacing.sm}`,
	// Room for the caret, which the color-only background below keeps.
	paddingRight: `calc(${spacing.sm} + ${spacing.md})`,
	backgroundColor: 'transparent',
	backgroundPosition: `right ${spacing.sm} center`,
	color: 'inherit',
	font: 'inherit',
	fontSize: 12,
	cursor: 'pointer',
	width: 'auto',
	maxWidth: 230,
	'&:hover': { backgroundColor: colors.primarySoft },
	// Matches the filter buttons beside it on touch.
	'@media (pointer: coarse)': { minHeight: 36 },
}

export const pressedCss: CSSObject = {
	'&[aria-pressed="true"]': {
		background: colors.primarySoft,
		color: colors.primaryText,
	},
}
