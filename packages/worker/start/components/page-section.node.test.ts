import { createElement } from 'react'
import { expect, test } from 'vitest'
import { createPageQuery } from '../page-query.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { PageSection } from './page-section.tsx'

const sectionQuery = createPageQuery(
	'pageSectionTest',
	async ({ data }: { data: { title: string } }) => data,
)
const query = sectionQuery(null, { title: 'Ready' })
const SectionForTitle = PageSection<{ title: string }, typeof query.queryKey>

function page(queryOptions = query) {
	return createElement(SectionForTitle, {
		query: queryOptions as never,
		label: 'Metrics',
		minBlockSize: '12rem',
		placeholder: createElement('section', null, 'Loading metrics'),
		children: (data: { title: string }) =>
			createElement('section', null, data.title),
	})
}

test('renders loaded section data', async () => {
	const html = await renderStartPage(page(), '/metrics', null, (client) => {
		client.setQueryData(query.queryKey, { title: 'Ready' })
	})
	expect(html).toContain('Ready')
	expect(html).not.toContain('aria-busy="true"')
})

test('renders the sized busy placeholder while pending', async () => {
	const pendingQuery = sectionQuery(null, { title: 'Pending' })
	const html = await renderStartPage(page(pendingQuery), '/metrics')
	expect(html).toContain('aria-busy="true"')
	expect(html).toContain('Loading metrics')
	expect(html).not.toContain('Pending')
})

test('renders the placeholder for a server-side section error', async () => {
	const html = await renderStartPage(page(), '/metrics', null, (client) => {
		client.setQueryData(query.queryKey, { title: 'Ready' })
		const cached = client.getQueryCache().find({ queryKey: query.queryKey })
		if (!cached) throw new Error('Cached query was not created.')
		cached.setState({
			...cached.state,
			status: 'error',
			error: new Error('Unavailable'),
			errorUpdatedAt: Date.now(),
		})
	})
	expect(html).toContain('aria-busy="true"')
	expect(html).toContain('Loading metrics')
	expect(html).not.toContain('Try again')
})

test('releases the reserved space when a loaded section has no content', async () => {
	const element = createElement(SectionForTitle, {
		query: { queryKey: query.queryKey, queryFn: query.queryFn },
		label: 'Empty catalog',
		minBlockSize: '12rem',
		placeholder: null,
		children: () => null,
	})
	const html = await renderStartPage(element, '/metrics', null, (client) => {
		client.setQueryData(query.queryKey, { title: 'Ready' })
	})
	expect(html).not.toContain('data-page-section="Empty catalog"')
})
