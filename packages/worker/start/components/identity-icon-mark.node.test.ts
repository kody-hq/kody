import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { colors } from '#universal/styles/tokens.ts'
import { IdentityIconMark } from './identity-icon-mark.tsx'

test.each([
	['card', '2.4rem', '10px'],
	['starter', '3.2rem', '12px'],
	['detail', '3.6rem', '14px'],
	['app', '5rem', '20px'],
] as const)(
	'uses an inset light backing for a %s image',
	(size, dimension, radius) => {
		const html = renderToStaticMarkup(
			createElement(IdentityIconMark, {
				name: 'Example',
				iconUrl: '/example-icon.webp',
				size,
			}),
		)

		expect(html).toContain(`data-testid="identity-icon-mark-${size}"`)
		expect(html).toContain('src="/example-icon.webp" alt="" aria-hidden="true"')
		expect(html).toContain(`--width:${dimension};--height:${dimension}`)
		expect(html).toContain('object-fit:contain')
		expect(html).toContain('background-color:transparent')
		expect(html).toContain(
			`--before_inset:1px;--before_border-radius:calc(${radius} - 1px);--before_background-color:${colors.logoWell}`,
		)
		expect(html).toContain('box-shadow:inset')
		expect(html).not.toContain('border:')
	},
)

test.each([
	['example-package', 'E'],
	['', 'R'],
])('renders the %j monogram on a theme-aware surface', (name, letter) => {
	const html = renderToStaticMarkup(
		createElement(IdentityIconMark, {
			name,
			iconUrl: null,
			size: 'detail',
			testId: 'package-icon',
		}),
	)

	expect(html).toContain('data-testid="package-icon"')
	expect(html).toMatch(
		new RegExp(`<span[^>]* aria-hidden="true"[^>]*>${letter}</span>`),
	)
	expect(html).toContain(`background-color:${colors.surface}`)
	expect(html).toContain(`color:${colors.text}`)
	expect(html).toContain('box-shadow:inset')
	expect(html).not.toContain('--before_')
	expect(html).not.toContain('<img')
})
