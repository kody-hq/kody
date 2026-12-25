import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import {
	renderIntegrationsPlatformCatalog,
	renderIntegrationCatalogs,
} from './platform-integration-catalog.tsx'

test('catalog search combines words across built-in labels and descriptions without changing the connect link', async () => {
	const app = {
		slug: 'forms-platform',
		provider: 'forms',
		label: 'Customer surveys',
		description: 'Read published forms',
		connectHref:
			'/connect/oauth?provider=forms-platform&platform=forms-platform&org=studio',
		logoPath: null,
		catalogLogoPath: null,
	}
	const apps = [
		app,
		{ ...app, slug: 'books-platform', label: 'Invoices', description: null },
	]
	expect(renderIntegrationsPlatformCatalog(apps, 'surveys invoices')).toBeNull()
	for (const search of ['  READ surveys ', 'forms-platform', '']) {
		const section = renderIntegrationsPlatformCatalog(apps, search)
		expect(section).not.toBeNull()
		const html = await renderStartPage(section!, '/@studio/-/integrations')
		expect(html).toContain('platform-integration-forms-platform')
		expect(html).toContain('org=studio')
		expect(html.includes('platform-integration-books-platform')).toBe(!search)
	}
})

test('a matching direct service precedes hosted tools and both keep the selected workspace', async () => {
	const app = {
		slug: 'reports-platform',
		provider: 'reports',
		label: 'Reports',
		description: 'Create reports',
		connectHref:
			'/connect/oauth?provider=reports-platform&platform=reports-platform&org=studio',
		logoPath: null,
		catalogLogoPath: null,
	}
	const hosted = {
		name: 'reports',
		label: 'Reports',
		url: 'https://reports.example.org/mcp',
		description: 'Use the reporting tools.',
		revision: 3,
	}
	const render = async (search: string) => {
		const block = renderIntegrationCatalogs([app], [hosted], search, 'studio')
		return block
			? await renderStartPage(block, '/@studio/-/credentials/new')
			: ''
	}
	const both = await render('reports')
	expect(both).toContain('platform-integration-reports-platform')
	expect(both).toContain('hosted-mcp-reports')
	expect(both.indexOf('platform-integration-reports-platform')).toBeLessThan(
		both.indexOf('hosted-mcp-reports'),
	)
	expect(both).toContain('/@studio/-/mcp-servers/new?name=reports')
	expect(both).toContain('org=studio')
	expect(await render('reporting tools')).not.toContain(
		'platform-integration-reports-platform',
	)
	expect(await render('create reports')).not.toContain('hosted-mcp-reports')
	expect(await render('no match')).toBe('')
})
