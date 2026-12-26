import { randomUUID } from 'node:crypto'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

test('a saved version is read-only: no Edit toggle until version history closes', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `version-history-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	const chooser = page.waitForEvent('filechooser')
	await page.getByRole('menuitem', { name: 'Upload files' }).click()
	await (
		await chooser
	).setFiles({
		name: 'Plan.md',
		mimeType: 'text/markdown',
		buffer: Buffer.from('# Plan\n\nFirst saved version.'),
	})
	await page
		.getByRole('region', { name: 'Uploads' })
		.getByRole('link', { name: 'Open', exact: true })
		.click()

	const edit = page.getByRole('button', { name: 'Edit', exact: true })
	await expect(edit).toBeVisible()
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Version history', exact: true })
		.click()
	const version = page.getByLabel('Version', { exact: true })
	await version.selectOption({ index: 1 })
	await expect(
		page.getByText('Viewing a saved version.', { exact: false }),
	).toBeVisible()
	await expect(
		page.getByRole('button', { name: 'Restore version', exact: true }),
	).toBeVisible()
	await expect(page.getByText('First saved version.')).toBeVisible()
	await expect(edit).toHaveCount(0)
	await expect(
		page.getByRole('button', { name: 'Preview', exact: true }),
	).toHaveCount(0)

	await page
		.getByRole('button', { name: 'Close version history', exact: true })
		.click()
	await expect(edit).toBeVisible()
})
