import { css, type TokenamiProperties } from '@tokenami/css'
import type { ComponentProps } from 'react'

export type BadgeTone = 'neutral' | 'accent' | 'warning' | 'danger'

const toneCss = {
	neutral: {
		'--color': 'var(--color_text-muted)',
		'--background-color': 'var(--color_surface)',
		'--border-color': 'var(--color_border)',
	},
	accent: {
		'--color': 'var(--color_primary-text)',
		'--background-color': 'var(--color_primary-soft)',
	},
	warning: {
		'--color': 'var(--color_warning-text)',
		'--background-color':
			'color-mix(in srgb, var(--color_warning) 18%, transparent)',
	},
	danger: {
		'--color': 'var(--color_danger)',
		'--background-color':
			'color-mix(in srgb, var(--color_danger) 10%, transparent)',
	},
} satisfies Record<BadgeTone, TokenamiProperties>

const badge = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--gap': 'var(--space_xs)',
	'--box-sizing': 'border-box',
	'--flex': 'none',
	'--margin': 0,
	'--font-size': '0.78rem',
	'--font-weight': 650,
	'--line-height': 1.2,
	'--border-radius': 'var(--radius_full)',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--border': '1px solid transparent',
	'--white-space': 'nowrap',
	'--vertical-align': 'middle',
	variants: { tone: toneCss },
})

/** The badge look, for a pill-shaped control that sits in a row of badges. */
export function getBadgeCss(tone: BadgeTone = 'neutral'): TokenamiProperties {
	return badge({ tone })[1]
}

export type BadgeProps = ComponentProps<'span'> & { tone?: BadgeTone }

/** A short, non-interactive status label such as "Verified" or "Pending". */
export function Badge({ tone = 'neutral', ...props }: BadgeProps) {
	const [className, style] = badge({ tone }, props)
	return <span {...props} className={className} style={style} />
}
