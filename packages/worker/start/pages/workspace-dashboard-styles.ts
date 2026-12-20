import { css, type TokenamiProperties } from '@tokenami/css'
import { surfaceCardCss } from '#universal/styles/surface.ts'

import { colors, spacing } from '#universal/styles/tokens.ts'

export const dashboardPanelCss: TokenamiProperties = css(surfaceCardCss, {
	'--min-width': '0',
	'--overflow': 'hidden',
}).style

export const dashboardHeaderCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--flex-wrap': 'wrap',
	'--gap': spacing.md,
	'--padding': `${spacing.lg} ${spacing.lg} ${spacing.md}`,
}

export const dashboardHeadingCss: TokenamiProperties = {
	'--margin': 0,
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--font-size': '0.9rem',
	'--font-weight': 650,
	'--{&_svg}_color': colors.textMuted,
	'--{&_svg}_flex-shrink': 0,
}

export const dashboardLinkCss: TokenamiProperties = {
	'--font-size': '0.8rem',
	'--color': colors.primaryText,
	'--text-decoration': 'none',
	'--border-radius': '0.4rem',
	'--hover_text-decoration': 'underline',
	'--focus-visible_outline': `2px solid ${colors.primary}`,
	'--focus-visible_outline-offset': '4px',
}

export const dashboardIconCss: TokenamiProperties = {
	'--display': 'grid',
	'--place-items': 'center',
	'--width': '2.5rem',
	'--height': '2.5rem',
	'--flex-shrink': 0,
	'--border-radius': '0.75rem',
	'--color': colors.primaryText,
	'--background': `linear-gradient(135deg, ${colors.primarySoft}, ${colors.primarySoftest})`,
	'--box-shadow': `inset 0 1px 0 color-mix(in srgb, ${colors.primary} 10%, transparent)`,
}
