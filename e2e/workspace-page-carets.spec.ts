import type { Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

async function addBlock(page: Page, kind: 'Heading' | 'Text', text: string) {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await page.getByRole('button', { name: 'Add block', exact: true }).click()
	await page.getByRole('option', { name: kind, exact: true }).click()
	// The picker hands focus back to the editor after inserting the block.
	await expect(editor).toBeFocused()
	await page.keyboard.insertText(text)
	await expect(editor).toContainText(text)
}

test('remote carets follow selections and keyboard focus does not edit the page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const user = await seedE2eUser({
		username: `collaborator-${randomUUID().slice(0, 8)}`,
	})
	await login({ ...user, mode: 'login' })
	await page.goto(`/@${user.username}/-/files`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New page', exact: true }).click()
	await page.getByRole('textbox', { name: 'Page title' }).fill('Project notes')
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await expect(editor).toHaveAttribute('contenteditable', 'true')
	await addBlock(page, 'Heading', 'Project milestones')
	await addBlock(
		page,
		'Text',
		'Review the draft before sharing the updated timeline with the team.',
	)
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	const remote = await page.context().newPage()
	await remote.goto(page.url())
	await waitForClientHydration(remote)
	const remoteEditor = remote.getByRole('textbox', { name: 'Page content' })
	await expect(remoteEditor).toHaveAttribute('contenteditable', 'true')
	const label = page.locator('.collaboration-carets__label')
	const caret = editor.locator('.collaboration-carets__caret')
	const heading = '[data-kind="heading"] .block-text'
	const paragraph = '[data-kind="paragraph"] .block-text'
	for (const lineSelector of [heading, paragraph]) {
		await remoteEditor
			.locator(lineSelector)
			.filter({ hasText: /Project|Review/ })
			.click()
		await expect(
			editor.locator(`${lineSelector} .collaboration-carets__caret`),
		).toBeVisible()
	}
	await page.bringToFront()
	const blocks = editor.locator('[data-page-block-id]')
	const beforeEnter = await blocks.allTextContents()
	await caret.focus()
	await expect(caret).toBeFocused()
	await expect(label).toBeVisible()
	await page.keyboard.press('Enter')
	expect(await blocks.allTextContents()).toEqual(beforeEnter)
	await page.keyboard.press('Tab')
	await expect(caret).not.toBeFocused()
})

test('Enter in a page title moves the caret into the page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const user = await seedE2eUser({
		username: `title-${randomUUID().slice(0, 8)}`,
	})
	await login({ ...user, mode: 'login' })
	await page.goto(`/@${user.username}/-/files`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New page', exact: true }).click()
	const title = page.getByRole('textbox', { name: 'Page title' })
	await title.fill('Trip plan')
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await expect(editor).toHaveAttribute('contenteditable', 'true')
	await title.press('Enter')
	// Focus used to fall to the document, so the next words went nowhere.
	await expect(editor).toBeFocused()
	await page.keyboard.insertText('Book the flights')
	await expect(editor).toContainText('Book the flights')
	await expect(title).toHaveValue('Trip plan')
})
