import { randomUUID } from 'node:crypto'
import { requestLabel } from '../../tools/app-perf/run.ts'
import { expect, test, waitForClientHydration } from '../playwright-utils.ts'

test('Integrations loads the built-in catalog when it comes into view', async ({
	page,
	login,
}) => {
	const id = randomUUID().slice(0, 8)
	const user = await login({
		email: `integrations-catalog-${id}@example.com`,
		username: `integrations-catalog-${id}`,
		password: 'integrations-catalog-e2e-password',
	})
	const isCatalogRead = (url: string) =>
		requestLabel(new URL(url)).includes('loadIntegrationPlatformCatalog')
	const reads: Array<string> = []
	page.on('request', (request) => {
		if (isCatalogRead(request.url())) reads.push(request.method())
	})

	// Short enough that the catalog starts past its preload margin.
	await page.setViewportSize({ width: 1280, height: 160 })
	await page.goto(`/@${user.username}/-/integrations`)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Integrations', exact: true }),
	).toBeVisible()
	const catalog = page.locator('[data-page-section="Built-in integrations"]')
	await expect(catalog).not.toBeInViewport()
	expect(reads).toEqual([])
	const loaded = page.waitForResponse((response) =>
		isCatalogRead(response.url()),
	)
	await catalog.scrollIntoViewIfNeeded()
	expect((await loaded).ok()).toBe(true)
	expect(reads).toEqual(['GET'])
})
