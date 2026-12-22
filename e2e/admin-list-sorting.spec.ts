import { readFile } from 'node:fs/promises'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('admin users and organizations sort on the server and export every match', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const prefix = `grid${Date.now()}`
	const password = 'admin-list-password'
	const admin = await seedE2eUser({
		email: `${prefix}-admin@example.com`,
		username: `${prefix}-admin`,
		password,
		admin: true,
	})
	for (const letter of 'cagebdf')
		await seedE2eUser({
			email: `${letter}-${prefix}@example.com`,
			username: `${prefix}-${letter}`,
			password,
		})
	await login({ email: admin.email, password, mode: 'login' })
	const names = page.locator('tbody td[data-primary]')
	const exportCsv = async (table: string) => {
		const pending = page.waitForEvent('download')
		await page
			.getByRole('region', { name: table, exact: true })
			.getByRole('button', { name: 'Export CSV' })
			.click()
		return (await readFile(await (await pending).path(), 'utf8')).split('\r\n')
	}

	// Page size 3: only the server can know which rows sort first.
	await page.goto(`/admin/users?q=${prefix}&pageSize=3`)
	await waitForClientHydration(page)
	const users = page.getByRole('table', { name: 'User accounts' })
	await users.getByRole('button', { name: 'Username' }).click()
	await expect(page).toHaveURL(/sort=username/)
	await expect(names.first()).toHaveText(`${prefix}-a`)
	await users.getByRole('button', { name: 'Username' }).click()
	await expect(page).toHaveURL(/desc=true/)
	await expect(names.first()).toHaveText(`${prefix}-g`)
	const userLines = await exportCsv('User accounts')
	expect(userLines).toHaveLength(9)
	expect(userLines[1]).toContain(`g-${prefix}@example.com`)

	await page.goto(`/admin/orgs?q=${prefix}`)
	await waitForClientHydration(page)
	const orgs = page.getByRole('table', { name: 'Organizations', exact: true })
	await orgs.getByRole('button', { name: 'Organization' }).click()
	await expect(page).toHaveURL(/sort=organization/)
	await expect(
		orgs.getByRole('columnheader', { name: 'Organization' }),
	).toHaveAttribute('aria-sort', 'ascending')
	await orgs.getByRole('button', { name: 'Organization' }).click()
	await expect(page).toHaveURL(/desc=true/)
	await expect(names.first()).toContainText(`${prefix}-g`)
	expect(await exportCsv('Organizations')).toHaveLength(9)
})
