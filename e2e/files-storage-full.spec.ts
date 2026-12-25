import { randomUUID } from 'node:crypto'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('a full workspace says so and points an owner to File storage', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `full-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)

	// The E2E server includes 1 MiB (playwright.config.ts): this leaves no room
	// for another file.
	const create = page.getByRole('button', { name: 'Create', exact: true })
	await create.last().click()
	const chooser = page.waitForEvent('filechooser')
	await page
		.getByRole('menuitem', { name: 'Upload files', exact: true })
		.click()
	await (
		await chooser
	).setFiles({
		name: 'big.bin',
		mimeType: 'application/octet-stream',
		buffer: Buffer.alloc(1024 * 1024 - 64, 1),
	})
	await expect(
		page
			.getByRole('region', { name: 'Uploads' })
			.getByRole('link', { name: 'Open', exact: true }),
	).toBeVisible()

	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await create.last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const alert = page.getByRole('alert')
	await expect(alert).toContainText(
		'This workspace has reached its included file storage limit. Connect your own bucket in File storage to keep saving.',
	)
	await alert.getByRole('button', { name: 'Open File storage' }).click()
	await expect(page.getByRole('dialog', { name: 'File storage' })).toBeVisible()
})
