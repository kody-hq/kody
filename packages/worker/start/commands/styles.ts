import { compactCorners } from '../components/control-corners.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
export const dialogCss: TokenamiProperties = {
	'--padding': 0,
	'--width': 'min(720px, calc(100vw - 24px))',
	'--max-width': 'none',
	'--max-height': 'calc(100dvh - 40px)',
	'--margin': `min(15vh, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm})) auto auto`,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': '16px',
	'--background': colors.surface,
	'--color': colors.text,
	'--font-family': typography.fontFamily,
	'--font-size': '14px',
	'--box-shadow': '0 24px 100px #0005',
	'--overflow': 'auto',
	'--backdrop_background': '#0006',
	'--backdrop_backdrop-filter': 'blur(4px)',
	'--{&_button:focus-visible,&_select:focus-visible}_outline': `2px solid ${colors.primary}`,
	'--{&_button:focus-visible,&_select:focus-visible}_outline-offset': '2px',
	'--max-600_margin': `${spacing.md} auto`,
	'--max-600_border-radius': '12px',
}
export const rowCss: TokenamiProperties = {
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': spacing.md,
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--border-radius': '9px',
	'--cursor': 'pointer',
	'--min-height': '50px',
	'--box-sizing': 'border-box',
	'--selected_background': colors.primarySoft,
	'--selected_color': colors.primaryText,
}
export const footerCss: TokenamiProperties = {
	'--display': 'flex',
	'--gap': spacing.sm,
	'--align-items': 'center',
	'--border-top': `1px solid ${colors.border}`,
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--font-size': '12px',
	'--color': colors.textMuted,
	'--flex-wrap': 'wrap',
}
export const [, compactSelectCss] = css.compose({
	includes: [compactCorners],
	'--border': '1px solid var(--color_border)',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--background': 'transparent',
	'--color': 'currentColor',
	'--font-size': '12px',
	'--cursor': 'pointer',
	'--max-width': '230px',
	'--hover_background': 'var(--color_primary-soft)',
})()

export const pressedCss: TokenamiProperties = {
	'--pressed_background': colors.primarySoft,
	'--pressed_color': colors.primaryText,
}
