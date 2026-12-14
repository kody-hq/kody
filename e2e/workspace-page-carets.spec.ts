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

test('remote name labels escape a wide table and follow layout shifts and horizontal scroll', async ({
	page,
	seedE2eUser,
	login,
}, testInfo) => {
	const user = await seedE2eUser({
		username: `collaborator-${randomUUID().slice(0, 8)}`,
	})
	await login({ ...user, mode: 'login' })
	await page.goto(`/@${user.username}/-/files`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New page', exact: true }).click()
	await page
		.getByRole('textbox', { name: 'Page title' })
		.fill('Project tracker')
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await expect(editor).toHaveAttribute('contenteditable', 'true')
	await editor.click()
	await editor.evaluate((element) => {
		const columns = Array.from(
			{ length: 12 },
			(_, i) => `<th>Column ${i + 1}</th>`,
		)
		const clipboardData = new DataTransfer()
		clipboardData.setData(
			'text/html',
			`<table><tr>${columns.join('')}</tr></table>`,
		)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(editor.getByRole('columnheader')).toHaveCount(12)
	await addBlock(page, 'Heading', 'Milestones')
	const outline = page.getByText('Outline', { exact: true })
	await expect(outline).toBeVisible()
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()

	const remote = await page.context().newPage()
	await remote.goto(page.url())
	await waitForClientHydration(remote)
	await expect(
		remote.getByRole('textbox', { name: 'Page content' }),
	).toHaveAttribute('contenteditable', 'true')
	await remote
		.getByRole('columnheader', { name: 'Column 2', exact: true })
		.click()
	await remote.keyboard.press('Home')

	const table = page.locator('.workspace-table-scroll')
	const caret = table.locator('.collaboration-carets__caret')
	const label = page.locator('.collaboration-carets__label')
	await expect(caret).toBeVisible()
	await expect(label).toBeVisible()
	await expect(label).toHaveCSS('opacity', '1')
	await caret.hover()
	await page.screenshot({ path: testInfo.outputPath('first-row-caret.png') })
	await expect(table.locator('.collaboration-carets__label')).toHaveCount(0)
	const initial = (await label.boundingBox())!
	expect(initial.y).toBeLessThan((await table.boundingBox())!.y)

	const initialCaret = (await caret.boundingBox())!
	await outline.evaluate((summary) => (summary as HTMLElement).click())
	await expect(
		page.getByRole('navigation', { name: 'Page outline' }),
	).toBeVisible()
	const movedCaret = (await caret.boundingBox())!
	expect(movedCaret.y).toBeGreaterThan(initialCaret.y)
	await expect
		.poll(async () => Math.round((await label.boundingBox())!.y - initial.y))
		.toBe(Math.round(movedCaret.y - initialCaret.y))

	const beforeShift = (await label.boundingBox())!
	const caretBeforeShift = (await caret.boundingBox())!
	await table.evaluate((element) => (element.style.translate = '0 24px'))
	expect(Math.round((await caret.boundingBox())!.y - caretBeforeShift.y)).toBe(
		24,
	)
	await expect
		.poll(async () =>
			Math.round((await label.boundingBox())!.y - beforeShift.y),
		)
		.toBe(24)

	await table.evaluate((element) => (element.scrollLeft = 48))
	await expect
		.poll(async () => Math.round((await label.boundingBox())!.x - initial.x))
		.toBe(-48)
	await table.evaluate((element) => (element.scrollLeft = 300))
	await expect(label).toBeHidden()
	await table.evaluate((element) => (element.scrollLeft = 0))
	await expect(label).toBeVisible()

	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page.getByRole('button', { name: 'Print page', exact: true }).click()
	const printDialog = page.getByRole('dialog', { name: 'Print page' })
	await expect(printDialog).toBeVisible()
	await expect(label).toBeVisible()
	const labelLayer = await label.evaluate((element) =>
		Number(getComputedStyle(element.parentElement!).zIndex),
	)
	const printLayer = await printDialog.evaluate((element) =>
		Number(getComputedStyle(element).zIndex),
	)
	expect(labelLayer).toBeLessThan(printLayer)
	await printDialog.getByRole('button', { name: 'Cancel' }).click()

	await remote.getByRole('textbox', { name: 'Page title' }).focus()
	await expect(label).toHaveCount(0)
})

test('remote page names clear the text line, fade when idle, and reappear on interaction or edits', async ({
	page,
	seedE2eUser,
	login,
}, testInfo) => {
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
		await expect(label).toHaveCSS('opacity', '1')
		await expect
			.poll(async () => {
				const { top, bottom } = await caret.evaluate((element) => {
					const rect = element.getBoundingClientRect()
					const leading =
						Math.max(
							0,
							Number.parseFloat(getComputedStyle(element).lineHeight) -
								rect.height,
						) / 2
					return { top: rect.top - leading, bottom: rect.bottom + leading }
				})
				const box = (await label.boundingBox())!
				return box.y + box.height <= top + 0.5 || box.y >= bottom - 0.5
			})
			.toBe(true)
	}
	await page.bringToFront()
	await page.screenshot({ path: testInfo.outputPath('presence-shown.png') })
	await expect(label).toHaveCSS('opacity', '0')
	await expect(label).toBeHidden()
	await expect(caret).toBeVisible()
	await page.screenshot({ path: testInfo.outputPath('presence-faded.png') })

	await caret.hover()
	await expect(label).toHaveCSS('opacity', '1')
	await page.mouse.move(0, 0)
	const blocks = editor.locator('[data-page-block-id]')
	const beforeEnter = await blocks.allTextContents()
	await caret.focus()
	await expect(caret).toBeFocused()
	await expect(label).toHaveCSS('opacity', '1')
	await page.keyboard.press('Enter')
	expect(await blocks.allTextContents()).toEqual(beforeEnter)
	await page.keyboard.press('Tab')
	await expect(caret).not.toBeFocused()
	await page.getByRole('textbox', { name: 'Page title' }).focus()
	await expect(label).toBeHidden()

	await remote.keyboard.press('Delete')
	await expect(label).toHaveCSS('opacity', '1')
})
