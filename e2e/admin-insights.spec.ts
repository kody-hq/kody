import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('insight tabs support keyboard selection and deep links', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const admin = await seedE2eUser({ admin: true })
	await login({ ...admin, mode: 'login' })
	await page.goto('/admin/insights?tab=unknown')
	await waitForClientHydration(page)
	const list = page.getByRole('tablist', { name: 'Insight categories' })
	const growth = list.getByRole('tab', { name: 'Growth & activation' })
	await expect(growth).toHaveAttribute('aria-selected', 'true')
	await growth.focus()
	for (const [key, label] of [
		['ArrowRight', 'Usage & runtime'],
		['End', 'Cost'],
		['ArrowRight', 'Growth & activation'],
		['ArrowLeft', 'Cost'],
		['Home', 'Growth & activation'],
	] as const) {
		await page.keyboard.press(key)
		const selected = list.getByRole('tab', { name: label })
		await expect(selected).toBeFocused()
		await expect(selected).toHaveAttribute('aria-selected', 'true')
		await expect(page.getByRole('tabpanel', { name: label })).toBeVisible()
	}
	await list.getByRole('tab', { name: 'Cost' }).click()
	await expect(page).toHaveURL(/tab=cost/)
	await page.reload()
	await waitForClientHydration(page)
	await expect(
		page.getByRole('heading', { name: 'Cloudflare bill by architecture area' }),
	).toBeVisible()

	const periods = page.getByRole('tablist', { name: 'Billing period' })
	await expect(page.getByText('$404.44', { exact: true })).toBeVisible()
	await periods.getByRole('tab', { name: 'Last invoice' }).focus()
	await page.keyboard.press('ArrowRight')
	await expect(
		periods.getByRole('tab', { name: 'Current period' }),
	).toBeFocused()
	await expect(page).toHaveURL(/period=current/)
	await page.reload()
	await waitForClientHydration(page)
	await expect(page.getByText('$178.47', { exact: true })).toBeVisible()
	const smallerAreas = page
		.locator('details')
		.filter({ hasText: /See all .* smaller areas/ })
	await smallerAreas.locator('summary').click()
	const search = page.getByRole('searchbox', { name: 'Search line items' })
	await search.fill('Durable Objects')
	const areas = page.getByText('11 areas · estimated')
	await areas.scrollIntoViewIfNeeded()
	await expect(areas).toBeInViewport()
	const listScroll = await page.evaluate(() => scrollY)
	await areas.press('Enter')
	await expect(page.getByText('$23.6093', { exact: true })).toBeVisible()
	await expect(page.getByRole('main')).toBeFocused()
	await expect(periods).toHaveCount(0)
	await page.getByRole('link', { name: 'Back to cost', exact: true }).click()
	await expect(
		periods.getByRole('tab', { name: 'Current period' }),
	).toHaveAttribute('aria-selected', 'true')
	await expect(areas).toBeInViewport()
	await expect(areas).toBeFocused()
	await expect(search).toHaveValue('Durable Objects')
	await expect(smallerAreas).toHaveJSProperty('open', true)
	await expect.poll(() => page.evaluate(() => scrollY)).toBe(listScroll)
	await expect(
		page.getByRole('link', { name: 'Client versions' }),
	).toHaveAttribute('href', '/admin/insights/client-versions')
	await expect(
		page.getByRole('link', { name: 'Session insights' }),
	).toHaveAttribute('href', '/admin/insights/sessions')
})
