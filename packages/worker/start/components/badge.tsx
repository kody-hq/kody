/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import type { ComponentProps } from 'react'
import { tokenamiProps } from './tokenami.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'

export type BadgeTone = 'neutral' | 'accent' | 'warning' | 'danger'

/*
 * One flex box for every tone, so badges sitting next to each other (or next
 * to a pill-shaped control built from `getBadgeCss`) line up exactly.
 */
const badgeBoxCss = {
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	gap: spacing.xs,
	boxSizing: 'border-box',
	flex: 'none',
	margin: 0,
	fontFamily: 'inherit',
	fontSize: '0.78rem',
	fontWeight: 650,
	lineHeight: 1.2,
	borderRadius: '999px',
	padding: `${spacing.xs} ${spacing.sm}`,
	border: '1px solid transparent',
	whiteSpace: 'nowrap',
	verticalAlign: 'middle',
} satisfies CSSObject

const toneCss = {
	neutral: {
		color: colors.textMuted,
		backgroundColor: colors.surface,
		borderColor: colors.border,
	},
	accent: {
		color: colors.primaryText,
		backgroundColor: colors.primarySoft,
	},
	warning: {
		color: colors.warningText,
		backgroundColor:
			'color-mix(in srgb, var(--color-warning) 18%, transparent)',
	},
	danger: {
		color: colors.danger,
		backgroundColor: 'color-mix(in srgb, var(--color-danger) 10%, transparent)',
	},
} satisfies Record<BadgeTone, CSSObject>

/** The badge look, for a pill-shaped control that sits in a row of badges. */
export function getBadgeCss(tone: BadgeTone = 'neutral'): CSSObject {
	return { ...badgeBoxCss, ...toneCss[tone] }
}

export type BadgeProps = ComponentProps<'span'> & { tone?: BadgeTone }

const tokenamiTone = {
	neutral: {
		'--color': 'var(--color_textMuted)',
		'--background-color': 'var(--color_surface)',
		'--border-color': 'var(--color_border)',
	},
	accent: {
		'--color': 'var(--color_primaryText)',
		'--background-color': 'var(--color_primarySoft)',
	},
	warning: {
		'--color': 'var(--color_warningText)',
		'--background-color':
			'color-mix(in srgb, var(--color-warning) 18%, transparent)',
	},
	danger: {
		'--color': 'var(--color_danger)',
		'--background-color':
			'color-mix(in srgb, var(--color-danger) 10%, transparent)',
	},
} as const satisfies Record<BadgeTone, object>

const tokenamiBadge = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--gap': 'var(--spacing_xs)',
	'--box-sizing': 'border-box',
	'--flex': 'none',
	'--margin': '0',
	'--font-family': 'inherit',
	'--font-size': '0.78rem',
	'--font-weight': '650',
	'--line-height': '1.2',
	'--border-radius': '999px',
	'--padding': 'var(--spacing_xs) var(--spacing_sm)',
	'--border': '1px solid transparent',
	'--white-space': 'nowrap',
	'--vertical-align': 'middle',
} as const

/** A short, non-interactive status label such as "Verified" or "Pending". */
export function Badge({ tone = 'neutral', ...props }: BadgeProps) {
	return (
		<span
			{...props}
			{...tokenamiProps({ ...tokenamiBadge, ...tokenamiTone[tone] }, props)}
		/>
	)
}
