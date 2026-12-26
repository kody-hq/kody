import { randomUUID } from 'node:crypto'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('a link to a file that is gone opens Files with a notice instead of an error page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `missing-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })

	const response = await page.goto(`/@${username}/-/files?file=${randomUUID()}`)
	expect(response?.status()).toBe(200)
	await waitForClientHydration(page)
	await expect(page).toHaveTitle('Files')
	const notice = page
		.getByRole('region', { name: 'Document' })
		.getByRole('status')
	await expect(notice).toHaveText(
		'This file is not available. It may have been deleted, or you may not have access to it.',
	)
	// Files itself still works: the person can go on from here.
	await expect(
		page.getByRole('button', { name: 'Create', exact: true }).last(),
	).toBeVisible()

	// A cut-off file ID opens Files too.
	const damaged = await page.goto(`/@${username}/-/files?file=not-an-id`)
	expect(damaged?.status()).toBe(200)
	await expect(page).toHaveTitle('Files')
	await expect(notice).toHaveCount(0)
})

test('a link to a file in Trash says so, and so does Back after trashing it', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `trashed-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	const chooser = page.waitForEvent('filechooser')
	await page
		.getByRole('menuitem', { name: 'Upload files', exact: true })
		.click()
	await (
		await chooser
	).setFiles({
		name: 'notes.md',
		mimeType: 'text/markdown',
		buffer: Buffer.from('# Notes'),
	})
	await page
		.getByRole('region', { name: 'Uploads' })
		.getByRole('link', { name: 'Open', exact: true })
		.click()
	await expect(page).toHaveURL(/[?&]file=/)
	const link = page.url()

	await page.getByRole('button', { name: 'More actions' }).click()
	await page.getByRole('menuitem', { name: 'Move to trash' }).click()
	await page.getByRole('button', { name: 'Move to trash' }).click()
	// Trashing a file leaves you in its folder.
	await expect(page).not.toHaveURL(/[?&]file=/)

	// Back to the trashed file's history entry.
	const notice = page
		.getByRole('region', { name: 'Document' })
		.getByRole('status')
	await page.goBack()
	await expect(notice).toHaveText('This file is in Trash.')

	// A fresh load of the same link.
	const response = await page.goto(link)
	expect(response?.status()).toBe(200)
	await waitForClientHydration(page)
	await expect(notice).toHaveText('This file is in Trash.')
	await page.getByRole('link', { name: 'View trash' }).click()
	await expect(page).toHaveURL(/[?&]trash=1/)
	await expect(page.getByText('notes.md')).toBeVisible()
})
