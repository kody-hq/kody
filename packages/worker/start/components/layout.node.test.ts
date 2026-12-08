import { createElement as h } from 'react'
import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import {
	Inline,
	Section,
	Stack,
	Toolbar,
	inlineCss,
	stackCss,
} from './layout.tsx'

test('stackCss maps token names to spacing variables', () => {
	expect(stackCss()).toMatchObject({
		display: 'grid',
		gap: 'var(--spacing-md)',
	})
	expect(stackCss('xs').gap).toBe('var(--spacing-xs)')
	expect(stackCss('2xl', 'center')).toMatchObject({
		gap: 'var(--spacing-2xl)',
		justifyItems: 'center',
	})
})

test('inlineCss wraps by default and maps justify', () => {
	expect(inlineCss()).toMatchObject({
		display: 'flex',
		flexWrap: 'wrap',
		gap: 'var(--spacing-sm)',
		alignItems: 'center',
		justifyContent: 'flex-start',
	})
	expect(inlineCss('md', 'start', 'between', false)).toMatchObject({
		flexWrap: 'nowrap',
		gap: 'var(--spacing-md)',
		justifyContent: 'space-between',
	})
})

test('Stack and Inline render the requested element', async () => {
	const html = await renderStartPage(
		h(
			Stack,
			{ as: 'ul', gap: 'lg', 'data-testid': 'stack' } as never,
			h('li', null, h(Inline, { as: 'span' }, 'x')),
		),
	)
	expect(html).toContain('<ul')
	expect(html).toContain('data-testid="stack"')
	expect(html).toContain('<span')
})

test('Section renders heading level, description, actions and children', async () => {
	const html = await renderStartPage(
		h(
			Section,
			{
				title: 'Visitors',
				headingId: 'visitors',
				description: 'Who used it',
				actions: h('button', { type: 'button' }, 'Export'),
			},
			h('p', null, 'Body'),
		),
	)
	expect(html).toMatch(/<h3[^>]*id="visitors"[^>]*>Visitors<\/h3>/)
	expect(html).toContain('aria-labelledby="visitors"')
	expect(html).toContain('Who used it')
	expect(html).toContain('Export')
	expect(html).toContain('<p>Body</p>')

	const nested = await renderStartPage(
		h(Section, { title: 'Inner', headingLevel: 4 }),
	)
	expect(nested).toMatch(/<h4[^>]*>Inner<\/h4>/)
})

test('Toolbar renders search, controls and count', async () => {
	const html = await renderStartPage(
		h(Toolbar, {
			search: h('input', { 'aria-label': 'Search' }),
			controls: h('button', { type: 'button' }, 'Sort'),
			count: 'Showing 2 of 2',
		}),
	)
	expect(html).toContain('role="group"')
	expect(html).toContain('aria-label="Search"')
	expect(html).toContain('Sort')
	expect(html).toContain('Showing 2 of 2')
})
