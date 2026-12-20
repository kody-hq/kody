import { css } from '@tokenami/css'

import {
	colors,
	layoutMaxWidths,
	pageGutter,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

/**
 * Shared layout for illustrated 404 / 500 pages. Keep the two pages on
 * this box so a copy or image tweak does not drift gutters or type.
 */
export const illustratedErrorPageCss = {
	'--box-sizing': 'border-box',
	'--width': '100%',
	'--max-width': layoutMaxWidths.narrow,
	'--margin-inline': 'auto',
	'--padding': `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) ${pageGutter} clamp(${spacing['2xl']}, 8vw, calc(${spacing['2xl']} + ${spacing.xl}))`,
	'--display': 'grid',
	'--justify-items': 'center',
	'--text-align': 'center',
	'--gap': spacing.md,
}

export const illustratedErrorImageCss = {
	'--width': 'min(18rem, 72vw)',
	'--height': 'auto',
	'--display': 'block',
}

/**
 * The 500 art is taller than it is wide (lightning around Kody's head).
 * Cap height so the heading and actions stay on a phone screen.
 */
export const illustratedErrorTallImageCss = css(illustratedErrorImageCss, {
	'--width': 'min(16rem, 64vw)',
	'--max-height': 'min(24rem, 52vh)',
	'--object-fit': 'contain',
}).style

export const illustratedErrorHeadingCss = {
	'--margin': `${spacing.sm} 0 0`,
	'--font': `700 clamp(1.6rem, 4vw, 2.1rem)/1.15 ${typography.fontFamilyDisplay}`,
	'--letter-spacing': '-0.02em',
	'--color': colors.text,
	'--text-wrap': 'balance',
}

export const illustratedErrorCopyCss = {
	'--margin': 0,
	'--max-width': '36rem',
	'--color': colors.textMuted,
	'--font-size': '1.02rem',
	'--line-height': 1.5,
	'--text-wrap': 'pretty',
}

export const illustratedErrorActionsCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--justify-content': 'center',
	'--gap': spacing.sm,
	'--margin-top': spacing.sm,
}
