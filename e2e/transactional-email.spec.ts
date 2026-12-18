import { expect, test } from '@playwright/test'
import { renderTransactionalEmail } from '../packages/shared/src/email/template.ts'

test('long links and plain-text blocks reflow on narrow email screens', async ({
	page,
}) => {
	await page.route('**/*', (route) => route.abort())
	const label = 'long'.repeat(25)
	const url = 'https://example.test/' + label
	const text = 'first line\n' + label
	const { html } = renderTransactionalEmail({
		appBaseUrl: 'https://example.test',
		subject: 'Team update',
		preheader: 'Project update',
		heading: 'Welcome to ' + label,
		body: [label, { text: 'View', link: { label, url } }],
		action: { label, url },
		secondaryAction: { label, url },
		afterAction: [url, { kind: 'quote', text: label }, { kind: 'code', text }],
		footnote: label,
		unsubscribe: { url, label },
	})
	await page.setContent(html)
	for (const width of [320, 375, 600]) {
		await page.setViewportSize({ width, height: 700 })
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
		).toBeLessThanOrEqual(width)
		expect(await page.locator('pre').textContent()).toBe(text)
		await expect(page.locator('a').first()).toHaveAttribute('href', url)
	}
})
