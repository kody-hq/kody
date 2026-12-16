import { expect, test } from './playwright-utils.ts'

test('insight tabs support keyboard selection and deep links', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const admin = await seedE2eUser({ admin: true })
	await login({ ...admin, mode: 'login' })
	await page.goto('/admin/insights?tab=unknown')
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
	await expect(
		page.getByRole('heading', { name: 'Cloudflare bill attribution' }),
	).toBeVisible()
	await expect(
		page.getByRole('link', { name: 'Client versions' }),
	).toHaveAttribute('href', '/admin/insights/client-versions')
	await expect(
		page.getByRole('link', { name: 'Session insights' }),
	).toHaveAttribute('href', '/admin/insights/sessions')
})
