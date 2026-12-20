import type { TokenamiProperties } from '@tokenami/css'

import {
	layoutMaxWidths,
	pageGutter,
	spacing,
} from '#universal/styles/tokens.ts'

export const profilePageCss = {
	'--max-width': layoutMaxWidths.extended,
	'--margin-inline': 'auto',
	'--width': '100%',
	'--box-sizing': 'border-box',
	'--padding': `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} + ${spacing.sm})) ${pageGutter} clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies TokenamiProperties

export const profileLayoutCss = {
	'--display': 'grid',
	'--gap': `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'--align-items': 'start',
	'--min-821_grid-template-columns': '17.5rem minmax(0, 1fr)',
	'--min-821_gap': spacing['2xl'],
} satisfies TokenamiProperties
