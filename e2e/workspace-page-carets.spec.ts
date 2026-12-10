import { randomUUID } from 'node:crypto'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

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
	await page.getByRole('button', { name: 'Add block', exact: true }).click()
	await page.getByRole('option', { name: 'Heading', exact: true }).click()
	await page.keyboard.insertText('Milestones')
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
