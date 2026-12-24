import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { renderIntegrationsPlatformCatalog } from './account-integrations-sections.tsx'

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
