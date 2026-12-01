import type { CSSObject } from '@emotion/react'
import {
	layoutMaxWidths,
	pageGutter,
} from '#universal/styles/style-primitives.ts'
import { spacing } from '#universal/styles/tokens.ts'

export const profilePageCss = {
	maxWidth: layoutMaxWidths.extended,
	marginInline: 'auto',
	width: '100%',
	boxSizing: 'border-box' as const,
	padding: `clamp(${spacing.xl}, 5vw, calc(${spacing['2xl']} + ${spacing.sm})) ${pageGutter} clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
} satisfies CSSObject

export const profileLayoutCss = {
	display: 'grid',
	gap: `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	alignItems: 'start',
	'@media (min-width: 821px)': {
		gridTemplateColumns: '17.5rem minmax(0, 1fr)',
		gap: spacing['2xl'],
	},
} satisfies CSSObject
