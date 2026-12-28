import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

async function deliverMail(page: Page, to: string, subject: string) {
	const from = 'sender@example.com'
	const query = new URLSearchParams({ from, to })
	const response = await page.request.post(
		`/cdn-cgi/handler/email?${query.toString()}`,
		{
			headers: { 'content-type': 'message/rfc822' },
			data: [
				`From: Sender <${from}>`,
				`To: <${to}>`,
				`Subject: ${subject}`,
				`Message-ID: <${randomUUID()}@example.com>`,
				'',
				'Hello.',
			].join('\r\n'),
		},
	)
	expect(response.ok(), await response.text()).toBe(true)
}

test('inbox rows can be triaged from their menu without opening them', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `row-menu-${randomUUID().slice(0, 8)}`
	const user = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...user, mode: 'login' })
	const inboxPath = `/@${username}/-/email`
	await page.goto(inboxPath)
	await waitForClientHydration(page)
	const address = await page
		.getByText(new RegExp(`^${username}@`))
		.first()
		.innerText()
	await deliverMail(page, address, 'First message')
	await deliverMail(page, address, 'Second message')

	await page.goto(`${inboxPath}?view=all`)
	await waitForClientHydration(page)
	const table = page.getByRole('table', { name: 'Inbox messages' })
	const first = table.getByRole('row', { name: /First message/ })
	const second = table.getByRole('row', { name: /Second message/ })
	const menu = page.getByRole('menu', { name: 'Row actions' })
	await expect(first).toBeVisible()

	// The button and a right-click open the same menu.
	await first.getByRole('button', { name: 'Actions for First message' }).click()
	await menu.getByRole('menuitem', { name: 'Archive', exact: true }).click()
	await expect(first.getByText('Archived', { exact: true })).toBeVisible()
	// Slow the save so the next menu opens while Undo is still pending.
	await page.route('**/_serverFn/**', async (route) => {
		await new Promise((resolve) => setTimeout(resolve, 750))
		await route.continue()
	})
	await page.getByRole('button', { name: 'Undo' }).click()
	await expect(first.getByText('Archived', { exact: true })).toHaveCount(0)

	// A newer action retires the older Undo, so it cannot revert that action.
	const undo = page.getByRole('button', { name: 'Undo' })
	await first.getByRole('button', { name: 'Actions for First message' }).click()
	const archive = menu.getByRole('menuitem', { name: 'Archive', exact: true })
	await expect(archive).toBeDisabled()
	// The open menu catches up when the save lands.
	await expect(archive).toBeEnabled()
	await page.unrouteAll({ behavior: 'wait' })
	await archive.click()
	await expect(undo).toHaveCount(1)
	await first.getByRole('button', { name: 'Actions for First message' }).click()
	await menu.getByRole('menuitem', { name: 'Unarchive' }).click()
	await expect(page.getByText('Unarchived.')).toBeVisible()
	await expect(undo).toHaveCount(1)
	await undo.click()
	await expect(first.getByText('Archived', { exact: true })).toBeVisible()

	await second.getByText('sender@example.com').click({ button: 'right' })
	await menu.getByRole('menuitem', { name: 'Mark as spam' }).click()
	await expect(second.getByText('Spam', { exact: true })).toBeVisible()
	await expect(page).toHaveURL(new RegExp(`${inboxPath}\\?view=all$`))

	// The keyboard opens it from the focused row link.
	await first.getByRole('link').focus()
	await page.keyboard.press('Shift+F10')
	await expect(menu.getByRole('menuitem', { name: 'Copy link' })).toBeVisible()
	// Delete asks first, then leaves the reader on the list.
	await menu.getByRole('menuitem', { name: 'Delete…' }).click()
	const confirm = page.getByRole('alertdialog', {
		name: 'Delete this message?',
	})
	await confirm.getByRole('button', { name: 'Cancel' }).click()
	await expect(confirm).toBeHidden()
	await expect(first).toBeVisible()
	await first.getByRole('button', { name: 'Actions for First message' }).click()
	await menu.getByRole('menuitem', { name: 'Delete…' }).click()
	await page.route('**/_serverFn/**', async (route) => {
		await new Promise((resolve) => setTimeout(resolve, 2_000))
		await route.continue()
	})
	await confirm.getByRole('button', { name: 'Delete' }).click()
	// A menu opened on a row that then goes away closes with it.
	await first.getByRole('button', { name: 'Actions for First message' }).click()
	await expect(menu).toBeVisible()
	await expect(menu).toBeHidden({ timeout: 15_000 })
	await expect(first).toHaveCount(0)
	await page.unrouteAll({ behavior: 'wait' })
	await expect(second).toBeVisible()
	await expect(page).toHaveURL(new RegExp(`${inboxPath}\\?view=all$`))

	// The open message still reports and closes after its own delete.
	await second.getByRole('link').click()
	await page
		.getByRole('button', { name: 'Delete message "Second message"' })
		.click()
	await page
		.getByRole('button', { name: 'Confirm delete message "Second message"' })
		.click()
	await expect(second).toHaveCount(0)
	await expect(page).toHaveURL(new RegExp(`${inboxPath}\\?view=all$`))
})

