import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { Button as OverloadedButton, type ButtonProps } from './button.tsx'

const Button = OverloadedButton as ComponentType<ButtonProps>

test('download links render a plain anchor without a router', () => {
	const html = renderToStaticMarkup(
		createElement(Button, { href: '/asset.json', download: true }, 'Download'),
	)
	expect(html).toMatch(/<a [^>]*href="\/asset\.json"/)
	expect(html).toContain('download=""')
	expect(html).toContain('>Download</a>')
	expect(html).not.toContain('<button')
})

test('reloadDocument links render a plain anchor without the router prop', () => {
	const html = renderToStaticMarkup(
		createElement(
			Button,
			{ href: '/@jane/-/files', reloadDocument: true, variant: 'ghost' },
			'Open',
		),
	)
	expect(html).toMatch(/<a [^>]*href="\/@jane\/-\/files"/)
	expect(html.toLowerCase()).not.toContain('reloaddocument')
})

test('without href it renders a button', () => {
	const html = renderToStaticMarkup(
		createElement(Button, { type: 'button' }, 'Save'),
	)
	expect(html).toMatch(/<button [^>]*type="button"/)
})

test('pending and idle labels share the same sizing cell without exposing both names', () => {
	const render = (pending: boolean) =>
		renderToStaticMarkup(
			createElement(Button, { pending, pendingLabel: 'Saving…' }, 'Save'),
		)
	const idle = render(false)
	const pending = render(true)
	for (const html of [idle, pending]) {
		expect(html).toContain('display:inline-grid')
		expect(html).toContain('grid-area:1/1')
		expect(html).toContain('visibility:hidden')
	}
	expect(idle).toMatch(/<span (?![^>]*aria-hidden)[^>]*>Save<\/span>/)
	expect(idle).toMatch(/<span [^>]*aria-hidden="true"[^>]*>Saving…<\/span>/)
	expect(pending).toMatch(/<button [^>]*aria-busy="true"[^>]*disabled=""/)
	expect(pending).toMatch(/<span [^>]*aria-hidden="true"[^>]*>Save<\/span>/)
	expect(pending).toMatch(/<span (?![^>]*aria-hidden)[^>]*>Saving…<\/span>/)
})
