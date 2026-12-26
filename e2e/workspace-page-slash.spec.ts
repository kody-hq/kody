import { randomUUID } from 'node:crypto'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

test('Escape in the slash menu keeps the typed slash as text with the caret after it', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `page-slash-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files?new=true&page=true`)
	await waitForClientHydration(page)
	await page.getByRole('textbox', { name: 'Page title' }).fill('Slash')
	const editor = page.getByLabel('Page content', { exact: true })
	await editor.pressSequentially('First')
	await expect(page).toHaveURL(/\?file=/)
	await expect(
		page
			.getByRole('status', { name: '', exact: true })
			.filter({ hasText: /^Saved$/ }),
	).toBeVisible()

	// A reloaded page is editable only once it is live, so the caret is not
	// reset under the keys below.
	await page.reload()
	await waitForClientHydration(page)
	await expect(editor).toHaveAttribute('contenteditable', 'true')
	await page.getByRole('button', { name: 'Add block', exact: true }).click()
	await page.getByRole('option', { name: 'Text', exact: true }).click()
	await expect(editor).toBeFocused()
	await page.keyboard.type('/')
	const search = page.getByRole('combobox', {
		name: 'Search blocks and files',
		exact: true,
	})
	await expect(search).toBeFocused()
	await page.keyboard.press('Escape')
	await expect(search).toHaveCount(0)
	await expect(editor).toBeFocused()

	// The caret is after the slash, the menu stays closed, and no block was added.
	await page.keyboard.type('x')
	await expect(editor.getByText('/x', { exact: true })).toBeVisible()
	await expect(search).toHaveCount(0)
	await expect(
		editor.getByRole('button', { name: /^Block \d+ actions$/ }),
	).toHaveCount(2)

	// Typing a new slash in the emptied block opens the menu again.
	await page.keyboard.press('Backspace')
	await page.keyboard.press('Backspace')
	await page.keyboard.type('/')
	await expect(search).toBeFocused()
})