test('inbox rows can be triaged from the keyboard alone', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `row-keys-${randomUUID().slice(0, 8)}`
	const user = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...user, mode: 'login' })
	const inboxPath = `/@${username}/-/email`
	await page.goto(inboxPath)
	await waitForClientHydration(page)
	const address = await page
		.getByText(new RegExp(`^${username}@`))
		.first()
		.innerText()
	for (const subject of ['Oldest', 'Middle', 'Newest'])
		await deliverMail(page, address, subject)

	await page.goto(`${inboxPath}?view=all`)
	await waitForClientHydration(page)
	const table = page.getByRole('table', { name: 'Inbox messages' })
	const links = table.locator('td[data-primary] a')
	const menu = page.getByRole('menu', { name: 'Row actions' })
	await expect(links).toHaveCount(3)

	await page.keyboard.press('j')
	await expect(links.nth(0)).toBeFocused()
	await page.keyboard.press('k')
	await expect(links.nth(0)).toBeFocused()
	await page.keyboard.press('j')
	await expect(links.nth(1)).toBeFocused()

	// The menu opens on the focused row, and its row stays current afterwards.
	await page.keyboard.press('.')
	await expect(menu).toBeVisible()
	await expect(menu).toBeFocused()
	await page.keyboard.press('Escape')
	await expect(menu).toBeHidden()
	await expect(
		table.getByRole('button', { name: 'Actions for Middle' }),
	).toBeFocused()
	await page.keyboard.press('j')
	await expect(links.nth(2)).toBeFocused()
	await page.keyboard.press('k')
	await expect(links.nth(1)).toBeFocused()

	// Deleting a row leaves the next one a single key away.
	const following = await links.nth(2).innerText()
	await page.keyboard.press('.')
	await menu.getByRole('menuitem', { name: 'Delete…' }).press('Enter')
	const confirm = page.getByRole('alertdialog', {
		name: 'Delete this message?',
	})
	// The dialog starts on the safe choice, and the rows behind it hold still.
	await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused()
	await page.keyboard.press('j')
	await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused()
	await page.keyboard.press('Tab')
	await expect(confirm.getByRole('button', { name: 'Delete' })).toBeFocused()
	await page.keyboard.press('Enter')
	await expect(confirm).toBeHidden()
	await expect(links).toHaveCount(2)
	await page.keyboard.press('j')
	await expect(links.nth(1)).toBeFocused()
	await expect(links.nth(1)).toHaveText(following)

	// Typing in a field is still typing, and the list of shortcuts names these.
	const search = page.getByRole('searchbox').first()
	await search.focus()
	await page.keyboard.type('jk')
	await expect(search).toHaveValue('jk')
	await search.fill('')
	await expect(links).toHaveCount(2)
	await links.nth(0).focus()
	await page.keyboard.press('?')
	const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
	await expect(shortcuts.getByText('Next row')).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(shortcuts).toBeHidden()

	// Enter opens the focused row.
	await links.nth(0).focus()
	await page.keyboard.press('Enter')
	await expect(table).toHaveCount(0)
	await expect(
		page.getByRole('heading', { level: 1, name: /Oldest|Newest/ }),
	).toBeVisible()
	await expect(page.getByRole('region', { name: 'Message body' })).toHaveText(
		'Hello.',
	)
	await expect(page.getByRole('tablist', { name: 'Email body' })).toHaveCount(0)
	await page.getByRole('link', { name: 'Back to email inbox' }).click()
	await expect(page).toHaveURL(new RegExp(`${inboxPath}\\?view=all$`))
	await expect(links.nth(0)).toBeFocused()
})
