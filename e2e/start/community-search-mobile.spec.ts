import { expect, test, waitForClientHydration } from '../playwright-utils.ts'

test.use({ hasTouch: true, isMobile: true })

for (const width of [320, 375, 390, 430]) {
	test(`Community search keeps the button inside the pill at ${width}px touch`, async ({
		page,
	}) => {
		await page.setViewportSize({ width, height: 844 })
		await page.goto('/community')
		await waitForClientHydration(page)
		const input = page.getByRole('searchbox', {
			name: 'Search public packages',
		})
		const form = page.getByRole('search').filter({ has: input })
		await input.fill('@example/some-long-package-name')
		const layout = await form.evaluate((element) => {
			const box = (node: Element) => node.getBoundingClientRect()
			const button = element.querySelector('button[type="submit"]')!
			const style = getComputedStyle(button)
			return {
				form: box(element),
				input: box(element.querySelector('input[type="search"]')!),
				button: box(button),
				radius: parseFloat(style.borderTopRightRadius),
				cornerShape: style.getPropertyValue('corner-shape') || 'round',
				viewport: document.documentElement.clientWidth,
			}
		})
		expect(layout.form.right).toBeLessThanOrEqual(layout.viewport)
		expect(layout.input.right).toBeLessThanOrEqual(layout.button.left)
		expect(layout.button.right).toBeLessThan(layout.form.right)
		expect(layout.radius).toBeGreaterThanOrEqual(layout.button.height / 2)
		expect(['round', 'superellipse(1)']).toContain(layout.cornerShape)
	})
}
