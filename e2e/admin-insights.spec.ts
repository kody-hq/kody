import { expect, test } from './playwright-utils.ts'

test('admin navigation opens the private insights app', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const admin = await seedE2eUser({ admin: true })
	await login({ ...admin, mode: 'login' })
	await page.goto('/admin/users')
	await expect(
		page.getByRole('link', { name: 'Insights', exact: true }).first(),
	).toHaveAttribute('href', 'https://admin-insights--kody-ops.kody.run/')
})
