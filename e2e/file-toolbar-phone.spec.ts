import { randomUUID } from 'node:crypto'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

test('on a phone the storage tooltip stays on screen and an empty presence box takes no room', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `phone-toolbar-${randomUUID().slice(0, 8)}`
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
		name: 'Notes.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('Notes'),
	})
	await page
		.getByRole('region', { name: 'Uploads' })
		.getByRole('link', { name: 'Open', exact: true })
		.click()
	await expect(page.getByLabel('Document text', { exact: true })).toHaveValue(
		'Notes',
	)

	await page.setViewportSize({ width: 390, height: 844 })
	// Nobody else is here: the box that holds their avatars is not laid out.
	const people = page.locator('[data-file-presence] > div').first()
	await expect(people).toBeAttached()
	await expect(people).toBeHidden()

	const meter = page.getByRole('meter', { name: 'Included storage' })
	await meter.focus()
	const tooltip = await meter.evaluate((element) => {
		const box = element.querySelector('[role="tooltip"]')!
		const { left, right } = box.getBoundingClientRect()
		return { left, right }
	})
	expect(tooltip.left).toBeGreaterThanOrEqual(0)
	expect(tooltip.right).toBeLessThanOrEqual(390)
})
