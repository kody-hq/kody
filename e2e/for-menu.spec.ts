import { forAudiences } from '../packages/worker/universal/for-audiences.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('Solutions menu switches categories on desktop', async ({ page }) => {
	// The narrowest width that shows the desktop nav.
	await page.setViewportSize({ width: 821, height: 800 })
	await page.goto('/')
	await waitForClientHydration(page)

	const nav = page.getByRole('navigation', { name: 'Main' })
	expect(
		await nav.evaluate((node) => node.scrollWidth <= node.clientWidth),
	).toBe(true)

	const trigger = nav.getByRole('button', { name: 'Solutions', exact: true })
	await trigger.focus()
	await page.keyboard.press('Enter')
	const business = nav.getByRole('link', { name: 'Business', exact: true })
	const internalTools = nav.getByRole('link', { name: 'Internal tools' })
	await expect(business).toBeVisible()
	await expect(internalTools).toBeHidden()

	await nav.getByRole('button', { name: 'Teams' }).press('Enter')
	await expect(internalTools).toBeVisible()
	await expect(business).toBeHidden()

	await page.keyboard.press('Escape')
	await expect(trigger).toBeFocused()
	await expect(internalTools).toBeHidden()

	await trigger.hover()
	await nav.getByRole('button', { name: 'Teams' }).hover()
	await internalTools.click()
	await expect(page).toHaveURL(/\/for\/internal-tools$/)
	await expect(internalTools).toBeHidden()
})

test('Solutions menu nests categories on mobile', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 })
	await page.goto('/')
	await waitForClientHydration(page)

	await page.getByRole('button', { name: 'Menu', exact: true }).click()
	const menu = page.locator('#site-menu')
	await menu.locator('summary', { hasText: /^Solutions/ }).click()
	const internalTools = menu.getByRole('link', { name: 'Internal tools' })
	await expect(internalTools).toBeHidden()
	await menu.locator('summary', { hasText: 'Teams' }).click()
	await internalTools.click()
	await expect(page).toHaveURL(/\/for\/internal-tools$/)
	await expect(menu).toBeHidden()
})

test('every audience page is readable without JavaScript', async ({
	request,
}) => {
	test.setTimeout(180_000)
	for (const audience of forAudiences) {
		const response = await request.get(`/for/${audience.slug}`)
		expect(response.status(), audience.slug).toBe(200)
		const html = await response.text()
		expect(html, audience.slug).toContain('Copy this for your agent')
		// A suspended page streams into a hidden element that only a script
		// reveals.
		expect(html, audience.slug).not.toContain('<div hidden id="S:')
	}
	expect((await request.get('/for/nobody')).status()).toBe(404)
})

test('copy includes the request and all the instructions shown in the preview', async ({
	page,
	context,
}) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.goto('/for/landscapers')
	await waitForClientHydration(page)
	const preview = page.getByText('Review the full prompt', { exact: true })
	await preview.click()
	const request = page.locator('article blockquote').last()
	const details = page.locator('article details').filter({ has: preview })
	const paragraphs = await details.locator('p').allInnerTexts()
	expect(paragraphs.join(' ')).toContain('narrow gate')
	const expected = [await request.innerText(), ...paragraphs].join('\n\n')
	await preview.click()
	await page.getByRole('button', { name: 'Copy this for your agent' }).click()
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(expected)
})
