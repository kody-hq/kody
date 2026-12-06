import { expect, test } from 'vitest'
import {
	accentEdgeToneColors,
	cardCss,
	getAccentCalloutCss,
	getCardCss,
	getInsetCardCss,
	getSurfaceCardCss,
	insetCardCss,
	type AccentEdgeSide,
	type AccentEdgeTone,
	getButtonCss,
	getFieldControlCss,
	renderButtonStylesheet,
	type ButtonSize,
	type ButtonVariant,
} from './style-primitives.ts'

const variants: Array<ButtonVariant> = [
	'primary',
	'secondary',
	'ghost',
	'danger',
]
const sizes: Array<ButtonSize> = ['xs', 'sm', 'md', 'lg']

test('every button variant and size gets squircle corners, never a pill', () => {
	for (const variant of variants) {
		for (const size of sizes) {
			for (const iconOnly of [false, true]) {
				const css = getButtonCss({ variant, size, iconOnly })
				expect(css.borderRadius).toMatch(/^0\.\d+rem$/)
				expect(css['@supports (corner-shape: squircle)']).toMatchObject({
					cornerShape: 'squircle',
				})
				expect(JSON.stringify(css)).not.toMatch(/999px|radius-full/)
			}
		}
	}
})

test('primary and secondary share one shape so a row of actions matches', () => {
	const primary = getButtonCss({ variant: 'primary', size: 'lg' })
	const secondary = getButtonCss({ variant: 'secondary', size: 'lg' })
	expect(primary.borderRadius).toBe(secondary.borderRadius)
	expect(primary.font).toBe(secondary.font)
	expect(primary.font).toContain('var(--font-display)')
})

test('static pages render the same squircle button stylesheet', () => {
	const sheet = renderButtonStylesheet({
		'a.go': { variant: 'primary', size: 'lg' },
	})
	expect(sheet).toContain('a.go{')
	expect(sheet).toContain('border-radius:0.625rem')
	expect(sheet).toContain(
		'@supports (corner-shape: squircle){a.go{border-radius:1.125rem;corner-shape:squircle}}',
	)
	expect(sheet).toContain('a.go:disabled,a.go[aria-disabled="true"]{')
	expect(sheet).not.toContain('999px')
})

test('dense containers retune fields through the control variables', () => {
	const css = getFieldControlCss({ size: 'sm' })
	expect(css.font).toContain('var(--control-font-size, 0.875rem)')
	expect(css.font).toContain('var(--control-line-height, 1.5)')
	expect(css.padding).toBe(
		'var(--control-padding-y, 0.375rem) var(--control-padding-x, 0.625rem)',
	)
	expect(css.minHeight).toBe('var(--control-min-height, auto)')
})

const accentEdgeSides: Array<AccentEdgeSide> = [
	'left',
	'right',
	'top',
	'bottom',
]
const accentEdgeTones: Array<AccentEdgeTone> = [
	'neutral',
	'muted',
	'accent',
	'warning',
	'danger',
]
const squaredCorners: Record<AccentEdgeSide, Array<string>> = {
	left: ['borderTopLeftRadius', 'borderBottomLeftRadius'],
	right: ['borderTopRightRadius', 'borderBottomRightRadius'],
	top: ['borderTopLeftRadius', 'borderTopRightRadius'],
	bottom: ['borderBottomLeftRadius', 'borderBottomRightRadius'],
}

test('an accent edge squares exactly the two corners on its side', () => {
	for (const side of accentEdgeSides) {
		for (const tone of accentEdgeTones) {
			const css = getCardCss({ accentEdge: { side, tone } })
			const border = `border${side[0]!.toUpperCase()}${side.slice(1)}`
			expect(css[border]).toBe(`3px solid ${accentEdgeToneColors[tone]}`)
			expect(css.borderRadius).toBe(cardCss.borderRadius)
			const zeroed = Object.keys(css).filter(
				(key) => /^border\w+Radius$/.test(key) && css[key] === 0,
			)
			expect(zeroed.sort()).toEqual([...squaredCorners[side]].sort())
		}
	}
})

test('accent edge corners come after the surface radius so they win', () => {
	for (const css of [
		getCardCss({ accentEdge: { side: 'left', tone: 'danger', width: 'lg' } }),
		getInsetCardCss({ accentEdge: { side: 'top', tone: 'accent' } }),
		getSurfaceCardCss({ accentEdge: { side: 'right', tone: 'warning' } }),
		getAccentCalloutCss(),
	]) {
		const keys = Object.keys(css)
		const radiusIndex = keys.indexOf('borderRadius')
		expect(radiusIndex).toBeGreaterThanOrEqual(0)
		for (const key of keys.filter((key) => /^border\w+Radius$/.test(key))) {
			expect(keys.indexOf(key)).toBeGreaterThan(radiusIndex)
		}
	}
	expect(
		getCardCss({ accentEdge: { side: 'left', tone: 'danger', width: 'lg' } })
			.borderLeft,
	).toBe(`4px solid ${accentEdgeToneColors.danger}`)
	expect(getCardCss({ accentEdge: null })).toBe(cardCss)
	expect(getInsetCardCss()).toBe(insetCardCss)
})
