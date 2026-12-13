import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { WebSocketRoute } from '@playwright/test'
import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

test('creates a workbook from Files and reopens it', async ({
	page,
	seedE2eUser,
	login,
}) => {
	// This scenario exercises an entire workbook, including round trips through
	// exports, imports, reloads and multiple sheets.
	test.setTimeout(300_000)
	page.setDefaultTimeout(15_000)
	const username = `office-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	// This scenario retains many revisions; it is not a storage quota test.
	executeE2eD1Command(`
		INSERT INTO file_storage_quota_overrides (org_id, included_bytes)
		VALUES ('${seedStableUserIdFromEmail(owner.email)}', ${16 * 1024 * 1024});
	`)
	await login({ ...owner, mode: 'login' })
	const root = `/@${username}/-/files`
	await page.goto(root)
	await waitForClientHydration(page)

	const create = page.getByRole('button', { name: 'Create', exact: true })
	await create.last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await expect(page).toHaveURL(/\?file=/)
	const inputs = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const firstCell = inputs.getByRole('textbox', { name: 'A1', exact: true })
	await firstCell.fill('21')
	await firstCell.press('Enter')
	const secondCell = inputs.getByRole('textbox', { name: 'A2', exact: true })
	await expect(secondCell).toBeFocused()
	await secondCell.press('Shift+Enter')
	await expect(firstCell).toBeFocused()
	await firstCell.press('ArrowRight')
	const nextCell = inputs.getByRole('textbox', { name: 'B1', exact: true })
	await expect(nextCell).toBeFocused()
	const selectedAddress = page.getByRole('textbox', { name: 'Cell address' })
	await nextCell.press('Control+a')
	await expect(selectedAddress).toHaveValue('A1:L24')
	await expect(nextCell).toBeFocused()
	await nextCell.press('Escape')
	await inputs
		.getByRole('button', { name: 'Select entire sheet', exact: true })
		.click()
	await expect(selectedAddress).toHaveValue('A1:L24')
	await expect(nextCell).toBeFocused()
	await nextCell.press('Escape')

	await nextCell.press('Shift+Space')
	await expect(selectedAddress).toHaveValue('A1:L1')
	await expect(nextCell).toBeFocused()
	await nextCell.press('Escape')
	await nextCell.press('Control+Space')
	await expect(selectedAddress).toHaveValue('B1:B24')
	await expect(nextCell).toBeFocused()
	await nextCell.press('Escape')

	await inputs
		.getByRole('button', { name: 'Select column B', exact: true })
		.click()
	await inputs
		.getByRole('button', { name: 'Select column C', exact: true })
		.click({ modifiers: ['Shift'] })
	await expect(selectedAddress).toHaveValue('B1:C24')
	await inputs
		.getByRole('button', { name: 'Select row 2', exact: true })
		.click()
	await expect(selectedAddress).toHaveValue('A2:L2')
	await nextCell.focus()

	await nextCell.press('Shift+ArrowDown')
	await expect(
		inputs.getByRole('textbox', { name: 'B2', exact: true }),
	).toBeFocused()
	await expect(page.getByRole('textbox', { name: 'Cell address' })).toHaveValue(
		'B1:B2',
	)
	await firstCell.click()
	await firstCell.press('F2')
	await firstCell.press('ArrowRight')
	await expect(firstCell).toBeFocused()
	await firstCell.fill('discard this draft')
	await expect(firstCell).toHaveValue('discard this draft')
	await firstCell.press('Escape')
	await expect(firstCell).toHaveValue('21')
	const pasteTarget = inputs.getByRole('textbox', { name: 'C2', exact: true })
	await pasteTarget.focus()
	await pasteTarget.evaluate((element) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData('text/plain', 'north\tsouth\r\neast\twest')
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(
		inputs.getByRole('textbox', { name: 'D3', exact: true }),
	).toHaveValue('west')

	await pasteTarget.press('Control+Shift+ArrowRight')
	const dataEdge = inputs.getByRole('textbox', { name: 'D2', exact: true })
	await expect(dataEdge).toBeFocused()
	await expect(page.getByRole('textbox', { name: 'Cell address' })).toHaveValue(
		'C2:D2',
	)
	await dataEdge.press('Control+ArrowDown')
	await expect(
		inputs.getByRole('textbox', { name: 'D3', exact: true }),
	).toBeFocused()
	await expect(page.getByRole('textbox', { name: 'Cell address' })).toHaveValue(
		'D3',
	)

	const regionCell = inputs.getByRole('textbox', { name: 'D3', exact: true })
	await regionCell.press('Control+Shift+8')
	await expect(page.getByRole('textbox', { name: 'Cell address' })).toHaveValue(
		'C2:D3',
	)
	await expect(regionCell).toBeFocused()
	await page.keyboard.press('Control+Backspace')
	await expect(page.getByRole('textbox', { name: 'Cell address' })).toHaveValue(
		'C2:D3',
	)
	await expect(regionCell).toBeFocused()
	await regionCell.press('Escape')

	await page.keyboard.press('Shift+Home')
	await expect(
		inputs.getByRole('textbox', { name: 'A3', exact: true }),
	).toBeFocused()
	await expect(page.getByRole('textbox', { name: 'Cell address' })).toHaveValue(
		'A3:D3',
	)
	await page.keyboard.press('End')
	await expect(
		inputs.getByRole('textbox', { name: 'L3', exact: true }),
	).toBeFocused()
	await page.keyboard.press('Control+End')
	await expect(
		inputs.getByRole('textbox', { name: 'L24', exact: true }),
	).toBeFocused()
	const sheetPanel = page.getByRole('tabpanel')
	await sheetPanel.evaluate((panel) => {
		panel.scrollLeft = 0
	})
	await page.keyboard.press('Control+Backspace')
	await expect
		.poll(() => sheetPanel.evaluate((panel) => panel.scrollLeft))
		.toBeGreaterThan(0)
	await page.keyboard.press('Control+Home')
	await expect(firstCell).toBeFocused()

	await pasteTarget.click()
	const rangeEnd = inputs.getByRole('textbox', { name: 'D3', exact: true })
	await rangeEnd.click({ modifiers: ['Shift'] })
	await expect(rangeEnd).toBeFocused()
	const middleCell = inputs.getByRole('textbox', { name: 'D2', exact: true })
	const cellBackground = () =>
		middleCell.evaluate(
			(input) => getComputedStyle(input.closest('td')!).backgroundColor,
		)
	const selectedBackground = await cellBackground()
	const copiedRange = await rangeEnd.evaluate((element) => {
		const clipboardData = new DataTransfer()
		element.dispatchEvent(
			new ClipboardEvent('copy', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
		return clipboardData.getData('text/plain')
	})
	expect(copiedRange).toBe('north\tsouth\r\neast\twest')
	await rangeEnd.press('Escape')
	await expect.poll(cellBackground).not.toBe(selectedBackground)

	const clearStart = inputs.getByRole('textbox', { name: 'E2', exact: true })
	const clearEnd = inputs.getByRole('textbox', { name: 'F2', exact: true })
	await clearStart.fill('clear first')
	await clearEnd.fill('clear second')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('E3:H4')
	await address.press('Enter')
	const repeatedPaste = inputs.getByRole('textbox', { name: 'H4', exact: true })
	await repeatedPaste.evaluate((element) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData('text/plain', 'one\t00002')
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(
		inputs.getByRole('textbox', { name: 'E3', exact: true }),
	).toHaveValue('one')
	await expect(repeatedPaste).toHaveValue('00002')
	await repeatedPaste.click()
	await page.getByRole('button', { name: 'Number format', exact: true }).click()
	await expect(
		page.getByRole('menuitemradio', { name: 'Plain text', exact: true }),
	).toHaveAttribute('aria-checked', 'true')
	await page.keyboard.press('Escape')
	await repeatedPaste.press('Control+z')
	await expect(repeatedPaste).toHaveValue('')
	await page.keyboard.press('Control+g')
	await expect(address).toBeFocused()
	await address.fill('Z99')
	await address.press('Enter')
	await expect(
		page
			.getByRole('alert')
			.filter({ hasText: 'That address is outside this sheet.' }),
	).toBeVisible()
	await address.fill('f2:e2')
	await address.press('Enter')
	await expect(clearStart).toBeFocused()
	await expect(address).toHaveValue('E2:F2')
	await clearStart.press('Delete')
	await expect(clearStart).toHaveValue('')
	await expect(clearEnd).toHaveValue('')
	await expect(firstCell).toHaveValue('21')
	await firstCell.focus()
	await firstCell.press('Control+/')
	const shortcutHelp = page.getByRole('dialog', {
		name: 'Workbook keyboard shortcuts',
	})
	await expect(
		shortcutHelp.getByText('Scientific', { exact: true }),
	).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(shortcutHelp).toBeHidden()
	await expect(firstCell).toBeFocused()
	await firstCell.press('Control+f')
	const find = page.getByRole('searchbox', { name: 'Find cells' })
	await expect(find).toBeFocused()
	await find.fill('E')
	await expect(
		page.getByRole('status').filter({ hasText: '1 of 2' }),
	).toBeVisible()
	await find.press('Enter')
	await expect(
		page.getByRole('status').filter({ hasText: '2 of 2' }),
	).toBeVisible()
	await page
		.getByRole('button', { name: 'Close find', exact: true })
		.press('Escape')
	await expect(find).toHaveCount(0)
	await expect(rangeEnd).toBeFocused()
	await rangeEnd.press('Meta+Shift+h')
	await expect(find).toBeFocused()
	const replacement = page.getByRole('textbox', {
		name: 'Replace with',
		exact: true,
	})
	const matchCase = page.getByRole('button', {
		name: 'Match case',
		exact: true,
	})
	await matchCase.click()
	await expect(page.getByText('No matches', { exact: true })).toBeVisible()
	await matchCase.click()
	const entireCell = page.getByRole('button', {
		name: 'Match entire cell',
		exact: true,
	})
	await entireCell.click()
	await expect(page.getByText('No matches', { exact: true })).toBeVisible()
	await find.fill('west')
	await expect(
		page.getByRole('status').filter({ hasText: '1 of 1' }),
	).toBeVisible()
	await entireCell.click()
	await find.fill('E')
	await replacement.fill('$&')
	await page.getByRole('button', { name: 'Replace all', exact: true }).click()
	await expect(rangeEnd).toHaveValue('w$&st')
	await expect(
		inputs.getByRole('textbox', { name: 'C3', exact: true }),
	).toHaveValue('$&ast')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(rangeEnd).toHaveValue('west')
	await address.fill('D3:D4')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Search selected range', exact: true })
		.click()
	await expect(
		page.getByRole('status').filter({ hasText: '1 of 1' }),
	).toBeVisible()
	await replacement.fill('X')
	await page.getByRole('button', { name: 'Replace all', exact: true }).click()
	await expect(rangeEnd).toHaveValue('wXst')
	await expect(
		inputs.getByRole('textbox', { name: 'C3', exact: true }),
	).toHaveValue('east')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(rangeEnd).toHaveValue('west')
	await page.getByRole('button', { name: 'Close find', exact: true }).click()
	await address.fill('C2:D3')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Sort range', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Ascending', exact: true }).click()
	await expect(pasteTarget).toHaveValue('east')
	await expect(middleCell).toHaveValue('west')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(pasteTarget).toHaveValue('north')
	await expect(rangeEnd).toHaveValue('west')

	await address.fill('C2:D3')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Filter rows', exact: true }).click()
	const filter = page.getByRole('searchbox', {
		name: 'Filter text',
		exact: true,
	})
	await expect(filter).toBeFocused()
	await filter.fill('east')
	await expect(pasteTarget).toBeHidden()
	await expect(rangeEnd).toBeVisible()
	await expect(page.getByRole('status', { name: 'Visible rows' })).toHaveText(
		'1 of 2',
	)
	await address.fill('C2:D3')
	await address.press('Enter')
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await rangeEnd.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Copy visible values', exact: true })
		.click()
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe('east\twest')

	const aboveFilter = inputs.getByRole('textbox', { name: 'C1', exact: true })
	await aboveFilter.focus()
	await aboveFilter.press('ArrowDown')
	await expect(
		inputs.getByRole('textbox', { name: 'C3', exact: true }),
	).toBeFocused()
	const filterCondition = page.getByRole('button', {
		name: 'Filter condition',
		exact: true,
	})
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Is exactly', exact: true })
		.click()
	await filter.fill('EAS')
	await expect(rangeEnd).toBeHidden()
	await filter.fill('EAST')
	await expect(rangeEnd).toBeVisible()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Is blank', exact: true })
		.click()
	await expect(filter).toHaveCount(0)
	await expect(rangeEnd).toBeHidden()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Is not blank', exact: true })
		.click()
	await expect(pasteTarget).toBeVisible()
	await expect(rangeEnd).toBeVisible()

	await rangeEnd.press('Control+Alt+r')
	await expect(
		page.getByRole('button', { name: 'Filter column', exact: true }),
	).toHaveText('Column D')
	await expect(filter).toBeFocused()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Contains', exact: true })
		.click()
	await filter.fill('west')
	await expect(pasteTarget).toBeHidden()
	await expect(rangeEnd).toBeVisible()

	await expect(
		page.getByRole('button', {
			name: 'Edit filter for column D, filter active',
			exact: true,
		}),
	).toBeVisible()
	await page.getByRole('button', { name: /^Edit filter for column C/ }).click()
	await expect(
		page.getByRole('button', { name: 'Filter column', exact: true }),
	).toHaveText('Column C')
	await expect(rangeEnd).toBeVisible()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Is exactly', exact: true })
		.click()
	await filter.fill('north')
	await expect(pasteTarget).toBeHidden()
	await expect(rangeEnd).toBeHidden()
	await filterCondition.click()
	await page
		.getByRole('menuitem', { name: 'Clear column filter', exact: true })
		.click()
	await expect(rangeEnd).toBeVisible()
	await expect(pasteTarget).toBeHidden()

	const filterByValue = page.getByRole('button', {
		name: 'Filter by value',
		exact: true,
	})
	await filterByValue.click()
	const valueFilter = page.getByRole('dialog', {
		name: 'Filter by value',
		exact: true,
	})
	const valueSearch = valueFilter.getByRole('searchbox')
	await valueSearch.fill('east')
	const eastValue = valueFilter.getByRole('checkbox', {
		name: 'east',
		exact: true,
	})
	await expect(valueFilter.getByRole('checkbox')).toHaveCount(1)
	await expect(eastValue).toBeChecked()
	await valueFilter
		.getByRole('button', { name: 'Clear matching', exact: true })
		.click()
	await expect(eastValue).not.toBeChecked()
	await expect(rangeEnd).toBeHidden()
	await valueSearch.clear()
	await valueFilter
		.getByRole('button', { name: 'Select all values', exact: true })
		.click()
	await expect(rangeEnd).toBeVisible()
	await expect(pasteTarget).toBeHidden()
	await page.keyboard.press('Escape')

	await page.getByRole('button', { name: 'Close filter', exact: true }).click()
	await expect(pasteTarget).toHaveValue('north')
	await firstCell.click()
	const formatMenu = page.getByRole('button', {
		name: 'Number format',
		exact: true,
	})
	await formatMenu.click()
	await page.getByRole('menuitemradio', { name: 'Number', exact: true }).click()
	await expect(firstCell).toHaveValue('21.00')
	const undo = page.getByRole('button', { name: 'Undo', exact: true })
	const redo = page.getByRole('button', { name: 'Redo', exact: true })

	await undo.click()
	await expect(firstCell).toHaveValue('21')
	await redo.click()
	await expect(firstCell).toHaveValue('21.00')
	await firstCell.click()
	await firstCell.press('Control+z')
	await expect(firstCell).toHaveValue('21')
	await firstCell.press('Control+Shift+z')
	await expect(firstCell).toHaveValue('21.00')
	await firstCell.press('Meta+z')
	await expect(firstCell).toHaveValue('21')
	await firstCell.press('Meta+y')
	await expect(firstCell).toHaveValue('21.00')
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('21')

	await address.fill('A1:A2')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Filter rows', exact: true }).click()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Greater than', exact: true })
		.click()
	await filter.fill('20')
	await expect(firstCell).toBeVisible()
	await expect(secondCell).toBeHidden()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Less than', exact: true })
		.click()
	await expect(firstCell).toBeHidden()
	await expect(secondCell).toBeHidden()
	await page.getByRole('button', { name: 'Close filter', exact: true }).click()

	await address.fill('A1:B1')
	await address.press('Enter')
	const summary = page.getByRole('button', { name: /^Selection summary,/ })
	await expect(summary).toHaveText('Sum 21')
	await page.keyboard.press('Alt+Shift+q')
	await expect(
		page.getByRole('menuitemradio', { name: 'Count 1', exact: true }),
	).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(
		page.getByRole('menu', { name: 'Selection summary' }),
	).toBeHidden()
	await expect(page).toHaveURL(/\?file=/)
	await expect(summary).toBeFocused()
	await page.keyboard.press('Alt+Shift+q')
	await page
		.getByRole('menuitemradio', { name: 'Average 21', exact: true })
		.click()
	await expect(summary).toHaveText('Average 21')
	await page.getByRole('button', { name: 'Bold', exact: true }).click()
	await expect(firstCell).toHaveCSS('font-weight', '700')
	await page
		.getByRole('button', { name: 'Horizontal alignment', exact: true })
		.click()
	await page.getByRole('menuitemradio', { name: 'Right', exact: true }).click()
	await address.fill('A1:B1')
	await address.press('Enter')
	await page.keyboard.press('Control+Shift+e')
	await expect(firstCell).toHaveCSS('text-align', 'center')
	await expect(nextCell).toHaveCSS('text-align', 'center')
	await page.keyboard.press('Control+Shift+l')
	await expect(firstCell).toHaveCSS('text-align', 'left')
	await expect(nextCell).toHaveCSS('text-align', 'left')
	await page.keyboard.press('Control+Shift+r')
	await expect(firstCell).toHaveCSS('text-align', 'right')
	await expect(nextCell).toHaveCSS('text-align', 'right')

	await nextCell.focus()
	await nextCell.press('Control+i')
	await expect(nextCell).toHaveCSS('font-style', 'italic')
	await nextCell.press('Control+u')
	await expect(nextCell).toHaveCSS('text-decoration-line', 'underline')
	await nextCell.press('Alt+Shift+Digit5')
	await expect(nextCell).toHaveCSS(
		'text-decoration-line',
		'underline line-through',
	)
	await address.fill('A1:B1')
	await address.press('Enter')
	await formatMenu.click()
	await page
		.getByRole('menuitem', { name: 'Clear formatting', exact: true })
		.click()
	await expect(firstCell).toHaveValue('21')
	await expect(firstCell).not.toHaveCSS('font-weight', '700')
	await expect(nextCell).not.toHaveCSS('font-style', 'italic')
	await expect(nextCell).toHaveCSS('text-decoration-line', 'none')
	await expect(firstCell).not.toHaveCSS('text-align', 'right')
	await undo.click()
	await expect(firstCell).toHaveValue('21.00')
	await expect(firstCell).toHaveCSS('font-weight', '700')
	await expect(nextCell).toHaveCSS('font-style', 'italic')
	await expect(firstCell).toHaveCSS('text-align', 'right')

	await firstCell.press('Control+Shift+Digit6')
	await expect(firstCell).toHaveValue('2.10E+01')
	await undo.click()
	await expect(firstCell).toHaveValue('21.00')

	const insertCells = page.getByRole('button', {
		name: 'Insert cells',
		exact: true,
	})
	await insertCells.click()
	await page
		.getByRole('menuitem', { name: 'Add row at bottom', exact: true })
		.click()
	await insertCells.click()
	await page
		.getByRole('menuitem', { name: 'Add column at right', exact: true })
		.click()
	const appendedCell = inputs.getByRole('textbox', { name: 'M25', exact: true })
	await expect(appendedCell).toBeVisible()
	await undo.click()
	await expect(appendedCell).toHaveCount(0)
	await undo.click()
	await expect(
		inputs.getByRole('textbox', { name: 'L25', exact: true }),
	).toHaveCount(0)
	await redo.click()
	await redo.click()
	await expect(appendedCell).toBeVisible()
	await appendedCell.fill('new edge')
	await appendedCell.press('Enter')
	await expect(appendedCell).toHaveValue('new edge')
	await appendedCell.press('Control+Alt+Equal')
	await expect(insertCells).toHaveAttribute('aria-expanded', 'true')
	await page.getByRole('menuitem', { name: 'Add multiple rows…' }).click()
	const addRows = page.getByRole('dialog', { name: 'Add rows at bottom' })
	await addRows
		.getByRole('spinbutton', { name: 'Number of rows to add' })
		.fill('3')
	await addRows.getByRole('button', { name: 'Add rows', exact: true }).click()
	const lastAddedRow = inputs.getByRole('textbox', { name: 'A28', exact: true })
	await expect(lastAddedRow).toBeVisible()
	await undo.click()
	await expect(lastAddedRow).toHaveCount(0)
	await expect(appendedCell).toHaveValue('new edge')
	const freezeMenu = page.getByRole('button', {
		name: 'Freeze rows and columns',
		exact: true,
	})
	await freezeMenu.click()
	const freezeRow = page.getByRole('menuitemcheckbox', {
		name: '2 rows',
		exact: true,
	})
	const freezeColumn = page.getByRole('menuitemcheckbox', {
		name: '2 columns',
		exact: true,
	})
	await freezeRow.click()
	await freezeColumn.click()
	await expect(freezeRow).toBeChecked()
	await expect(freezeColumn).toBeChecked()
	await page.keyboard.press('Escape')
	await undo.click()
	await freezeMenu.click()
	await expect(freezeRow).toBeChecked()
	await expect(freezeColumn).not.toBeChecked()
	await page.keyboard.press('Escape')
	await redo.click()
	const frozen = await inputs
		.getByRole('textbox', { name: 'B2', exact: true })
		.evaluate((input) => {
			const scroller = input.closest('[role="tabpanel"]')!
			scroller.scrollTo(0, 0)
			const before = input.getBoundingClientRect()
			scroller.scrollTo(160, 100)
			const after = input.getBoundingClientRect()
			const result = {
				x: scroller.scrollLeft,
				y: scroller.scrollTop,
				dx: after.x - before.x,
				dy: after.y - before.y,
			}
			scroller.scrollTo(0, 0)
			return result
		})
	expect(frozen.x).toBeGreaterThan(0)
	expect(frozen.y).toBeGreaterThan(0)
	expect(Math.abs(frozen.dx)).toBeLessThanOrEqual(1)
	expect(Math.abs(frozen.dy)).toBeLessThanOrEqual(1)
	const cellBehindFreeze = inputs.getByRole('textbox', {
		name: 'C3',
		exact: true,
	})
	await cellBehindFreeze.focus()
	await cellBehindFreeze.evaluate((input) => {
		input.closest('[role="tabpanel"]')!.scrollTo(160, 100)
	})
	const visiblePastFreeze = () =>
		cellBehindFreeze.evaluate((input) => {
			const scroller = input.closest('[role="tabpanel"]')!
			const frozen = scroller
				.querySelector('[data-workbook-cell="B2"]')!
				.getBoundingClientRect()
			const cell = input.closest('td')!.getBoundingClientRect()
			return cell.left >= frozen.right - 1 && cell.top >= frozen.bottom - 1
		})
	await expect.poll(visiblePastFreeze).toBe(false)
	await page.keyboard.press('Control+Backspace')
	await expect.poll(visiblePastFreeze).toBe(true)
	await expect(cellBehindFreeze).toBeFocused()
	await firstCell.focus()
	await page.getByRole('button', { name: 'Text color', exact: true }).click()
	await page
		.getByRole('menuitemradio', { name: 'Pale amber', exact: true })
		.click()
	await page.getByRole('button', { name: 'Fill color', exact: true }).click()
	await page
		.getByRole('menu', { name: 'Fill color', exact: true })
		.getByRole('menuitemradio', { name: 'Blue', exact: true })
		.click()
	await page.getByRole('button', { name: 'Borders', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Outside borders', exact: true })
		.click()
	await page.getByRole('button', { name: 'Sheet options', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Hide gridlines', exact: true })
		.click()
	const gridCell = inputs.locator('[data-workbook-cell="A1"]')
	await expect(gridCell).toHaveCSS('border-bottom-color', 'rgba(0, 0, 0, 0)')
	await expect(gridCell).not.toHaveCSS('box-shadow', 'none')
	const frozenDownload = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Export Excel', exact: true })
		.click()
	const { default: JSZip } = await import('jszip')
	const downloadedWorkbook = await frozenDownload
	expect(downloadedWorkbook.suggestedFilename()).toBe('Untitled workbook.xlsx')
	const frozenArchive = await JSZip.loadAsync(
		await readFile(await downloadedWorkbook.path()),
	)
	expect(
		await frozenArchive.file('docProps/core.xml')!.async('string'),
	).toContain('<dc:title>Untitled workbook</dc:title>')
	const xlsxStyles = await frozenArchive.file('xl/styles.xml')!.async('string')
	expect(xlsxStyles).toContain('<alignment horizontal="right"/>')
	expect(xlsxStyles).toMatch(/<font>[^]*?<b\/>[^]*?<\/font>/)
	expect(xlsxStyles).toContain('<color rgb="FFFEF3C7"/>')
	expect(xlsxStyles).toContain('<fgColor rgb="FF1D4ED8"/>')
	expect(xlsxStyles).toContain('<top style="thin"><color auto="1"/></top>')
	await undo.click()
	await expect(gridCell).not.toHaveCSS(
		'border-bottom-color',
		'rgba(0, 0, 0, 0)',
	)
	await undo.click()
	await undo.click()
	await undo.click()
	expect(
		await frozenArchive.file('xl/worksheets/sheet1.xml')!.async('string'),
	).toContain('<sheetView showGridLines="0"')
	expect(
		await frozenArchive.file('xl/worksheets/sheet1.xml')!.async('string'),
	).toContain(
		'<pane xSplit="2" ySplit="2" topLeftCell="C3" activePane="bottomRight" state="frozen"/>',
	)

	const formulaBar = page.getByLabel('Cell value or formula', { exact: true })
	const arrayFormula = inputs.getByRole('textbox', { name: 'K20', exact: true })
	const spilledCell = inputs.getByRole('textbox', { name: 'L21', exact: true })
	await arrayFormula.fill('=SEQUENCE(2,2)')
	await arrayFormula.press('Enter')
	await expect(spilledCell).toHaveValue('4')
	const showFormulas = page.getByRole('button', {
		name: 'Show formulas',
		exact: true,
	})
	await showFormulas.click()
	await expect(arrayFormula).toHaveValue('=SEQUENCE(2,2)')
	await expect(spilledCell).toHaveValue('4')
	await arrayFormula.press('Control+Backquote')
	await expect(arrayFormula).toHaveValue('1')
	await spilledCell.press('Control+f')
	await entireCell.click()
	await find.fill('4')
	await expect(
		page.getByRole('status').filter({ hasText: '1 of 1' }),
	).toBeVisible()
	await find.press('Escape')
	await expect(spilledCell).toBeFocused()
	await spilledCell.press('Control+f')
	await entireCell.click()
	await find.fill('SEQUENCE(2,2)')
	await expect(page.getByText('No matches', { exact: true })).toBeVisible()
	await page
		.getByRole('button', { name: 'Find and replace', exact: true })
		.click()
	await page
		.getByRole('button', { name: 'Search within formulas', exact: true })
		.click()
	await expect(
		page.getByRole('status').filter({ hasText: '1 of 1' }),
	).toBeVisible()
	await replacement.fill('SEQUENCE(2,3)')
	await page.getByRole('button', { name: 'Replace all', exact: true }).click()
	await expect(spilledCell).toHaveValue('5')
	await undo.click()
	await expect(spilledCell).toHaveValue('4')
	await page.getByRole('button', { name: 'Close find', exact: true }).click()
	await spilledCell.fill('Occupied')
	await spilledCell.press('Enter')
	await expect(arrayFormula).toHaveValue(/^#(SPILL|REF)!/)
	await expect(arrayFormula).toHaveAccessibleDescription(
		'Clear L21 to make room for this result.',
	)
	const spillIssue = inputs.getByRole('button', {
		name: 'Formula error on K20',
		exact: true,
	})
	await spillIssue.hover()
	await expect(
		page.getByText('Clear L21 to make room for this result.', { exact: true }),
	).toBeVisible()
	await expect(spilledCell).toHaveValue('Occupied')
	await spilledCell.fill('')
	await spilledCell.press('Enter')
	await expect(spilledCell).toHaveValue('4')
	await expect(spillIssue).toHaveCount(0)

	const pasteArraySelection = async (
		selection: string,
		source: string,
		destination: string,
	) => {
		await address.fill(selection)
		await address.press('Enter')
		await inputs
			.getByRole('textbox', { name: source, exact: true })
			.evaluate((element, destination) => {
				const clipboardData = new DataTransfer()
				element.dispatchEvent(
					new ClipboardEvent('copy', {
						clipboardData,
						bubbles: true,
						cancelable: true,
					}),
				)
				const target = element
					.closest('table')
					?.querySelector<HTMLInputElement>(
						'input[aria-label="' + destination + '"]',
					)
				if (!target) throw new Error('Pasted cell is missing.')
				target.focus()
				target.dispatchEvent(
					new ClipboardEvent('paste', {
						clipboardData,
						bubbles: true,
						cancelable: true,
					}),
				)
			}, destination)
	}
	await pasteArraySelection('L21', 'L21', 'D23')
	await expect(formulaBar).toHaveValue('4')
	await pasteArraySelection('K20:L21', 'K20', 'J24')
	await expect(formulaBar).toHaveValue('=SEQUENCE(2,2)')
	await expect(
		inputs.getByRole('textbox', { name: 'K25', exact: true }),
	).toHaveValue('4')

	await address.fill('A1:A2')
	await address.press('Enter')
	const chartMenu = page.getByRole('button', { name: 'Charts', exact: true })
	await chartMenu.click()
	await page
		.getByRole('menuitem', { name: 'Add column chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', {
		name: 'Column chart · A1:A2',
		exact: true,
	})
	await expect(chart).toBeVisible()
	await expect(chart.locator('svg').first()).toBeVisible()
	await chart.getByRole('button', { name: 'Close', exact: true }).click()
	const savedChart = page.getByRole('menuitem', {
		name: 'Column chart · A1:A2',
		exact: true,
	})
	await undo.click()
	await chartMenu.click()
	await expect(savedChart).toHaveCount(0)
	await chartMenu.click()
	await redo.click()
	await chartMenu.click()
	await expect(savedChart).toBeVisible()
	await chartMenu.click()
	await address.fill('A1:A2')
	await address.press('Enter')
	await chartMenu.click()
	await page
		.getByRole('menuitem', { name: 'Add histogram', exact: true })
		.click()
	const histogram = page.getByRole('dialog', {
		name: 'Histogram · A1:A2',
		exact: true,
	})
	await expect(histogram.locator('svg').first()).toBeVisible()
	await histogram
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await histogram.getByLabel('Bucket size', { exact: true }).fill('10')
	await histogram
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await histogram
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await expect(
		histogram.getByLabel('Bucket size', { exact: true }),
	).toHaveValue('10')
	await histogram.getByRole('button', { name: 'Close', exact: true }).click()
	await address.fill('A1:A2')
	await address.press('Enter')
	await chartMenu.click()
	await page
		.getByRole('menuitem', { name: 'Add line chart', exact: true })
		.click()
	const lineChart = page.getByRole('dialog', {
		name: 'Line chart · A1:A2',
		exact: true,
	})
	await expect(lineChart.locator('svg').first()).toBeVisible()
	await lineChart.getByRole('button', { name: 'Close', exact: true }).click()
	await address.fill('A1:A2')
	await address.press('Enter')
	await chartMenu.click()
	await page
		.getByRole('menuitem', { name: 'Add doughnut chart', exact: true })
		.click()
	const doughnutChart = page.getByRole('dialog', {
		name: 'Doughnut chart · A1:A2',
		exact: true,
	})
	await expect(doughnutChart.locator('svg').first()).toBeVisible()
	await expect(doughnutChart.getByText('Total', { exact: true })).toBeVisible()
	await doughnutChart
		.getByRole('button', { name: 'Close', exact: true })
		.click()
	await address.fill('A1:A2')
	await address.press('Enter')
	await chartMenu.click()
	await page
		.getByRole('menuitem', { name: 'Add pie chart', exact: true })
		.click()
	const pieChart = page.getByRole('dialog', {
		name: 'Pie chart · A1:A2',
		exact: true,
	})
	await expect(pieChart.locator('svg').first()).toBeVisible()
	await expect(pieChart.getByRole('listitem').first()).toContainText('%')
	await expect(pieChart.getByText('Total', { exact: true })).toHaveCount(0)
	await pieChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await pieChart
		.getByRole('combobox', { name: 'Slice labels', exact: true })
		.click()
	await page.getByRole('option', { name: 'Percentage', exact: true }).click()
	await pieChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	const pieLabels = pieChart.locator('g.ts-chart__radial-text text')
	await expect(pieLabels.first()).toHaveText(/\d+%/)
	await expect(pieLabels.first()).toBeVisible()
	await pieChart.getByRole('button', { name: 'Close', exact: true }).click()

	await address.fill('K20:L21')
	await address.press('Enter')
	await chartMenu.click()
	await page
		.getByRole('menuitem', { name: 'Add scatter chart', exact: true })
		.click()
	const scatterChart = page.getByRole('dialog', {
		name: 'Scatter chart · K20:L21',
		exact: true,
	})
	await expect(scatterChart.locator('svg').first()).toBeVisible()
	await expect(scatterChart.getByRole('listitem')).toHaveText('L')
	await scatterChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await scatterChart
		.getByRole('spinbutton', { name: 'X-axis minimum' })
		.fill('0')
	await scatterChart
		.getByRole('spinbutton', { name: 'X-axis maximum' })
		.fill('10')
	await scatterChart
		.getByRole('checkbox', { name: 'Show trendline', exact: true })
		.check()
	await scatterChart
		.getByRole('checkbox', { name: 'Show data labels', exact: true })
		.check()
	await scatterChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(
		scatterChart.locator('svg [stroke-dasharray="5 4"]'),
	).toHaveCount(1)
	await expect(
		scatterChart.locator('svg.ts-chart').getByText('10', { exact: true }),
	).toBeVisible()
	await expect(scatterChart.locator('g.ts-chart__text text')).toHaveText([
		'2',
		'4',
	])
	await scatterChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await expect(
		scatterChart.getByRole('spinbutton', { name: 'X-axis maximum' }),
	).toHaveValue('10')
	await expect(
		scatterChart.getByRole('checkbox', { name: 'Show trendline' }),
	).toBeChecked()
	await scatterChart
		.getByRole('textbox', { name: 'Chart title', exact: true })
		.fill('Formula comparison')
	await scatterChart
		.getByRole('checkbox', { name: 'Use first row as headers', exact: true })
		.check()
	const chartRange = scatterChart.getByRole('textbox', {
		name: 'Data range',
		exact: true,
	})
	await chartRange.fill('Z100:AA101')
	await scatterChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(scatterChart.getByRole('alert')).toHaveText(
		'Choose a range on this sheet.',
	)
	await chartRange.fill('J24:K25')
	await scatterChart
		.getByRole('combobox', { name: 'Chart type', exact: true })
		.click()
	await page.getByRole('option', { name: 'Line chart', exact: true }).click()
	await scatterChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	const renamedChart = page.getByRole('dialog', {
		name: 'Formula comparison',
		exact: true,
	})
	await expect(renamedChart.locator('svg').first()).toBeVisible()
	await expect(renamedChart.locator('g.ts-chart__text text')).toHaveText(['4'])
	await renamedChart.getByRole('button', { name: 'Close', exact: true }).click()

	await address.fill('A1:A2')
	await address.press('Enter')
	await address.fill('Launch_Total')
	await address.press('Enter')
	const namedRanges = page.getByRole('button', {
		name: 'Named ranges',
		exact: true,
	})
	const manageRanges = page.getByRole('menuitem', {
		name: 'Manage named ranges',
		exact: true,
	})
	const rangeDialog = page.getByRole('dialog', {
		name: 'Manage named ranges',
		exact: true,
	})
	await namedRanges.click()
	await manageRanges.click()
	const rangeAddress = rangeDialog.getByRole('textbox', { name: 'Cell range' })
	await expect(rangeAddress).toHaveValue('A1:A2')
	await rangeAddress.fill('B1')
	await rangeDialog.getByRole('button', { name: 'Save range' }).click()
	await expect(rangeDialog).toBeHidden()
	await namedRanges.click()
	await manageRanges.click()
	await expect(rangeAddress).toHaveValue('B1')
	await rangeDialog.getByRole('button', { name: 'Remove range' }).click()
	await expect(namedRanges).toBeHidden()
	await firstCell.press('Control+z')
	await expect(namedRanges).toBeVisible()
	await firstCell.press('Control+z')
	await namedRanges.click()
	await manageRanges.click()
	await expect(rangeAddress).toHaveValue('A1:A2')
	await page.keyboard.press('Escape')
	await expect(rangeDialog).toBeHidden()

	await address.fill('A1:A2')
	await address.press('Enter')
	const conditionalMenu = page.getByRole('button', {
		name: 'Conditional formatting',
		exact: true,
	})
	await conditionalMenu.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const ruleDialog = page.getByRole('dialog', {
		name: 'Conditional formatting · A1:A2',
		exact: true,
	})
	await expect(ruleDialog).toBeVisible()
	await page.keyboard.press('ControlOrMeta+k')
	await expect(
		page.locator('dialog[aria-label="Search and commands"][open]'),
	).toHaveCount(0)
	await ruleDialog
		.getByRole('combobox', { name: 'Condition', exact: true })
		.click()
	await page.getByRole('option', { name: 'Is between', exact: true }).click()
	await ruleDialog
		.getByRole('textbox', { name: 'Minimum value', exact: true })
		.fill('20')
	await ruleDialog
		.getByRole('textbox', { name: 'Maximum value', exact: true })
		.fill('19')
	await expect(
		ruleDialog.getByRole('button', { name: 'Save rule', exact: true }),
	).toBeDisabled()
	await ruleDialog
		.getByRole('textbox', { name: 'Maximum value', exact: true })
		.fill('21')
	await ruleDialog.getByRole('button', { name: 'red', exact: true }).click()
	await ruleDialog
		.getByRole('button', { name: 'Text color', exact: true })
		.click()
	await page.getByRole('menuitemradio', { name: 'Blue', exact: true }).click()
	await ruleDialog
		.getByRole('button', { name: 'Save rule', exact: true })
		.click()
	await nextCell.focus()
	const firstBackground = () =>
		firstCell.evaluate(
			(input) => getComputedStyle(input.closest('td')!).backgroundColor,
		)
	const normalBackground = await secondCell.evaluate(
		(input) => getComputedStyle(input.closest('td')!).backgroundColor,
	)
	await expect.poll(firstBackground).not.toBe(normalBackground)
	await expect(firstCell).toHaveCSS('color', 'rgb(29, 78, 216)')
	await firstCell.fill('19')
	await firstCell.press('Enter')
	await expect.poll(firstBackground).toBe(normalBackground)
	await undo.click()
	await expect(firstCell).toHaveValue('21.00')
	await expect.poll(firstBackground).not.toBe(normalBackground)
	await conditionalMenu.click()
	await page
		.getByRole('menuitem', {
			name: 'A1:A2 · Is between 20 and 21',
			exact: true,
		})
		.click()
	const appliesTo = ruleDialog.getByRole('textbox', {
		name: 'Apply to range',
		exact: true,
	})
	await appliesTo.fill('ZZ999')
	await expect(
		ruleDialog.getByRole('button', { name: 'Save rule', exact: true }),
	).toBeDisabled()
	await appliesTo.fill('A1')
	await ruleDialog
		.getByRole('button', { name: 'Save rule', exact: true })
		.click()

	const originalRuleColor = await firstBackground()
	await firstCell.focus()
	await conditionalMenu.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const singleRule = page.getByRole('dialog', {
		name: 'Conditional formatting · A1',
		exact: true,
	})
	await singleRule
		.getByRole('combobox', { name: 'Condition', exact: true })
		.click()
	await page.getByRole('option', { name: 'Is not empty', exact: true }).click()
	await singleRule
		.getByRole('button', { name: 'Save rule', exact: true })
		.click()
	await expect.poll(firstBackground).not.toBe(originalRuleColor)
	await conditionalMenu.click()
	await page
		.getByRole('menuitem', { name: 'A1 · Is between 20 and 21', exact: true })
		.click()
	await singleRule
		.getByRole('combobox', { name: 'Rule priority', exact: true })
		.click()
	await page.getByRole('option', { name: 'Move to top', exact: true }).click()
	await singleRule
		.getByRole('button', { name: 'Save rule', exact: true })
		.click()
	await expect.poll(firstBackground).toBe(originalRuleColor)

	const pivotSource = inputs.getByRole('textbox', { name: 'H1', exact: true })
	await pivotSource.focus()
	await pivotSource.evaluate((element) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData(
			'text/plain',
			'Team\tHours\r\nNorth\t2\r\nSouth\t7\r\nNorth\t3\r\nSouth\t1',
		)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await address.fill('H1:I4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Sort range', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Advanced sort', exact: true })
		.click()
	const advanced = page.getByRole('dialog', {
		name: 'Sort range · H1:I4',
		exact: true,
	})
	await advanced
		.getByRole('checkbox', { name: 'First row is a header' })
		.check()
	await advanced
		.getByRole('button', { name: 'Add sort column', exact: true })
		.click()
	await advanced
		.getByRole('combobox', { name: 'Direction', exact: true })
		.last()
		.click()
	await page.getByRole('option', { name: 'Descending', exact: true }).click()
	await advanced.getByRole('button', { name: 'Sort', exact: true }).click()
	await expect(pivotSource).toHaveValue('Team')
	await expect(
		inputs.getByRole('textbox', { name: 'I2', exact: true }),
	).toHaveValue('3')
	await expect(
		inputs.getByRole('textbox', { name: 'I3', exact: true }),
	).toHaveValue('2')
	await undo.click()
	await expect(
		inputs.getByRole('textbox', { name: 'I2', exact: true }),
	).toHaveValue('2')
	await expect(address).toHaveValue('H1:I4')
	const pivotMenu = page.getByRole('button', {
		name: 'Pivot tables',
		exact: true,
	})
	await pivotMenu.click()
	await page.getByRole('menuitem', { name: 'Add pivot', exact: true }).click()
	const pivot = page.getByRole('dialog', { name: 'Pivot · H1:I4', exact: true })
	const pivotResults = pivot.getByRole('table', {
		name: 'Pivot results',
		exact: true,
	})
	await expect(
		pivotResults.getByRole('row').filter({ hasText: 'North' }),
	).toHaveText('North5')
	await expect(
		pivotResults.getByRole('row').filter({ hasText: 'Grand total' }),
	).toHaveText('Grand total12')
	const summarizeBy = pivot.getByRole('combobox', {
		name: 'Summarize by',
		exact: true,
	})
	await summarizeBy.click()
	await page.getByRole('option', { name: 'Median', exact: true }).click()
	await expect(
		pivotResults.getByRole('row').filter({ hasText: 'North' }),
	).toHaveText('North2.5')
	await expect(
		pivotResults.getByRole('row').filter({ hasText: 'Grand total' }),
	).toHaveText('Grand total3')
	await pivot.getByRole('combobox', { name: 'Row order', exact: true }).click()
	await page
		.getByRole('option', { name: 'Value, high to low', exact: true })
		.click()
	await expect(pivotResults.locator('tbody tr')).toHaveText([
		'South7',
		'North2.5',
	])
	await pivot.getByRole('button', { name: 'Save pivot', exact: true }).click()

	await firstCell.focus()
	await page.keyboard.press('Shift+F11')
	const sheet = page.getByRole('table', { name: 'Sheet 2', exact: true })
	const formula = sheet.getByRole('textbox', { name: 'A1', exact: true })
	await expect(formula).toBeFocused()
	const durationCell = sheet.getByRole('textbox', { name: 'F21', exact: true })
	await durationCell.fill('31:20')
	await durationCell.press('Enter')
	await address.fill('F21')
	await address.press('Enter')
	await formatMenu.click()
	await page
		.getByRole('menuitemradio', { name: 'Duration', exact: true })
		.click()
	await expect(durationCell).toHaveValue('31:20:00')
	await expect(formulaBar).toHaveValue('31:20')
	await formula.focus()
	const expression = '=IF(SUM(Launch_Total)>20,SUM(Launch_Total)*2,0)'
	await formulaBar.fill(expression)
	await formulaBar.press('Enter')
	await expect(formulaBar).toHaveValue(expression)
	await expect(formula).toHaveValue('42', { timeout: 20_000 })
	await page.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await address.fill('A6:B7')
	await address.press('Enter')
	const rememberedCell = inputs.getByRole('textbox', {
		name: 'B7',
		exact: true,
	})
	await rememberedCell.press('Alt+ArrowDown')
	await expect(formula).toBeFocused()
	await formula.press('Alt+ArrowUp')
	await expect(rememberedCell).toBeFocused()
	await expect(address).toHaveValue('A6:B7')
	await rememberedCell.press('Alt+ArrowDown')
	await expect(formula).toBeFocused()
	await formula.press('Alt+Shift+K')
	const allSheets = page.getByRole('menu', { name: 'All sheets', exact: true })
	await expect(
		allSheets.getByRole('menuitemradio', { name: 'Sheet 2' }),
	).toHaveAttribute('aria-checked', 'true')
	await allSheets.getByRole('menuitemradio', { name: 'Sheet 1' }).click()
	await expect(
		page.getByRole('tab', { name: 'Sheet 1', exact: true }),
	).toHaveAttribute('aria-selected', 'true')
	await expect(allSheets).toBeHidden()
	const scrollPosition = () =>
		sheetPanel.evaluate((panel) => ({
			top: panel.scrollTop,
			left: panel.scrollLeft,
		}))
	await sheetPanel.evaluate((panel) => panel.scrollTo(150, 180))
	const rememberedScroll = await scrollPosition()
	expect(rememberedScroll.left).toBeGreaterThan(0)
	expect(rememberedScroll.top).toBeGreaterThan(0)
	await page.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	await page.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await expect.poll(scrollPosition).toEqual(rememberedScroll)
	await expect(address).toHaveValue('A6:B7')
	await page.getByRole('button', { name: 'All sheets', exact: true }).click()
	await allSheets.getByRole('menuitemradio', { name: 'Sheet 2' }).click()
	await expect(
		page.getByRole('tab', { name: 'Sheet 2', exact: true }),
	).toHaveAttribute('aria-selected', 'true')
	const firstBatchCell = inputs.getByRole('textbox', {
		name: 'F20',
		exact: true,
	})
	const secondBatchCell = sheet.getByRole('textbox', {
		name: 'F20',
		exact: true,
	})
	await secondBatchCell.fill('Batch sample')
	await secondBatchCell.press('Enter')
	await page.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await firstBatchCell.fill('Batch sample')
	await firstBatchCell.press('Enter')
	await firstBatchCell.press('Control+h')
	await page
		.getByRole('button', { name: 'Search all sheets', exact: true })
		.click()
	await find.fill('Batch sample')
	await expect(
		page.getByRole('status').filter({ hasText: '1 of 2' }),
	).toBeVisible()
	await find.press('Enter')
	await expect(
		page.getByRole('tab', { name: 'Sheet 2', exact: true }),
	).toHaveAttribute('aria-selected', 'true')
	await replacement.fill('Batch updated')
	await page.getByRole('button', { name: 'Replace all', exact: true }).click()
	await expect(secondBatchCell).toHaveValue('Batch updated')
	await page.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await expect(firstBatchCell).toHaveValue('Batch updated')
	await undo.click()
	await expect(firstBatchCell).toHaveValue('Batch sample')
	await page.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	await expect(secondBatchCell).toHaveValue('Batch sample')
	await page.getByRole('button', { name: 'Close find', exact: true }).click()

	const saved = page.getByText('Saved', { exact: true })
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(saved).toBeVisible()
	await expect(
		inputs.getByRole('textbox', { name: 'D3', exact: true }),
	).toHaveValue('west')
	await expect(clearStart).toHaveValue('')
	await expect(clearEnd).toHaveValue('')
	await expect(firstCell).toHaveValue('21.00')
	await expect(firstCell).toHaveCSS('font-weight', '700')
	await expect(nextCell).toHaveCSS('font-style', 'italic')
	await expect(appendedCell).toHaveValue('new edge')
	const reopenChart = async (name: string) => {
		await chartMenu.press('Enter')
		await page
			.getByRole('menu', { name: 'Charts', exact: true })
			.getByRole('menuitem', { name, exact: true })
			.press('Enter')
	}
	await reopenChart('Column chart · A1:A2')
	await expect(chart.locator('svg').first()).toBeVisible()
	await chart.getByRole('button', { name: 'Close', exact: true }).click()
	await reopenChart('Line chart · A1:A2')
	await expect(lineChart.locator('svg').first()).toBeVisible()
	await lineChart.getByRole('button', { name: 'Close', exact: true }).click()
	await reopenChart('Doughnut chart · A1:A2')
	await expect(doughnutChart.getByRole('listitem').first()).toBeVisible()
	await doughnutChart
		.getByRole('button', { name: 'Close', exact: true })
		.click()

	await chartMenu.click()
	await page
		.getByRole('menuitem', { name: 'Formula comparison', exact: true })
		.click()
	await renamedChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await expect(
		renamedChart.getByRole('textbox', { name: 'Data range', exact: true }),
	).toHaveValue('J24:K25')
	await expect(
		renamedChart.getByRole('combobox', { name: 'Chart type', exact: true }),
	).toContainText('Line chart')
	await expect(
		renamedChart.getByRole('checkbox', {
			name: 'Use first row as headers',
			exact: true,
		}),
	).toBeChecked()
	await renamedChart.getByRole('button', { name: 'Close', exact: true }).click()
	await expect.poll(firstBackground).not.toBe(normalBackground)
	await conditionalMenu.click()
	await expect(
		page.getByRole('menuitem', {
			name: 'A1 · Is between 20 and 21',
			exact: true,
		}),
	).toBeVisible()
	await page.keyboard.press('Escape')
	await freezeMenu.click()
	await expect(freezeRow).toBeChecked()
	await expect(freezeColumn).toBeChecked()
	await page.keyboard.press('Escape')
	const pivotValue = inputs.getByRole('textbox', { name: 'I4', exact: true })
	await pivotValue.fill('4')
	await pivotValue.press('Enter')
	await pivotMenu.click()
	await page
		.getByRole('menuitem', { name: 'Pivot · H1:I4', exact: true })
		.click()
	await expect(
		pivotResults.getByRole('row').filter({ hasText: 'North' }),
	).toHaveText('North3')
	await expect(pivotResults.locator('tbody tr')).toHaveText([
		'South7',
		'North3',
	])
	const pivotRange = pivot.getByRole('textbox', {
		name: 'Source range',
		exact: true,
	})
	await pivotRange.fill('H1:H5')
	await expect(
		pivot.getByRole('button', { name: 'Save pivot', exact: true }),
	).toBeDisabled()
	await pivotRange.fill('H1:I5')
	await expect(pivotResults.locator('tbody tr')).toHaveText([
		'South4',
		'North3',
	])
	await pivot.getByRole('button', { name: 'Save pivot', exact: true }).click()
	await pivotMenu.click()
	await expect(
		page.getByRole('menuitem', { name: 'Pivot · H1:I5', exact: true }),
	).toBeVisible()
	await page.keyboard.press('Escape')
	await page.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	await expect(formula).toHaveValue('42', { timeout: 20_000 })
	await expect(formulaBar).toHaveValue(expression)
	await address.fill('launch_total')
	await address.press('Enter')
	await expect(inputs).toBeVisible()
	await expect(address).toHaveValue('A1:A2')
	await page.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	const fillSource = sheet.getByRole('textbox', { name: 'B1', exact: true })
	await fillSource.fill('=A1+$A$1')
	await fillSource.press('Enter')
	await address.fill('B1:B2')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Edit cells', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Fill down', exact: true }).click()
	await expect(formulaBar).toHaveValue('=A2+$A$1')
	await expect(
		sheet.getByRole('textbox', { name: 'B2', exact: true }),
	).toHaveValue('42')
	await address.fill('B2')
	await address.press('Enter')
	await formatMenu.click()
	await page.getByRole('menuitemradio', { name: 'Number', exact: true }).click()
	const filledCell = sheet.getByRole('textbox', { name: 'B2', exact: true })
	await expect(filledCell).toHaveValue('42.00')
	await filledCell.evaluate((source) => {
		const clipboardData = new DataTransfer()
		source.dispatchEvent(
			new ClipboardEvent('copy', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
		const destination = source
			.closest('table')
			?.querySelector<HTMLInputElement>('input[aria-label="C3"]')
		destination?.focus()
		destination?.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(formulaBar).toHaveValue('=B3+$A$1')
	await expect(
		sheet.getByRole('textbox', { name: 'C3', exact: true }),
	).toHaveValue('42.00')
	await filledCell.focus()
	await filledCell.evaluate((source) => {
		const clipboardData = new DataTransfer()
		source.dispatchEvent(
			new ClipboardEvent('copy', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
		const plainText = new DataTransfer()
		plainText.setData('text/plain', clipboardData.getData('text/plain'))
		const destination = source
			.closest('table')
			?.querySelector<HTMLInputElement>('input[aria-label="C4"]')
		destination?.focus()
		destination?.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData: plainText,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(formulaBar).toHaveValue('42')
	await expect(
		sheet.getByRole('textbox', { name: 'C4', exact: true }),
	).toHaveValue('42')

	await address.fill('D2')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Checkbox', exact: true }).click()
	const checkbox = sheet.getByRole('checkbox', { name: 'D2', exact: true })
	await checkbox.click()
	await expect(checkbox).toBeChecked()
	const checkboxResult = sheet.getByRole('textbox', { name: 'E2', exact: true })
	await checkboxResult.fill('=IF(D2,1,0)')
	await checkboxResult.press('Enter')
	await expect(checkboxResult).toHaveValue('1')
	await address.fill('F2:F3')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Data validation', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Add dropdown', exact: true })
		.click()
	const dropdown = page.getByRole('dialog', {
		name: 'Dropdown · F2:F3',
		exact: true,
	})
	await dropdown
		.getByRole('textbox', { name: 'Options, one per line' })
		.fill('Ready\nWaiting\nNeeds, review')
	await dropdown
		.getByRole('button', { name: 'Save dropdown', exact: true })
		.click()
	const options = sheet.getByRole('button', {
		name: 'Options for F2',
		exact: true,
	})
	await options.click()
	await page.getByRole('menuitem', { name: 'Ready', exact: true }).click()
	const dropdownCell = sheet.getByRole('textbox', { name: 'F2', exact: true })
	await expect(dropdownCell).toHaveValue('Ready')
	await address.fill('F2')
	await address.press('Enter')
	await conditionalMenu.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const textRule = page.getByRole('dialog', {
		name: 'Conditional formatting · F2',
		exact: true,
	})
	await textRule
		.getByRole('combobox', { name: 'Condition', exact: true })
		.click()
	await page.getByRole('option', { name: 'Text contains', exact: true }).click()
	await textRule.getByLabel('Condition value', { exact: true }).fill('Ready')
	await textRule.getByRole('button', { name: 'Save rule', exact: true }).click()
	await dropdownCell.fill('Invalid')
	await dropdownCell.press('Enter')
	await expect(
		page
			.getByRole('alert')
			.filter({ hasText: 'Choose one of the listed values' }),
	).toBeVisible()
	await expect(dropdownCell).toHaveValue('Ready')
	const dateCell = sheet.getByRole('textbox', { name: 'G2', exact: true })
	await page.clock.setFixedTime(
		await page.evaluate(() => new Date(2026, 11, 3, 14, 25, 36).getTime()),
	)
	await dateCell.press('Control+Shift+Semicolon')
	await expect(dateCell).toHaveValue('14:25')
	await expect(formulaBar).toHaveValue('14:25:36')
	await dateCell.press('Control+Alt+Shift+Semicolon')
	await expect(dateCell).toHaveValue(/Dec 3, 2026.*14:25/)
	await expect(formulaBar).toHaveValue('2026-12-03T14:25:36')
	await dateCell.press('Control+Semicolon')
	await page.clock.setFixedTime(new Date())
	await expect(dateCell).toHaveValue('Dec 3, 2026')
	await expect(formulaBar).toHaveValue('2026-12-03')
	const dateBackground = () =>
		dateCell.evaluate(
			(input) => getComputedStyle(input.closest('td')!).backgroundColor,
		)
	const unstyledDate = await dateBackground()
	await conditionalMenu.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const dateRule = page.getByRole('dialog', {
		name: 'Conditional formatting · G2',
		exact: true,
	})
	await dateRule
		.getByRole('combobox', { name: 'Condition', exact: true })
		.click()
	await page.getByRole('option', { name: 'Date is', exact: true }).click()
	await dateRule
		.getByLabel('Condition value', { exact: true })
		.fill('2026-12-03')
	await dateRule.getByRole('checkbox', { name: 'Fill', exact: true }).uncheck()
	await expect(
		dateRule.getByRole('button', { name: 'Save rule', exact: true }),
	).toBeDisabled()
	await dateRule.getByRole('checkbox', { name: 'Bold', exact: true }).check()
	await dateRule.getByRole('checkbox', { name: 'Italic', exact: true }).check()
	await dateRule.getByRole('button', { name: 'Save rule', exact: true }).click()
	await expect(dateCell).toHaveCSS('font-weight', '700')
	await expect(dateCell).toHaveCSS('font-style', 'italic')
	await expect.poll(dateBackground).toBe(unstyledDate)
	const dropdownDownload = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Export Excel', exact: true })
		.click()
	const dropdownArchive = await JSZip.loadAsync(
		await readFile(await (await dropdownDownload).path()),
	)
	expect(
		await dropdownArchive.file('xl/worksheets/sheet1.xml')!.async('string'),
	).toMatch(
		/operator="between"[^>]*><formula>20<\/formula><formula>21<\/formula>/,
	)
	const secondSheetXml = await dropdownArchive
		.file('xl/worksheets/sheet2.xml')!
		.async('string')
	expect(secondSheetXml).toContain(
		'sqref="F2:F3"><formula1>_KodyDropdownOptions_1</formula1>',
	)
	expect(secondSheetXml).toContain('type="containsText" text="Ready"')
	expect(secondSheetXml).toContain(
		'<formula>AND(ISNUMBER(G2),INT(G2)=DATE(2026,12,3))</formula>',
	)

	await address.fill('J2')
	await address.press('Enter')
	await formulaBar.fill('=NETWORKDAYS.I')
	const networkDaysSuggestion = page.getByRole('option', {
		name: 'NETWORKDAYS.INTL',
		exact: true,
	})
	await expect(networkDaysSuggestion).toHaveAccessibleDescription(
		'NETWORKDAYS.INTL(start_date, end_date, [weekend], [holidays])',
	)
	await networkDaysSuggestion.click()
	await expect(formulaBar).toHaveValue('=NETWORKDAYS.INTL(')
	await formulaBar.fill("='Operations (NETWORKDAYS.I")
	await expect(networkDaysSuggestion).toBeHidden()
	await formulaBar.fill('=SU')
	const sumSuggestion = page.getByRole('option', { name: 'SUM', exact: true })
	await expect(sumSuggestion).toBeVisible()
	await sumSuggestion.click()
	await expect(formulaBar).toHaveValue('=SUM(')
	await formula.click()
	await expect(formulaBar).toHaveValue('=SUM(A1')
	await sheet
		.getByRole('textbox', { name: 'A2', exact: true })
		.click({ modifiers: ['Shift'] })
	await expect(formulaBar).toHaveValue('=SUM(A1:A2')
	await formulaBar.press('F4')
	await expect(formulaBar).toHaveValue('=SUM($A$1:$A$2')
	await formulaBar.press('F4')
	await expect(formulaBar).toHaveValue('=SUM(A$1:A$2')
	await formulaBar.press('F4')
	await expect(formulaBar).toHaveValue('=SUM($A1:$A2')
	await formulaBar.press('F4')
	await expect(formulaBar).toHaveValue('=SUM(A1:A2')

	await formulaBar.press('End')
	await formulaBar.press(')')
	await formulaBar.press('Enter')
	const pickedFormula = sheet.getByRole('textbox', { name: 'J2', exact: true })
	await expect(pickedFormula).toHaveValue('42')
	await pickedFormula.fill('=SUM(A1:A2)')
	await pickedFormula.press('ArrowLeft')
	await pickedFormula.press('F4')
	await expect(pickedFormula).toHaveValue('=SUM($A$1:$A$2)')
	await pickedFormula.press('F4')
	await expect(pickedFormula).toHaveValue('=SUM(A$1:A$2)')
	await pickedFormula.press('Escape')
	await expect(pickedFormula).toHaveValue('42')
	await formulaBar.fill('=IF(TRUE,AVERAG')
	await expect(
		page.getByRole('option', { name: 'AVERAGE', exact: true }),
	).toBeVisible()
	await formulaBar.press('ArrowDown')
	await formulaBar.press('Enter')
	await expect(formulaBar).toHaveValue('=IF(TRUE,AVERAGE(')
	await formulaBar.press('Escape')
	await expect(pickedFormula).toHaveValue('42')

	await formulaBar.fill('=0')
	await formulaBar.press('Escape')
	await expect(formulaBar).toHaveValue('=SUM(A1:A2)')
	await expect(pickedFormula).toHaveValue('42')
	await formulaBar.fill('=SUM(')
	await expect(formulaBar).toHaveValue('=SUM(')
	await page.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await expect(formulaBar).toBeFocused()
	await formulaBar.press('End')
	await inputs.getByRole('textbox', { name: 'A1', exact: true }).click()
	await expect(formulaBar).toHaveValue("=SUM('Sheet 1'!A1")
	await inputs
		.getByRole('textbox', { name: 'A2', exact: true })
		.click({ modifiers: ['Shift'] })
	await expect(formulaBar).toHaveValue("=SUM('Sheet 1'!A1:A2")
	await formulaBar.press(')')
	await formulaBar.press('Enter')
	await expect(pickedFormula).toHaveValue('21')
	await expect(formulaBar).toHaveValue("=SUM('Sheet 1'!A1:A2)")
	const fillOrigin = sheet.getByRole('textbox', { name: 'K4', exact: true })
	await fillOrigin.fill('=C4+$A$1')
	await fillOrigin.press('Enter')
	await address.fill('J4:K4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Edit cells', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Fill left', exact: true }).click()
	await address.fill('J4')
	await address.press('Enter')
	await expect(formulaBar).toHaveValue('=B4+$A$1')
	await address.fill('J3:J4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Edit cells', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Fill up', exact: true }).click()
	await address.fill('J3')
	await address.press('Enter')
	await expect(formulaBar).toHaveValue('=B3+$A$1')

	const paddedCell = sheet.getByRole('textbox', { name: 'K3', exact: true })
	await paddedCell.fill('  June   plan  ')
	await paddedCell.press('Enter')
	await address.fill('J3:K3')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Edit cells', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Trim whitespace', exact: true })
		.click()
	await expect(paddedCell).toHaveValue('June plan')
	await address.fill('J3')
	await address.press('Enter')
	await expect(formulaBar).toHaveValue('=B3+$A$1')
	await undo.click()
	await expect(paddedCell).toHaveValue('  June   plan  ')

	await address.fill('J4:K4')
	await address.press('Enter')
	await formulaBar.fill('=C4+$A$1+1')
	await formulaBar.press('Control+Enter')
	await address.fill('J4')
	await address.press('Enter')
	await expect(formulaBar).toHaveValue('=B4+$A$1+1')
	await address.fill('J5:K5')
	await address.press('Enter')
	const bulkOrigin = sheet.getByRole('textbox', { name: 'K5', exact: true })
	await bulkOrigin.fill('Reviewed')
	await bulkOrigin.press('Control+Enter')
	await expect(
		sheet.getByRole('textbox', { name: 'J5', exact: true }),
	).toHaveValue('Reviewed')
	await expect(bulkOrigin).toHaveValue('Reviewed')
	await undo.click()
	await expect(bulkOrigin).toHaveValue('')

	await address.fill('J3:K4')
	await address.press('Enter')
	const insertFunction = page.getByRole('button', {
		name: 'Insert function',
		exact: true,
	})
	await insertFunction.click()
	await page.getByRole('menuitem', { name: 'Sum', exact: true }).click()
	await address.fill('J5')
	await address.press('Enter')
	await expect(formulaBar).toHaveValue('=SUM(J3:J4)')
	await address.focus()
	await expect(
		sheet.getByRole('textbox', { name: 'J5', exact: true }),
	).toHaveValue('85', { timeout: 20_000 })
	await address.fill('K5')
	await address.press('Enter')
	await expect(formulaBar).toHaveValue('=SUM(K3:K4)')
	await undo.click()
	await expect(bulkOrigin).toHaveValue('')

	const delimited = sheet.getByRole('textbox', { name: 'E8', exact: true })
	const splitNeighbor = sheet.getByRole('textbox', { name: 'F8', exact: true })
	await delimited.fill('North,"Ready, reviewed",=2+2')
	await delimited.press('Enter')
	await splitNeighbor.fill('Occupied')
	await splitNeighbor.press('Enter')
	const splitColumns = async (separator?: string) => {
		await address.fill('E8')
		await address.press('Enter')
		await page.getByRole('button', { name: 'Edit cells', exact: true }).click()
		await page
			.getByRole('menuitem', { name: 'Split text to columns', exact: true })
			.click()
		const dialog = page.getByRole('dialog', {
			name: 'Split text to columns',
			exact: true,
		})
		if (separator === 'auto') {
			await dialog.getByRole('button', { name: 'Detect automatically' }).click()
		} else if (separator) {
			await dialog
				.getByRole('textbox', { name: 'Custom separator' })
				.fill(separator)
			await dialog.getByRole('button', { name: 'Split', exact: true }).click()
		} else {
			await dialog.getByRole('button', { name: 'Comma', exact: true }).click()
		}
	}
	await splitColumns()
	await expect(
		page.getByRole('alert').filter({ hasText: 'Clear the occupied cells' }),
	).toBeVisible()
	await expect(delimited).toHaveValue('North,"Ready, reviewed",=2+2')
	await expect(splitNeighbor).toHaveValue('Occupied')
	await splitNeighbor.fill('')
	await splitNeighbor.press('Enter')
	await splitColumns('auto')
	await expect(delimited).toHaveValue('North')
	await expect(splitNeighbor).toHaveValue('Ready, reviewed')
	await expect(
		sheet.getByRole('textbox', { name: 'G8', exact: true }),
	).toHaveValue('=2+2')
	await undo.click()
	await expect(delimited).toHaveValue('North,"Ready, reviewed",=2+2')
	await expect(splitNeighbor).toHaveValue('')

	await delimited.fill('North|"Ready|reviewed"|=2+2')
	await delimited.press('Enter')
	await splitColumns('|')
	await expect(splitNeighbor).toHaveValue('Ready|reviewed')
	await undo.click()
	await expect(delimited).toHaveValue('North|"Ready|reviewed"|=2+2')
	await expect(splitNeighbor).toHaveValue('')
	await undo.click()
	await expect(delimited).toHaveValue('North,"Ready, reviewed",=2+2')

	await address.fill('H8:I9')
	await address.press('Enter')
	const rangeLast = sheet.getByRole('textbox', { name: 'I9', exact: true })
	const rangeFirst = sheet.getByRole('textbox', { name: 'H8', exact: true })
	await rangeLast.fill('Last')
	await rangeLast.press('Tab')
	await expect(rangeFirst).toBeFocused()
	await expect(rangeLast).toHaveValue('Last')
	await expect(address).toHaveValue('H8:I9')
	await rangeFirst.press('Enter')
	const bottomLeft = sheet.getByRole('textbox', { name: 'H9', exact: true })
	await expect(bottomLeft).toBeFocused()
	await bottomLeft.press('Shift+Enter')
	await expect(rangeFirst).toBeFocused()
	await rangeFirst.press('Shift+Tab')
	await expect(rangeLast).toBeFocused()
	await expect(address).toHaveValue('H8:I9')

	await rangeLast.press('Shift+F2')
	const noteDialog = page.getByRole('dialog', {
		name: 'Note on I9',
		exact: true,
	})
	const noteField = noteDialog.getByRole('textbox', {
		name: 'Cell note',
		exact: true,
	})
	await noteField.fill('Verify with the launch team.')
	await noteDialog
		.getByRole('button', { name: 'Save note', exact: true })
		.click()
	const noteMarker = sheet.getByRole('button', {
		name: 'Open note on I9',
		exact: true,
	})
	await noteMarker.click()
	await expect(noteField).toHaveValue('Verify with the launch team.')
	await noteField.press('Escape')
	await expect(rangeLast).toHaveValue('Last')

	await rangeLast.press('Control+k')
	const linkDialog = page.getByRole('dialog', {
		name: 'Link on I9',
		exact: true,
	})
	const linkField = linkDialog.getByRole('textbox', {
		name: 'Link destination',
		exact: true,
	})
	const saveLink = linkDialog.getByRole('button', {
		name: 'Save link',
		exact: true,
	})
	await linkField.fill('javascript:alert(1)')
	await saveLink.click()
	await expect(linkDialog.getByRole('alert')).toHaveText(
		'Enter a web address or a valid workbook range.',
	)
	await linkField.fill('H8:H9')
	await saveLink.click()
	const cellLink = sheet.getByRole('link', {
		name: 'Open link on I9',
		exact: true,
	})
	await expect(cellLink).toHaveAttribute('href', /workbookRange=/)
	await cellLink.click()
	await expect(address).toHaveValue('H8:H9')
	await rangeLast.press('Control+k')
	await linkField.fill('https://example.com/review')
	await saveLink.click()
	await expect(cellLink).toHaveAttribute('href', 'https://example.com/review')
	await page
		.context()
		.route('https://example.com/review', (route) =>
			route.fulfill({ body: 'Review' }),
		)
	const [linkedPage] = await Promise.all([
		page.context().waitForEvent('page'),
		rangeLast.press('Alt+Enter'),
	])
	await expect(linkedPage).toHaveURL('https://example.com/review')
	await linkedPage.close()
	await expect(rangeLast).toHaveValue('Last')
	const editRange = page.getByRole('button', {
		name: 'Edit cells',
		exact: true,
	})
	for (const [command, marker] of [
		['Clear notes', noteMarker],
		['Clear links', cellLink],
	] as const) {
		await address.fill('H8:I9')
		await address.press('Enter')
		await editRange.click()
		await page.getByRole('menuitem', { name: command, exact: true }).click()
		await expect(marker).toHaveCount(0)
		await expect(rangeLast).toHaveValue('Last')
		await undo.click()
		await expect(marker).toBeVisible()
	}
	await editRange.click()
	await page
		.getByRole('menuitem', { name: 'Clear contents', exact: true })
		.click()
	await expect(rangeLast).toHaveValue('')
	await expect(noteMarker).toBeVisible()
	await expect(cellLink).toBeVisible()
	await undo.click()
	await expect(rangeLast).toHaveValue('Last')

	const download = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Export CSV', exact: true }).click()
	const csv = await readFile(await (await download).path(), 'utf8')
	expect(csv.split('\r\n')[0]).toMatch(/^"42",/)
	const sheetOptions = page.getByRole('button', {
		name: 'Sheet options',
		exact: true,
	})
	const sheetTwoTab = page.getByRole('tab', { name: 'Sheet 2', exact: true })
	const tabMenu = page.getByRole('menu', { name: 'Sheet options' })
	await formula.press('Alt+Shift+S')
	await expect(
		tabMenu.getByRole('menuitem', { name: 'Rename sheet' }),
	).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(tabMenu).toBeHidden()
	await expect(page).toHaveURL(/\?file=/)
	await sheetTwoTab.press('Shift+F10')
	await expect(tabMenu).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(tabMenu).toBeHidden()
	await expect(page).toHaveURL(/\?file=/)
	await expect(undo).toBeEnabled()
	await sheetTwoTab.click({ button: 'right' })
	await tabMenu
		.getByRole('menuitem', { name: 'Duplicate sheet', exact: true })
		.press('Enter')
	const duplicate = page.getByRole('table', {
		name: 'Copy of Sheet 2',
		exact: true,
	})
	const duplicateCell = duplicate.getByRole('textbox', {
		name: 'A1',
		exact: true,
	})
	await expect(duplicateCell).toHaveValue('42')
	const duplicateTab = page.getByRole('tab', {
		name: 'Copy of Sheet 2',
		exact: true,
	})
	await undo.click()
	await expect(duplicateTab).toHaveCount(0)
	await redo.click()
	await duplicateTab.click()
	await expect(duplicateCell).toHaveValue('42')
	await duplicateCell.fill('7')
	await duplicateCell.press('Enter')
	await duplicateTab.dragTo(sheetTwoTab, { targetPosition: { x: 3, y: 12 } })
	const sheetTabs = page
		.getByRole('tablist', { name: 'Sheets', exact: true })
		.getByRole('tab')
	await expect(sheetTabs).toHaveText(['Sheet 1', 'Copy of Sheet 2', 'Sheet 2'])
	await undo.click()
	await expect(sheetTabs).toHaveText(['Sheet 1', 'Sheet 2', 'Copy of Sheet 2'])
	await redo.click()
	await expect(sheetTabs).toHaveText(['Sheet 1', 'Copy of Sheet 2', 'Sheet 2'])
	await expect(duplicateCell).toHaveValue('7')

	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(sheetTabs).toHaveText(['Sheet 1', 'Copy of Sheet 2', 'Sheet 2'])
	await page.getByRole('tab', { name: 'Copy of Sheet 2', exact: true }).click()
	await expect(duplicateCell).toHaveValue('7')
	await page.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	await expect(options).toBeVisible()
	await expect(dropdownCell).toHaveValue('Ready')
	await expect(checkbox).toBeChecked()
	await expect(formula).toHaveValue('42')
	await noteMarker.click()
	await expect(noteField).toHaveValue('Verify with the launch team.')
	await noteField.press('Escape')
	await expect(cellLink).toHaveAttribute('href', 'https://example.com/review')
	await rangeLast.press('Control+k')
	await linkField.fill('')
	await linkDialog
		.getByRole('button', { name: 'Remove link', exact: true })
		.click()
	await expect(cellLink).toHaveCount(0)

	await page.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await firstCell.press('Alt+Digit1')
	const renameDialog = page.getByRole('dialog', {
		name: 'Rename sheet',
		exact: true,
	})
	const sheetNameField = renameDialog.getByRole('textbox', {
		name: 'Sheet name',
		exact: true,
	})
	await expect(sheetNameField).toBeFocused()
	await sheetNameField.fill('Sheet 2')
	await renameDialog
		.getByRole('button', { name: 'Rename', exact: true })
		.click()
	await expect(renameDialog.getByRole('alert')).toHaveText(
		'A sheet already uses that name.',
	)
	await sheetNameField.fill("July's inputs")
	await renameDialog
		.getByRole('button', { name: 'Rename', exact: true })
		.click()
	await expect(
		page.getByRole('tab', { name: "July's inputs", exact: true }),
	).toBeVisible()
	await page.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	await address.fill('J2')
	await address.press('Enter')
	await expect(formulaBar).toHaveValue("=SUM('July''s inputs'!A1:A2)")
	await undo.click()
	await expect(
		page.getByRole('tab', { name: 'Sheet 1', exact: true }),
	).toBeVisible()
	await expect(formulaBar).toHaveValue("=SUM('Sheet 1'!A1:A2)")
	await redo.click()
	await expect(formulaBar).toHaveValue("=SUM('July''s inputs'!A1:A2)")
	await address.focus()
	await expect(pickedFormula).toHaveValue('21')
	await expect(formula).toHaveValue('42')

	const renamedTab = page.getByRole('tab', {
		name: "July's inputs",
		exact: true,
	})
	await renamedTab.click()
	await sheetOptions.click()
	await page.getByRole('menuitem', { name: 'Hide sheet', exact: true }).click()
	await expect(renamedTab).toHaveCount(0)
	await undo.click()
	await expect(renamedTab).toBeVisible()
	await redo.click()
	await expect(renamedTab).toHaveCount(0)
	await page.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	await expect(pickedFormula).toHaveValue('21')
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(renamedTab).toHaveCount(0)
	await sheetOptions.click()
	await page
		.getByRole('menuitem', { name: "Show July's inputs", exact: true })
		.click()
	await expect(renamedTab).toHaveAttribute('aria-selected', 'true')

	await page.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	await address.fill('J2')
	await address.press('Enter')
	await expect(pickedFormula).toHaveValue('21')
	await expect(saved).toBeVisible()
	await renamedTab.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Delete sheet', exact: true })
		.click()
	await expect(renamedTab).toHaveCount(0)
	await expect(formulaBar).toHaveValue('=SUM(#REF!)')
	await undo.click()
	await expect(renamedTab).toBeVisible()
	await expect(pickedFormula).toHaveValue('21')
	const { utils, write } = await import('xlsx')
	const excel = utils.book_new()
	utils.book_append_sheet(excel, utils.aoa_to_sheet([[9]]), "July's inputs")
	utils.book_append_sheet(
		excel,
		{
			'!ref': 'A1',
			A1: { t: 'n', f: "SUM(June_Plan)*2+'July''s inputs'!A1" },
		},
		'June results',
	)
	excel.Workbook = {
		Names: [{ Name: 'June_Plan', Ref: "'July''s inputs'!$A$1:$A$2" }],
	}
	await page.getByLabel('Spreadsheet file', { exact: true }).setInputFiles({
		name: 'june.xlsx',
		mimeType:
			'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
		buffer: write(excel, { type: 'buffer', bookType: 'xlsx' }),
	})
	const resultsTab = page.getByRole('tab', {
		name: 'June results',
		exact: true,
	})
	await expect(
		page.getByRole('tab', { name: "July's inputs 2", exact: true }),
	).toBeVisible()
	await resultsTab.click()
	const importedResult = page
		.getByRole('table', { name: 'June results', exact: true })
		.getByRole('textbox', { name: 'A1', exact: true })
	await expect(importedResult).toHaveValue('27')
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await resultsTab.click()
	await expect(importedResult).toHaveValue('27')

	await page.getByLabel('Spreadsheet file', { exact: true }).setInputFiles({
		name: 'Review.tsv',
		mimeType: 'text/tab-separated-values',
		buffer: Buffer.from('Team\tStatus\r\nDocs\t"Ready, reviewed"'),
	})
	await page
		.getByRole('dialog', { name: 'Import data', exact: true })
		.getByRole('button', { name: 'Import data', exact: true })
		.click()
	const importedTsv = page.getByRole('table', { name: 'Review', exact: true })
	await expect(
		importedTsv.getByRole('textbox', { name: 'B2', exact: true }),
	).toHaveValue('Ready, reviewed')
	const tsvDownload = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Export TSV', exact: true }).click()
	const tsv = await tsvDownload
	expect(tsv.suggestedFilename()).toBe('Review.tsv')
	expect(await readFile(await tsv.path(), 'utf8')).toBe(
		'"Team"\t"Status"\r\n"Docs"\t"Ready, reviewed"',
	)

	const resizeHandle = importedTsv.getByRole('separator', {
		name: 'Resize column B',
		exact: true,
	})
	const handleBox = (await resizeHandle.boundingBox())!
	await page.mouse.move(
		handleBox.x + handleBox.width / 2,
		handleBox.y + handleBox.height / 2,
	)
	await page.mouse.down()
	await page.mouse.move(
		handleBox.x + handleBox.width / 2 + 60,
		handleBox.y + handleBox.height / 2,
		{ steps: 3 },
	)
	await page.mouse.up()
	await expect(resizeHandle).toHaveAttribute('aria-valuenow', '184')
	await resizeHandle.press('ArrowRight')
	await expect(resizeHandle).toHaveAttribute('aria-valuenow', '192')
	await undo.click()
	await expect(resizeHandle).toHaveAttribute('aria-valuenow', '184')
	await redo.click()
	await expect(resizeHandle).toHaveAttribute('aria-valuenow', '192')
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await page.getByRole('tab', { name: 'Review', exact: true }).click()
	await expect(resizeHandle).toHaveAttribute('aria-valuenow', '192')
	await expect(
		importedTsv.getByRole('textbox', { name: 'B2', exact: true }),
	).toHaveCSS('width', '191px')

	const resizedCell = importedTsv.getByRole('textbox', {
		name: 'B2',
		exact: true,
	})
	await resizedCell.fill('Ready for review from the whole launch team')
	await resizedCell.press('Enter')
	await resizeHandle.dblclick()
	expect(
		Number(await resizeHandle.getAttribute('aria-valuenow')),
	).toBeGreaterThan(192)
	await resizedCell.fill('Ready')
	await resizedCell.press('Enter')
	await resizeHandle.press('Enter')
	expect(Number(await resizeHandle.getAttribute('aria-valuenow'))).toBeLessThan(
		192,
	)

	const rowHandle = importedTsv.getByRole('separator', {
		name: 'Resize row 2',
		exact: true,
	})
	const rowBox = (await rowHandle.boundingBox())!
	await page.mouse.move(
		rowBox.x + rowBox.width / 2,
		rowBox.y + rowBox.height / 2,
	)
	await page.mouse.down()
	await page.mouse.move(
		rowBox.x + rowBox.width / 2,
		rowBox.y + rowBox.height / 2 + 40,
		{ steps: 3 },
	)
	await page.mouse.up()
	await expect(rowHandle).toHaveAttribute('aria-valuenow', '72')
	await rowHandle.press('ArrowDown')
	await expect(rowHandle).toHaveAttribute('aria-valuenow', '80')
	await undo.click()
	await expect(rowHandle).toHaveAttribute('aria-valuenow', '72')
	await redo.click()
	await expect(rowHandle).toHaveAttribute('aria-valuenow', '80')
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await page.getByRole('tab', { name: 'Review', exact: true }).click()
	await expect(rowHandle).toHaveAttribute('aria-valuenow', '80')
	await expect(
		importedTsv.getByRole('row').filter({
			has: page.getByRole('separator', { name: 'Resize row 2', exact: true }),
		}),
	).toHaveCSS('height', '80px')

	const wrapCell = importedTsv.getByRole('textbox', { name: 'B1', exact: true })
	const wrapValue =
		'A long status that wraps across several lines inside the current column.'
	await wrapCell.fill(wrapValue)
	await wrapCell.press('Enter')
	await wrapCell.focus()
	const wrapRow = importedTsv.getByRole('row').filter({
		has: page.getByRole('separator', { name: 'Resize row 1', exact: true }),
	})
	const originalHeight = (await wrapRow.boundingBox())!.height
	const wrapText = page.getByRole('button', {
		name: 'Text wrapping',
		exact: true,
	})
	await wrapText.click()
	await page.getByRole('menuitemradio', { name: 'Wrap', exact: true }).click()
	await expect(wrapRow.getByText(wrapValue, { exact: true })).toHaveCSS(
		'white-space',
		'pre-wrap',
	)
	expect((await wrapRow.boundingBox())!.height).toBeGreaterThan(originalHeight)
	await undo.click()
	expect((await wrapRow.boundingBox())!.height).toBe(originalHeight)
	await redo.click()
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(saved).toBeVisible()
	await page.getByRole('tab', { name: 'Review', exact: true }).click()
	await expect(wrapRow.getByText(wrapValue, { exact: true })).toBeVisible()
	await expect(wrapCell).toHaveValue(wrapValue)
	const wrapRowHandle = wrapRow.getByRole('separator', {
		name: 'Resize row 1',
		exact: true,
	})
	await wrapRowHandle.press('End')
	await expect(wrapRowHandle).toHaveAttribute('aria-valuenow', '360')
	await wrapRowHandle.press('Enter')
	await expect
		.poll(async () => Number(await wrapRowHandle.getAttribute('aria-valuenow')))
		.toBeLessThan(360)
	expect(
		Number(await wrapRowHandle.getAttribute('aria-valuenow')),
	).toBeGreaterThan(32)

	await resizedCell.press('F2')
	await resizedCell.press('End')
	await resizedCell.press('Alt+Enter')
	const multilineDialog = page.getByRole('dialog', {
		name: 'Edit cell B2',
		exact: true,
	})
	const multilineCellText = multilineDialog.getByRole('textbox', {
		name: 'Cell text',
		exact: true,
	})
	await expect(multilineCellText).toHaveValue('Ready\n')
	await multilineCellText.fill('Ready\nReviewed with the team')
	await multilineDialog
		.getByRole('button', { name: 'Save cell', exact: true })
		.click()
	await expect(
		importedTsv.getByText('Ready Reviewed with the team', { exact: true }),
	).toBeVisible()
	await resizedCell.press('F2')
	await expect(multilineCellText).toHaveValue('Ready\nReviewed with the team')
	await multilineCellText.press('Escape')

	await resizedCell.focus()
	await page.getByRole('button', { name: 'Fill color', exact: true }).click()
	await page
		.getByRole('menu', { name: 'Fill color', exact: true })
		.getByRole('menuitemradio', { name: 'Blue', exact: true })
		.click()
	const coloredCell = importedTsv.locator('[data-workbook-cell="B2"]')
	await expect(coloredCell).toHaveCSS('background-color', 'rgb(29, 78, 216)')
	await page.getByRole('button', { name: 'Text color', exact: true }).click()
	await page
		.getByRole('menu', { name: 'Text color', exact: true })
		.getByRole('menuitemradio', { name: 'Pale amber', exact: true })
		.click()
	await expect(coloredCell).toHaveCSS('color', 'rgb(254, 243, 199)')
	await undo.click()
	await expect(coloredCell).toHaveCSS('color', 'rgb(255, 255, 255)')
	await redo.click()
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(saved).toBeVisible()
	await page.getByRole('tab', { name: 'Review', exact: true }).click()
	await expect(coloredCell).toHaveCSS('background-color', 'rgb(29, 78, 216)')
	await expect(coloredCell).toHaveCSS('color', 'rgb(254, 243, 199)')

	await resizedCell.focus()
	await page.getByRole('button', { name: 'Fill color', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Custom color', exact: true })
		.click()
	const colorDialog = page.getByRole('dialog', {
		name: 'Custom fill color',
		exact: true,
	})
	const hexColor = colorDialog.getByRole('textbox', {
		name: 'Hex color',
		exact: true,
	})
	const applyColor = colorDialog.getByRole('button', {
		name: 'Apply color',
		exact: true,
	})
	await expect(hexColor).toHaveValue('#1d4ed8')
	await hexColor.fill('bogus')
	await applyColor.click()
	await expect(colorDialog.getByRole('alert')).toBeVisible()
	await hexColor.fill('326A91')
	await applyColor.click()
	await expect(coloredCell).toHaveCSS('background-color', 'rgb(50, 106, 145)')

	const borderTargetCell = importedTsv.getByRole('textbox', {
		name: 'B2',
		exact: true,
	})
	await address.fill('A1:B2')
	await address.press('Enter')
	await expect(borderTargetCell).toBeFocused()
	const bordersButton = page.getByRole('button', {
		name: 'Borders',
		exact: true,
	})
	const cornerCell = importedTsv.locator('[data-workbook-cell="A1"]')
	const edgeCount = () =>
		cornerCell.evaluate(
			(cell) => (getComputedStyle(cell).boxShadow.match(/inset/g) ?? []).length,
		)
	await page.keyboard.press('Alt+Shift+Digit1')
	await expect.poll(edgeCount).toBe(1)
	await page.keyboard.press('Control+Shift+Digit7')
	await expect.poll(edgeCount).toBe(2)
	await bordersButton.click()
	await page
		.getByRole('menuitem', { name: 'Inside borders', exact: true })
		.click()
	await expect.poll(edgeCount).toBe(4)
	await address.fill('A1:B2')
	await address.press('Enter')
	await expect(borderTargetCell).toBeFocused()
	await page.keyboard.press('Alt+Shift+Digit6')
	await expect.poll(edgeCount).toBe(0)
	await undo.click()
	await expect.poll(edgeCount).toBe(4)
})

test('creates a presentation from Files, reopens it, and goes live', async ({
	page,
	browser,
	seedE2eUser,
	login,
}) => {
	const candidateRuntime = process.env.KODY_HYPERFRAMES_COMPAT_DIST
	if (candidateRuntime) {
		await page
			.context()
			.route('**/hyperframes/0.8.172/*.js.txt', async (route) => {
				const filename = basename(
					new URL(route.request().url()).pathname,
					'.txt',
				)
				await route.fulfill({
					contentType: 'text/plain',
					path: join(candidateRuntime, filename),
				})
			})
	}
	const username = `present-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	const root = `/@${username}/-/files`
	const create = page.getByRole('button', { name: 'Create', exact: true })
	const saved = page.getByText('Saved', { exact: true })

	await page.goto(root)
	await waitForClientHydration(page)
	await create.last().click()
	await page
		.getByRole('menuitem', { name: 'New presentation', exact: true })
		.click()
	await expect(page).toHaveURL(/\?file=/)
	await page.reload()
	const slide = page
		.getByRole('region', { name: 'Presentation', exact: true })
		.frameLocator('iframe[title="Presentation playback"]')
		.frameLocator('iframe[title="HyperFrames console"]')
		.frameLocator('hyperframes-player iframe')
		.frameLocator('iframe[title="Title slide"]')
	await expect(
		slide.getByRole('heading', { name: 'Untitled presentation', exact: true }),
	).toBeVisible({ timeout: 20_000 })
	const note = page.getByRole('textbox', { name: 'Note for this reveal' })
	await note.fill('Opening cue')
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(note).toHaveValue('Opening cue')
	await page.getByRole('button', { name: 'Teleprompter', exact: true }).click()
	await expect(
		page
			.getByRole('region', { name: 'Speaker notes' })
			.locator('[aria-current="step"]'),
	).toHaveText('Opening cue')
	await expect(page.getByRole('button', { name: 'Go live' })).toBeVisible()
	await expect(
		slide.getByRole('heading', { name: 'Untitled presentation', exact: true }),
	).toBeVisible()

	await page.getByRole('button', { name: 'Go live' }).click()
	const audience = page.getByRole('link', { name: 'Audience view' })
	await expect(audience).toHaveAttribute('href', /\/member\?session=/)
	const link = (await audience.getAttribute('href'))!
	const member = await page.context().newPage()
	const guest = await browser.newPage()
	try {
		await member.goto(link)
		await expect(
			member.getByRole('region', { name: 'Presentation' }),
		).toBeVisible()
		await expect(
			member.getByRole('region', { name: 'Speaker notes' }),
		).toHaveCount(0)
		await guest.goto(link)
		await expect(
			guest.getByRole('region', { name: 'Presentation' }),
		).toHaveCount(0)
		await page.getByRole('button', { name: 'End live' }).click()
		await expect(
			member.getByRole('link', { name: 'Open deck' }),
		).toHaveAttribute('href', /\/-\/files\?file=/)
	} finally {
		await member.close()
		await guest.close()
	}
})

test('opens workbook cell comments from the marker and from another sheet', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	page.setDefaultTimeout(12_000)
	const username = `workbook-comments-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.getByRole('button', { name: 'Add sheet', exact: true }).click()
	const sheet = page.getByRole('table', { name: 'Sheet 2', exact: true })
	const c2 = sheet.getByRole('textbox', { name: 'C2', exact: true })
	const d2 = sheet.getByRole('textbox', { name: 'D2', exact: true })
	await c2.press('Control+k')
	const linkedCellDialog = page.getByRole('dialog', { name: 'Link on C2' })
	const linkDestination = linkedCellDialog.getByRole('textbox', {
		name: 'Link destination',
	})
	await linkDestination.fill("'Sheet 1'!A1:B2")
	await linkedCellDialog.getByRole('button', { name: 'Save link' }).click()
	await sheet.getByRole('link', { name: 'Open link on C2' }).click()
	const firstSheet = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		firstSheet.getByRole('textbox', { name: 'B2', exact: true }),
	).toBeFocused()
	await page.keyboard.press('Alt+Digit1')
	const renameSheet = page.getByRole('dialog', { name: 'Rename sheet' })
	await renameSheet
		.getByRole('textbox', { name: 'Sheet name' })
		.fill("Team's plan")
	await renameSheet.getByRole('button', { name: 'Rename', exact: true }).click()
	await page.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	await c2.press('Control+k')
	await expect(linkDestination).toHaveValue("'Team''s plan'!A1:B2")
	await linkDestination.clear()
	await linkedCellDialog.getByRole('button', { name: 'Remove link' }).click()
	await c2.fill('10')
	await c2.press('Enter')
	await d2.fill('20')
	await d2.press('Enter')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('C2:D2')
	await address.press('Enter')
	await c2.click({ button: 'right' })
	const cellMenu = page.getByRole('menu', { name: 'Cell actions', exact: true })
	await cellMenu
		.getByRole('menuitem', { name: 'Clear contents', exact: true })
		.click()
	await expect(c2).toHaveValue('')
	await expect(d2).toHaveValue('')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(c2).toHaveValue('10')
	await expect(d2).toHaveValue('20')
	const headingMenu = page.getByRole('menu', {
		name: 'Row and column actions',
		exact: true,
	})
	const columnC = sheet.getByRole('button', {
		name: 'Select column C',
		exact: true,
	})
	const resizeColumnC = sheet.getByRole('separator', {
		name: 'Resize column C',
		exact: true,
	})
	const originalWidth = (await resizeColumnC.getAttribute('aria-valuenow'))!
	await columnC.press('Shift+F10')
	await headingMenu
		.getByRole('menuitem', { name: 'Fit column C to contents', exact: true })
		.click()
	await expect(resizeColumnC).not.toHaveAttribute(
		'aria-valuenow',
		originalWidth,
	)
	await columnC.click({ button: 'right' })
	await headingMenu
		.getByRole('menuitem', { name: 'Reset column width', exact: true })
		.click()
	await expect(resizeColumnC).toHaveAttribute('aria-valuenow', originalWidth)
	const columnDResize = sheet.getByRole('separator', {
		name: 'Resize column D',
		exact: true,
	})
	const selectedColumnD = sheet.getByRole('button', {
		name: 'Select column D',
		exact: true,
	})
	await columnC.click()
	await selectedColumnD.click({ modifiers: ['Shift'] })
	const resizeBox = (await resizeColumnC.boundingBox())!
	await page.mouse.move(
		resizeBox.x + resizeBox.width / 2,
		resizeBox.y + resizeBox.height / 2,
	)
	await page.mouse.down()
	await page.mouse.move(
		resizeBox.x + resizeBox.width / 2 + 32,
		resizeBox.y + resizeBox.height / 2,
	)
	const bulkWidth = String(Number(originalWidth) + 32)
	await expect(columnDResize).toHaveAttribute('aria-valuenow', bulkWidth)
	await page.mouse.up()
	await expect(resizeColumnC).toHaveAttribute('aria-valuenow', bulkWidth)
	await expect(columnDResize).toHaveAttribute('aria-valuenow', bulkWidth)
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(resizeColumnC).toHaveAttribute('aria-valuenow', originalWidth)
	await expect(columnDResize).toHaveAttribute('aria-valuenow', originalWidth)
	await columnC.click({ button: 'right' })
	await headingMenu
		.getByRole('menuitem', { name: 'Resize 2 columns…', exact: true })
		.click()
	const resizeDialog = page.getByRole('dialog', {
		name: 'Resize 2 columns',
		exact: true,
	})
	const widthField = resizeDialog.getByRole('spinbutton', {
		name: 'Column width in pixels',
		exact: true,
	})
	await widthField.fill('1')
	await resizeDialog
		.getByRole('button', { name: 'Resize', exact: true })
		.click()
	await expect(resizeDialog).toBeVisible()
	await widthField.fill('180')
	await resizeDialog
		.getByRole('button', { name: 'Resize', exact: true })
		.click()
	await expect(resizeColumnC).toHaveAttribute('aria-valuenow', '180')
	await expect(columnDResize).toHaveAttribute('aria-valuenow', '180')
	await columnC.click({ button: 'right' })
	await headingMenu
		.getByRole('menuitem', { name: 'Reset column widths', exact: true })
		.click()
	await expect(resizeColumnC).toHaveAttribute('aria-valuenow', originalWidth)
	await expect(columnDResize).toHaveAttribute('aria-valuenow', originalWidth)
	await d2.fill('Notes for the quarterly workbook review')
	await d2.press('Enter')
	await columnC.click()
	await selectedColumnD.click({ modifiers: ['Shift'] })
	await columnC.click({ button: 'right' })
	await headingMenu
		.getByRole('menuitem', { name: 'Resize 2 columns…', exact: true })
		.click()
	await resizeDialog
		.getByRole('button', { name: 'Fit to data', exact: true })
		.click()
	await expect(resizeDialog).toBeHidden()
	expect(
		Number(await resizeColumnC.getAttribute('aria-valuenow')),
	).toBeLessThan(Number(originalWidth))
	expect(
		Number(await columnDResize.getAttribute('aria-valuenow')),
	).toBeGreaterThan(Number(originalWidth))
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(resizeColumnC).toHaveAttribute('aria-valuenow', originalWidth)
	await expect(columnDResize).toHaveAttribute('aria-valuenow', originalWidth)
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(d2).toHaveValue('20')
	const rowTwo = sheet.getByRole('button', {
		name: 'Select row 2',
		exact: true,
	})
	const rowThree = sheet.getByRole('button', {
		name: 'Select row 3',
		exact: true,
	})
	await rowTwo.click()
	await rowThree.click({ modifiers: ['Shift'] })
	await rowTwo.click({ button: 'right' })
	await headingMenu
		.getByRole('menuitem', { name: 'Hide 2 rows', exact: true })
		.click()
	await expect(rowTwo).toBeHidden()
	await expect(rowThree).toBeHidden()
	const rowSix = sheet.getByRole('button', {
		name: 'Select row 6',
		exact: true,
	})
	await rowSix.click({ button: 'right' })
	await headingMenu
		.getByRole('menuitem', { name: 'Hide row 6', exact: true })
		.click()
	await sheet
		.getByRole('button', { name: 'Select row 1', exact: true })
		.click({ button: 'right' })
	await headingMenu
		.getByRole('menuitem', { name: 'Show rows 2 to 3', exact: true })
		.click()
	await expect(rowTwo).toBeVisible()
	await expect(rowThree).toBeVisible()
	await expect(rowSix).toBeHidden()
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(rowTwo).toBeHidden()
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(rowTwo).toBeVisible()
	await expect(rowThree).toBeVisible()
	await columnC.click()
	await page.keyboard.press('Control+Alt+Digit0')
	await expect(columnC).toBeHidden()
	await expect(sheet.locator('input:focus')).toHaveAttribute(
		'aria-label',
		/^D\d+$/,
	)
	const visibilityAddress = page.getByRole('textbox', { name: 'Cell address' })
	await visibilityAddress.fill('B1:D1')
	await visibilityAddress.press('Enter')
	await page.keyboard.press('Control+Shift+Digit0')
	await expect(columnC).toBeVisible()
	const columnD = sheet.getByRole('button', {
		name: 'Select column D',
		exact: true,
	})
	await columnC.click()
	await columnD.click({ modifiers: ['Shift'] })
	await page.keyboard.press('Alt+Shift+ArrowRight')
	await expect(
		sheet.getByRole('button', { name: 'Collapse columns C to D' }),
	).toBeVisible()
	await page.keyboard.press('Alt+Shift+ArrowUp')
	await expect(columnC).toBeHidden()
	await expect(columnD).toBeHidden()
	await expect(
		sheet.getByRole('button', { name: 'Expand columns C to D', exact: true }),
	).toBeVisible()
	await page.keyboard.press('Alt+Shift+ArrowDown')
	await expect(columnC).toBeVisible()
	await expect(columnD).toBeVisible()
	await columnC.click()
	await columnD.click({ modifiers: ['Shift'] })
	await page.keyboard.press('Alt+Shift+ArrowLeft')
	await expect(
		sheet.getByRole('button', { name: 'Collapse columns C to D' }),
	).toHaveCount(0)
	await c2.press('Shift+F10')
	await cellMenu
		.getByRole('menuitem', { name: 'Add note', exact: true })
		.click()
	const note = page.getByRole('dialog', { name: 'Note on C2', exact: true })
	await note
		.getByRole('textbox', { name: 'Cell note' })
		.fill('Check the source.')
	await note.getByRole('button', { name: 'Save note', exact: true }).click()
	await c2.click({ button: 'right' })
	await expect(
		cellMenu.getByRole('menuitem', { name: 'Edit note', exact: true }),
	).toBeVisible()
	await expect(
		cellMenu.getByRole('menuitem', { name: 'Comment', exact: true }),
	).toBeVisible()
	await page.keyboard.press('Escape')
	await c2.press('Control+Alt+m')
	const composer = page.getByRole('combobox', {
		name: 'New comment',
		exact: true,
	})
	await composer.fill('Check the workbook total.')
	await composer.press('ControlOrMeta+Enter')
	const message = page.getByText('Check the workbook total.', { exact: true })
	await expect(message).toBeVisible()
	const close = page.getByRole('button', {
		name: 'Close comments',
		exact: true,
	})
	await close.click()
	await page.reload()
	await waitForClientHydration(page)
	await expect(
		page.getByRole('tab', { name: "Team's plan", exact: true }),
	).toHaveAttribute('aria-selected', 'true')
	await page.getByRole('button', { name: 'Comments', exact: true }).click()
	await page.getByRole('button', { name: /Open discussion by/ }).click()
	await expect(sheet).toBeVisible()
	const marker = sheet.getByRole('button', {
		name: 'Open comment on C2',
		exact: true,
	})
	await expect(marker).toHaveAttribute('aria-pressed', 'true')
	await close.click()
	await c2.press('Control+Alt+Shift+a')
	await expect(message).toBeVisible()
	await expect(marker).toHaveAttribute('aria-pressed', 'true')
})

test('a live audience follows muted media and sees only the data it can read', async ({
	page,
	browser,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(120_000)
	const suffix = randomUUID().slice(0, 8)
	const owner = await seedE2eUser({ username: 'deck-owner-' + suffix })
	const viewer = await seedE2eUser({
		username: 'deck-viewer-' + suffix,
		email: 'deck-viewer-' + suffix + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	const origin = new URL(baseURL!).origin
	const { execFile } = await import('node:child_process')
	const { promisify } = await import('node:util')
	const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
	const { tmpdir } = await import('node:os')
	const temp = await mkdtemp(join(tmpdir(), 'kody-deck-data-'))
	const deckId = randomUUID()
	const importedId = randomUUID()
	const sourceId = randomUUID()
	const firstReveal = randomUUID()
	const nextReveal = randomUUID()
	const fileRoot = `/@${owner.username}/-/files?file=`
	const viewerContext = await browser.newContext({ baseURL })
	try {
		const audio = Buffer.alloc(44 + 8_000 * 5, 128)
		audio.write('RIFF', 0)
		audio.writeUInt32LE(audio.length - 8, 4)
		audio.write('WAVEfmt ', 8)
		audio.writeUInt32LE(16, 16)
		audio.writeUInt16LE(1, 20)
		audio.writeUInt16LE(1, 22)
		audio.writeUInt32LE(8_000, 24)
		audio.writeUInt32LE(8_000, 28)
		audio.writeUInt16LE(1, 32)
		audio.writeUInt16LE(8, 34)
		audio.write('data', 36)
		audio.writeUInt32LE(audio.length - 44, 40)
		const media = `<audio controls id="cue" src="data:audio/wav;base64,${audio.toString('base64')}"></audio>`
		const { nativePresentationComposition } =
			await import('../packages/worker/universal/native-presentation-composition.ts')
		const importedHtml = nativePresentationComposition({
			version: 1,
			slides: ['Imported opening', 'Imported closing'].map((title) => ({
				id: randomUUID(),
				title,
				html: '<h1>' + title + '</h1>',
			})),
		})
		const code = join(temp, 'fixture.mjs')
		await writeFile(
			code,
			`
			import { kody } from 'kody:runtime'
			export default async function main() {
				const source = await kody.fileCreate({
					file_id: '${sourceId}', write_id: crypto.randomUUID(), name: 'Source.json',
					media_type: 'application/json', content: '{"total":91}',
				})
				const deck = await kody.fileCreate({
					file_id: '${deckId}', write_id: crypto.randomUUID(), name: 'Data review',
					media_type: 'application/vnd.kody.presentation+json',
					content: JSON.stringify({version:1, slides:[{
						id:crypto.randomUUID(), title:'Report', fragments:[0,1],
						revealIds:['${firstReveal}','${nextReveal}'],
						notes:'Opening cue\\n[click] Next cue',
						html:'<output></output><span id="reveal"></span><script>function render(){document.querySelector("output").textContent=globalThis.kodyPresentationData?.sales?.total ?? "No data";document.querySelector("#reveal").textContent=globalThis.kodyPresentationPosition?.revealId ?? "";}render();addEventListener("kody-presentation-data",render);addEventListener("kody-presentation-position",render);</script>'+${JSON.stringify(media)},
					}]}),
				})
				if (!source.ok || !deck.ok) throw Error('Could not create fixtures')
				if (deck.file.id !== '${deckId}') throw Error('Unexpected deck fixture ID: ' + deck.file.id)
				const {file} = await kody.fileGet({file_id: deck.file.id})
				const result = await kody.presentationPatch({
					file_id: file.id, base_revision_id: file.headVersion ?? file.revisionId,
					write_id: crypto.randomUUID(), data_sources:{sales:{fileId:'${sourceId}'}},
					approve_audience_data:{sales:{total:8}},
				})
				if (!result.ok) throw Error('Could not configure deck data')
				const imported = await kody.presentationImportHyperFrames({
					file_id: '${importedId}', write_id: crypto.randomUUID(),
					name: 'Imported thumbnail fixture', html: ${JSON.stringify(importedHtml)},
				})
				if (!imported.ok) throw Error('Could not import thumbnail fixture')
			}
		`,
		)
		await promisify(execFile)(
			process.execPath,
			[
				'tools/control-kody.ts',
				'execute',
				'--origin',
				origin,
				'--org',
				owner.username,
				'--email',
				owner.email,
				'--password',
				owner.password,
				'--cookie-file',
				join(temp, 'session'),
				'--code-file',
				code,
			],
			{ timeout: 60_000 },
		)

		await page.goto(fileRoot + importedId)
		await waitForClientHydration(page)
		await page.getByRole('button', { name: 'Slides', exact: true }).click()
		const importedRail = page.getByRole('navigation', { name: 'Slides' })
		const importedFrames = importedRail.locator(
			'iframe[title="Slide thumbnail"]',
		)
		await expect(importedFrames).toHaveCount(2)
		for (const [index, title] of [
			'Imported opening',
			'Imported closing',
		].entries()) {
			const image = importedFrames
				.nth(index)
				.contentFrame()
				.frameLocator('iframe[title="HyperFrames console"]')
				.frameLocator('hyperframes-player iframe')
				.frameLocator('iframe[title="' + title + '"]')
			await expect(image.locator('h1')).toHaveText(title)
		}

		const response = await viewerContext.request.post('/auth', {
			data: { ...viewer, mode: 'login' },
		})
		expect(response.ok()).toBe(true)
		const acceptance = await viewerContext.newPage()
		const invite = async (id: string) => {
			await page.goto(fileRoot + id)
			await waitForClientHydration(page)
			await page
				.getByRole('button', { name: 'More actions', exact: true })
				.click()
			await page
				.getByRole('button', { name: 'Details & permissions', exact: true })
				.click()
			const dialog = page.getByRole('dialog')
			await dialog
				.getByRole('combobox', { name: 'Add people', exact: true })
				.fill(viewer.email)
			await page
				.getByRole('option', { name: `Invite ${viewer.email}`, exact: true })
				.click()
			await dialog.getByRole('button', { name: 'Share', exact: true }).click()
			const url = await dialog
				.getByRole('textbox', { name: 'Invitation link', exact: true })
				.inputValue()
			await dialog.getByRole('button', { name: 'Done', exact: true }).click()
			await acceptance.goto(url)
			await waitForClientHydration(acceptance)
			await acceptance
				.getByRole('button', { name: 'Accept invitation' })
				.click()
			await expect(acceptance).toHaveURL(new RegExp(id))
		}
		await invite(deckId)
		await page
			.getByRole('button', { name: 'Print presentation', exact: true })
			.click()
		const printing = page.getByRole('dialog', {
			name: 'Print presentation',
			exact: true,
		})
		const printPreview = printing.frameLocator(
			'iframe[title="Presentation print preview"]',
		)
		const printedSlide = printPreview
			.frameLocator('iframe[title="Slide thumbnail"]')
			.frameLocator('iframe[title="HyperFrames console"]')
			.frameLocator('hyperframes-player iframe')
			.frameLocator('iframe[title="Report"]')
		await expect(printedSlide.locator('#reveal')).toHaveText(nextReveal)
		await expect(
			printing.getByRole('button', { name: 'Print or save PDF' }),
		).toBeEnabled()
		await printing.getByRole('combobox', { name: 'Reveal to print' }).click()
		await printing
			.getByRole('option', { name: 'First reveal', exact: true })
			.click()
		await expect(printedSlide.locator('#reveal')).toHaveText(firstReveal)
		await expect(
			printing.getByRole('button', { name: 'Print or save PDF' }),
		).toBeEnabled()
		await printPreview.locator('body').evaluate((body) => {
			const view = body.ownerDocument.defaultView
			if (view)
				view.print = () => {
					body.dataset.printed = 'true'
				}
		})
		await printing.getByRole('button', { name: 'Print or save PDF' }).click()
		await expect(printPreview.locator('body')).toHaveAttribute(
			'data-printed',
			'true',
		)
		await printing.getByRole('button', { name: 'Cancel', exact: true }).click()

		await page.getByRole('button', { name: 'Go live', exact: true }).click()
		const link = page.getByRole('link', { name: 'Audience view' })
		await expect(link).toHaveAttribute('href', /member\?session=/)
		const watching = await viewerContext.newPage()
		let audienceSocket: WebSocketRoute | undefined
		let allowAudienceConnection = true
		await watching.routeWebSocket('**/file-session/**', (socket) => {
			if (!allowAudienceConnection) {
				void socket.close({ code: 1012 })
				return
			}
			audienceSocket = socket
			socket.connectToServer()
		})
		await watching.goto((await link.getAttribute('href'))!)
		const slide = (deckPage: typeof page) =>
			deckPage
				.frameLocator('iframe[title="Presentation playback"]')
				.frameLocator('iframe[title="HyperFrames console"]')
				.frameLocator('hyperframes-player iframe')
				.frameLocator('iframe[title="Report"]')
		const value = slide(watching).locator('output')
		await expect(value).toHaveText('8', { timeout: 15000 })
		const reveal = slide(watching).locator('#reveal')
		await expect(reveal).toHaveText(firstReveal)
		expect(audienceSocket).toBeDefined()
		allowAudienceConnection = false
		await audienceSocket!.close({ code: 1012 })
		await expect(watching.getByText('Presenter reconnecting')).toBeVisible()
		await page
			.getByRole('button', { name: 'Teleprompter', exact: true })
			.click()
		const cue = page
			.getByRole('region', { name: 'Speaker notes' })
			.locator('[aria-current="step"]')
		await expect(cue).toHaveText('Opening cue')
		await page
			.frameLocator('iframe[title="Presentation playback"]')
			.frameLocator('iframe[title="HyperFrames console"]')
			.locator('hyperframes-slideshow')
			.press('ArrowRight')
		await expect(cue).toHaveText('Next cue')
		await expect(reveal).toHaveText(firstReveal)
		allowAudienceConnection = true
		await expect(reveal).toHaveText(nextReveal)
		await page.getByRole('button', { name: 'Create session invite' }).click()
		const inviteLink = page.getByRole('link', { name: 'Open invitation' })
		await expect(inviteLink).toHaveAttribute('href', /invite=1/)
		const guest = await browser.newPage({ baseURL })
		try {
			const response = await guest.goto(
				(await inviteLink.getAttribute('href'))!,
			)
			expect(response?.ok()).toBe(true)
			const audienceDocument = await response!.text()
			expect(audienceDocument).not.toContain('Opening cue')
			expect(audienceDocument).not.toContain('Next cue')
			await expect(slide(guest).locator('#reveal')).toHaveText(nextReveal)
			await expect(guest).toHaveTitle('Data review | Kody')
			await page.getByRole('button', { name: 'Revoke session invite' }).click()
			await expect(
				page.getByRole('button', { name: 'Create session invite' }),
			).toBeEnabled()
			await expect(
				guest.getByRole('region', { name: 'Presentation' }),
			).toHaveCount(0)
			await expect(
				guest.getByRole('heading', { name: 'This link is unavailable' }),
			).toBeVisible()
			await expect(guest).toHaveTitle('Shared file')
			await expect(reveal).toHaveText(nextReveal)
		} finally {
			await guest.close()
		}
		const audienceAudio = slide(watching).locator('audio')
		const presenterAudio = slide(page).locator('audio')
		await expect(audienceAudio).toHaveJSProperty('muted', true)
		await presenterAudio.evaluate(async (audio: HTMLAudioElement) => {
			audio.currentTime = 1
			await audio.play()
		})
		await expect(audienceAudio).toHaveJSProperty('paused', false)
		await presenterAudio.evaluate((audio: HTMLAudioElement) => audio.pause())
		await expect(audienceAudio).toHaveJSProperty('paused', true)
		await expect
			.poll(() =>
				audienceAudio.evaluate((audio: HTMLAudioElement) => audio.currentTime),
			)
			.toBeGreaterThanOrEqual(1)
		await watching.getByRole('button', { name: 'Unmute', exact: true }).click()
		await expect(audienceAudio).toHaveJSProperty('muted', false)
		await invite(sourceId)
		await expect(value).toHaveText('91', { timeout: 15000 })
	} finally {
		await viewerContext.close()
		await rm(temp, { recursive: true, force: true })
	}
})

test('pastes inline cell formatting from an external HTML table', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'external-format-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New workbook' }).click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	await cell('B1').fill('Keep me')
	await cell('B1').press('Enter')
	await page.evaluate(() =>
		navigator.clipboard.write([
			new ClipboardItem({
				'text/html': new Blob(
					[
						'<table><tr><td style="background-color:rgb(213,238,221);text-align:right;font-size:18px"><strong>=1+1</strong></td></tr></table>',
					],
					{ type: 'text/html' },
				),
				'text/plain': new Blob(['=1+1'], { type: 'text/plain' }),
			}),
		]),
	)
	await expect(cell('A1')).toBeEditable()
	await cell('A1').press('ControlOrMeta+v')
	await expect(cell('A1')).toHaveValue('=1+1')
	await expect(cell('A1')).toHaveCSS('font-weight', '700')
	await cell('B1').click()
	await expect(grid.locator('[data-workbook-cell="A1"]')).toHaveCSS(
		'background-color',
		'rgb(213, 238, 221)',
	)
	await page.getByRole('button', { name: 'Paste special', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Paste formatting only', exact: true })
		.click()
	await expect(cell('B1')).toHaveValue('Keep me')
	await expect(cell('B1')).toHaveCSS('font-size', '18px')
	await expect(cell('B1')).toHaveCSS('font-weight', '700')
	await cell('B1').press('ControlOrMeta+c')
	const copied = await page.evaluate(async () => {
		const clipboard = await navigator.clipboard.read()
		const item = clipboard.find((item) => item.types.includes('text/html'))!
		const html = await (await item.getType('text/html')).text()
		const cell = new DOMParser()
			.parseFromString(html, 'text/html')
			.querySelector('td')!
		return {
			text: cell.textContent,
			fill: cell.style.backgroundColor,
			fontWeight: cell.style.fontWeight,
			fontSize: cell.style.fontSize,
		}
	})
	expect(copied).toEqual({
		text: 'Keep me',
		fill: 'rgb(213, 238, 221)',
		fontWeight: 'bold',
		fontSize: '13.5pt',
	})
	await cell('C1').fill('12')
	await cell('C1').press('Enter')
	await cell('C1').focus()
	await page.getByRole('button', { name: 'Number format', exact: true }).click()
	await page
		.getByRole('menuitemradio', { name: 'Currency (USD)', exact: true })
		.click()
	await expect(cell('C1')).toHaveValue('$12.00')
	await cell('C1').press('ControlOrMeta+c')
	const amounts = await page.evaluate(async () => {
		const clipboard = await navigator.clipboard.read()
		const item = clipboard.find((item) => item.types.includes('text/html'))!
		const html = await (await item.getType('text/html')).text()
		return [
			await navigator.clipboard.readText(),
			new DOMParser().parseFromString(html, 'text/html').querySelector('td')
				?.textContent,
		]
	})
	expect(amounts).toEqual(['12', '$12.00'])
})

test('pastes workbook values and paints cell formatting', async ({
	page,
	seedE2eUser,
	login,
}) => {
	// This scenario covers workbook formatting, pivots, filters and printing.
	test.setTimeout(240_000)
	page.setDefaultTimeout(15_000)
	const username = 'paste-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const sheetTab = page.getByRole('tab', { name: 'Sheet 1', exact: true })
	await page.getByRole('button', { name: 'Tab color', exact: true }).click()
	await page
		.getByRole('menu', { name: 'Tab color', exact: true })
		.getByRole('menuitemradio', { name: 'Blue', exact: true })
		.click()
	await expect(sheetTab).toHaveCSS('border-bottom-color', 'rgb(29, 78, 216)')
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	await cell('A1').fill('=SEQUENCE(2,2)')
	await cell('A1').press('Enter')
	await expect(cell('B2')).toHaveValue('4')
	await cell('C2').press('Alt+Equal')
	await expect(cell('C2')).toHaveValue('7')
	await cell('C2').fill('')
	await cell('C2').press('Enter')
	await expect(cell('C2')).toHaveValue('')
	await cell('J1').fill('=DATE(1970,1,1)')
	await cell('J1').press('Enter')
	await expect(cell('J1')).toHaveValue('1970/01/01')
	await cell('J1').fill('25569')
	await cell('J1').press('Enter')
	await cell('J1').click()
	const numberFormat = page.getByRole('button', {
		name: 'Number format',
		exact: true,
	})
	await numberFormat.click()
	await page.getByRole('menuitemradio', { name: 'Date', exact: true }).click()
	await cell('J2').fill('=ISDATE(J1)')
	await cell('J2').press('Enter')
	await expect(cell('J2')).toHaveValue('TRUE')
	await cell('J2').fill('')
	await cell('J2').press('Enter')
	await cell('J1').click()
	await numberFormat.click()
	await page
		.getByRole('menuitemradio', { name: 'Automatic', exact: true })
		.click()
	await cell('J1').click()
	const formulaBar = page.getByLabel('Cell value or formula', { exact: true })
	await formulaBar.fill('=A1:A2+1')
	await formulaBar.press('ControlOrMeta+Shift+Enter')
	await expect(formulaBar).toHaveValue('=ARRAYFORMULA(A1:A2+1)')
	await expect(cell('J1')).toHaveValue('2')
	await expect(cell('J2')).toHaveValue('4')
	await cell('J1').fill('=ARRAYFORMULA(A1:A2+2)')
	await cell('J1').press('ControlOrMeta+Shift+Enter')
	await expect(formulaBar).toHaveValue('=ARRAYFORMULA(A1:A2+2)')
	await expect(cell('J2')).toHaveValue('5')
	await cell('J1').fill('=SUM(A1,')
	const inCellArguments = page.getByRole('note', { name: 'Formula arguments' })
	await expect(inCellArguments.locator('[aria-current="true"]')).toHaveText(
		'[value2',
	)
	await cell('J1').press('ArrowLeft')
	await expect(inCellArguments.locator('[aria-current="true"]')).toHaveText(
		'value1',
	)
	await cell('J1').press('Shift+F1')
	await expect(inCellArguments).toBeHidden()
	await cell('J1').press('Shift+F1')
	await expect(inCellArguments.locator('[aria-current="true"]')).toHaveText(
		'value1',
	)
	await cell('J1').press('Escape')
	await expect(inCellArguments).toBeHidden()
	await cell('J1').click()
	await formulaBar.fill('=AVERAGE.W')
	const weighted = page.getByRole('option', {
		name: 'AVERAGE.WEIGHTED',
		exact: true,
	})
	await expect(weighted).toHaveAccessibleDescription(
		'AVERAGE.WEIGHTED(values, weights, [more_values, more_weights, …])',
	)
	await weighted.click()
	await expect(formulaBar).toHaveValue('=AVERAGE.WEIGHTED(')
	const formulaArguments = page.getByRole('note', { name: 'Formula arguments' })
	await expect(formulaArguments).toContainText(
		'AVERAGE.WEIGHTED(values, weights',
	)
	await formulaBar.fill('=AVERAGE.WEIGHTED(SUM(')
	await expect(formulaArguments).toHaveText('SUM(value1, [value2, …])')
	await formulaBar.fill('=AVERAGE.WEIGHTED(SUM(A1:B2),')
	await expect(formulaArguments).toContainText(
		'AVERAGE.WEIGHTED(values, weights',
	)
	await expect(formulaArguments.locator('[aria-current="true"]')).toHaveText(
		'weights',
	)
	await formulaBar.fill('=AVERAGE.WEIGHTED({1,2},"a,b",')
	await expect(formulaArguments.locator('[aria-current="true"]')).toHaveText(
		'[more_values',
	)
	await formulaBar.press('Shift+F1')
	await expect(formulaArguments).toBeHidden()
	await formulaBar.press('Shift+F1')
	await expect(formulaArguments).toBeVisible()
	await formulaBar.fill('=FLAT')
	const flatten = page.getByRole('option', { name: 'FLATTEN', exact: true })
	await expect(flatten).toHaveAccessibleDescription(
		'FLATTEN(range1, [range2, …])',
	)
	await flatten.click()
	await expect(formulaBar).toHaveValue('=FLATTEN(')
	await formulaBar.fill('=MINU')
	const minus = page.getByRole('option', { name: 'MINUS', exact: true })
	await expect(minus).toHaveAccessibleDescription('MINUS(minuend, subtrahend)')
	await minus.click()
	await expect(formulaBar).toHaveValue('=MINUS(')
	await formulaBar.fill('=TO_DOL')
	const dollars = page.getByRole('option', { name: 'TO_DOLLARS', exact: true })
	await expect(dollars).toHaveAccessibleDescription('TO_DOLLARS(value)')
	await expect(dollars.getByText('(value)', { exact: true })).toBeVisible()
	await dollars.click()
	await expect(formulaBar).toHaveValue('=TO_DOLLARS(')
	await formulaBar.press('End')
	await formulaBar.pressSequentially('B2)')
	await formulaBar.press('Enter')
	await expect(cell('J1')).toHaveValue('$4.00')
	await formulaBar.fill('=TO_DLS(B2)')
	await formulaBar.evaluate((input) =>
		(input as HTMLInputElement).setSelectionRange(5, 5),
	)
	await formulaBar.pressSequentially('O')
	await dollars.click()
	await expect(formulaBar).toHaveValue('=TO_DOLLARS(B2)')
	await expect
		.poll(() =>
			formulaBar.evaluate(
				(input) => (input as HTMLInputElement).selectionStart,
			),
		)
		.toBe(12)
	await formulaBar.press('Enter')
	await expect(cell('J1')).toHaveValue('$4.00')
	await cell('J1').fill('')
	await cell('J1').press('Enter')
	await expect(cell('J1')).toHaveValue('')
	await cell('J1').fill('=HYPERLINK("https://example.com/review","Review")')
	await cell('J1').press('Enter')
	await expect(cell('J1')).toHaveValue('Review')
	const formulaLink = grid.getByRole('link', {
		name: 'Open link on J1',
		exact: true,
	})
	await expect(formulaLink).toHaveAttribute(
		'href',
		'https://example.com/review',
	)
	await cell('J1').fill('')
	await cell('J1').press('Enter')
	await expect(formulaLink).toHaveCount(0)
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:B2')
	await address.press('Enter')
	const summary = page.getByRole('button', { name: /^Selection summary,/ })
	await expect(summary).toHaveText('Sum 10')
	await summary.click()
	await expect(
		page.getByRole('menuitemradio', { name: 'Count 4', exact: true }),
	).toBeVisible()
	await expect(
		page.getByRole('menuitemradio', { name: 'Minimum 1', exact: true }),
	).toBeVisible()
	await page
		.getByRole('menuitemradio', { name: 'Maximum 4', exact: true })
		.click()
	await expect(summary).toHaveText('Maximum 4')

	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await cell('B2').evaluate(async (input) => {
		const clipboardData = new DataTransfer()
		input.dispatchEvent(
			new ClipboardEvent('copy', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
		await navigator.clipboard.writeText(clipboardData.getData('text/plain'))
	})
	await cell('D1').focus()
	await page.getByRole('button', { name: 'Number format', exact: true }).click()
	await page.getByRole('menuitemradio', { name: 'Number', exact: true }).click()
	await cell('D1').press('ControlOrMeta+Shift+v')
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('1')
	await expect(cell('D1')).toHaveValue('1.00')
	await page.getByRole('button', { name: 'Number format', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Custom number format', exact: true })
		.click()
	const customFormat = page.getByRole('dialog', {
		name: 'Custom number format',
	})
	await customFormat.getByLabel('Format code').fill('[Red]"ID "0000')
	await expect(customFormat.getByLabel('Format preview')).toHaveText('ID 0001')
	await expect(customFormat.getByLabel('Format preview')).toHaveCSS(
		'color',
		'rgb(255, 0, 0)',
	)
	await customFormat.getByRole('button', { name: 'Apply', exact: true }).click()
	await expect(cell('D1')).toHaveValue('ID 0001')
	await expect(cell('D1')).toHaveCSS('color', 'rgb(255, 0, 0)')
	await cell('D1').focus()
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('1')
	await page.getByRole('button', { name: 'Number format', exact: true }).click()
	await page.getByRole('menuitemradio', { name: 'Number', exact: true }).click()
	await expect(cell('D1')).toHaveValue('1.00')
	await page.getByRole('button', { name: 'Number format', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Increase decimal places', exact: true })
		.click()
	await expect(cell('D1')).toHaveValue('1.000')
	await page.getByRole('button', { name: 'Number format', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Decrease decimal places', exact: true })
		.click()
	await expect(cell('D1')).toHaveValue('1.00')
	await cell('D1').focus()
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('1')
	await page.getByRole('button', { name: 'Number format', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Choose currency', exact: true })
		.click()
	const currencyFormat = page.getByRole('dialog', { name: 'Currency format' })
	await currencyFormat
		.getByRole('combobox', { name: 'Currency', exact: true })
		.fill('EUR')
	await currencyFormat
		.getByRole('option', { name: 'Euro · EUR', exact: true })
		.click()
	await currencyFormat
		.getByRole('button', { name: 'Apply', exact: true })
		.click()
	await expect(cell('D1')).toHaveValue('€1.00')
	await cell('J4').fill('=TO_TEXT(D1)')
	await cell('J4').press('Enter')
	await expect(cell('J4')).toHaveValue('€1.00')
	await cell('D1').focus()
	await page.getByRole('button', { name: 'Number format', exact: true }).click()
	await page.getByRole('menuitemradio', { name: 'Number', exact: true }).click()
	await expect(cell('D1')).toHaveValue('1.00')
	await expect(cell('J4')).toHaveValue('1.00')
	await cell('J4').fill('')
	await cell('J4').press('Enter')
	await expect(cell('E2')).toHaveValue('4')
	await page.evaluate(() => navigator.clipboard.writeText('=1+1'))
	await cell('D4').press('ControlOrMeta+Shift+v')
	await expect(cell('D4')).toHaveValue('=1+1')
	await page.evaluate(() =>
		navigator.clipboard.writeText('North\tSouth\tWest\n1\t2\t3'),
	)
	await address.fill('G1')
	await address.press('Enter')
	const pasteSpecial = page.getByRole('button', {
		name: 'Paste special',
		exact: true,
	})
	const openPasteSpecial = async (
		method: 'keyboard' | 'pointer' = 'keyboard',
	) => {
		if (method === 'pointer') await pasteSpecial.click()
		else await pasteSpecial.press('Enter')
		await expect(
			page.getByRole('menu', { name: 'Paste special', exact: true }),
		).toBeVisible()
	}
	await openPasteSpecial('pointer')
	await page
		.getByRole('menuitem', { name: 'Paste transposed values', exact: true })
		.click()
	await expect(cell('G3')).toHaveValue('West')
	await expect(cell('H3')).toHaveValue('3')
	await address.fill('G5')
	await address.press('Enter')
	await openPasteSpecial()
	await page
		.getByRole('menuitem', { name: 'Paste values only', exact: true })
		.press('Enter')
	await expect(cell('I5')).toHaveValue('West')
	await expect(cell('I6')).toHaveValue('3')
	await cell('J5').fill('=G6')
	await cell('J5').press('Enter')
	await cell('K5').fill('Skip me')
	await cell('K5').press('Enter')
	await cell('K5').focus()
	await page.getByRole('button', { name: 'Bold', exact: true }).click()
	await cell('K6').fill('Keep me')
	await cell('K6').press('Enter')
	await expect(cell('J5')).toHaveValue('1')
	await address.fill('J5:K5')
	await address.press('Enter')
	await page.keyboard.press('ControlOrMeta+c')
	await address.fill('J6')
	await address.press('Enter')
	await openPasteSpecial()
	await page
		.getByRole('menuitem', { name: 'Paste formulas only', exact: true })
		.press('Enter')
	await address.fill('J6')
	await address.press('Enter')
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('=G7')
	await expect(cell('K6')).toHaveValue('Keep me')
	await address.fill('J7')
	await address.press('Enter')
	await openPasteSpecial()
	await page
		.getByRole('menuitem', { name: 'Paste transposed cells', exact: true })
		.press('Enter')
	await address.fill('J7')
	await address.press('Enter')
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('=G8')
	await expect(cell('J8')).toHaveValue('Skip me')
	await expect(cell('J8')).toHaveCSS('font-weight', '700')
	const undoPaste = page.getByRole('button', { name: 'Undo', exact: true })
	for (let change = 0; change < 6; change++) await undoPaste.click()
	await expect(cell('J5')).toHaveValue('')
	await cell('D1').focus()
	await page.getByRole('button', { name: 'Borders', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Outside borders', exact: true })
		.click()
	const borderedCell = page.locator('[data-workbook-cell="D1"]')
	const bordersBeforePaste = await borderedCell.evaluate(
		(cell) => getComputedStyle(cell).boxShadow,
	)
	expect(bordersBeforePaste).toContain('inset')
	const sourceWidth = grid.getByRole('separator', {
		name: 'Resize column B',
		exact: true,
	})
	const destinationWidth = grid.getByRole('separator', {
		name: 'Resize column D',
		exact: true,
	})
	const originalWidth = (await destinationWidth.getAttribute('aria-valuenow'))!
	await sourceWidth.press('ArrowRight')
	const copiedWidth = (await sourceWidth.getAttribute('aria-valuenow'))!
	expect(copiedWidth).not.toBe(originalWidth)
	await address.fill('B2')
	await address.press('Enter')
	await page.keyboard.press('ControlOrMeta+c')
	await address.fill('D1')
	await address.press('Enter')
	await openPasteSpecial()
	await page
		.getByRole('menuitem', { name: 'Paste all except borders', exact: true })
		.press('Enter')
	await expect(cell('D1')).toHaveValue('4')
	await expect(borderedCell).toHaveCSS('box-shadow', bordersBeforePaste)
	await undoPaste.click()
	await expect(cell('D1')).toHaveValue('1.00')
	await openPasteSpecial()
	await page
		.getByRole('menuitem', { name: 'Paste column widths only', exact: true })
		.press('Enter')
	await expect(destinationWidth).toHaveAttribute('aria-valuenow', copiedWidth)
	await expect(cell('D1')).toHaveValue('1.00')
	await undoPaste.click()
	await expect(destinationWidth).toHaveAttribute('aria-valuenow', originalWidth)
	await undoPaste.click()
	await address.fill('G1')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Data validation', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Add dropdown', exact: true })
		.click()
	const copyDropdown = page.getByRole('dialog', {
		name: 'Dropdown · G1',
		exact: true,
	})
	await copyDropdown
		.getByRole('textbox', { name: 'Options, one per line' })
		.fill('North\nSouth')
	await copyDropdown
		.getByRole('button', { name: 'Save dropdown', exact: true })
		.click()
	await address.fill('G1')
	await address.press('Enter')
	await page.keyboard.press('ControlOrMeta+c')
	await address.fill('F4')
	await address.press('Enter')
	await openPasteSpecial()
	await page
		.getByRole('menuitem', { name: 'Paste data validation only', exact: true })
		.press('Enter')
	const pastedDropdown = grid.getByRole('button', {
		name: 'Options for F4',
		exact: true,
	})
	await expect(pastedDropdown).toBeVisible()
	await expect(cell('F4')).toHaveValue('')
	await undoPaste.click()
	await expect(pastedDropdown).toHaveCount(0)
	await undoPaste.click()
	await address.fill('G1')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const copyCondition = page.getByRole('dialog', {
		name: 'Conditional formatting · G1',
		exact: true,
	})
	await copyCondition
		.getByRole('combobox', { name: 'Condition', exact: true })
		.click()
	await page.getByRole('option', { name: 'Is not empty', exact: true }).click()
	await copyCondition
		.getByRole('button', { name: 'Save rule', exact: true })
		.click()
	const formattedCell = grid.locator('[data-workbook-cell="G3"]')
	const initialFill = await formattedCell.evaluate(
		(cell) => getComputedStyle(cell).backgroundColor,
	)
	await address.fill('G1')
	await address.press('Enter')
	await page.keyboard.press('ControlOrMeta+c')
	await address.fill('G3')
	await address.press('Enter')
	await openPasteSpecial()
	await page
		.getByRole('menuitem', {
			name: 'Paste conditional formatting only',
			exact: true,
		})
		.press('Enter')
	await expect(cell('G3')).toHaveValue('West')
	await address.fill('G1')
	await address.press('Enter')
	await expect(formattedCell).not.toHaveCSS('background-color', initialFill)
	await undoPaste.click()
	await expect(formattedCell).toHaveCSS('background-color', initialFill)
	await undoPaste.click()
	await address.fill('D1')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Vertical alignment', exact: true })
		.click()
	await page.getByRole('menuitemradio', { name: 'Top', exact: true }).click()
	const alignedCell = grid.locator('[data-workbook-cell="D1"]')
	await expect(alignedCell).toHaveCSS('vertical-align', 'top')
	const fontSize = page.getByRole('textbox', {
		name: 'Font size (pt)',
		exact: true,
	})
	await fontSize.fill('18')
	await fontSize.press('Enter')
	await expect(cell('D1')).toHaveCSS('font-size', '24px')
	await page.getByRole('button', { name: 'Font', exact: true }).click()
	await page
		.getByRole('menuitemradio', { name: 'Courier New', exact: true })
		.click()
	await expect(cell('D1')).toHaveCSS('font-family', /Courier New.*monospace/)
	await cell('D1').focus()
	await page.getByRole('button', { name: 'Bold', exact: true }).click()
	await cell('D1').press('ControlOrMeta+c')
	await cell('A1').click()
	await openPasteSpecial()
	await page
		.getByRole('menuitem', { name: 'Paste formatting only', exact: true })
		.press('Enter')
	await expect(grid.locator('[data-workbook-cell="A1"]')).toHaveCSS(
		'vertical-align',
		'top',
	)
	await expect(cell('A1')).toHaveCSS('font-family', /Courier New.*monospace/)
	await expect(cell('A1')).toHaveCSS('font-size', '24px')
	await expect(cell('A1')).toHaveCSS('font-weight', '700')
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('=SEQUENCE(2,2)')
	await undoPaste.click()
	await cell('D1').focus()
	await page
		.getByRole('button', { name: 'Copy cell formatting', exact: true })
		.click()
	await expect(
		page.getByRole('button', { name: 'Cancel format painter' }),
	).toHaveAttribute('aria-pressed', 'true')
	await cell('A1').click()
	await expect(cell('A1')).toHaveValue('1.00')
	await expect(cell('A1')).toHaveCSS('font-weight', '700')
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('=SEQUENCE(2,2)')
	await expect(cell('B2')).toHaveValue('4')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('A1')).toHaveValue('1')
	await cell('D1').press('ControlOrMeta+Alt+c')
	await expect(
		page.getByRole('button', { name: 'Apply copied formatting' }),
	).toBeVisible()
	await cell('A1').click()
	await cell('A1').press('ControlOrMeta+Alt+v')
	await expect(cell('A1')).toHaveCSS('font-weight', '700')
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('=SEQUENCE(2,2)')
	await undoPaste.click()
	await expect(cell('A1')).toHaveValue('1')
	await cell('D1').focus()
	await page
		.getByRole('button', { name: 'Copy cell formatting', exact: true })
		.dblclick()
	const paintStart = (await cell('E5').boundingBox())!
	const paintEnd = (await cell('F5').boundingBox())!
	await page.mouse.move(
		paintStart.x + paintStart.width / 2,
		paintStart.y + paintStart.height / 2,
	)
	await page.mouse.down()
	await page.mouse.move(
		paintEnd.x + paintEnd.width / 2,
		paintEnd.y + paintEnd.height / 2,
	)
	await page.mouse.up()
	await expect(cell('E5')).toHaveCSS('font-weight', '700')
	await expect(cell('F5')).toHaveCSS('font-weight', '700')
	await cell('E6').click()
	await expect(cell('E6')).toHaveCSS('font-weight', '700')
	await cell('E6').press('Escape')
	await cell('F6').click()
	await expect(cell('F6')).not.toHaveCSS('font-weight', '700')
	await page.evaluate(() =>
		navigator.clipboard.writeText(
			'Name\tAmount\nNorth\t10\nnorth\t20\nSouth\t30',
		),
	)
	await cell('J1').press('ControlOrMeta+Shift+v')
	await expect(cell('K4')).toHaveValue('30')
	await cell('K2').click()
	await page.getByRole('button', { name: 'Edit cells', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Select current data region', exact: true })
		.click()
	await expect(address).toHaveValue('J1:K4')
	await cell('K2').click()
	await page.getByRole('button', { name: 'Edit cells', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Remove duplicates', exact: true })
		.click()
	const duplicates = page.getByRole('dialog', {
		name: 'Remove duplicates · J1:K4',
		exact: true,
	})
	await duplicates
		.getByRole('checkbox', { name: 'First row is a header' })
		.check()
	await duplicates
		.getByRole('checkbox', { name: 'Column K · Amount', exact: true })
		.uncheck()
	await duplicates
		.getByRole('button', { name: 'Remove duplicates', exact: true })
		.click()
	await expect(duplicates.getByRole('status')).toHaveText(
		'Removed 1 duplicate row.',
	)
	await duplicates.getByRole('button', { name: 'Done', exact: true }).click()
	await expect(cell('J1')).toHaveValue('Name')
	await expect(cell('K2')).toHaveValue('10')
	await expect(cell('J3')).toHaveValue('South')
	await expect(cell('K3')).toHaveValue('30')
	await expect(cell('J4')).toHaveValue('')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('J3')).toHaveValue('north')
	await expect(cell('K4')).toHaveValue('30')
	await address.fill('G5:I6')
	await address.press('Enter')
	const barMenu = page.getByRole('button', { name: 'Charts', exact: true })
	await barMenu.click()
	await page
		.getByRole('menuitem', { name: 'Add bar chart', exact: true })
		.click()
	const barChart = page.getByRole('dialog', {
		name: 'Bar chart · G5:I6',
		exact: true,
	})
	await expect(barChart.locator('g.ts-chart__marks')).toBeVisible()
	const barMarks = barChart.locator('g.ts-chart__marks')
	await expect(barChart.getByRole('list')).toContainText('South')
	await expect(barChart.getByRole('list')).toContainText('West')
	await barChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await barChart
		.getByRole('textbox', { name: 'Horizontal axis title', exact: true })
		.fill('Sales')
	await barChart
		.getByRole('textbox', { name: 'Vertical axis title', exact: true })
		.fill('Region')
	await barChart
		.getByRole('spinbutton', { name: 'Value axis minimum' })
		.fill('0')
	await barChart
		.getByRole('spinbutton', { name: 'Value axis maximum' })
		.fill('100')
	await barChart
		.getByRole('checkbox', { name: 'Show gridlines', exact: true })
		.uncheck()
	await barChart
		.getByRole('button', { name: 'Series color', exact: true })
		.click()
	await page.getByRole('menuitemradio', { name: 'Purple', exact: true }).click()
	await barChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(
		barChart.locator('svg').getByText('Sales', { exact: true }),
	).toBeVisible()
	await expect(
		barChart.locator('svg').getByText('Region', { exact: true }),
	).toBeVisible()
	await expect(barMarks).toHaveAttribute('clip-path', /^url/)
	await expect
		.poll(async () => {
			const labels = await barChart.locator('svg text').allTextContents()
			return Math.max(...labels.map(Number).filter(Number.isFinite))
		})
		.toBeGreaterThan(10)
	await expect(barChart.locator('.ts-chart__grid line')).toHaveCount(0)
	const chartDownload = barChart.getByRole('button', {
		name: 'Download chart',
		exact: true,
	})
	await chartDownload.click()
	const svgPromise = page.waitForEvent('download', { timeout: 10_000 })
	await page.getByRole('menuitem', { name: 'SVG image', exact: true }).click()
	const chartSvg = await svgPromise
	expect(chartSvg.suggestedFilename()).toMatch(/\.svg$/)
	const chartSource = await readFile(await chartSvg.path(), 'utf8')
	expect(chartSource).toContain('<title>Bar chart · G5:I6</title>')
	expect(chartSource).toContain('South')
	expect(chartSource).toContain('West')
	expect(chartSource).toContain('>Sales<')
	expect(chartSource).toContain('>Region<')
	expect(chartSource).toContain('#6b21a8')
	await chartDownload.click()
	const pngPromise = page.waitForEvent('download', { timeout: 10_000 })
	await page.getByRole('menuitem', { name: 'PNG image', exact: true }).click()
	const chartPng = await pngPromise
	expect(chartPng.suggestedFilename()).toMatch(/\.png$/)
	const pngBytes = await readFile(await chartPng.path())
	expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
	await barChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await expect(
		barChart.getByRole('spinbutton', { name: 'Value axis maximum' }),
	).toHaveValue('100')
	await barChart.getByRole('spinbutton', { name: 'Value axis minimum' }).clear()
	await barChart.getByRole('spinbutton', { name: 'Value axis maximum' }).clear()
	await barChart
		.getByRole('checkbox', { name: 'Show gridlines', exact: true })
		.check()
	await barChart
		.getByRole('checkbox', { name: 'Show data labels', exact: true })
		.check()
	await barChart
		.getByRole('checkbox', { name: 'Show legend', exact: true })
		.uncheck()
	await barChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(barChart.getByRole('list')).toHaveCount(0)
	await expect(
		barChart.locator('svg .workbook-bar-label').getByText('3', { exact: true }),
	).toBeVisible()
	await barChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await barChart
		.getByRole('checkbox', { name: 'Show legend', exact: true })
		.check()
	await barChart.getByRole('combobox', { name: 'Legend position' }).click()
	await page.getByRole('option', { name: 'Left', exact: true }).click()
	await barChart
		.getByRole('checkbox', { name: 'Use first column as labels', exact: true })
		.uncheck()
	await barChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(barChart.getByRole('list')).toContainText('North')
	const legend = barChart.getByRole('list', { name: 'Chart legend' })
	const plot = barChart.locator('svg.ts-chart')
	expect((await legend.boundingBox())!.x).toBeLessThan(
		(await plot.boundingBox())!.x,
	)
	await chartDownload.click()
	const positionedSvgPromise = page.waitForEvent('download')
	await page.getByRole('menuitem', { name: 'SVG image', exact: true }).click()
	const positionedSvg = await readFile(
		(await (await positionedSvgPromise).path())!,
		'utf8',
	)
	expect(positionedSvg).toMatch(/<svg[^>]+x="232"[^>]+y="40"/)
	await barChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await expect(
		barChart.getByRole('checkbox', {
			name: 'Use first column as labels',
			exact: true,
		}),
	).not.toBeChecked()
	await barChart
		.getByRole('checkbox', { name: 'Use first column as labels', exact: true })
		.check()
	await barChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(barChart.getByRole('list')).not.toContainText('North')
	await barChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await barChart
		.getByRole('combobox', { name: 'Chart type', exact: true })
		.click()
	await page
		.getByRole('option', { name: 'Grouped column chart', exact: true })
		.click()
	await barChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	const groupedChart = page.getByRole('dialog', {
		name: 'Grouped column chart · G5:I6',
		exact: true,
	})
	await expect(groupedChart.locator('g.ts-chart__marks')).toBeVisible()
	await groupedChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await groupedChart
		.getByRole('checkbox', { name: 'Switch rows and columns', exact: true })
		.check()
	await expect(
		groupedChart.getByRole('checkbox', {
			name: 'Use first column as headers',
			exact: true,
		}),
	).toBeChecked()
	await groupedChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(
		groupedChart.locator('svg').getByText('South', { exact: true }),
	).toBeVisible()
	await expect(
		groupedChart.locator('svg').getByText('West', { exact: true }),
	).toBeVisible()
	await groupedChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await expect(
		groupedChart.getByRole('checkbox', {
			name: 'Switch rows and columns',
			exact: true,
		}),
	).toBeChecked()
	await groupedChart
		.getByRole('checkbox', { name: 'Switch rows and columns', exact: true })
		.uncheck()
	await groupedChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await groupedChart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await groupedChart
		.getByRole('combobox', { name: 'Chart type', exact: true })
		.click()
	await page
		.getByRole('option', { name: '100% stacked bar chart', exact: true })
		.click()
	await groupedChart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	const stackedShareBar = page.getByRole('dialog', {
		name: '100% stacked bar chart · G5:I6',
		exact: true,
	})
	await expect(
		stackedShareBar.locator('svg').getByText('100%', { exact: true }),
	).toBeVisible()
	await expect(stackedShareBar.locator('svg .workbook-bar-label')).toHaveText([
		'40%',
		'60%',
	])
	await stackedShareBar
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await stackedShareBar
		.getByRole('combobox', { name: 'Chart type', exact: true })
		.click()
	await page
		.getByRole('option', { name: '100% stacked column chart', exact: true })
		.click()
	await stackedShareBar
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	const stackedShareColumn = page.getByRole('dialog', {
		name: '100% stacked column chart · G5:I6',
		exact: true,
	})
	// The bar chart's 100% x-axis tick can still be fading out; check the
	// column chart's value axis.
	await expect(
		stackedShareColumn
			.locator(
				'svg [data-ts-motion-role="tick-label"][data-ts-key^="y-tick-label"]',
			)
			.getByText('100%', { exact: true }),
	).toBeVisible()
	await stackedShareColumn
		.getByRole('button', { name: 'Close', exact: true })
		.click()
	for (const [coordinate, value] of [
		['G7', 'Next'],
		['H7', '3'],
		['I7', '7'],
	] as const) {
		await cell(coordinate).fill(value)
		await cell(coordinate).press('Enter')
	}
	await expect(cell('I7')).toHaveValue('7')
	await address.fill('G5:I7')
	await address.press('Enter')
	await barMenu.click()
	await page
		.getByRole('menuitem', { name: 'Add stacked area chart', exact: true })
		.click()
	const stackedArea = page.getByRole('dialog', {
		name: 'Stacked area chart · G5:I7',
		exact: true,
	})
	await expect(stackedArea.locator('g.ts-chart__marks path')).toHaveCount(2)
	await expect(stackedArea.getByRole('list')).toContainText('South')
	await stackedArea
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await stackedArea
		.getByRole('combobox', { name: 'Chart type', exact: true })
		.click()
	await page
		.getByRole('option', { name: '100% stacked area chart', exact: true })
		.click()
	await stackedArea
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	const stackedShareArea = page.getByRole('dialog', {
		name: '100% stacked area chart · G5:I7',
		exact: true,
	})
	await expect(
		stackedShareArea.locator('svg').getByText('100%', { exact: true }),
	).toBeVisible()
	await expect(stackedShareArea.locator('g.ts-chart__marks path')).toHaveCount(
		2,
	)
	await stackedShareArea
		.getByRole('button', { name: 'Close', exact: true })
		.click()
	await address.fill('G5:I7')
	await address.press('Enter')
	await barMenu.click()
	await page
		.getByRole('menuitem', { name: 'Add combo chart', exact: true })
		.click()
	const combo = page.getByRole('dialog', {
		name: 'Combo chart · G5:I7',
		exact: true,
	})
	await expect(combo.locator('g.ts-chart__marks rect')).toHaveCount(2)
	await expect(combo.locator('g.ts-chart__marks path').first()).toBeVisible()
	await combo
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await expect(
		combo.getByRole('checkbox', { name: 'West', exact: true }),
	).toBeChecked()
	await combo.getByRole('checkbox', { name: 'West', exact: true }).uncheck()
	await combo.getByRole('checkbox', { name: 'South', exact: true }).check()
	await combo
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await combo
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await expect(
		combo.getByRole('checkbox', { name: 'South', exact: true }),
	).toBeChecked()
	await expect(
		combo.getByRole('checkbox', { name: 'West', exact: true }),
	).not.toBeChecked()
	await combo.getByRole('button', { name: 'Close', exact: true }).click()
	await address.fill('G5:I6')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const scale = page.getByRole('dialog', {
		name: 'Conditional formatting · G5:I6',
		exact: true,
	})
	await scale.getByRole('combobox', { name: 'Condition', exact: true }).click()
	await page.getByRole('option', { name: 'Color scale', exact: true }).click()
	await expect(scale.getByText('Minimum color', { exact: true })).toBeVisible()
	await expect(scale.getByText('Maximum color', { exact: true })).toBeVisible()
	await scale
		.getByRole('checkbox', { name: 'Use a midpoint', exact: true })
		.check()
	const midpoint = scale.getByRole('textbox', {
		name: 'Midpoint value',
		exact: true,
	})
	const maximum = scale.getByRole('textbox', {
		name: 'Maximum value',
		exact: true,
	})
	await maximum.fill('3')
	await midpoint.fill('4')
	await expect(
		scale.getByRole('button', { name: 'Save rule', exact: true }),
	).toBeDisabled()
	await maximum.fill('')
	await midpoint.fill('2')
	await expect(
		scale
			.getByRole('group', { name: 'Midpoint color', exact: true })
			.getByRole('button', { name: 'amber', exact: true }),
	).toHaveAttribute('aria-pressed', 'true')
	await scale.getByRole('button', { name: 'Save rule', exact: true }).click()
	const scaleDownload = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Export Excel', exact: true })
		.click()
	const { default: JSZip } = await import('jszip')
	const scaleArchive = await JSZip.loadAsync(
		await readFile(await (await scaleDownload).path()),
	)
	expect(
		await scaleArchive.file('xl/worksheets/sheet1.xml')!.async('string'),
	).toContain(
		'<colorScale><cfvo type="min" val="0"/><cfvo type="num" val="2"/><cfvo type="max" val="0"/>',
	)
	await cell('J7').click()
	const background = (name: string) =>
		cell(name).evaluate(
			(input) => getComputedStyle(input.closest('td')!).backgroundColor,
		)
	await expect
		.poll(
			async () =>
				new Set(await Promise.all(['G6', 'H6', 'I6'].map(background))).size,
		)
		.toBe(3)
	expect(await background('G5')).toBe(await background('J7'))
	const previousHigh = await background('I6')
	const previousMiddle = await background('H6')
	await cell('H6').fill('5')
	await cell('H6').press('Enter')
	await cell('J7').click()
	await expect.poll(() => background('H6')).toBe(previousHigh)
	await expect.poll(() => background('I6')).not.toBe(previousHigh)
	await cell('I6').fill('2')
	await cell('I6').press('Enter')
	await cell('J7').click()
	await expect.poll(() => background('I6')).toBe(previousMiddle)
	await page.evaluate(() =>
		navigator.clipboard.writeText(
			'Region\tTeam\tHours\tQuarter\nNorth\tDesign\t2\tQ1\nNorth\tDesign\t3\tQ2\nNorth\tEngineering\t4\tQ1\nSouth\tDesign\t6\tQ2',
		),
	)
	await cell('A8').press('ControlOrMeta+Shift+v')
	await expect(cell('C12')).toHaveValue('6')
	await address.fill('A8:D12')
	await address.press('Enter')
	const pivots = page.getByRole('button', { name: 'Pivot tables', exact: true })
	await pivots.click()
	await page.getByRole('menuitem', { name: 'Add pivot', exact: true }).click()
	const pivot = page.getByRole('dialog', {
		name: 'Pivot · A8:D12',
		exact: true,
	})
	await pivot
		.getByRole('button', { name: 'Add row group', exact: true })
		.click()
	await pivot.getByRole('combobox', { name: 'Value', exact: true }).click()
	await page.getByRole('option', { name: 'Hours', exact: true }).click()
	await expect(
		pivot.getByRole('row').filter({ hasText: 'NorthDesign' }),
	).toHaveText('NorthDesign5')
	await expect(
		pivot.getByRole('row').filter({ hasText: 'NorthEngineering' }),
	).toHaveText('NorthEngineering4')
	await expect(
		pivot.getByRole('row').filter({ hasText: 'Grand total' }),
	).toHaveText('Grand total15')
	const hideRepeated = pivot.getByRole('checkbox', {
		name: 'Hide repeated row headings',
		exact: true,
	})
	const engineering = pivot.getByRole('row').filter({ hasText: 'Engineering' })
	await hideRepeated.check()
	await expect(
		engineering.getByRole('rowheader', { name: 'North', exact: true }),
	).toHaveText('')
	await hideRepeated.uncheck()
	await expect(
		engineering.getByRole('rowheader', { name: 'North', exact: true }),
	).toHaveText('North')

	await pivot.getByRole('button', { name: 'Add value', exact: true }).click()
	await expect(
		pivot.getByRole('columnheader', { name: 'Sum of Hours', exact: true }),
	).toBeVisible()
	await expect(
		pivot.getByRole('columnheader', { name: 'Average of Hours', exact: true }),
	).toBeVisible()
	await expect(
		pivot
			.getByRole('row')
			.filter({ hasText: 'NorthDesign' })
			.getByRole('cell')
			.last(),
	).toHaveText('2.5')
	await expect(
		pivot
			.getByRole('row')
			.filter({ hasText: 'Grand total' })
			.getByRole('cell')
			.last(),
	).toHaveText('3.75')
	await pivot.getByRole('combobox', { name: 'Row order', exact: true }).click()
	await page
		.getByRole('option', { name: 'Value, high to low', exact: true })
		.click()
	await pivot
		.getByRole('combobox', { name: 'Row sort value', exact: true })
		.click()
	await page
		.getByRole('option', { name: '2. Average of Hours', exact: true })
		.click()
	await expect(
		pivot
			.getByRole('table', { name: 'Pivot results' })
			.locator('tbody tr')
			.first(),
	).toContainText('South')
	await pivot.getByRole('combobox', { name: 'Row order', exact: true }).click()
	await page.getByRole('option', { name: 'Label, A to Z', exact: true }).click()
	await pivot
		.getByRole('checkbox', { name: 'Show row subtotals', exact: true })
		.check()
	const northSubtotal = pivot
		.getByRole('row')
		.filter({ hasText: 'North subtotal' })
	await expect(northSubtotal.getByRole('cell').first()).toHaveText('9')
	await expect(northSubtotal.getByRole('cell').last()).toHaveText('3')
	const results = pivot.getByRole('table', {
		name: 'Pivot results',
		exact: true,
	})
	await pivot.getByRole('button', { name: 'Add filter', exact: true }).click()
	await pivot
		.getByRole('group', { name: 'Region values', exact: true })
		.getByRole('checkbox', { name: 'South', exact: true })
		.uncheck()
	await expect(
		results.getByRole('row').filter({ hasText: 'South' }),
	).toHaveCount(0)
	await pivot.getByRole('button', { name: 'Add filter', exact: true }).click()
	await pivot
		.getByRole('group', { name: 'Team values', exact: true })
		.getByRole('checkbox', { name: 'Engineering', exact: true })
		.uncheck()
	await expect(
		results.getByRole('row').filter({ hasText: 'NorthEngineering' }),
	).toHaveCount(0)
	await expect(
		results.getByRole('row').filter({ hasText: 'Grand total' }),
	).toHaveText('Grand total52.5')
	await pivot.getByRole('button', { name: 'Copy results', exact: true }).click()
	await expect(
		pivot.getByRole('status').filter({ hasText: 'Pivot results copied.' }),
	).toBeVisible()
	const copiedPivot = await page.evaluate(() => navigator.clipboard.readText())
	expect(copiedPivot.split(/\r?\n/)).toEqual([
		'"Region"\t"Team"\t"Sum of Hours"\t"Average of Hours"',
		'"North"\t"Design"\t"5"\t"2.5"',
		'"North subtotal"\t""\t"5"\t"2.5"',
		'"Grand total"\t""\t"5"\t"2.5"',
	])
	await pivot.getByRole('button', { name: 'Save pivot', exact: true }).click()
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(sheetTab).toHaveCSS('border-bottom-color', 'rgb(29, 78, 216)')
	await expect(cell('A1')).toBeEditable()
	await pivots.press('Enter')
	await page
		.getByRole('menuitem', { name: 'Pivot · A8:D12', exact: true })
		.click()
	await expect(
		pivot.getByRole('row').filter({ hasText: 'NorthDesign' }),
	).toHaveText('NorthDesign52.5')
	await expect(
		pivot.getByRole('row').filter({ hasText: 'Grand total' }),
	).toHaveText('Grand total52.5')
	await expect(northSubtotal.getByRole('cell').first()).toHaveText('5')
	await expect(northSubtotal.getByRole('cell').last()).toHaveText('2.5')
	await pivot
		.getByRole('button', { name: 'Add column group', exact: true })
		.click()
	await pivot
		.getByRole('combobox', { name: 'Group columns by', exact: true })
		.click()
	await page.getByRole('option', { name: 'Quarter', exact: true }).click()
	const matrix = pivot.getByRole('table', {
		name: 'Pivot results',
		exact: true,
	})
	await expect(
		matrix.getByRole('columnheader', {
			name: 'Q1 · Sum of Hours',
			exact: true,
		}),
	).toBeVisible()
	await expect(
		matrix.getByRole('columnheader', {
			name: 'Q2 · Average of Hours',
			exact: true,
		}),
	).toBeVisible()
	await pivot
		.getByRole('combobox', { name: 'Column order', exact: true })
		.click()
	await page
		.getByRole('option', { name: 'Value, high to low', exact: true })
		.click()
	await pivot
		.getByRole('combobox', { name: 'Column sort value', exact: true })
		.click()
	await page
		.getByRole('option', { name: '2. Average of Hours', exact: true })
		.click()
	await expect(
		matrix.getByRole('columnheader', { name: /Q[12] · Sum of Hours/ }).first(),
	).toHaveText('Q2 · Sum of Hours')
	await pivot
		.getByRole('combobox', { name: 'Column order', exact: true })
		.click()
	await page.getByRole('option', { name: 'Label, A to Z', exact: true }).click()
	const design = matrix.getByRole('row').filter({
		has: page.getByRole('rowheader', { name: 'North · Design', exact: true }),
	})
	await expect(
		design.getByRole('cell', { name: '2', exact: true }),
	).toHaveCount(2)
	await expect(
		design.getByRole('cell', { name: '3', exact: true }),
	).toHaveCount(2)
	const matrixScroll = pivot.getByRole('region', {
		name: 'Scrollable pivot results',
		exact: true,
	})
	await matrixScroll.press('ArrowRight')
	await expect
		.poll(() => matrixScroll.evaluate((element) => element.scrollLeft))
		.toBeGreaterThan(0)
	await matrixScroll.evaluate((element) => {
		element.scrollLeft = element.scrollWidth
	})
	await expect(
		matrix.getByRole('columnheader', {
			name: 'Grand total · Sum of Hours',
			exact: true,
		}),
	).toBeInViewport()
	await expect(
		design.getByRole('rowheader', { name: 'North · Design', exact: true }),
	).toBeInViewport()
	await pivot.getByRole('combobox', { name: 'Show as', exact: true }).click()
	await page
		.getByRole('option', { name: '% of grand total', exact: true })
		.click()
	await matrixScroll.evaluate((element) => {
		element.scrollLeft = 0
	})
	await expect(
		design.getByRole('cell', { name: '40%', exact: true }),
	).toBeVisible()
	await expect(
		design.getByRole('cell', { name: '60%', exact: true }),
	).toBeVisible()
	await expect(
		design.getByRole('cell', { name: '2', exact: true }),
	).toHaveCount(1)
	const totalsRow = pivot.getByRole('checkbox', {
		name: 'Show totals row',
		exact: true,
	})
	const totalsColumn = pivot.getByRole('checkbox', {
		name: 'Show totals column',
		exact: true,
	})
	await totalsRow.uncheck()
	await totalsColumn.uncheck()
	await expect(matrix).toHaveAttribute('aria-colcount', '5')
	await expect(
		matrix.getByRole('rowheader', { name: 'Grand total', exact: true }),
	).toHaveCount(0)
	await expect(
		design.getByRole('cell', { name: '40%', exact: true }),
	).toBeVisible()
	await pivot.getByRole('button', { name: 'Save pivot', exact: true }).click()
	await cell('C9').press('Control+Shift+Digit4')
	await cell('A8').focus()
	await expect(cell('C9')).toHaveValue('$2.00')
	await pivots.click()
	await page
		.getByRole('menuitem', { name: 'Pivot · A8:D12', exact: true })
		.click()
	await expect(
		matrix.getByRole('columnheader', {
			name: 'Q2 · Average of Hours',
			exact: true,
		}),
	).toBeVisible()

	await expect(totalsRow).not.toBeChecked()
	await expect(totalsColumn).not.toBeChecked()
	await totalsColumn.check()
	await expect(
		design.getByRole('cell', { name: '40%', exact: true }),
	).toBeVisible()
	await pivot.getByRole('combobox', { name: 'Show as', exact: true }).click()
	await page
		.getByRole('option', { name: '% of column total', exact: true })
		.click()
	await expect(
		design.getByRole('cell', { name: '100%', exact: true }),
	).toHaveCount(3)

	await design.locator('[role="cell"][aria-colindex="2"]').dblclick()
	await expect(pivot).toBeHidden()
	const details = page.getByRole('table', {
		name: 'Pivot details',
		exact: true,
	})
	await expect(
		details.getByRole('textbox', { name: 'A1', exact: true }),
	).toHaveValue('Region')
	await expect(
		details.getByRole('textbox', { name: 'C2', exact: true }),
	).toHaveValue('$2.00')
	await expect(
		details.getByRole('textbox', { name: 'D2', exact: true }),
	).toHaveValue('Q1')
	await expect(
		details.getByRole('textbox', { name: 'A3', exact: true }),
	).toHaveCount(0)
	await page.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await expect(cell('B11')).toHaveValue('Engineering')
	await expect(cell('A12')).toHaveValue('South')
	await cell('E8').fill('Date')
	await cell('E8').press('Enter')
	await cell('E9').fill('2026-12-03T15:30')
	await cell('E9').press('Enter')
	await cell('E10').fill('2026-12-04')
	await cell('E10').press('Enter')
	await address.fill('E9')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Fill color', exact: true }).click()
	await page
		.getByRole('menu', { name: 'Fill color', exact: true })
		.getByRole('menuitemradio', { name: 'Blue', exact: true })
		.click()
	await address.fill('E10')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Text color', exact: true }).click()
	await page.getByRole('menuitemradio', { name: 'Blue', exact: true }).click()
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const filterFillRule = page.getByRole('dialog', {
		name: 'Conditional formatting · E10',
		exact: true,
	})
	await filterFillRule
		.getByRole('combobox', { name: 'Condition', exact: true })
		.click()
	await page.getByRole('option', { name: 'Is not empty', exact: true }).click()
	await filterFillRule
		.getByRole('button', { name: 'green', exact: true })
		.click()
	await filterFillRule
		.getByRole('button', { name: 'Save rule', exact: true })
		.click()
	await cell('J4').fill('=SUBTOTAL(9,C9:C12)')
	await cell('J4').press('Enter')
	await expect(cell('J4')).toHaveValue('15')
	await address.fill('A8:E12')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Filter rows', exact: true }).click()
	await page.getByRole('button', { name: 'Header row', exact: true }).click()
	const filterText = page.getByRole('searchbox', {
		name: 'Filter text',
		exact: true,
	})
	await page
		.getByRole('button', { name: 'Filter condition', exact: true })
		.click()
	await page
		.getByRole('menuitemradio', { name: 'Starts with', exact: true })
		.click()
	await filterText.fill('Nor')
	await expect(cell('J4')).toHaveValue('9')
	const filterColumn = page.getByRole('button', {
		name: 'Filter column',
		exact: true,
	})
	const filterCondition = page.getByRole('button', {
		name: 'Filter condition',
		exact: true,
	})
	const filterMinimum = page.getByRole('searchbox', {
		name: 'Minimum',
		exact: true,
	})
	const filterMaximum = page.getByRole('searchbox', {
		name: 'Maximum',
		exact: true,
	})
	await filterColumn.click()
	await page
		.getByRole('menuitemradio', { name: 'Column C', exact: true })
		.click()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Between', exact: true })
		.click()
	await filterMinimum.fill('2')
	await filterMaximum.fill('3')
	await expect(cell('A9')).toBeVisible()
	await expect(cell('A10')).toBeVisible()
	await expect(cell('A11')).toBeHidden()
	await filterColumn.click()
	await page
		.getByRole('menuitemradio', { name: 'Column E', exact: true })
		.click()
	await page.getByRole('button', { name: 'Sort by color', exact: true }).click()
	await page
		.getByRole('group', { name: 'Text colors', exact: true })
		.getByRole('menuitem', { name: '#1D4ED8', exact: true })
		.click()
	await expect(cell('C9')).toHaveValue('3')
	await expect(cell('C10')).toHaveValue('$2.00')
	await expect(cell('E8')).toHaveValue('Date')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('C9')).toHaveValue('$2.00')
	await expect(cell('C10')).toHaveValue('3')
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Fill color is', exact: true })
		.click()
	const filterColor = page.getByRole('button', {
		name: 'Filter color',
		exact: true,
	})
	await filterColor.click()
	await page
		.getByRole('menuitemradio', { name: '#1D4ED8', exact: true })
		.click()
	await expect(cell('A9')).toBeVisible()
	await expect(cell('A10')).toBeHidden()
	await filterColor.click()
	await page
		.getByRole('menuitemradio', { name: 'Conditional green', exact: true })
		.click()
	await expect(cell('A9')).toBeHidden()
	await expect(cell('A10')).toBeVisible()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Text color is', exact: true })
		.click()
	await filterColor.click()
	await page
		.getByRole('menuitemradio', { name: '#1D4ED8', exact: true })
		.click()
	await expect(cell('A9')).toBeHidden()
	await expect(cell('A10')).toBeVisible()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Date is', exact: true })
		.click()
	const filterDate = page.getByLabel('Filter date', { exact: true })
	await filterDate.fill('2026-12-03')
	await expect(cell('A9')).toBeVisible()
	await expect(cell('A10')).toBeHidden()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Date is between', exact: true })
		.click()
	await page.getByLabel('Start date', { exact: true }).fill('2026-12-03')
	await page.getByLabel('End date', { exact: true }).fill('2026-12-04')
	await expect(cell('A9')).toBeVisible()
	await expect(cell('A10')).toBeVisible()
	await expect(cell('A11')).toBeHidden()
	await page.clock.setFixedTime(
		await page.evaluate(() => new Date(2026, 11, 4, 12).getTime()),
	)
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Date is in period', exact: true })
		.click()
	await expect(cell('A9')).toBeHidden()
	await expect(cell('A10')).toBeVisible()
	await page.getByRole('button', { name: 'Date period', exact: true }).click()
	await page
		.getByRole('menuitemradio', { name: 'Yesterday', exact: true })
		.click()
	await expect(cell('A9')).toBeVisible()
	await expect(cell('A10')).toBeHidden()
	await filterCondition.click()
	await page
		.getByRole('menuitemradio', { name: 'Date is', exact: true })
		.click()
	await filterDate.fill('2026-12-03')
	await filterColumn.click()
	await page
		.getByRole('menuitemradio', { name: 'Column A', exact: true })
		.click()
	await expect(cell('A12')).toBeHidden()
	await expect(cell('A8')).toBeVisible()
	const filterViews = page.getByRole('button', {
		name: 'Filter views',
		exact: true,
	})
	await filterViews.click()
	await page
		.getByRole('menuitem', { name: 'Save as filter view', exact: true })
		.click()
	const saveView = page.getByRole('dialog', {
		name: 'Save filter view',
		exact: true,
	})
	await saveView
		.getByRole('textbox', { name: 'Filter view name', exact: true })
		.fill('North teams')
	await saveView.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(saveView).toBeHidden()
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(cell('A12')).toBeEditable()
	await filterViews.press('Enter')
	await page.getByRole('menuitem', { name: 'North teams', exact: true }).click()
	await expect(cell('A12')).toBeHidden()
	await expect(cell('A8')).toBeVisible()
	await expect(filterText).toHaveValue('Nor')
	await expect(
		page.getByRole('button', { name: 'Filter condition', exact: true }),
	).toHaveText('Starts with')
	await filterViews.click()
	await page
		.getByRole('menuitem', { name: 'Copy filter view link', exact: true })
		.click()
	await expect(
		page.getByRole('status').filter({ hasText: 'Filter view link copied' }),
	).toBeAttached()
	const filterLink = await page.evaluate(() => navigator.clipboard.readText())
	expect(new URL(filterLink).searchParams.get('filterView')).toMatch(
		/^[0-9a-f-]{36}$/i,
	)
	const workbookUrl = page.url()
	await page.goto(filterLink)
	await waitForClientHydration(page)
	await expect(filterText).toHaveValue('Nor')
	await expect(cell('A12')).toBeHidden()
	await page.evaluate(
		(url) => window.history.pushState(null, '', url),
		workbookUrl,
	)
	await expect(cell('A12')).toBeVisible()
	await page.goBack()
	await expect(filterText).toHaveValue('Nor')
	await expect(cell('A12')).toBeHidden()
	await filterColumn.click()
	await page
		.getByRole('menuitemradio', { name: 'Column C', exact: true })
		.click()
	await expect(filterMinimum).toHaveValue('2')
	await expect(filterMaximum).toHaveValue('3')
	await expect(cell('A11')).toBeHidden()
	await filterColumn.click()
	await page
		.getByRole('menuitemradio', { name: 'Column E', exact: true })
		.click()
	await expect(filterDate).toHaveValue('2026-12-03')
	await expect(cell('A9')).toBeVisible()
	await expect(cell('A10')).toBeHidden()
	await page.getByRole('button', { name: 'Close filter', exact: true }).click()
	await page.goto(workbookUrl)
	await waitForClientHydration(page)
	await expect(cell('A12')).toHaveValue('South')
	await expect(cell('J4')).toHaveValue('15')
	const visibility = page.getByRole('button', {
		name: 'Row and column visibility',
		exact: true,
	})
	await cell('J4').fill('=SUBTOTAL(109,C9:C12)')
	await cell('J4').press('Enter')
	await expect(cell('J4')).toHaveValue('15')
	await cell('A11').focus()
	await visibility.click()
	await page
		.getByRole('menuitem', { name: 'Hide selected rows', exact: true })
		.click()
	await expect(cell('A11')).toBeHidden()
	await expect(cell('J4')).toHaveValue('11')
	await cell('B10').focus()
	await visibility.click()
	await page
		.getByRole('menuitem', { name: 'Hide selected columns', exact: true })
		.click()
	await expect(cell('B10')).toBeHidden()
	const undoLineChange = page.getByRole('button', { name: 'Undo', exact: true })
	const redoLineChange = page.getByRole('button', { name: 'Redo', exact: true })
	await undoLineChange.click()
	await expect(cell('B10')).toBeVisible()
	await expect(cell('A11')).toBeHidden()
	await redoLineChange.click()
	await expect(cell('B10')).toBeHidden()
	await cell('A10').press('ArrowDown')
	await expect(cell('A12')).toBeFocused()
	await cell('A12').press('ArrowRight')
	await expect(cell('C12')).toBeFocused()
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(cell('A11')).toBeHidden()
	await expect(cell('B10')).toBeHidden()
	await visibility.click()
	await page
		.getByRole('menuitem', { name: 'Show all hidden rows', exact: true })
		.click()
	await expect(cell('J4')).toHaveValue('15')
	await cell('J4').fill('')
	await cell('J4').press('Enter')
	await visibility.click()
	await page
		.getByRole('menuitem', { name: 'Show all hidden columns', exact: true })
		.click()
	await expect(cell('B11')).toHaveValue('Engineering')
	await expect(cell('B10')).toHaveValue('Design')
	await address.fill('A9:A11')
	await address.press('Enter')
	await visibility.click()
	await page
		.getByRole('menuitem', { name: 'Group selected rows', exact: true })
		.click()
	await page
		.getByRole('button', { name: 'Collapse rows 9 to 11', exact: true })
		.click()
	await expect(cell('A9')).toBeHidden()
	await expect(cell('A11')).toBeHidden()
	await undoLineChange.click()
	await expect(cell('A9')).toBeVisible()
	await redoLineChange.click()
	await expect(cell('A9')).toBeHidden()
	await cell('A8').press('ArrowDown')
	await expect(cell('A12')).toBeFocused()

	await address.fill('B8:C8')
	await address.press('Enter')
	await visibility.click()
	await page
		.getByRole('menuitem', { name: 'Group selected columns', exact: true })
		.click()
	await page
		.getByRole('button', { name: 'Collapse columns B to C', exact: true })
		.click()
	await expect(cell('B8')).toBeHidden()
	await cell('A8').press('ArrowRight')
	await expect(cell('D8')).toBeFocused()
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await page
		.getByRole('button', { name: 'Expand rows 9 to 11', exact: true })
		.click()
	await page
		.getByRole('button', { name: 'Expand columns B to C', exact: true })
		.click()
	await expect(cell('B11')).toHaveValue('Engineering')
	await visibility.click()
	await page
		.getByRole('menuitem', { name: 'Manage groups', exact: true })
		.click()
	const groups = page.getByRole('dialog', {
		name: 'Row and column groups',
		exact: true,
	})
	await groups
		.getByRole('button', { name: 'Ungroup rows 9 to 11', exact: true })
		.click()
	await groups.getByRole('button', { name: 'Done', exact: true }).click()
	await expect(
		page.getByRole('button', { name: 'Collapse rows 9 to 11', exact: true }),
	).toHaveCount(0)
	await expect(cell('B11')).toHaveValue('Engineering')
	await page
		.getByRole('button', { name: 'Freeze rows and columns', exact: true })
		.click()
	await page
		.getByRole('menuitemcheckbox', { name: '2 rows', exact: true })
		.click()
	await page
		.getByRole('menuitemcheckbox', { name: '1 column', exact: true })
		.click()
	await page.keyboard.press('Escape')

	await address.fill('A8:B9')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Print spreadsheet', exact: true })
		.click()
	const print = page.getByRole('dialog', {
		name: 'Print spreadsheet',
		exact: true,
	})
	const printFrame = print.locator('iframe[title="Spreadsheet print preview"]')
	const preview = printFrame.contentFrame()
	await expect
		.poll(() =>
			printFrame.evaluate(
				(frame) => (frame as HTMLIFrameElement).contentDocument?.title,
			),
		)
		.toBe('Untitled workbook')
	await expect(
		preview.getByRole('cell', { name: 'Region', exact: true }),
	).toBeVisible()
	await expect(
		preview.getByRole('cell', { name: 'Design', exact: true }),
	).toBeVisible()
	await expect(
		preview.getByRole('cell', { name: 'Hours', exact: true }),
	).toHaveCount(0)
	await expect(
		preview.getByRole('cell', { name: 'South', exact: true }),
	).toHaveCount(0)
	const paperSize = print.getByRole('combobox', { name: 'Paper size' })
	const printScale = print.getByRole('combobox', { name: 'Scale' })
	await paperSize.click()
	await page.getByRole('option', { name: 'Custom size', exact: true }).click()
	await print.getByRole('spinbutton', { name: 'Paper width (mm)' }).fill('85')
	await expect(preview.locator('section')).toHaveCount(1)
	await expect
		.poll(async () =>
			Number(
				await preview
					.locator('table')
					.evaluate((table) => getComputedStyle(table).zoom),
			),
		)
		.toBeLessThan(1)
	await printScale.click()
	await page.getByRole('option', { name: 'Actual size', exact: true }).click()
	await expect(preview.locator('section')).toHaveCount(2)
	await expect(preview.locator('table').first()).toHaveCSS('zoom', '1')
	await printScale.click()
	await page
		.getByRole('option', { name: 'Custom percentage', exact: true })
		.click()
	const scalePercent = print.getByRole('spinbutton', { name: 'Scale (%)' })
	await scalePercent.fill('50')
	await expect(preview.locator('section')).toHaveCount(1)
	await expect(preview.locator('table')).toHaveCSS('zoom', '0.5')
	await scalePercent.fill('5')
	await expect(print.getByRole('alert')).toContainText('10% to 200%')
	await expect(
		print.getByRole('button', { name: 'Print', exact: true }),
	).toBeDisabled()
	await printScale.click()
	await page.getByRole('option', { name: 'Fit to page', exact: true }).click()
	await print.getByRole('spinbutton', { name: 'Paper height (mm)' }).fill('33')
	const fittedPage = preview.locator('section[data-fit-height]')
	await expect(fittedPage.getByText('North', { exact: true })).toBeVisible()
	await expect
		.poll(() =>
			fittedPage.evaluate((section) => section.getBoundingClientRect().height),
		)
		.toBeLessThan((9 * 96) / 25.4)
	await printScale.click()
	await page.getByRole('option', { name: 'Fit to width', exact: true }).click()
	await paperSize.click()
	await page.getByRole('option', { name: 'Letter', exact: true }).click()
	await print.getByText('Custom page breaks', { exact: true }).click()
	const rowBreak = print.getByRole('textbox', {
		name: 'Break before rows',
		exact: true,
	})
	const columnBreak = print.getByRole('textbox', {
		name: 'Break before columns',
		exact: true,
	})
	await rowBreak.fill('9')
	await columnBreak.fill('B')
	await expect(preview.locator('section')).toHaveCount(4)
	await expect(preview.locator('section').nth(0)).toContainText('Region')
	await expect(preview.locator('section').nth(2)).toContainText('North')
	await expect(preview.locator('section').nth(2)).toHaveCSS(
		'break-before',
		'page',
	)
	const repeatColumns = print.getByRole('checkbox', {
		name: 'Repeat frozen columns',
	})
	await expect(preview.locator('section').nth(1)).not.toContainText('Region')
	await repeatColumns.check()
	await expect(preview.locator('section').nth(1)).toContainText('Region')
	await expect(preview.locator('section').nth(3)).toContainText('North')
	await repeatColumns.uncheck()
	await columnBreak.fill('zzz')
	await expect(print.getByRole('alert')).toContainText(
		'Enter row numbers and column letters',
	)
	await expect(
		print.getByRole('button', { name: 'Print', exact: true }),
	).toBeDisabled()
	await rowBreak.fill('')
	await columnBreak.fill('')
	await expect(preview.locator('section')).toHaveCount(1)
	await print.getByText('Custom page breaks', { exact: true }).click()
	await print
		.getByRole('checkbox', {
			name: 'Show row and column headings',
			exact: true,
		})
		.check()
	await expect(
		preview.getByRole('columnheader', { name: 'B', exact: true }),
	).toBeVisible()
	await print
		.getByRole('combobox', { name: 'Orientation', exact: true })
		.click()
	await page.getByRole('option', { name: 'Landscape', exact: true }).click()
	await print.getByRole('combobox', { name: 'Paper size', exact: true }).click()
	await page.getByRole('option', { name: 'B5 (ISO)', exact: true }).click()
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('250mm 176mm')
	const horizontalAlignment = print.getByRole('combobox', {
		name: 'Horizontal alignment',
	})
	await horizontalAlignment.click()
	await page.getByRole('option', { name: 'Right', exact: true }).click()
	await expect(preview.locator('h1')).toHaveCSS('text-align', 'right')
	await expect
		.poll(() =>
			preview.locator('table').evaluate((table) => {
				const page = table.parentElement!.getBoundingClientRect()
				return Math.abs(page.right - table.getBoundingClientRect().right)
			}),
		)
		.toBeLessThan(2)
	await horizontalAlignment.click()
	await page.getByRole('option', { name: 'Left', exact: true }).click()
	await print.getByRole('combobox', { name: 'Paper size', exact: true }).click()
	await page.getByRole('option', { name: 'A4', exact: true }).click()
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('A4 landscape')
	await print.getByRole('combobox', { name: 'Margins', exact: true }).click()
	await page.getByRole('option', { name: 'Narrow', exact: true }).click()
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('A4 landscape; margin: 6mm')
	await print.getByRole('combobox', { name: 'Margins', exact: true }).click()
	await page.getByRole('option', { name: 'Custom', exact: true }).click()
	const topMargin = print.getByRole('spinbutton', {
		name: 'Top margin (mm)',
		exact: true,
	})
	await topMargin.fill('12.5')
	await print
		.getByRole('spinbutton', { name: 'Left margin (mm)', exact: true })
		.fill('8')
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('A4 landscape; margin: 12.5mm 12mm 12mm 8mm')
	await print
		.getByRole('checkbox', { name: 'Workbook name', exact: true })
		.check()
	await print
		.getByRole('checkbox', { name: 'Page numbers', exact: true })
		.check()
	await expect
		.poll(() =>
			preview.locator('style').evaluate((style) => {
				const parsed = (style as HTMLStyleElement).sheet?.cssRules[0]
				return parsed?.cssText
			}),
		)
		.toContain('content: counter(page) " / " counter(pages)')
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('@top-left { content: "Untitled workbook"')
	const customMarginText = print.getByText('Custom header and footer text', {
		exact: true,
	})
	await customMarginText.click()
	const headerLeft = print.getByRole('textbox', { name: 'Header left' })
	await headerLeft.fill('Quarterly review')
	await print.getByRole('textbox', { name: 'Footer center' }).fill('Draft')
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('@top-left { content: "Quarterly review"')
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('@bottom-center { content: "Draft"')
	await headerLeft.clear()
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('@top-left { content: "Untitled workbook"')
	await customMarginText.click()
	await print
		.getByRole('checkbox', { name: 'Page numbers', exact: true })
		.uncheck()
	await expect
		.poll(() => preview.locator('style').textContent())
		.not.toContain('@bottom-right')
	const printDate = await page.evaluate(() =>
		new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(),
	)
	await print.getByRole('checkbox', { name: 'Date', exact: true }).check()
	await expect
		.poll(() =>
			preview
				.locator('style')
				.evaluate(
					(style) => (style as HTMLStyleElement).sheet?.cssRules[0]?.cssText,
				),
		)
		.toContain('@bottom-left { content: "' + printDate + '"')
	await topMargin.fill('220')
	await expect(print.getByRole('alert')).toContainText('leave room on the page')
	await expect(
		print.getByRole('button', { name: 'Print', exact: true }),
	).toBeDisabled()
	await topMargin.fill('12.5')
	await print
		.getByRole('checkbox', { name: 'Show sheet titles', exact: true })
		.uncheck()
	await expect(preview.locator('h1')).toHaveCount(0)
	await print
		.getByRole('checkbox', { name: 'Show sheet titles', exact: true })
		.check()
	await expect(preview.locator('h1')).toHaveCount(1)
	await print
		.getByRole('checkbox', { name: 'Repeat frozen rows', exact: true })
		.check()
	await expect(preview.locator('thead tr')).toHaveCount(1)

	await print
		.getByRole('combobox', { name: 'Print range', exact: true })
		.click()
	await page.getByRole('option', { name: 'Current sheet', exact: true }).click()
	await expect(
		preview.getByRole('cell', { name: 'South', exact: true }).first(),
	).toBeVisible()
	await expect(preview.locator('thead tr')).toHaveCount(3)
	await expect(preview.locator('thead')).toContainText('4')
	await expect(
		preview.locator('tbody').getByRole('rowheader', { name: '2', exact: true }),
	).toHaveCount(0)

	await printFrame.evaluate((frame: HTMLIFrameElement) => {
		frame.contentWindow!.print = () => {
			frame.dataset.printed = 'true'
		}
	})
	await print.getByRole('button', { name: 'Print', exact: true }).click()
	await expect(printFrame).toHaveAttribute('data-printed', 'true')
	await print.getByRole('button', { name: 'Cancel', exact: true }).click()
	await cell('G15').fill('Report heading')
	await cell('G15').press('Enter')
	await address.fill('G15:I16')
	await address.press('Enter')
	const merges = page.getByRole('button', { name: 'Merge cells', exact: true })
	await merges.click()
	await page.getByRole('menuitem', { name: 'Merge all', exact: true }).click()
	const merged = grid.locator('[data-workbook-cell="G15"]')
	await expect(merged).toHaveAttribute('colspan', '3')
	await expect(merged).toHaveAttribute('rowspan', '2')
	await expect(cell('H15')).toBeHidden()
	await cell('G15').press('ArrowRight')
	await expect(cell('J15')).toBeFocused()
	await cell('G15').press('ArrowDown')
	await expect(cell('G17')).toBeFocused()
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('H15')).toBeVisible()
	await page.getByRole('button', { name: 'Redo', exact: true }).click()
	await expect(cell('H15')).toBeHidden()
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(merged).toHaveAttribute('rowspan', '2')
	await cell('G15').focus()
	await merges.click()
	await page
		.getByRole('menuitem', { name: 'Unmerge cells', exact: true })
		.click()
	await expect(cell('H15')).toBeVisible()
	await expect(cell('G15')).toHaveValue('Report heading')
	const importData = page.getByLabel('Import data file', { exact: true })
	await address.fill('H20')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Insert cells', exact: true }).click()
	const [picker] = await Promise.all([
		page.waitForEvent('filechooser'),
		page
			.getByRole('menuitem', { name: 'Import data here…', exact: true })
			.click(),
	])
	await picker.setFiles({
		name: 'Codes.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from('Code|Quantity\r\n00027|=2+2'),
	})
	const importDialog = page.getByRole('dialog', {
		name: 'Import data',
		exact: true,
	})
	const importButton = importDialog.getByRole('button', {
		name: 'Import data',
		exact: true,
	})
	const dataPreview = importDialog.getByRole('table', {
		name: 'Data preview',
		exact: true,
	})
	await expect(
		dataPreview.getByRole('cell', { name: 'Code|Quantity', exact: true }),
	).toBeVisible()
	await importDialog
		.getByRole('combobox', { name: 'Separator', exact: true })
		.click()
	await page
		.getByRole('option', { name: 'Custom separator', exact: true })
		.click()
	await importDialog.getByLabel('Custom separator', { exact: true }).fill('|')
	await expect(
		dataPreview.getByRole('cell', { name: 'Code', exact: true }),
	).toBeVisible()
	await expect(
		dataPreview.getByRole('cell', { name: 'Quantity', exact: true }),
	).toBeVisible()
	await expect(
		dataPreview.getByRole('cell', { name: '=2+2', exact: true }),
	).toBeVisible()
	await importDialog
		.getByRole('checkbox', { name: 'Import as plain text', exact: true })
		.check()
	await importButton.click()
	await expect(cell('H20')).toHaveValue('Code')
	await expect(cell('H21')).toHaveValue('00027')
	await expect(cell('I21')).toHaveValue('=2+2')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('H20')).toHaveValue('')
	await expect(cell('I21')).toHaveValue('')
	await cell('L24').evaluate((element) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData('text/plain', 'Code\tQuantity\r\n00009\t=2+2')
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(cell('L25')).toHaveValue('00009')
	await expect(cell('M25')).toHaveValue('4')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('L24')).toHaveValue('')
	await expect(cell('M25')).toHaveCount(0)
	await cell('L24').evaluate((element) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData(
			'application/x-kody-workbook-range+json',
			JSON.stringify({
				version: 1,
				row: 0,
				column: 0,
				rows: [
					[{ input: '7', bold: true }, { input: '=A1*2' }],
					[{ input: 'Copied' }, null],
				],
			}),
		)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(cell('M24')).toHaveValue('14')
	await expect(cell('L24')).toHaveCSS('font-weight', '700')
	await expect(cell('L25')).toHaveValue('Copied')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('L24')).toHaveValue('')
	await expect(cell('M25')).toHaveCount(0)
	await address.fill('L24')
	await address.press('Enter')
	await importData.setInputFiles({
		name: 'Edge.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from('One,Two\r\nThree,Four'),
	})
	await importButton.click()
	await expect(cell('L24')).toHaveValue('One')
	await expect(cell('M25')).toHaveValue('Four')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('L24')).toHaveValue('')
	await expect(cell('M25')).toHaveCount(0)
	await cell('K24').fill('Existing final row')
	await cell('K24').press('Enter')
	await importData.setInputFiles({
		name: 'Append.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from('Appended,5'),
	})
	await importDialog
		.getByRole('combobox', { name: 'Placement', exact: true })
		.click()
	await page
		.getByRole('option', { name: 'Below existing data', exact: true })
		.click()
	await importButton.click()
	await expect(cell('K24')).toHaveValue('Existing final row')
	await expect(cell('A25')).toHaveValue('Appended')
	await expect(cell('B25')).toHaveValue('5')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('A25')).toHaveCount(0)
	await expect(cell('K24')).toHaveValue('Existing final row')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await importData.setInputFiles({
		name: 'Replacement.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from('New label,10'),
	})
	await importDialog
		.getByRole('combobox', { name: 'Placement', exact: true })
		.click()
	await page
		.getByRole('option', { name: 'Replace sheet contents', exact: true })
		.click()
	await importButton.click()
	await expect(cell('A1')).toHaveValue('New label')
	await expect(cell('B1')).toHaveValue('10')
	await expect(cell('G15')).toHaveValue('')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('G15')).toHaveValue('Report heading')
	await expect(cell('A1')).not.toHaveValue('New label')
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await grid.getByRole('button', { name: 'Select row 1', exact: true }).click()
	await page.keyboard.press('Control+Alt+Equal')
	await expect(address).toHaveValue('A2:L2')
	await expect(cell('G16')).toHaveValue('Report heading')
	await expect(cell('G15')).toHaveValue('')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('G15')).toHaveValue('Report heading')
	await expect(cell('G16')).toHaveValue('')
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await grid.getByRole('button', { name: 'Select row 15', exact: true }).click()
	await page.keyboard.press('Control+Alt+Minus')
	await expect(grid.locator('input:focus')).toHaveAttribute(
		'aria-label',
		/^[A-Z]+15$/,
	)
	await expect(cell('G15')).toHaveValue('')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('G15')).toHaveValue('Report heading')
	await address.fill('L24')
	await address.press('Enter')
	await importData.setInputFiles({
		name: 'Too wide.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from(Array.from({ length: 101 }, () => 'One').join(',')),
	})
	await importButton.click()
	await expect(importDialog.getByRole('alert')).toHaveText(
		'Importing these cells would exceed the workbook size limit.',
	)
	await importDialog
		.getByRole('button', { name: 'Cancel', exact: true })
		.click()
	await expect(cell('L24')).toHaveValue('')
	await expect(cell('M25')).toHaveCount(0)
	await page.getByLabel('Spreadsheet file', { exact: true }).setInputFiles({
		name: 'Prices.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from('Product;Description\r\nDesk;"Wide; adjustable"'),
	})
	await importButton.click()
	const prices = page.getByRole('table', { name: 'Prices', exact: true })
	await expect(
		prices.getByRole('textbox', { name: 'B2', exact: true }),
	).toHaveValue('Wide; adjustable')
	await address.fill('B1:B2')
	await address.press('Enter')
	const selectedCsv = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Export selection as CSV', exact: true })
		.click()
	const downloadedSelection = await selectedCsv
	expect(downloadedSelection.suggestedFilename()).toBe('Prices B1-B2.csv')
	expect(await readFile(await downloadedSelection.path(), 'utf8')).toBe(
		'"Description"\r\n"Wide; adjustable"',
	)
	await page.getByLabel('Spreadsheet file', { exact: true }).setInputFiles({
		name: 'Review notes.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('Team\tStatus\r\nDocs\t"Ready, reviewed"'),
	})
	await importButton.click()
	const reviewNotes = page.getByRole('table', {
		name: 'Review notes',
		exact: true,
	})
	await expect(
		reviewNotes.getByRole('textbox', { name: 'B2', exact: true }),
	).toHaveValue('Ready, reviewed')
	await sheetTab.click()
	await pivots.click()
	await page
		.getByRole('menuitem', { name: 'Pivot · A8:D12', exact: true })
		.click()
	await pivot
		.getByRole('button', { name: 'Create results sheet', exact: true })
		.click()
	const snapshot = page.getByRole('table', {
		name: 'Pivot results',
		exact: true,
	})
	const snapshotCell = (name: string) =>
		snapshot.getByRole('textbox', { name, exact: true })
	await expect(pivot).toBeHidden()
	await expect(snapshotCell('A1')).toHaveValue('Region')
	await expect(snapshotCell('C1')).toHaveValue('Q1 · Sum of Hours')
	await expect(snapshotCell('C2')).toHaveValue('40.00%')
	await expect(snapshotCell('E2')).toHaveValue('60.00%')
	await expect(snapshotCell('G1')).toHaveCount(0)
	await snapshotCell('B3').fill('=C2+E2')
	await snapshotCell('B3').press('Enter')
	await expect(snapshotCell('B3')).toHaveValue('1')
})

test('groups pivot dates by month and keeps the grouping when reopened', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(90_000)
	const username = 'paste-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	const pivots = page.getByRole('button', { name: 'Pivot tables', exact: true })
	for (const [address, value] of [
		['A1', 'Date'],
		['B1', 'Amount'],
		['A2', '2025-01-02T09:45:12'],
		['B2', '2'],
		['A3', '2025-01-30'],
		['B3', '3'],
		['A4', '2025-04-01'],
		['B4', '4'],
		['C1', '2'],
		['C2', '1:30 PM'],
		['C3', '=HOUR(C2)'],
		['C4', '2025-02-30'],
		['D1', '15%'],
		['D2', '$1,250.50'],
		['D3', '=D1*100+D2'],
		['D4', "'00123"],
		['E1', "'=1+1"],
		['E2', '=ISTEXT(D4)'],
		['E3', "''quoted"],
	] as const) {
		await cell(address).fill(value)
		await cell(address).press('Enter')
	}
	await expect(cell('B2')).toHaveValue('2')
	await expect(cell('C2')).toHaveValue('13:30')
	await expect(cell('C3')).toHaveValue('13')
	await expect(cell('C4')).toHaveValue('2025-02-30')
	await expect(cell('D1')).toHaveValue('15.00%')
	await expect(cell('D2')).toHaveValue('$1,250.50')
	await expect(cell('D3')).toHaveValue('1265.5')
	await expect(cell('D4')).toHaveValue('00123')
	await expect(cell('E1')).toHaveValue('=1+1')
	await expect(cell('E2')).toHaveValue('TRUE')
	await expect(cell('E3')).toHaveValue("'quoted")

	await cell('F1').evaluate((element) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData('text/plain', '15%\t$1,250.50\t1:30 PM\t00123')
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(cell('F1')).toHaveValue('15.00%')
	await expect(cell('G1')).toHaveValue('$1,250.50')
	await expect(cell('H1')).toHaveValue('13:30')
	await expect(cell('I1')).toHaveValue('00123')

	await address.fill('A1:B4')
	await address.press('Enter')
	await pivots.click()
	await page.getByRole('menuitem', { name: 'Add pivot', exact: true }).click()
	const calendarPivot = page.getByRole('dialog', { name: 'Pivot · A1:B4' })
	const dateGroup = calendarPivot.getByRole('combobox', {
		name: 'Group Date by',
	})
	await dateGroup.click()
	await page
		.getByRole('option', { name: 'Hour and minute (24-hour)', exact: true })
		.click()
	await expect(
		calendarPivot.getByRole('rowheader', { name: '09:45', exact: true }),
	).toBeVisible()
	await dateGroup.click()
	await page.getByRole('option', { name: 'Day of week', exact: true }).click()
	await expect(
		calendarPivot.getByRole('rowheader', { name: 'Thursday', exact: true }),
	).toBeVisible()
	await dateGroup.click()
	await page.getByRole('option', { name: 'Month', exact: true }).click()
	await expect(
		calendarPivot.getByRole('row').filter({ hasText: '2025-01' }),
	).toHaveText('2025-015')
	await calendarPivot
		.getByRole('button', { name: 'Add filter', exact: true })
		.click()
	await calendarPivot
		.getByRole('combobox', { name: 'Filter by', exact: true })
		.click()
	await page.getByRole('option', { name: 'Amount', exact: true }).click()
	await calendarPivot
		.getByRole('combobox', { name: 'Filter by condition' })
		.click()
	await page.getByRole('option', { name: 'Greater than', exact: true }).click()
	await calendarPivot
		.getByRole('textbox', { name: 'Condition value' })
		.fill('=C1')
	await expect(
		calendarPivot.getByRole('row').filter({ hasText: '2025-01' }),
	).toHaveText('2025-013')

	const rowLimit = calendarPivot.getByRole('spinbutton', {
		name: 'Row group limit',
		exact: true,
	})
	await rowLimit.fill('1')
	await rowLimit.press('Tab')
	await expect(
		calendarPivot.getByRole('rowheader', { name: '2025-04', exact: true }),
	).toHaveCount(0)
	await expect(
		calendarPivot.getByRole('row').filter({ hasText: 'Grand total' }),
	).toHaveText('Grand total7')
	await rowLimit.clear()
	await rowLimit.press('Tab')
	await expect(
		calendarPivot.getByRole('rowheader', { name: '2025-04', exact: true }),
	).toBeVisible()

	const searchValues = calendarPivot.getByRole('searchbox', {
		name: 'Search Amount values',
	})
	await searchValues.fill('3')
	const amountValues = calendarPivot.getByRole('group', {
		name: 'Amount values',
		exact: true,
	})
	await expect(amountValues.getByRole('checkbox')).toHaveCount(1)
	await calendarPivot
		.getByRole('button', { name: 'Clear matching', exact: true })
		.click()
	await expect(
		calendarPivot.getByRole('rowheader', { name: '2025-01', exact: true }),
	).toHaveCount(0)
	await calendarPivot
		.getByRole('button', { name: 'Select matching', exact: true })
		.click()
	await searchValues.clear()
	await expect(
		amountValues.getByRole('checkbox', { name: '4', exact: true }),
	).toBeChecked()
	await expect(
		calendarPivot.getByRole('row').filter({ hasText: '2025-01' }),
	).toHaveText('2025-013')

	const heading = calendarPivot.getByRole('textbox', {
		name: 'Value heading',
		exact: true,
	})
	const rowHeading = calendarPivot.getByRole('textbox', {
		name: 'Row heading',
		exact: true,
	})
	await rowHeading.fill('Booked month')
	await expect(
		calendarPivot.getByRole('columnheader', {
			name: 'Booked month',
			exact: true,
		}),
	).toBeVisible()

	await heading.fill('Revenue')
	await expect(
		calendarPivot.getByRole('columnheader', { name: 'Revenue', exact: true }),
	).toBeVisible()

	await calendarPivot
		.getByRole('button', { name: 'Save pivot', exact: true })
		.click()
	await pivots.click()
	await page
		.getByRole('menuitem', { name: 'Pivot · A1:B4', exact: true })
		.click()
	await expect(
		calendarPivot.getByRole('row').filter({ hasText: '2025-01' }),
	).toHaveText('2025-013')
	const filterValues = calendarPivot.getByRole('button', {
		name: 'Values for Amount',
		exact: true,
	})
	await filterValues.click()
	await expect(
		calendarPivot.getByRole('textbox', {
			name: 'Condition value',
			exact: true,
		}),
	).toHaveValue('=C1')
	await filterValues.click()
	await calendarPivot
		.getByRole('button', { name: 'Add column group', exact: true })
		.click()
	await calendarPivot
		.getByRole('combobox', { name: 'Group columns by', exact: true })
		.click()
	await page.getByRole('option', { name: 'Amount', exact: true }).click()
	await calendarPivot
		.getByRole('checkbox', { name: 'Group Amount by interval' })
		.check()
	const interval = calendarPivot.getByRole('spinbutton', {
		name: 'Interval',
		exact: true,
	})
	await interval.fill('3')
	await interval.press('Tab')
	await expect(
		calendarPivot.getByRole('columnheader', {
			name: '3 to < 6 · Revenue',
			exact: true,
		}),
	).toBeVisible()
	await calendarPivot
		.getByRole('button', { name: 'Save pivot', exact: true })
		.click()
	await pivots.click()
	await page
		.getByRole('menuitem', { name: 'Pivot · A1:B4', exact: true })
		.click()
	await expect(interval).toHaveValue('3')
	await expect(rowHeading).toHaveValue('Booked month')
	await calendarPivot
		.getByRole('button', { name: 'Add row group', exact: true })
		.click()
	await calendarPivot
		.getByRole('button', { name: 'Move row group Amount up', exact: true })
		.press('Enter')
	await expect(
		calendarPivot.getByRole('columnheader', {
			name: 'Amount · Booked month',
			exact: true,
		}),
	).toBeVisible()
	await calendarPivot
		.getByRole('button', { name: 'Move row group Amount down', exact: true })
		.press('Enter')
	await calendarPivot
		.getByRole('button', { name: 'Add value', exact: true })
		.click()
	await calendarPivot
		.getByRole('button', { name: 'Move value 2 up', exact: true })
		.click()
	await expect(calendarPivot.getByRole('columnheader').nth(1)).toHaveText(
		'3 to < 6 · Average of Amount',
	)
	await calendarPivot
		.getByRole('button', { name: 'Move value 1 down', exact: true })
		.click()
	await expect(calendarPivot.getByRole('columnheader').nth(1)).toHaveText(
		'3 to < 6 · Revenue',
	)
	await calendarPivot
		.getByRole('button', { name: 'Remove value 2', exact: true })
		.click()

	await calendarPivot
		.getByRole('checkbox', { name: 'Compact row layout', exact: true })
		.check()
	await expect(
		calendarPivot.getByRole('rowheader', { name: '2025-01 · 3', exact: true }),
	).toHaveCSS('padding-inline-start', '20px')
	await calendarPivot
		.getByRole('button', { name: 'Create results sheet', exact: true })
		.click()
	const compactResults = page.getByRole('table', {
		name: 'Pivot results',
		exact: true,
	})
	await expect(
		compactResults.getByRole('textbox', { name: 'A1', exact: true }),
	).toHaveValue('Booked month · Amount')
	await expect(
		compactResults.getByRole('textbox', { name: 'B1', exact: true }),
	).toHaveValue('3 to < 6 · Revenue')

	await expect(
		compactResults.getByRole('textbox', { name: 'A2', exact: true }),
	).toHaveValue('2025-01 · 3')
	await page.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await address.fill('A1:B4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Filter rows', exact: true }).click()
	await page.getByRole('button', { name: 'Header row', exact: true }).click()
	await page
		.getByRole('button', { name: 'Filter condition', exact: true })
		.click()
	await page
		.getByRole('menuitemradio', { name: 'Custom formula is', exact: true })
		.click()
	await page
		.getByRole('searchbox', { name: 'Filter formula', exact: true })
		.fill('=$B2>$C$1')
	await expect(cell('B2')).toBeHidden()
	await expect(cell('B3')).toBeVisible()
	await cell('C1').fill('3')
	await cell('C1').press('Enter')
	await expect(cell('B3')).toBeHidden()
	await expect(cell('B4')).toBeVisible()
	await page.getByRole('button', { name: 'Close filter', exact: true }).click()
	for (const [target, value] of [
		['C1', 'Cost'],
		['C2', '3'],
		['C3', '1'],
		['C4', '5'],
	] as const) {
		await cell(target).fill(value)
		await cell(target).press('Enter')
	}
	await address.fill('A1:C4')
	await address.press('Enter')
	await pivots.click()
	await page.getByRole('menuitem', { name: 'Add pivot', exact: true }).click()
	const costPivot = page.getByRole('dialog', { name: 'Pivot · A1:C4' })
	await costPivot
		.getByRole('button', { name: 'Add filter', exact: true })
		.click()
	await costPivot
		.getByRole('combobox', { name: 'Filter by', exact: true })
		.click()
	await page.getByRole('option', { name: 'Amount', exact: true }).click()
	await costPivot
		.getByRole('combobox', { name: 'Filter by condition', exact: true })
		.click()
	await page.getByRole('option', { name: 'Greater than', exact: true }).click()
	await costPivot
		.getByRole('textbox', { name: 'Condition value' })
		.fill('=Cost')
	await expect(
		costPivot.getByRole('row').filter({ hasText: 'Grand total' }),
	).toHaveText('Grand total3')
	await costPivot.getByRole('button', { name: 'Close', exact: true }).click()
	for (const [target, label] of [
		['A2', 'North'],
		['A3', 'North'],
		['A4', 'South'],
	] as const) {
		await cell(target).fill(label)
		await cell(target).press('Enter')
	}

	await address.fill('A1:B4')
	await address.press('Enter')
	const charts = page.getByRole('button', { name: 'Charts', exact: true })
	await charts.click()
	await page
		.getByRole('menuitem', { name: 'Add column chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', {
		name: 'Column chart · A1:B4',
		exact: true,
	})
	await expect(
		chart.locator('svg.ts-chart').getByText('North', { exact: true }),
	).toHaveCount(2)
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart
		.getByRole('combobox', { name: 'Combine duplicate labels', exact: true })
		.click()
	await page.getByRole('option', { name: 'Sum', exact: true }).click()
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(
		chart.locator('svg.ts-chart').getByText('North', { exact: true }),
	).toHaveCount(1)

	await chart
		.getByRole('button', { name: 'Place chart at B4', exact: true })
		.click()
	const placed = page.getByRole('region', {
		name: 'On-sheet chart: Column chart · A1:B4',
		exact: true,
	})
	await expect(placed.locator('svg.ts-chart')).toBeVisible()
	const resizeChart = placed.getByRole('button', { name: /^Resize chart:/ })
	await resizeChart.press('ArrowRight')
	await expect(placed).toHaveCSS('width', '416px')
	const moveChart = placed.getByRole('button', { name: /^Move chart:/ })
	await moveChart.press('ArrowDown')
	await expect(
		page
			.locator('[data-workbook-cell="B5"]')
			.getByRole('region', { name: /^On-sheet chart:/ }),
	).toBeVisible()
	const handle = (await moveChart.boundingBox())!
	const destination = (await cell('F7').boundingBox())!
	await page.mouse.move(
		handle.x + handle.width / 2,
		handle.y + handle.height / 2,
	)
	await page.mouse.down()
	await page.mouse.move(
		destination.x + destination.width / 2,
		destination.y + destination.height / 2,
		{ steps: 8 },
	)
	await page.mouse.up()
	await expect(
		page
			.locator('[data-workbook-cell="F7"]')
			.getByRole('region', { name: /^On-sheet chart:/ }),
	).toBeVisible()
	await expect(placed).toHaveCSS('width', '416px')

	await placed
		.getByRole('button', { name: 'Open Column chart · A1:B4', exact: true })
		.click()
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await chart
		.getByRole('button', { name: 'Copy chart image', exact: true })
		.click()
	await expect(chart.getByRole('status')).toHaveText('Chart image copied')
	const copiedChartHeader = await page.evaluate(async () => {
		const items = await navigator.clipboard.read()
		const image = items.find((item) => item.types.includes('image/png'))
		return image
			? Array.from(
					new Uint8Array(
						await (await image.getType('image/png')).slice(0, 8).arrayBuffer(),
					),
				)
			: []
	})
	expect(copiedChartHeader).toEqual([137, 80, 78, 71, 13, 10, 26, 10])

	await chart
		.getByRole('button', { name: 'Remove from sheet', exact: true })
		.click()
	await expect(placed).toHaveCount(0)
	await charts.click()
	await expect(
		page.getByRole('menuitem', { name: 'Column chart · A1:B4', exact: true }),
	).toBeVisible()
})

test('summarizes workbook data in a scorecard with a live baseline', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'scorecard-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	for (const [target, value] of [
		['B2', '2'],
		['B3', '3'],
		['B4', '4'],
		['C3', '1'],
		['C4', '3'],
	] as const) {
		await cell(target).fill(value)
		await cell(target).press('Enter')
	}
	const charts = page.getByRole('button', { name: 'Charts', exact: true })
	await address.fill('B2:B4')
	await address.press('Enter')
	await charts.click()
	await page
		.getByRole('menuitem', { name: 'Add scorecard', exact: true })
		.click()
	const scorecard = page.getByRole('dialog', {
		name: 'Scorecard · B2:B4',
		exact: true,
	})
	const graphic = scorecard.locator('svg.ts-chart')
	await expect(graphic.getByText('9', { exact: true })).toBeVisible()
	await scorecard
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await scorecard.getByRole('combobox', { name: 'Summarize values by' }).click()
	await page.getByRole('option', { name: 'Average', exact: true }).click()
	await scorecard.getByRole('textbox', { name: 'Baseline range' }).fill('C3:C4')
	await scorecard
		.getByRole('checkbox', { name: 'Show comparison as a percentage' })
		.check()
	await scorecard
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(graphic.getByText('+50% vs 2', { exact: true })).toBeVisible()
	await page.keyboard.press('Escape')
	await cell('C3').fill('5')
	await cell('C3').press('Enter')
	await charts.click()
	await page
		.getByRole('menuitem', { name: 'Scorecard · B2:B4', exact: true })
		.click()
	await expect(graphic.getByText('-25% vs 4', { exact: true })).toBeVisible()
})

test('connects across blank cells in a workbook line chart', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'chart-gaps-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	for (const [target, value] of [
		['A1', '10'],
		['A2', '20'],
		['A4', '40'],
		['A5', '50'],
	] as const) {
		await cell(target).fill(value)
		await cell(target).press('Enter')
	}
	await address.fill('A1:A5')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add line chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', {
		name: 'Line chart · A1:A5',
		exact: true,
	})
	const lines = chart.locator('svg.ts-chart path[stroke-width="2.5"]')
	await expect(lines).toHaveCount(2)
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart
		.getByRole('checkbox', { name: 'Connect across blank cells' })
		.check()
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(lines).toHaveCount(1)
	await expect(lines).not.toHaveAttribute('d', /C/)
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart
		.getByRole('checkbox', { name: 'Smooth lines', exact: true })
		.check()
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(lines).toHaveCount(1)
	await expect(lines).toHaveAttribute('d', /C/)
	const firstLabel = chart
		.locator('svg.ts-chart')
		.getByText('1', { exact: true })
	const lastLabel = chart
		.locator('svg.ts-chart')
		.getByText('5', { exact: true })
	const x = async (label: typeof firstLabel) => (await label.boundingBox())!.x
	expect(await x(firstLabel)).toBeLessThan(await x(lastLabel))
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart.getByRole('checkbox', { name: 'Reverse category order' }).check()
	await chart.getByRole('combobox', { name: 'Point size', exact: true }).click()
	await page.getByRole('option', { name: 'Large', exact: true }).click()
	await chart.getByRole('checkbox', { name: 'Show trendline' }).check()
	await chart.getByRole('combobox', { name: 'Trendline type' }).click()
	await page
		.getByRole('option', { name: 'Moving average', exact: true })
		.click()
	await chart
		.getByRole('spinbutton', { name: 'Moving average period' })
		.fill('2')
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect
		.poll(async () => (await x(firstLabel)) - (await x(lastLabel)))
		.toBeGreaterThan(0)
	await expect(chart.locator('svg.ts-chart circle[r="6"]')).toHaveCount(4)
	await expect(
		chart.locator('svg.ts-chart path[stroke-dasharray="5 4"]'),
	).toHaveAttribute('d', /^M[^L]+L[^L]+L[^L]+$/)
})

test('plots dates proportionally and shows workbook timeline annotations', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'timeline-chart-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.evaluate(
		(text) => navigator.clipboard.writeText(text),
		'Date\tSales\tTitle\tNote\tCosts\tTitle\n2026-01-15\t18\tLaunch\tFirst paid order\t10\t\n2026-01-01\t12\t\t\t3\tFirst invoice\n2026-01-03\t15\t\t\t6',
	)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.press('ControlOrMeta+v')
	await expect(
		grid.getByRole('textbox', { name: 'B4', exact: true }),
	).toHaveValue('15')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:F4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add annotated timeline', exact: true })
		.click()
	const chart = page.getByRole('dialog', { name: 'Annotated timeline · A1:F4' })
	const points = chart.locator('svg.ts-chart circle:is([r="5"], [r="7"])')
	await expect(points.first()).toBeVisible()
	const positions = await points.evaluateAll((nodes) =>
		[...new Set(nodes.map((node) => Number(node.getAttribute('cx'))))].sort(
			(a, b) => a - b,
		),
	)
	expect(positions).toHaveLength(3)
	expect(positions[2]! - positions[1]!).toBeGreaterThan(
		4 * (positions[1]! - positions[0]!),
	)
	await expect(
		chart.getByRole('list', { name: 'Timeline annotations' }),
	).toContainText('Jan 15, 2026 Sales · Launch · First paid order')
	await expect(
		chart.getByRole('list', { name: 'Timeline annotations' }),
	).toContainText('Jan 1, 2026 Costs · First invoice')
	await expect(chart.locator('path[stroke-width="2.5"]').first()).toBeVisible()
	const annotations = chart.getByRole('list', { name: 'Timeline annotations' })
	const plot = chart.locator('svg.ts-chart').first()
	await expect(plot).toContainText('Jan 14, 2026')
	await chart.getByLabel('Timeline end date').fill('2026-01-03')
	await expect(plot).not.toContainText('Jan 14, 2026')
	await expect(annotations.getByRole('listitem')).toHaveCount(1)
	await expect(annotations).toContainText('Costs · First invoice')
	await chart.getByRole('button', { name: 'Reset zoom' }).click()
	await expect(annotations.getByRole('listitem')).toHaveCount(2)
	await expect(plot).toContainText('Jan 14, 2026')
	const lastFiveDays = chart.getByRole('button', {
		name: 'Last 5 days',
		exact: true,
	})
	await lastFiveDays.click()
	await expect(lastFiveDays).toHaveAttribute('aria-pressed', 'true')
	await expect(chart.getByLabel('Timeline start date')).toHaveValue(
		'2026-01-11',
	)
	await expect(chart.getByLabel('Timeline end date')).toHaveValue('2026-01-15')
	await expect(annotations.getByRole('listitem')).toHaveCount(1)
	await expect(annotations).toContainText('Sales · Launch')
	await chart.getByRole('button', { name: 'Reset zoom' }).click()
	await expect(lastFiveDays).toHaveAttribute('aria-pressed', 'false')
})

test('sorts, searches, and pages a live workbook table chart', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'table-chart-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const values = [9, 100, 20, 5, 6, 7, 8, 11, 12, 13, 14, 15]
	await page.evaluate(
		(text) => navigator.clipboard.writeText(text),
		[
			'Name\tAmount',
			...values.map((value, index) => 'Item ' + (index + 1) + '\t' + value),
		].join('\n'),
	)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.press('ControlOrMeta+v')
	await expect(
		grid.getByRole('textbox', { name: 'B13', exact: true }),
	).toHaveValue('15')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:B13')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add table chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', { name: 'Table chart · A1:B13' })
	const table = chart.getByRole('table', { name: 'Table chart · A1:B13' })
	await expect(table.getByRole('row')).toHaveCount(11)
	await chart.getByRole('button', { name: 'Next page', exact: true }).click()
	await expect(table.getByRole('row')).toHaveCount(3)
	const amount = table.getByRole('columnheader', { name: 'Amount' })
	await amount.getByRole('button').click()
	if ((await amount.getAttribute('aria-sort')) !== 'descending')
		await amount.getByRole('button').click()
	await expect(table.getByRole('row').nth(1)).toContainText('100')
	await expect(table.getByRole('row').nth(2)).toContainText('20')
	await chart
		.getByRole('searchbox', { name: 'Search chart rows' })
		.fill('Item 12')
	await expect(table.getByRole('row')).toHaveCount(2)
	await expect(table.getByRole('row').nth(1)).toContainText('Item 12')
})

test('plots an organization chart from manager relationships and shows member notes', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'org-chart-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.evaluate(() =>
		navigator.clipboard.writeText(
			'Employee\tManager\tNotes\nAlice\tCarter\tLeads engineering\nBert\tAlice\nDana\t\tIndependent',
		),
	)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.press('ControlOrMeta+v')
	await expect(
		grid.getByRole('textbox', { name: 'A4', exact: true }),
	).toHaveValue('Dana')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:C4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add organization chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', { name: 'Organization chart · A1:C4' })
	const graphic = chart.locator('svg.ts-chart')
	await expect(graphic.locator('.ts-chart__rect rect')).toHaveCount(4)
	await expect(graphic.getByText('Carter', { exact: true })).toBeVisible()
	await expect(graphic.getByText('Dana', { exact: true })).toBeVisible()
	const alice = (await graphic
		.getByText('Alice', { exact: true })
		.boundingBox())!
	await page.mouse.move(alice.x + alice.width / 2, alice.y + alice.height / 2)
	await expect(
		chart.getByText('Leads engineering', { exact: true }),
	).toBeVisible()
})

test('plots workbook treemap leaves by size and detects broken parent references', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'treemap-chart-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.evaluate(() =>
		navigator.clipboard.writeText(
			'Name\tParent\tSize\tColor\nProducts\t\t100\nHardware\tProducts\t90\nLaptop\tHardware\t60\t9\nMonitor\tHardware\t30\t4\nLicense\tProducts\t10\t1\nBroken\tMissing\t10\t3',
		),
	)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.press('ControlOrMeta+v')
	await expect(
		grid.getByRole('textbox', { name: 'A7', exact: true }),
	).toHaveValue('Broken')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:D6')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Add treemap', exact: true }).click()
	const chart = page.getByRole('dialog', { name: /^Treemap/ })
	const graphic = chart.locator('svg.ts-chart')
	await expect(graphic.getByText('Laptop', { exact: true })).toBeVisible()
	await expect(graphic.getByText('Monitor', { exact: true })).toBeVisible()
	await expect(graphic.getByText('Hardware', { exact: true })).toHaveCount(0)
	const areas = await graphic
		.locator('.ts-chart__treemap rect')
		.evaluateAll((tiles) =>
			tiles
				.map(
					(tile) =>
						Number(tile.getAttribute('width')) *
						Number(tile.getAttribute('height')),
				)
				.sort((a, b) => b - a),
		)
	expect(areas).toHaveLength(3)
	expect(areas[0]!).toBeGreaterThan(areas[1]! * 1.5)
	const path = chart.getByRole('navigation', { name: 'Treemap path' })
	const tile = (await graphic
		.getByText('Laptop', { exact: true })
		.boundingBox())!
	await page.mouse.click(tile.x + tile.width / 2, tile.y + tile.height / 2)
	await expect(path.getByText('Hardware', { exact: true })).toHaveAttribute(
		'aria-current',
		'location',
	)
	await expect(graphic.locator('.ts-chart__treemap rect')).toHaveCount(2)
	await path.getByRole('button', { name: 'Products', exact: true }).click()
	await expect(graphic.locator('.ts-chart__treemap rect')).toHaveCount(3)
	await chart.getByRole('combobox', { name: 'Treemap branch' }).click()
	await page.getByRole('option', { name: 'Hardware', exact: true }).click()
	await expect(graphic.locator('.ts-chart__treemap rect')).toHaveCount(2)
	await path.getByRole('button', { name: 'Products', exact: true }).click()
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart
		.getByRole('textbox', { name: 'Data range', exact: true })
		.fill('A1:D7')
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(
		chart.getByText('Every parent must also appear in the name column.', {
			exact: true,
		}),
	).toBeVisible()
	await expect(graphic).toHaveCount(0)
})

test('plots radar series on shared spokes and preserves missing observations', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'radar-chart-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.evaluate(() =>
		navigator.clipboard.writeText(
			'Category\tSupplier A\tSupplier B\nQuality\t2\t4\nPrice\t4\t\nSupport\t7\t-2',
		),
	)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.press('ControlOrMeta+v')
	await expect(
		grid.getByRole('textbox', { name: 'C4', exact: true }),
	).toHaveValue('-2')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:C4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add radar chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', { name: 'Radar chart · A1:C4' })
	const graphic = chart.locator('svg.ts-chart')
	await expect(graphic.getByText('Quality', { exact: true })).toBeVisible()
	await expect(graphic.getByText('Price', { exact: true })).toBeVisible()
	await expect(graphic.getByText('Support', { exact: true })).toBeVisible()
	await expect(graphic.locator('path[stroke="#3b82f6"]')).toHaveAttribute(
		'd',
		/Z$/i,
	)
	await expect(graphic.locator('circle[fill="#3b82f6"]')).toHaveCount(3)
	await expect(graphic.locator('circle[fill="#10b981"]')).toHaveCount(2)
})

test('renders a gauge per workbook value with shared threshold bands', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'gauge-chart-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.evaluate(() =>
		navigator.clipboard.writeText('Team\tProgress\nNorth\t30\nSouth\t85'),
	)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.press('ControlOrMeta+v')
	await expect(
		grid.getByRole('textbox', { name: 'B3', exact: true }),
	).toHaveValue('85')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:B3')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add gauge chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', { name: 'Gauge chart · A1:B3' })
	const graphic = chart.locator('svg.ts-chart')
	await expect(graphic.getByText('North', { exact: true })).toBeVisible()
	await expect(graphic.getByText('85', { exact: true })).toBeVisible()
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart.getByRole('spinbutton', { name: 'Gauge minimum' }).fill('0')
	await chart.getByRole('spinbutton', { name: 'Gauge maximum' }).fill('120')
	await chart.getByRole('spinbutton', { name: 'Lower threshold' }).fill('40')
	await chart.getByRole('spinbutton', { name: 'Upper threshold' }).fill('80')
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	for (const color of ['#f43f5e', '#f59e0b', '#10b981'])
		await expect(graphic.locator('path[fill="' + color + '"]')).toHaveCount(2)
})

test('plots grouped box and whisker distributions with visible outliers', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'box-whisker-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.evaluate(() =>
		navigator.clipboard.writeText(
			'Group\tFirst\tSecond\nWest\t1\t10\nWest\t2\t11\nWest\t2\t12\nWest\t3\t13\nWest\t50\t14\nEast\t5\t18\nEast\t6\t19\nEast\t8\t20',
		),
	)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.press('ControlOrMeta+v')
	await expect(
		grid.getByRole('textbox', { name: 'C9', exact: true }),
	).toHaveValue('20')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:C9')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add box and whisker chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', {
		name: 'Box and whisker chart · A1:C9',
	})
	const graphic = chart.locator('svg.ts-chart')
	await expect(graphic.locator('rect[fill="#3b82f6"]')).toHaveCount(2)
	await expect(graphic.locator('rect[fill="#10b981"]')).toHaveCount(2)
	await expect(graphic.locator('circle[stroke="#3b82f6"][r="3"]')).toHaveCount(
		1,
	)
	await expect(graphic.getByText('West · First', { exact: true })).toBeVisible()
	await expect(
		graphic.getByText('East · Second', { exact: true }),
	).toBeVisible()
})

test('plots both stock chart formats and skips invalid price ranges', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'stock-chart-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.evaluate(() =>
		navigator.clipboard.writeText(
			'Day\tOpen\tHigh\tLow\tClose\nMonday\t10\t22\t8\t20\nTuesday\t20\t25\t11\t14\nInvalid\t10\t5\t8\t20',
		),
	)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.press('ControlOrMeta+v')
	await expect(
		grid.getByRole('textbox', { name: 'E3', exact: true }),
	).toHaveValue('14')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:E4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add stock chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', { name: /^Stock chart/ })
	const graphic = chart.locator('svg.ts-chart')
	await expect(graphic.locator('rect[fill="#10b981"]')).toHaveCount(1)
	await expect(graphic.locator('rect[fill="#f43f5e"]')).toHaveCount(1)
	await expect(graphic.getByText('Invalid', { exact: true })).toHaveCount(0)
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart
		.getByRole('textbox', { name: 'Data range', exact: true })
		.fill('B1:E4')
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(
		graphic.locator('rect[fill="#10b981"], rect[fill="#f43f5e"]'),
	).toHaveCount(0)
	await expect(
		graphic.locator('line[stroke="#3b82f6"][stroke-width="3"]'),
	).toHaveCount(2)
})

test('plots a workbook waterfall with signed changes and a final total', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'waterfall-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.evaluate(() =>
		navigator.clipboard.writeText(
			'Step\tAmount\nOpening\t100\nExpenses\t-30\nRefund\t10',
		),
	)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.press('ControlOrMeta+v')
	await expect(
		grid.getByRole('textbox', { name: 'B4', exact: true }),
	).toHaveValue('10')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:B4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add waterfall chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', { name: 'Waterfall chart · A1:B4' })
	const graphic = chart.locator('svg.ts-chart')
	await expect(graphic.locator('rect[fill="#10b981"]')).toHaveCount(2)
	await expect(graphic.locator('rect[fill="#f43f5e"]')).toHaveCount(1)
	await expect(graphic.locator('rect[fill="#3b82f6"]')).toHaveCount(1)
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart
		.getByRole('checkbox', { name: 'Show data labels', exact: true })
		.check()
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(graphic.getByText('80', { exact: true }).last()).toBeVisible()
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart
		.getByRole('checkbox', { name: 'Show final total', exact: true })
		.uncheck()
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(graphic.locator('rect[fill="#3b82f6"]')).toHaveCount(0)
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	const subtotalSettings = chart.getByRole('group', {
		name: 'Subtotals',
		exact: true,
	})
	await subtotalSettings
		.getByRole('button', { name: 'Add subtotal', exact: true })
		.click()
	await subtotalSettings
		.getByRole('textbox', { name: 'Value cell', exact: true })
		.fill('B3')
	await subtotalSettings
		.getByRole('textbox', { name: 'Subtotal label', exact: true })
		.fill('After expenses')
	await subtotalSettings
		.getByRole('button', { name: 'Add subtotal', exact: true })
		.click()
	await subtotalSettings
		.getByRole('textbox', { name: 'Value cell', exact: true })
		.last()
		.fill('B4')
	await subtotalSettings
		.getByRole('checkbox', { name: 'Use cell value as subtotal', exact: true })
		.last()
		.check()
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(graphic.locator('rect[fill="#3b82f6"]')).toHaveCount(2)
	await expect(
		graphic.getByText('After expenses', { exact: true }),
	).toBeVisible()
	await expect(graphic.getByText('70', { exact: true }).last()).toBeVisible()
})

test('plots workbook bubbles with size and group from the selected data', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'bubble-chart-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const cell = (name: string) =>
		page
			.getByRole('table', { name: 'Sheet 1', exact: true })
			.getByRole('textbox', { name, exact: true })
	await page.evaluate(() =>
		navigator.clipboard.writeText(
			'Label\tRevenue\tGrowth\tRegion\tPopulation\nAlpha\t10\t20\tNorth\t25\nBeta\t25\t45\tSouth\t100\nSkipped\t50\t50\tWest\t-1',
		),
	)
	await expect(cell('A1')).toBeEditable()
	await cell('A1').press('ControlOrMeta+v')
	await expect(cell('E3')).toHaveValue('100')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:E4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add bubble chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', { name: 'Bubble chart · A1:E4' })
	const dots = chart.locator('svg.ts-chart .ts-chart__dot circle')
	await expect(dots).toHaveCount(2)
	await expect(dots.first()).toHaveAttribute('r', '11')
	await expect(dots.last()).toHaveAttribute('r', '22')
	await expect(chart.getByText('North', { exact: true })).toBeVisible()
	await expect(chart.getByText('South', { exact: true })).toBeVisible()
	await expect(chart.getByText('West', { exact: true })).toHaveCount(0)
})

test('plots positive scatter data on logarithmic axes', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'scatter-log-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	for (const [target, value] of [
		['A1', '0'],
		['B1', '0'],
		['A2', '1'],
		['B2', '1'],
		['A3', '10'],
		['B3', '10'],
		['A4', '100'],
		['B4', '100'],
	] as const) {
		await cell(target).fill(value)
		await cell(target).press('Enter')
	}
	await address.fill('A1:B4')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add scatter chart', exact: true })
		.click()
	const chart = page.getByRole('dialog', { name: 'Scatter chart · A1:B4' })
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart.getByRole('checkbox', { name: 'Logarithmic X axis' }).check()
	await chart.getByRole('checkbox', { name: 'Logarithmic Y axis' }).check()
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(
		chart.getByText('Only positive values appear on a logarithmic axis.'),
	).toBeVisible()
	const dots = chart.locator('svg.ts-chart .ts-chart__dot circle[r="5"]')
	await expect(dots).toHaveCount(3)
	await expect
		.poll(() =>
			dots.evaluateAll((nodes) =>
				['cx', 'cy'].every((axis) => {
					const [first, middle, last] = nodes
						.map((node) => Number(node.getAttribute(axis)))
						.sort((a, b) => a - b)
					return (
						first !== undefined &&
						middle !== undefined &&
						last !== undefined &&
						last - first > 100 &&
						Math.abs((first + last) / 2 - middle) < 0.1
					)
				}),
			),
		)
		.toBe(true)
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart.getByRole('combobox', { name: 'Scatter style' }).click()
	await page.getByRole('option', { name: 'Smooth lines', exact: true }).click()
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	const connection = chart.locator('svg.ts-chart path[stroke-width="2.5"]')
	await expect(connection).toHaveAttribute('d', /C/)
	await expect(dots).toHaveCount(0)
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart.getByRole('checkbox', { name: 'Show trendline' }).check()
	await chart.getByRole('combobox', { name: 'Trendline type' }).click()
	await page.getByRole('option', { name: 'Power', exact: true }).click()
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(
		chart.locator('svg.ts-chart path[stroke-dasharray="5 4"]'),
	).toHaveAttribute('d', /L.*L.*L/)
	await chart
		.getByRole('button', { name: 'Chart settings', exact: true })
		.click()
	await chart.getByRole('combobox', { name: 'Trendline type' }).click()
	await page.getByRole('option', { name: 'Polynomial', exact: true }).click()
	await expect(
		chart.getByRole('combobox', { name: 'Polynomial degree' }),
	).toHaveText('2')
	await chart
		.getByRole('button', { name: 'Save chart settings', exact: true })
		.click()
	await expect(
		chart.locator('svg.ts-chart path[stroke-dasharray="5 4"]'),
	).toHaveAttribute('d', /L.*L.*L/)
})

test('validates numbers and dates in workbook cells', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'validation-ranges-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()

	const sheet = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		sheet.getByRole('textbox', { name, exact: true })
	const validation = page.getByRole('button', {
		name: 'Data validation',
		exact: true,
	})
	await cell('A1').focus()
	await validation.click()
	await page
		.getByRole('menuitem', { name: 'Add number validation', exact: true })
		.click()
	const numeric = page.getByRole('dialog', {
		name: 'Data validation · A1',
		exact: true,
	})
	await numeric.getByRole('spinbutton', { name: 'Minimum' }).fill('1')
	await numeric.getByRole('spinbutton', { name: 'Maximum' }).fill('10')
	await numeric.getByRole('button', { name: 'Save rule', exact: true }).click()
	await cell('A1').fill('5')
	await cell('A1').press('Enter')
	await expect(cell('A1')).toHaveValue('5')
	await cell('A1').fill('20')
	await cell('A1').press('Enter')
	await expect(
		page.getByRole('alert').filter({ hasText: 'Enter a number from 1 to 10' }),
	).toBeVisible()
	await expect(cell('A1')).toHaveValue('5')

	await cell('B1').focus()
	await validation.click()
	await page
		.getByRole('menuitem', { name: 'Add date validation', exact: true })
		.click()
	const date = page.getByRole('dialog', {
		name: 'Data validation · B1',
		exact: true,
	})
	await date.getByRole('combobox', { name: 'Comparison' }).click()
	await page.getByRole('option', { name: 'On or before', exact: true }).click()
	await date.getByLabel('Date', { exact: true }).fill('2026-05-31')
	await date
		.getByRole('checkbox', { name: 'Warn instead of rejecting other values' })
		.check()
	await date.getByRole('button', { name: 'Save rule', exact: true }).click()
	await cell('B1').fill('2026-06-01')
	await cell('B1').press('Enter')
	await expect(cell('B1')).toHaveValue('Jun 1, 2026')
	const warning = page.getByRole('button', {
		name: 'Validation warning on B1',
		exact: true,
	})
	await warning.hover()
	await expect(
		page.getByText(
			'Enter a date on or before 2026-05-31, or leave the cell blank.',
			{ exact: true },
		),
	).toBeVisible()
	await cell('C1').focus()
	await validation.click()
	await page
		.getByRole('menuitem', { name: 'Add text validation', exact: true })
		.click()
	const text = page.getByRole('dialog', {
		name: 'Data validation · C1',
		exact: true,
	})
	await text.getByRole('combobox', { name: 'Comparison' }).click()
	await page
		.getByRole('option', { name: 'Is an email address', exact: true })
		.click()
	await text.getByRole('button', { name: 'Save rule', exact: true }).click()
	await cell('C1').fill('jane@example.com')
	await cell('C1').press('Enter')
	await expect(cell('C1')).toHaveValue('jane@example.com')
	await cell('C1').fill('invalid email')
	await cell('C1').press('Enter')
	await expect(
		page.getByRole('alert').filter({ hasText: 'Enter an email address' }),
	).toBeVisible()
	await expect(cell('C1')).toHaveValue('jane@example.com')

	await cell('D1').focus()
	await validation.click()
	await page
		.getByRole('menuitem', { name: 'Add number validation', exact: true })
		.click()
	const whole = page.getByRole('dialog', {
		name: 'Data validation · D1',
		exact: true,
	})
	await whole.getByRole('combobox', { name: 'Criteria' }).click()
	await page.getByRole('option', { name: 'Whole number', exact: true }).click()
	await whole.getByRole('spinbutton', { name: 'Minimum' }).fill('1')
	await whole.getByRole('spinbutton', { name: 'Maximum' }).fill('10')
	await whole.getByRole('button', { name: 'Save rule', exact: true }).click()
	await cell('D1').fill('5')
	await cell('D1').press('Enter')
	await expect(cell('D1')).toHaveValue('5')
	await cell('D1').fill('5.5')
	await cell('D1').press('Enter')
	await expect(
		page
			.getByRole('alert')
			.filter({ hasText: 'Enter a whole number from 1 to 10' }),
	).toBeVisible()
	await expect(cell('D1')).toHaveValue('5')

	await cell('E1').focus()
	await validation.click()
	await page
		.getByRole('menuitem', { name: 'Add date validation', exact: true })
		.click()
	const validDate = page.getByRole('dialog', {
		name: 'Data validation · E1',
		exact: true,
	})
	await validDate.getByRole('combobox', { name: 'Criteria' }).click()
	await page.getByRole('option', { name: 'Valid date', exact: true }).click()
	await expect(validDate.getByLabel('Start date')).toHaveCount(0)
	await validDate
		.getByRole('button', { name: 'Save rule', exact: true })
		.click()
	await cell('E1').fill('2024-02-29')
	await cell('E1').press('Enter')
	await expect(cell('E1')).toHaveValue('Feb 29, 2024')
	await cell('E1').fill('2026-02-29')
	await cell('E1').press('Enter')
	await expect(
		page.getByRole('alert').filter({ hasText: 'Enter a valid date' }),
	).toBeVisible()
	await expect(cell('E1')).toHaveValue('Feb 29, 2024')

	await cell('F1').focus()
	await validation.click()
	await page
		.getByRole('menuitem', { name: 'Add text validation', exact: true })
		.click()
	const length = page.getByRole('dialog', {
		name: 'Data validation · F1',
		exact: true,
	})
	await length.getByRole('combobox', { name: 'Criteria' }).click()
	await page.getByRole('option', { name: 'Text length', exact: true }).click()
	await length.getByRole('combobox', { name: 'Comparison' }).click()
	await page.getByRole('option', { name: 'Equal to', exact: true }).click()
	await length.getByRole('spinbutton', { name: 'Value' }).fill('4')
	await length.getByRole('button', { name: 'Save rule', exact: true }).click()
	await cell('F1').fill('ABCD')
	await cell('F1').press('Enter')
	await expect(cell('F1')).toHaveValue('ABCD')
	await cell('F1').fill('ABC')
	await cell('F1').press('Enter')
	await expect(
		page
			.getByRole('alert')
			.filter({ hasText: 'a length equal to 4 characters' }),
	).toBeVisible()
	await expect(cell('F1')).toHaveValue('ABCD')
})

test('changes a filter view range and opens it from another sheet', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'filter-view-range-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()

	const sheet = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		sheet.getByRole('textbox', { name, exact: true })
	for (const [name, value] of [
		['A1', 'Region'],
		['A2', 'North'],
		['A3', 'South'],
	] as const) {
		await cell(name).fill(value)
		await cell(name).press('Enter')
	}
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:A2')
	await address.press('Enter')
	const views = page.getByRole('button', { name: 'Filter views', exact: true })
	await views.click()
	await page
		.getByRole('menuitem', { name: 'New filter view', exact: true })
		.click()
	const dialog = page.getByRole('dialog', {
		name: 'Save filter view',
		exact: true,
	})
	await dialog
		.getByRole('textbox', { name: 'Filter view name' })
		.fill('Northern regions')
	await expect(
		dialog.getByRole('textbox', { name: 'Filter range' }),
	).toHaveValue('A1:A2')
	await dialog.getByRole('button', { name: 'Save', exact: true }).click()
	await page
		.getByRole('searchbox', { name: 'Filter text', exact: true })
		.fill('North')
	await expect(cell('A3')).toBeVisible()
	await views.click()
	await page
		.getByRole('menuitem', { name: 'Update filter view', exact: true })
		.click()
	await dialog.getByRole('textbox', { name: 'Filter range' }).fill('A1:A3')
	await dialog.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(cell('A3')).toBeHidden()
	await page.getByRole('button', { name: 'Add sheet', exact: true }).click()
	await expect(
		page.getByRole('tab', { name: 'Sheet 2', exact: true }),
	).toHaveAttribute('aria-selected', 'true')
	await views.click()
	await page
		.getByRole('menuitem', { name: 'Northern regions', exact: true })
		.click()
	await expect(
		page.getByRole('tab', { name: 'Sheet 1', exact: true }),
	).toHaveAttribute('aria-selected', 'true')
	await expect(cell('A3')).toBeHidden()
	await views.click()
	await page
		.getByRole('menuitem', { name: 'Close filter view', exact: true })
		.click()
	await expect(cell('A3')).toBeVisible()
})

test('finds and replaces in a typed workbook range', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'find-range-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()

	const cell = (name: string) =>
		page.getByRole('textbox', { name, exact: true })
	for (const name of ['A1', 'B1', 'B2']) {
		await cell(name).fill('draft')
		await cell(name).press('Enter')
	}
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:A2')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Find in sheet', exact: true }).click()
	const find = page.getByRole('searchbox', { name: 'Find cells' })
	await find.fill('draft')
	await page
		.getByRole('button', { name: 'Find and replace', exact: true })
		.click()
	await page
		.getByRole('button', { name: 'Search selected range', exact: true })
		.click()
	const range = page.getByRole('textbox', { name: 'Search range', exact: true })
	const replaceAll = page.getByRole('button', {
		name: 'Replace all',
		exact: true,
	})
	await expect(range).toHaveValue('A1:A2')
	await range.fill('invalid')
	await expect(
		page.getByText('Enter a valid search range', { exact: true }),
	).toBeVisible()
	await expect(replaceAll).toBeDisabled()
	await range.fill('B1:B2')
	await range.press('Enter')
	await expect(
		page.getByRole('status').filter({ hasText: '1 of 2' }),
	).toBeVisible()
	await page
		.getByRole('textbox', { name: 'Replace with', exact: true })
		.fill('ready')
	await replaceAll.click()
	await expect(cell('A1')).toHaveValue('draft')
	await expect(cell('B1')).toHaveValue('ready')
	await expect(cell('B2')).toHaveValue('ready')
})

test('applies workbook number presets without changing cell values', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'number-presets-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()

	const cell = (name: string) =>
		page.getByRole('textbox', { name, exact: true })
	for (const [name, value] of [
		['A1', '-1234.5'],
		['A2', '0'],
		['B1', '1.25'],
		['C1', '1234.5'],
	] as const) {
		await cell(name).fill(value)
		await cell(name).press('Enter')
	}
	const format = page.getByRole('button', {
		name: 'Number format',
		exact: true,
	})
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:A2')
	await address.press('Enter')
	await format.click()
	await page
		.getByRole('menuitemradio', { name: 'Financial', exact: true })
		.click()
	await expect(cell('A1')).toHaveValue('(1,234.50)')
	await expect(cell('A2')).toHaveValue(/^-$|^- +$/)
	await cell('A1').focus()
	await format.click()
	await page
		.getByRole('menuitem', { name: 'Increase decimal places', exact: true })
		.click()
	await expect(cell('A1')).toHaveValue('(1,234.500)')
	await cell('B1').focus()
	await format.click()
	await page
		.getByRole('menuitemradio', { name: 'Fraction', exact: true })
		.click()
	await expect(cell('B1')).toHaveValue('1 1/4')
	await cell('C1').focus()
	await format.click()
	await page
		.getByRole('menuitemradio', { name: 'Currency (rounded)', exact: true })
		.click()
	await expect(cell('C1')).toHaveValue('$1,235')
	await cell('D1').fill('=SUM(A1:C1)')
	await cell('D1').press('Enter')
	await expect(cell('D1')).toHaveValue('1.25')
	await cell('A4').fill('2025-01-02T15:04')
	await cell('A4').press('Enter')
	await cell('A4').focus()
	await format.click()
	await page
		.getByRole('menuitem', { name: 'Custom date and time', exact: true })
		.click()
	const date = page.getByRole('dialog', { name: 'Custom date and time' })
	await date.getByRole('combobox', { name: 'Date and time format' }).click()
	await page.getByRole('option', { name: '3:04 PM', exact: true }).click()
	await expect(date.getByLabel('Format preview')).toHaveText('3:04 PM')
	await date.getByRole('button', { name: 'Apply', exact: true }).click()
	await expect(cell('A4')).toHaveValue('3:04 PM')
	await cell('B4').fill('=DAY(A4)')
	await cell('B4').press('Enter')
	await expect(cell('B4')).toHaveValue('2')
	await cell('A4').dblclick()
	const picker = page.getByRole('dialog', { name: 'Date in A4' })
	await expect(picker.getByLabel('Date', { exact: true })).toHaveValue(
		'2025-01-02',
	)
	await picker.getByLabel('Date', { exact: true }).fill('2025-01-10')
	await picker.getByRole('button', { name: 'Apply', exact: true }).click()
	await expect(cell('B4')).toHaveValue('10')
	await expect(cell('A4')).toHaveValue('3:04 PM')
	await cell('A4').click({ button: 'right' })
	await page.getByRole('menuitem', { name: 'Change date', exact: true }).click()
	await expect(picker.getByLabel('Date', { exact: true })).toHaveValue(
		'2025-01-10',
	)
	await page.keyboard.press('Escape')
	await expect(picker).toBeHidden()
})

test('alternates workbook row colors and reopens the range for editing', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'bands-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()

	const cell = (address: string) =>
		page.getByRole('textbox', { name: address, exact: true })
	await cell('A1').focus()
	const menu = page.getByRole('button', {
		name: 'Conditional formatting',
		exact: true,
	})
	await menu.click()
	await page
		.getByRole('menuitem', { name: 'Alternating colors', exact: true })
		.click()
	const dialog = page.getByRole('dialog', { name: 'Alternating colors' })
	await dialog.getByLabel('Apply to range').fill('A1:B4')
	await dialog
		.getByRole('group', { name: 'Header', exact: true })
		.getByRole('button', { name: 'Fill color', exact: true })
		.click()
	await page
		.getByRole('menuitemradio', { name: 'Pale blue', exact: true })
		.click()
	await dialog.getByRole('button', { name: 'Apply', exact: true }).click()

	const background = (address: string) =>
		cell(address)
			.locator('xpath=ancestor::td')
			.evaluate((element) => getComputedStyle(element).backgroundColor)
	await expect.poll(() => background('B1')).toBe('rgb(191, 219, 254)')
	await expect.poll(() => background('B2')).toBe('rgb(255, 255, 255)')
	await expect.poll(() => background('B3')).toBe('rgb(229, 231, 235)')
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect.poll(() => background('B3')).toBe('rgb(229, 231, 235)')
	await cell('A1').focus()
	await menu.click()
	await page
		.getByRole('menuitem', { name: 'A1:B4 · Alternating colors', exact: true })
		.click()
	await dialog
		.getByRole('button', { name: 'Remove alternating colors', exact: true })
		.click()
	await expect.poll(() => background('B3')).not.toBe('rgb(229, 231, 235)')
})

test('whole workbook print uses filters from sheets outside the active tab', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(60_000)
	const username = 'print-filter-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		grid.getByRole('textbox', { name: 'A1', exact: true }),
	).toBeEditable()
	await grid
		.getByRole('textbox', { name: 'A1', exact: true })
		.evaluate((input) => {
			const data = new DataTransfer()
			data.setData('text/plain', 'Region\tAmount\nNorth\t13\nSouth\t29')
			input.dispatchEvent(
				new ClipboardEvent('paste', {
					clipboardData: data,
					bubbles: true,
					cancelable: true,
				}),
			)
		})
	await expect(
		grid.getByRole('textbox', { name: 'A3', exact: true }),
	).toHaveValue('South')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:B3')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Filter rows', exact: true }).click()
	await page.getByRole('button', { name: 'Header row', exact: true }).click()
	await page
		.getByRole('button', { name: 'Filter condition', exact: true })
		.click()
	await page
		.getByRole('menuitemradio', { name: 'Starts with', exact: true })
		.click()
	await page
		.getByRole('searchbox', { name: 'Filter text', exact: true })
		.fill('Nor')
	await expect(
		grid.getByRole('textbox', { name: 'A3', exact: true }),
	).toBeHidden()

	await page.getByRole('button', { name: 'Add sheet', exact: true }).click()
	const second = page.getByRole('table', { name: 'Sheet 2', exact: true })
	const subtotal = second.getByRole('textbox', { name: 'A1', exact: true })
	await subtotal.fill("=SUBTOTAL(9,'Sheet 1'!B2:B3)")
	await subtotal.press('Enter')
	await expect(subtotal).toHaveValue('13')
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Print spreadsheet', exact: true })
		.click()
	const print = page.getByRole('dialog', {
		name: 'Print spreadsheet',
		exact: true,
	})
	await print
		.getByRole('combobox', { name: 'Print range', exact: true })
		.click()
	await print.getByRole('option', { name: 'Workbook', exact: true }).click()
	const preview = print.frameLocator(
		'iframe[title="Spreadsheet print preview"]',
	)
	await print.getByRole('checkbox', { name: 'Sheet name', exact: true }).check()
	await expect(preview.locator('section').nth(0)).toHaveCSS('page', 'sheet-0')
	await expect(preview.locator('section').nth(1)).toHaveCSS('page', 'sheet-1')
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('@page sheet-0 { @top-right { content: "Sheet 1"')
	await expect
		.poll(() => preview.locator('style').textContent())
		.toContain('@page sheet-1 { @top-right { content: "Sheet 2"')
	await expect(
		preview.getByRole('cell', { name: 'North', exact: true }),
	).toBeVisible()
	await expect(
		preview.getByRole('cell', { name: 'South', exact: true }),
	).toHaveCount(0)
	await expect(
		preview.getByRole('cell', { name: '13', exact: true }),
	).toHaveCount(2)
	await print.getByRole('combobox', { name: 'Paper size', exact: true }).click()
	await print.getByRole('option', { name: 'Custom size', exact: true }).click()
	const width = print.getByRole('spinbutton', {
		name: 'Paper width (mm)',
		exact: true,
	})
	const height = print.getByRole('spinbutton', {
		name: 'Paper height (mm)',
		exact: true,
	})
	const printButton = print.getByRole('button', { name: 'Print', exact: true })
	await width.fill('0')
	await expect(print.getByRole('alert')).toContainText('greater than zero')
	await expect(printButton).toBeDisabled()
	await width.fill('20')
	await expect(print.getByRole('alert')).toContainText('Choose smaller margins')
	await expect(printButton).toBeDisabled()
	await width.fill('120')
	await height.fill('180')
	const printSize = () =>
		preview
			.locator('style')
			.evaluate((style) =>
				(
					(style as HTMLStyleElement).sheet?.cssRules[0] as CSSPageRule
				)?.style.getPropertyValue('size'),
			)
	await expect.poll(printSize).toBe('120mm 180mm')
	await print
		.getByRole('combobox', { name: 'Orientation', exact: true })
		.click()
	await print.getByRole('option', { name: 'Landscape', exact: true }).click()
	await expect.poll(printSize).toBe('180mm 120mm')
	await expect(printButton).toBeEnabled()
})

test('find and replace supports regular expressions and capture groups', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(60_000)
	const username = 'regex-find-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const original = grid.getByRole('textbox', { name: 'A1', exact: true })
	const longer = grid.getByRole('textbox', { name: 'A2', exact: true })
	await original.fill('Order 123')
	await original.press('Enter')
	await longer.fill('Old order 456')
	await longer.press('Enter')
	const formula = grid.getByRole('textbox', { name: 'B1', exact: true })
	await formula.fill('=REGEXMATCH(A1,"(?i)^order [0-9]+$")')
	await formula.press('Enter')
	await expect(formula).toHaveValue('TRUE')

	await original.press('Control+h')
	const find = page.getByRole('searchbox', { name: 'Find cells', exact: true })
	await page
		.getByRole('button', { name: 'Use regular expressions', exact: true })
		.click()
	await find.fill('[')
	await expect(
		page.getByText('Invalid regular expression', { exact: true }),
	).toBeVisible()
	await page
		.getByRole('button', { name: 'Match entire cell', exact: true })
		.click()
	await find.fill('order (\\d+)')
	await page
		.getByRole('textbox', { name: 'Replace with', exact: true })
		.fill('ID $1')
	await page.getByRole('button', { name: 'Replace all', exact: true }).click()
	await expect(original).toHaveValue('ID 123')
	await expect(longer).toHaveValue('Old order 456')
})

test('randomizes a selected range without separating row values', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(60_000)
	const username = 'randomize-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	await expect(cell('A1')).toBeEditable()
	await cell('A1').evaluate((element) => {
		const data = new DataTransfer()
		data.setData('text/plain', 'Team\tAmount\nAlpha\t11\nBeta\t22\nGamma\t33')
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData: data,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(cell('B4')).toHaveValue('33')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A2:B4')
	await address.press('Enter')
	await page.evaluate(() => {
		Math.random = () => 0
	})
	await page.getByRole('button', { name: 'Sort range', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Randomize rows', exact: true })
		.click()
	await expect(cell('A2')).toHaveValue('Beta')
	await expect(cell('B2')).toHaveValue('22')
	await expect(cell('A4')).toHaveValue('Alpha')
	await expect(cell('B4')).toHaveValue('11')
	await expect(cell('A1')).toHaveValue('Team')
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(cell('A2')).toHaveValue('Alpha')
	await expect(cell('B2')).toHaveValue('11')
})

test('selects a workbook range by dragging and formats the whole range', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'drag-select-' + randomUUID().slice(0, 8)
	await page.setViewportSize({ width: 1200, height: 600 })
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New workbook' }).click()
	await expect(page).toHaveURL(/\?file=/)
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	const requireBox = async (locator: ReturnType<typeof cell>) => {
		await expect.poll(async () => locator.boundingBox()).not.toBeNull()
		const box = await locator.boundingBox()
		if (!box) throw new Error('expected a layout box')
		return box
	}
	await expect(cell('A1')).toBeVisible()
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	await cell('A1').dragTo(cell('C2'))
	const address = page.getByRole('textbox', { name: 'Cell address' })
	await expect(address).toHaveValue('A1:C2')
	await expect(cell('A1')).toBeFocused()
	await page.getByRole('button', { name: 'Bold', exact: true }).click()
	await expect(cell('B1')).toHaveCSS('font-weight', '700')
	await expect(cell('C2')).toHaveCSS('font-weight', '700')
	await expect(cell('D2')).not.toHaveCSS('font-weight', '700')
	await cell('B1').click()
	await expect(address).toHaveValue('B1')

	const panel = page.locator('[data-workbook-scroll-sheet]:visible')
	await cell('A1').hover()
	const edge = await panel.evaluate((element) => {
		const bounds = element.getBoundingClientRect()
		return bounds.top + element.clientHeight - 8
	})
	const initialScroll = await panel.evaluate((element) => element.scrollTop)
	await page.mouse.down()
	await expect(address).toHaveValue('A1')
	const secondColumn = await requireBox(cell('B2'))
	await page.mouse.move(secondColumn.x + secondColumn.width / 2, edge, {
		steps: 6,
	})
	await expect
		.poll(() => panel.evaluate((element) => element.scrollTop))
		.toBeGreaterThan(initialScroll + 64)
	await page.mouse.up()
	await expect(address).toHaveValue(/^A1:B(?:[1-9]\d+)$/)
	const scrollAfterRelease = await panel.evaluate(
		(element) => element.scrollTop,
	)
	await page.mouse.move(secondColumn.x + secondColumn.width / 2, edge - 2)
	expect(await panel.evaluate((element) => element.scrollTop)).toBe(
		scrollAfterRelease,
	)

	await cell('B1').click()
	await page
		.getByRole('button', { name: 'Copy cell formatting', exact: true })
		.click()
	await cell('D2').hover()
	const startPaint = await requireBox(cell('D2'))
	const horizontal = await panel.evaluate((element) => ({
		x: element.getBoundingClientRect().left + element.clientWidth - 8,
		scroll: element.scrollLeft,
	}))
	const pointerY = startPaint.y + startPaint.height / 2
	const visibleEdgeCell = await page.evaluate(
		({ x, y }) =>
			document
				.elementFromPoint(x, y)
				?.closest<HTMLElement>('[data-workbook-cell]')?.dataset.workbookCell,
		{ x: horizontal.x, y: pointerY },
	)
	expect(visibleEdgeCell).toMatch(/^[A-Z]+2$/)
	await page.mouse.down()
	await page.mouse.move(horizontal.x, pointerY, {
		steps: 6,
	})
	await expect
		.poll(() => panel.evaluate((element) => element.scrollLeft))
		.toBeGreaterThan(horizontal.scroll + 128)
	await page.mouse.up()
	await expect(address).toHaveValue(/^D2:[E-Z]+2$/)
	const lastCell = (await address.inputValue()).split(':')[1]!
	expect(lastCell).not.toBe(visibleEdgeCell)
	await expect(cell(lastCell)).toHaveCSS('font-weight', '700')
	await expect(cell('D2')).toHaveCSS('font-weight', '700')
	await expect(
		page.getByRole('button', { name: 'Cancel format painter' }),
	).toHaveCount(0)
})

test('toggles compact workbook controls without interrupting cell editing', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'compact-controls-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New workbook' }).click()

	const cell = page.getByRole('textbox', { name: 'A1', exact: true })
	const address = page.getByRole('textbox', { name: 'Cell address' })
	const compact = page.getByRole('button', { name: 'Compact controls' })
	const importButton = page.getByRole('button', { name: 'Import spreadsheet' })
	await expect(importButton).toBeVisible()
	await cell.press('ControlOrMeta+Shift+F')
	await expect(compact).toHaveAttribute('aria-pressed', 'true')
	await expect(importButton).toBeHidden()
	await expect(address).toBeVisible()
	await expect(cell).toBeFocused()
	await cell.fill('Draft')
	await cell.press('ControlOrMeta+Shift+F')
	await expect(compact).toHaveAttribute('aria-pressed', 'true')
	await expect(cell).toHaveValue('Draft')
	await cell.press('Enter')
	await compact.click()
	await expect(compact).toHaveAttribute('aria-pressed', 'false')
	await expect(importButton).toBeVisible()

	await cell.press('Alt+/')
	const tools = page.getByRole('dialog', { name: 'Workbook tools' })
	await expect(
		tools.getByRole('combobox', { name: 'Search workspace' }),
	).toHaveCount(0)
	await expect(
		tools.getByRole('option', { name: /Copy page link/ }),
	).toHaveCount(0)
	await tools
		.getByRole('combobox', { name: 'Workbook tools' })
		.fill('hide workbook toolbar')
	await tools
		.getByRole('option', { name: /Hide workbook toolbar commands/ })
		.click()
	await expect(tools).toBeHidden()
	await expect(compact).toHaveAttribute('aria-pressed', 'true')
	await expect(importButton).toBeHidden()
	await compact.press('ControlOrMeta+k')
	await expect(
		page.getByRole('dialog', { name: 'Search and commands' }),
	).toBeVisible()
	await page.keyboard.press('Escape')

	await cell.fill('  Two   words  ')
	await cell.press('Enter')
	await expect(cell).toHaveValue('  Two   words  ')
	await cell.press('Alt+/')
	await tools
		.getByRole('combobox', { name: 'Workbook tools' })
		.fill('trim whitespace')
	await tools.getByRole('option', { name: /Trim whitespace/ }).click()
	await expect(tools).toBeHidden()
	await expect(cell).toHaveValue('Two words')
	await page.reload()
	await expect(cell).toHaveValue('Two words')
})

test('workbook modal shortcuts take priority over global shortcuts', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'shortcut-scope-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New workbook' }).click()

	const cell = page
		.getByRole('table', { name: 'Sheet 1', exact: true })
		.getByRole('textbox', { name: 'A1', exact: true })
	const help = page.getByRole('dialog', { name: 'Workbook keyboard shortcuts' })
	const linkEditor = page.getByRole('dialog', { name: 'Link on A1' })
	const commands = page.getByRole('dialog', { name: 'Search and commands' })
	const tab = page.getByRole('tab', { name: 'Sheet 1', exact: true })
	const actions = page.getByRole('group', { name: 'Workbook actions' })
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await cell.fill('Seed')
	await cell.press('Enter')
	await address.fill('A1:B1')
	await address.press('Enter')
	await page.keyboard.press('ControlOrMeta+r')
	await expect(
		page.getByRole('textbox', { name: 'B1', exact: true }),
	).toHaveValue('Seed')
	await address.fill('A1:A2')
	await address.press('Enter')
	await page.keyboard.press('ControlOrMeta+d')
	await expect(
		page.getByRole('textbox', { name: 'A2', exact: true }),
	).toHaveValue('Seed')
	await cell.press('ControlOrMeta+a')
	await expect(address).toHaveValue('A1:L24')
	await cell.press('Escape')
	await cell.press('ControlOrMeta+p')
	const print = page.getByRole('dialog', {
		name: 'Print spreadsheet',
		exact: true,
	})
	await expect(print).toBeVisible()
	await print.getByRole('button', { name: 'Cancel', exact: true }).click()
	await cell.press('Shift+PageDown')
	await expect(address).toHaveValue(/^A1:A(?:[2-9]|[1-9][0-9]+)$/)
	await page.keyboard.press('PageUp')
	await expect(cell).toBeFocused()
	await expect(address).toHaveValue('A1')
	await cell.press('Alt+Shift+PageDown')
	await expect(address).toHaveValue(/^A1:[B-L]1$/)
	await page.keyboard.press('Alt+PageUp')
	await expect(cell).toBeFocused()
	await expect(address).toHaveValue('A1')
	await cell.focus()
	await page.keyboard.press('ControlOrMeta+Alt+Period')
	await expect(tab).toBeFocused()
	await page.keyboard.press('ControlOrMeta+Alt+Period')
	await expect(actions.locator('button:focus')).toHaveCount(1)
	await page.keyboard.press('ControlOrMeta+Alt+Comma')
	await expect(tab).toBeFocused()
	await page.keyboard.press('ControlOrMeta+Alt+Comma')
	await expect(cell).toBeFocused()
	for (const [key, menu] of [
		['e', 'Edit cells'],
		['f', 'Export spreadsheet'],
		['i', 'Insert cells'],
	]) {
		await cell.press('Alt+Shift+' + key)
		await expect(
			page.getByRole('menu', { name: menu, exact: true }),
		).toBeVisible()
		await page.keyboard.press('Escape')
		await expect(
			page.getByRole('menu', { name: menu, exact: true }),
		).toBeHidden()
	}
	await cell.press('Control+/')
	await expect(help).toBeVisible()
	await page.keyboard.press('ControlOrMeta+Alt+Period')
	await expect(
		help.getByRole('button', { name: 'Close keyboard shortcuts' }),
	).toBeFocused()
	await page.keyboard.press('ControlOrMeta+k')
	await expect(help).toBeVisible()
	await expect(commands).toHaveCount(0)
	await expect(linkEditor).toHaveCount(0)
	await page.keyboard.press('Escape')
	await expect(help).toBeHidden()
	await expect(cell).toBeFocused()
	await cell.press('F2')
	await cell.press('Control+/')
	await expect(help).toHaveCount(0)
	await cell.press('ControlOrMeta+k')
	await expect(linkEditor).toHaveCount(0)
	await expect(commands).toHaveCount(0)
	await cell.press('Escape')
	await page.keyboard.press('ControlOrMeta+k')
	await expect(linkEditor).toBeVisible()
	await expect(commands).toHaveCount(0)
	await page.keyboard.press('Escape')
	await expect(linkEditor).toHaveCount(0)
	const numberFormat = page.getByRole('button', {
		name: 'Number format',
		exact: true,
	})
	await numberFormat.focus()
	await expect(numberFormat).toBeFocused()
	await page.keyboard.press('ControlOrMeta+k')
	await expect(commands).toBeVisible()
})

test('sparkline formulas render in the grid and update with their data', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'sparks-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New workbook' }).click()
	const sparklineFormula = '=SPARKLINE(A1:B1,{"highcolor","#ff6600"})'
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	for (const [address, value] of [
		['A1', '1'],
		['B1', '2'],
	]) {
		await cell(address!).fill(value!)
		await cell(address!).press('Enter')
	}
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:B1')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add sparkline', exact: true })
		.click()
	const dialog = page.getByRole('dialog', {
		name: 'Add sparkline',
		exact: true,
	})
	const destination = dialog.getByRole('textbox', { name: 'Destination cell' })
	await expect(dialog.getByRole('textbox', { name: 'Data range' })).toHaveValue(
		'A1:B1',
	)
	await expect(destination).toHaveValue('C1')
	await destination.fill('B1')
	await dialog.getByRole('button', { name: 'Insert sparkline' }).click()
	await expect(dialog.getByRole('alert')).toContainText('Choose an empty cell')
	await destination.fill('C1')
	await dialog.getByRole('combobox', { name: 'Sparkline type' }).click()
	await page.getByRole('option', { name: 'Column', exact: true }).click()
	await dialog.getByRole('button', { name: 'Insert sparkline' }).click()
	await expect(
		grid.getByRole('img', { name: 'column sparkline' }).locator('rect'),
	).toHaveCount(2)
	await cell('C1').fill(sparklineFormula)
	await cell('C1').press('Enter')

	const line = grid
		.getByRole('img', { name: 'line sparkline' })
		.locator('polyline')
	await expect(line).toHaveAttribute('points', '2,22 98,2')
	const marker = grid
		.getByRole('img', { name: 'line sparkline' })
		.locator('circle[fill="#ff6600"]')
	await expect(marker).toHaveAttribute('cx', '98')
	await cell('B1').fill('-1')
	await cell('B1').press('Enter')
	await expect(line).toHaveAttribute('points', '2,2 98,22')
	await expect(marker).toHaveAttribute('cx', '2')
	await cell('C1').dblclick()
	await expect(cell('C1')).toHaveValue(sparklineFormula)
	await expect(line).toHaveCount(0)
	await cell('C1').press('Escape')
	await cell('A2').fill('1')
	await cell('A2').press('Enter')
	await cell('C2').fill('3')
	await cell('C2').press('Enter')
	await address.fill('A2:C2')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Charts', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Add sparkline', exact: true })
		.click()
	await expect(destination).toHaveValue('D2')
	await dialog.getByRole('combobox', { name: 'Blank cells' }).click()
	await page.getByRole('option', { name: 'Leave a gap', exact: true }).click()
	await dialog.getByRole('button', { name: 'Insert sparkline' }).click()
	const gap = grid.getByRole('img', { name: 'line sparkline' }).nth(1)
	await expect(gap.locator('polyline')).toHaveCount(0)
	await expect(gap.locator('circle')).toHaveCount(2)
	await cell('C1').click()
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Print spreadsheet', exact: true })
		.click()
	const preview = page.frameLocator('iframe[title="Spreadsheet print preview"]')
	await expect(
		preview
			.getByRole('img', { name: 'line sparkline' })
			.first()
			.locator('polyline'),
	).toHaveAttribute('points', '2,2 98,22')
})

test('long labels overflow only into empty cells and retain their wrapping mode', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'overflow-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New workbook' }).click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	const source = grid.locator('[data-workbook-cell="A1"]')
	const overflow = source.locator('[data-workbook-overflow]')
	await cell('A1').fill('A long label that extends across several columns')
	await cell('A1').press('Enter')
	await cell('C1').fill('Stop here')
	await cell('C1').press('Enter')
	const wrapping = page.getByRole('button', {
		name: 'Text wrapping',
		exact: true,
	})
	await cell('A1').click()
	await wrapping.click()
	await page
		.getByRole('menuitemradio', { name: 'Overflow', exact: true })
		.click()
	await expect(overflow).toBeVisible()
	const overflowBox = (await overflow.boundingBox())!
	const stopBox = (await grid
		.locator('[data-workbook-cell="C1"]')
		.boundingBox())!
	expect(Math.abs(overflowBox.x + overflowBox.width - stopBox.x)).toBeLessThan(
		3,
	)
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(overflow).toBeVisible()
	await cell('A1').click()
	await wrapping.click()
	await page.getByRole('menuitemradio', { name: 'Clip', exact: true }).click()
	await expect(overflow).toHaveCount(0)
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(overflow).toBeVisible()
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Print spreadsheet', exact: true })
		.click()
	const preview = page.frameLocator('iframe[title="Spreadsheet print preview"]')
	const printLabel = preview.locator('.overflow-text > span')
	await expect(printLabel).toHaveText(
		'A long label that extends across several columns',
	)
	const printLabelBox = (await printLabel.boundingBox())!
	const printStopBox = (await preview
		.getByRole('cell', { name: 'Stop here', exact: true })
		.boundingBox())!
	expect(
		Math.abs(printLabelBox.x + printLabelBox.width - printStopBox.x),
	).toBeLessThan(3)
})

test('cell text rotation supports presets and survives a reload', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'rotation-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New workbook' }).click()
	const cell = page.getByRole('textbox', { name: 'A1', exact: true })
	const rotation = page.getByRole('button', {
		name: 'Text rotation',
		exact: true,
	})
	const rotatedText = page.locator(
		'[data-workbook-cell="A1"] [data-workbook-rotated-text] span',
	)
	await cell.fill('Header')
	await cell.press('Enter')
	await cell.click()
	await rotation.click()
	await page.getByRole('menuitemradio', { name: 'Tilt up' }).click()
	await expect(rotatedText).toHaveCSS('transform', /matrix\(/)
	const preview = page.frameLocator('iframe[title="Spreadsheet print preview"]')
	async function openPrintPreview() {
		await page
			.getByRole('button', { name: 'Export spreadsheet', exact: true })
			.click()
		await page
			.getByRole('menuitem', { name: 'Print spreadsheet', exact: true })
			.click()
	}
	await openPrintPreview()
	await expect(preview.locator('.angle-label')).toHaveCSS(
		'transform',
		/matrix\(/,
	)
	await expect(preview.locator('.angle-label')).toHaveText('Header')
	await page.keyboard.press('Escape')
	await cell.click()
	await rotation.click()
	await page.getByRole('menuitemradio', { name: 'Stack vertically' }).click()
	await expect(rotatedText).toHaveCSS('writing-mode', 'vertical-rl')
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(rotatedText).toHaveCSS('writing-mode', 'vertical-rl')
	await openPrintPreview()
	await expect(preview.getByText('Header', { exact: true })).toHaveCSS(
		'writing-mode',
		'vertical-rl',
	)
})

test('a copied workbook range link follows its cells after inserting a row', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'range-link-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.getByRole('button', { name: 'Add sheet', exact: true }).click()
	await page
		.getByRole('tab', { name: 'Sheet 2', exact: true })
		.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Copy link to sheet', exact: true })
		.click()
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toContain('workbookSheet=')
	const sheetLink = await page.evaluate(() => navigator.clipboard.readText())
	await page.goto(sheetLink)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('tab', { name: 'Sheet 2', exact: true }),
	).toHaveAttribute('aria-selected', 'true')
	await page.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await expect(
		page.getByRole('tab', { name: 'Sheet 1', exact: true }),
	).toHaveAttribute('aria-selected', 'true')
	await page.reload()
	await waitForClientHydration(page)
	await expect(
		page.getByRole('tab', { name: 'Sheet 2', exact: true }),
	).toHaveAttribute('aria-selected', 'true')

	const second = page.getByRole('table', { name: 'Sheet 2', exact: true })
	const start = second.getByRole('textbox', { name: 'C2', exact: true })
	await start.fill('Linked cell')
	await start.press('Enter')
	const firstTab = page.getByRole('tab', { name: 'Sheet 1', exact: true })
	const secondTab = page.getByRole('tab', { name: 'Sheet 2', exact: true })
	await firstTab.click()
	const sheetExport = page.waitForEvent('download')
	await secondTab.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Export sheet as TSV', exact: true })
		.click()
	const exported = await sheetExport
	expect(exported.suggestedFilename()).toBe('Sheet 2.tsv')
	expect(await readFile(await exported.path(), 'utf8')).toContain('Linked cell')
	await expect(firstTab).toHaveAttribute('aria-selected', 'true')
	await secondTab.click()

	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('C2:D2')
	await address.press('Enter')
	await start.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Copy link to range', exact: true })
		.click()
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toContain('workbookRange=')
	const link = await page.evaluate(() => navigator.clipboard.readText())
	await second
		.getByRole('button', { name: 'Select row 2', exact: true })
		.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Insert row above', exact: true })
		.click()
	await expect(
		second.getByRole('textbox', { name: 'C3', exact: true }),
	).toHaveValue('Linked cell')
	await expect(page.getByText('Saved', { exact: true })).toBeVisible()
	await page.goto(link)
	await waitForClientHydration(page)
	await expect(second).toBeVisible()
	await expect(address).toHaveValue('C3:D3')
	const sourceUrl = page.url()
	const sourceFormula = second.getByRole('textbox', { name: 'B1', exact: true })
	await sourceFormula.fill('=2+3')
	await sourceFormula.press('Enter')
	await expect(sourceFormula).toHaveValue('5')
	await secondTab.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Copy to new workbook', exact: true })
		.click()
	const copy = page.getByRole('dialog', {
		name: 'Copy to new workbook',
		exact: true,
	})
	await copy
		.getByRole('textbox', { name: 'Workbook name' })
		.fill('Copied sheet workbook')
	await copy.getByRole('button', { name: 'Copy sheet', exact: true }).click()
	await expect(page).not.toHaveURL(sourceUrl)
	await expect(
		page.getByRole('tab', { name: 'Sheet 1', exact: true }),
	).toHaveCount(0)
	await expect(
		second.getByRole('textbox', { name: 'C3', exact: true }),
	).toHaveValue('Linked cell')
	await expect(sourceFormula).toHaveValue('5')
	await page.goto(sourceUrl)
	await waitForClientHydration(page)
	await expect(
		page.getByRole('tab', { name: 'Sheet 1', exact: true }),
	).toBeVisible()
	await secondTab.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Copy to existing workbook', exact: true })
		.click()
	const existing = page.getByRole('dialog', {
		name: 'Copy to existing workbook',
		exact: true,
	})
	const destinationWorkbook = existing.getByRole('combobox', {
		name: 'Destination workbook',
	})
	const copiedOption = page.getByRole('option', {
		name: 'Files / Copied sheet workbook',
		exact: true,
	})
	await destinationWorkbook.fill('Copied')
	await copiedOption.click()
	await destinationWorkbook.fill('missing workbook')
	await expect(
		page.getByRole('button', {
			name: 'Copy sheet',
			exact: true,
			includeHidden: true,
		}),
	).toBeDisabled()
	await destinationWorkbook.fill('Copied')
	await copiedOption.click()
	await existing
		.getByRole('button', { name: 'Copy sheet', exact: true })
		.click()
	await expect(
		page.getByRole('tab', { name: 'Sheet 2 2', exact: true }),
	).toHaveAttribute('aria-selected', 'true')
	await expect(secondTab).toBeVisible()
	const appended = page.getByRole('table', { name: 'Sheet 2 2', exact: true })
	await expect(
		appended.getByRole('textbox', { name: 'B1', exact: true }),
	).toHaveValue('5')
})

test('Option arrows switch sheets and open cell dropdowns from the grid', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'mac-sheet-keys-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.addInitScript(() => {
		Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
	})
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.getByRole('button', { name: 'Add sheet', exact: true }).click()
	const first = page
		.getByRole('table', { name: 'Sheet 1', exact: true })
		.getByRole('textbox', { name: 'A1', exact: true })
	const second = page
		.getByRole('table', { name: 'Sheet 2', exact: true })
		.getByRole('textbox', { name: 'A1', exact: true })
	await second.press('Alt+ArrowLeft')
	await expect(first).toBeFocused()
	await page.keyboard.press('Alt+ArrowRight')
	await expect(second).toBeFocused()
	await second.fill('word navigation')
	await page.keyboard.press('Alt+ArrowLeft')
	await expect(second).toBeFocused()
	await expect(second).toHaveValue('word navigation')
	await page.keyboard.press('Escape')
	await second.press('Alt+ArrowUp')
	await expect(first).toBeFocused()
	await first.press('Alt+ArrowDown')
	await expect(second).toBeFocused()
	await page
		.getByRole('button', { name: 'Data validation', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Add dropdown', exact: true })
		.click()
	const dropdown = page.getByRole('dialog', {
		name: 'Dropdown · A1',
		exact: true,
	})
	await dropdown
		.getByRole('textbox', { name: 'Options, one per line' })
		.fill('Ready\nWaiting')
	await dropdown
		.getByRole('checkbox', { name: 'Warn instead of rejecting other values' })
		.check()
	await dropdown.getByRole('combobox', { name: 'Display style' }).click()
	await page.getByRole('option', { name: 'Chip', exact: true }).click()
	await dropdown.getByText('Option colors', { exact: true }).click()
	await dropdown
		.getByRole('button', { name: 'Option color', exact: true })
		.click()
	await page
		.getByRole('menuitemradio', { name: 'Pale green', exact: true })
		.click()
	await dropdown
		.getByRole('button', { name: 'Save dropdown', exact: true })
		.click()
	await second.press('Alt+ArrowDown')
	const options = page.getByRole('menu', { name: 'Cell options', exact: true })
	await expect(options).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(second).toBeFocused()
	await second.press('Alt+ArrowDown')
	await expect(options).toBeVisible()
	const readyOption = options.getByRole('menuitem', {
		name: 'Ready',
		exact: true,
	})
	await readyOption.press('Home')
	await readyOption.press('Enter')
	await expect(second).toHaveValue('Ready')
	await expect(second).toBeFocused()
	await expect
		.poll(() =>
			second.evaluate(
				(input) =>
					getComputedStyle(input.closest('td')!, '::before').backgroundColor,
			),
		)
		.toBe('rgb(187, 247, 208)')
	await second.fill('In review')
	await second.press('Enter')
	await expect(second).toHaveValue('In review')
	const warning = page.getByRole('button', { name: 'Dropdown warning on A1' })
	await expect(warning).toBeVisible()
	await second.press('Alt+ArrowDown')
	await options.getByRole('menuitem', { name: 'Waiting', exact: true }).click()
	await expect(second).toHaveValue('Waiting')
	await expect(warning).toBeHidden()
	await expect
		.poll(() =>
			second.evaluate(
				(input) =>
					getComputedStyle(input.closest('td')!, '::before').borderRadius,
			),
		)
		.toBe('999px')
	const secondGrid = page.getByRole('table', { name: 'Sheet 2', exact: true })
	const sourceOption = secondGrid.getByRole('textbox', {
		name: 'C1',
		exact: true,
	})
	await sourceOption.fill('Queued')
	await sourceOption.press('Enter')
	const rangeDropdownCell = secondGrid.getByRole('textbox', {
		name: 'B1',
		exact: true,
	})
	await rangeDropdownCell.click()
	await page
		.getByRole('button', { name: 'Data validation', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Add dropdown', exact: true })
		.click()
	const rangeDropdown = page.getByRole('dialog', { name: 'Dropdown · B1' })
	await rangeDropdown.getByRole('combobox', { name: 'Options source' }).click()
	await page.getByRole('option', { name: 'Dropdown from a range' }).click()
	await rangeDropdown
		.getByRole('textbox', { name: 'Source range' })
		.fill('C1:C2')
	await rangeDropdown.getByRole('combobox', { name: 'Display style' }).click()
	await page.getByRole('option', { name: 'Plain text', exact: true }).click()
	await rangeDropdown.getByRole('button', { name: 'Save dropdown' }).click()
	const rangeChoices = secondGrid.getByRole('button', {
		name: 'Options for B1',
	})
	await rangeChoices.click()
	await options.getByRole('menuitem', { name: 'Queued', exact: true }).click()
	await sourceOption.fill('Reviewing')
	await sourceOption.press('Enter')
	await sourceOption.focus()
	await expect(sourceOption).toBeFocused()
	await page.mouse.move(0, 0)
	await expect(rangeChoices).toHaveCSS('opacity', '0')
	await expect(
		secondGrid.getByRole('button', { name: 'Dropdown warning on B1' }),
	).toBeVisible()
	await rangeChoices.click()
	await expect(options.getByRole('menuitem', { name: 'Queued' })).toHaveCount(0)
	await options
		.getByRole('menuitem', { name: 'Reviewing', exact: true })
		.click()
	await expect(rangeDropdownCell).toHaveValue('Reviewing')
	const presetCell = secondGrid.getByRole('textbox', {
		name: 'D1',
		exact: true,
	})
	await presetCell.focus()
	await expect(presetCell).toBeFocused()
	await expect(page.getByRole('textbox', { name: 'Cell address' })).toHaveValue(
		'D1',
	)
	await page
		.getByRole('button', { name: 'Data validation', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Status dropdown', exact: true })
		.click()
	const status = page.getByRole('dialog', {
		name: 'Dropdown · D1',
		exact: true,
	})
	const statusOptions = status.getByRole('textbox', {
		name: 'Options, one per line',
	})
	await expect(statusOptions).toHaveValue('Not started\nIn progress\nDone')
	await statusOptions.fill('Not started\nIn progress\nDone\nBlocked')
	await status.getByRole('button', { name: 'Save dropdown' }).click()
	await secondGrid.getByRole('button', { name: 'Options for D1' }).click()
	await options.getByRole('menuitem', { name: 'Done', exact: true }).click()
	await expect(presetCell).toHaveValue('Done')
	await expect
		.poll(() =>
			presetCell.evaluate(
				(input) =>
					getComputedStyle(input.closest('td')!, '::before').backgroundColor,
			),
		)
		.toBe('rgb(187, 247, 208)')
})

test('conditional formatting can underline and strike matching cells without a fill', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'conditional-font-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const cell = page.getByRole('textbox', { name: 'A1', exact: true })
	await cell.fill('A1c?')
	await cell.press('Enter')
	await cell.click()
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const dialog = page.getByRole('dialog', {
		name: 'Conditional formatting · A1',
		exact: true,
	})
	await dialog.getByRole('combobox', { name: 'Condition', exact: true }).click()
	await page.getByRole('option', { name: 'Text contains', exact: true }).click()
	await dialog.getByLabel('Condition value', { exact: true }).fill('a?c~?')
	await dialog
		.getByRole('checkbox', { name: 'Match wildcards (* and ?)', exact: true })
		.check()
	await dialog.getByRole('checkbox', { name: 'Underline', exact: true }).check()
	await dialog
		.getByRole('checkbox', { name: 'Strikethrough', exact: true })
		.check()
	await dialog.getByRole('checkbox', { name: 'Fill', exact: true }).uncheck()
	await dialog.getByRole('button', { name: 'Save rule', exact: true }).click()
	await expect(cell).toHaveCSS('text-decoration-line', 'underline line-through')
	await page
		.getByRole('button', { name: 'Export spreadsheet', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Print spreadsheet', exact: true })
		.click()
	const preview = page.frameLocator('iframe[title="Spreadsheet print preview"]')
	await expect(
		preview.getByRole('cell', { name: 'A1c?', exact: true }),
	).toHaveCSS('text-decoration-line', 'underline line-through')
	await page.keyboard.press('Escape')
	await cell.fill('Abbc?')
	await cell.press('Enter')
	await expect(cell).toHaveCSS('text-decoration-line', 'none')
	for (const [name, value] of [
		['B1', 'Ticket*'],
		['B2', 'Ticket*'],
		['B3', 'Ticket1'],
	] as const) {
		const entry = page.getByRole('textbox', { name, exact: true })
		await entry.fill(value)
		await entry.press('Enter')
	}
	const ruleRange = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await ruleRange.fill('B1:B4')
	await ruleRange.press('Enter')
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Highlight duplicates', exact: true })
		.click()
	const duplicates = page.getByRole('dialog', {
		name: 'Conditional formatting · B1:B4',
	})
	await expect(
		duplicates.getByRole('textbox', { name: 'Formula', exact: true }),
	).toHaveValue(/COUNTIF/)
	await duplicates
		.getByRole('button', { name: 'Save rule', exact: true })
		.click()
	await cell.click()
	const cellBackground = (address: string) =>
		page.locator(`[data-workbook-cell="${address}"]`)
	const plain = await cellBackground('B3').evaluate(
		(node) => getComputedStyle(node).backgroundColor,
	)
	await expect(cellBackground('B1')).not.toHaveCSS('background-color', plain)
	await expect(cellBackground('B2')).not.toHaveCSS('background-color', plain)
	await expect(cellBackground('B4')).toHaveCSS('background-color', plain)
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	const ruleMenu = page.getByRole('menu', {
		name: 'Conditional formatting',
		exact: true,
	})
	await ruleMenu.getByRole('menuitem', { name: /A1 · Text contains/ }).click()
	await dialog.getByRole('combobox', { name: 'Rule priority' }).click()
	await page.getByRole('option', { name: 'Move up', exact: true }).click()
	await dialog.getByRole('button', { name: 'Save rule', exact: true }).click()
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await expect(
		ruleMenu.getByRole('menuitem').filter({ hasText: / · / }).first(),
	).toContainText('A1 · Text contains')
})

test('conditional formatting applies a custom fill from the workbook palette', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'conditional-color-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const input = page.getByRole('textbox', { name: 'A1', exact: true })
	await input.fill('10')
	await input.press('Enter')
	await input.click()
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const dialog = page.getByRole('dialog', {
		name: 'Conditional formatting · A1',
		exact: true,
	})
	await dialog.getByRole('combobox', { name: 'Condition', exact: true }).click()
	await page.getByRole('option', { name: 'Greater than', exact: true }).click()
	await dialog.getByLabel('Condition value', { exact: true }).fill('5')
	await dialog
		.getByRole('button', { name: 'Highlight color palette', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Custom color', exact: true })
		.click()
	const custom = page.getByRole('dialog', {
		name: 'Custom fill color',
		exact: true,
	})
	await custom
		.getByRole('textbox', { name: 'Hex color', exact: true })
		.fill('#274060')
	await custom.getByRole('button', { name: 'Apply color', exact: true }).click()
	await dialog.getByRole('button', { name: 'Save rule', exact: true }).click()
	await expect(page.locator('[data-workbook-cell="A1"]')).toHaveCSS(
		'background-color',
		'rgb(39, 64, 96)',
	)
})

test('a percentile color scale caps an outlier at the selected percentile', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'percentile-color-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	for (const [index, value] of ['0', '10', '20', '1000'].entries()) {
		const input = page.getByRole('textbox', {
			name: 'A' + (index + 1),
			exact: true,
		})
		await input.fill(value)
		await input.press('Enter')
	}
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:A4')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const dialog = page.getByRole('dialog', {
		name: 'Conditional formatting · A1:A4',
		exact: true,
	})
	await dialog.getByRole('combobox', { name: 'Condition', exact: true }).click()
	await page.getByRole('option', { name: 'Color scale', exact: true }).click()
	const preview = dialog.getByRole('img', { name: 'Color scale preview' })
	await expect(preview).toHaveCSS('background-image', /^linear-gradient/)
	const initialGradient = await preview.evaluate(
		(element) => getComputedStyle(element).backgroundImage,
	)
	const midpoint = dialog.getByRole('checkbox', { name: 'Use a midpoint' })
	await midpoint.check()
	await expect(preview).not.toHaveCSS('background-image', initialGradient)
	await midpoint.uncheck()
	await expect(preview).toHaveCSS('background-image', initialGradient)
	await dialog
		.getByRole('combobox', { name: 'Maximum type', exact: true })
		.click()
	await page.getByRole('option', { name: 'Percentile', exact: true }).click()
	await dialog
		.getByRole('textbox', { name: 'Maximum value', exact: true })
		.fill('50')
	await dialog.getByRole('button', { name: 'Save rule', exact: true }).click()
	await page.getByRole('textbox', { name: 'B1', exact: true }).click()
	const background = (cell: string) =>
		page
			.locator('[data-workbook-cell="' + cell + '"]')
			.evaluate((element) => getComputedStyle(element).backgroundColor)
	expect(await background('A3')).toBe(await background('A4'))
	expect(await background('A1')).not.toBe(await background('A4'))
})

test('relative conditional date formatting updates as the day changes', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'relative-date-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.clock.setFixedTime(new Date(2026, 8, 15, 12))
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const cell = page.getByRole('textbox', { name: 'A1', exact: true })
	await cell.fill('2026-09-12')
	await cell.press('Enter')
	await cell.click()
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const dialog = page.getByRole('dialog', {
		name: 'Conditional formatting · A1',
		exact: true,
	})
	await dialog.getByRole('combobox', { name: 'Condition', exact: true }).click()
	await page
		.getByRole('option', { name: 'Date is in period', exact: true })
		.click()
	await dialog
		.getByRole('combobox', { name: 'Date period', exact: true })
		.click()
	await page
		.getByRole('option', { name: 'Last 7 days, including today', exact: true })
		.click()
	await dialog.getByRole('checkbox', { name: 'Underline', exact: true }).check()
	await dialog.getByRole('button', { name: 'Save rule', exact: true }).click()
	await expect(cell).toHaveCSS('text-decoration-line', 'underline')
	await page.clock.setFixedTime(new Date(2026, 8, 19, 12))
	await page.evaluate(() =>
		document.dispatchEvent(new Event('visibilitychange')),
	)
	await expect(cell).toHaveCSS('text-decoration-line', 'none')
	const weeklyCell = page.getByRole('textbox', { name: 'A2', exact: true })
	const weeklyDialog = page.getByRole('dialog', {
		name: 'Conditional formatting · A2',
		exact: true,
	})
	await weeklyCell.fill('2026-09-19')
	await weeklyCell.press('Enter')
	await weeklyCell.click()
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	await weeklyDialog
		.getByRole('combobox', { name: 'Condition', exact: true })
		.click()
	await page
		.getByRole('option', { name: 'Date is in period', exact: true })
		.click()
	await weeklyDialog
		.getByRole('combobox', { name: 'Date period', exact: true })
		.click()
	await page.getByRole('option', { name: 'This week', exact: true }).click()
	await weeklyDialog
		.getByRole('checkbox', { name: 'Strikethrough', exact: true })
		.check()
	await weeklyDialog
		.getByRole('button', { name: 'Save rule', exact: true })
		.click()
	await expect(weeklyCell).toHaveCSS('text-decoration-line', 'line-through')
	await page.clock.setFixedTime(new Date(2026, 8, 20, 12))
	await page.evaluate(() =>
		document.dispatchEvent(new Event('visibilitychange')),
	)
	await expect(weeklyCell).not.toHaveCSS('text-decoration-line', 'line-through')
})

test('a custom conditional formula styles matching rows and responds to source edits', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'conditional-formula-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const cell = (name: string) =>
		page.getByRole('textbox', { name, exact: true })
	for (const [name, value] of [
		['A2', '10'],
		['A3', '2'],
		['B2', 'First'],
		['B3', 'Second'],
	]) {
		await cell(name!).fill(value!)
		await cell(name!).press('Enter')
		await expect(cell(name!)).toHaveValue(value!)
	}
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('B2:B3')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Conditional formatting', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Add rule', exact: true }).click()
	const dialog = page.getByRole('dialog', {
		name: 'Conditional formatting · B2:B3',
		exact: true,
	})
	await dialog.getByRole('combobox', { name: 'Condition', exact: true }).click()
	await page
		.getByRole('option', { name: 'Custom formula is', exact: true })
		.click()
	await dialog
		.getByRole('textbox', { name: 'Formula', exact: true })
		.fill('=$A2>5')
	await dialog.getByRole('checkbox', { name: 'Underline', exact: true }).check()
	await dialog.getByRole('button', { name: 'Save rule', exact: true }).click()
	await expect(cell('B2')).toHaveCSS('text-decoration-line', 'underline')
	await expect(cell('B3')).toHaveCSS('text-decoration-line', 'none')
	await cell('A3').fill('12')
	await cell('A3').press('Enter')
	await expect(cell('B3')).toHaveCSS('text-decoration-line', 'underline')
	await cell('B3').press('ControlOrMeta+c')
	await cell('D6').fill('Pasted rule')
	await cell('D6').press('Enter')
	await cell('A6').fill('20')
	await cell('A6').press('Enter')
	await cell('D6').click()
	await page.getByRole('button', { name: 'Paste special', exact: true }).click()
	await page
		.getByRole('menuitem', {
			name: 'Paste conditional formatting only',
			exact: true,
		})
		.click()
	await expect(cell('D6')).toHaveCSS('text-decoration-line', 'underline')
	await expect(cell('D6')).toHaveValue('Pasted rule')
	await cell('A6').fill('1')
	await cell('A6').press('Enter')
	await expect(cell('D6')).toHaveCSS('text-decoration-line', 'none')
	await address.fill('B3')
	await address.press('Enter')
	await page
		.getByRole('button', { name: 'Data validation', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Add dropdown', exact: true })
		.click()
	const dropdownDialog = page.getByRole('dialog', {
		name: 'Dropdown · B3',
		exact: true,
	})
	await dropdownDialog
		.getByRole('textbox', { name: 'Options, one per line' })
		.fill('First\nSecond')
	await dropdownDialog
		.getByRole('button', { name: 'Save dropdown', exact: true })
		.click()
	await cell('A8').fill('20')
	await cell('A8').press('Enter')
	await cell('B3').press('ControlOrMeta+c')
	await cell('D8').press('ControlOrMeta+v')
	await expect(cell('D8')).toHaveValue('Second')
	await expect(cell('D8')).toHaveCSS('text-decoration-line', 'underline')
	const pastedOptions = page.getByRole('button', {
		name: 'Options for D8',
		exact: true,
	})
	await expect(pastedOptions).toBeVisible()
	await cell('D8').press('ControlOrMeta+z')
	await expect(cell('D8')).toHaveValue('')
	await expect(cell('D8')).toHaveCSS('text-decoration-line', 'none')
	await expect(pastedOptions).toHaveCount(0)
	await address.fill('B2:B3')
	await address.press('Enter')
	await page.keyboard.press('ControlOrMeta+c')
	await cell('D8').click()
	await page.getByRole('button', { name: 'Paste special', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Paste transposed cells', exact: true })
		.click()
	await expect(cell('D8')).toHaveValue('First')
	await expect(cell('E8')).toHaveValue('Second')
	await expect(cell('E8')).toHaveCSS('text-decoration-line', 'underline')
	await expect(
		page.getByRole('button', { name: 'Options for E8', exact: true }),
	).toBeVisible()
	await expect(pastedOptions).toHaveCount(0)
	await cell('B10').fill('Merged heading')
	await cell('B10').press('Enter')
	await address.fill('B10:C10')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Merge cells', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Merge all', exact: true }).click()
	await cell('B10').press('ControlOrMeta+c')
	await cell('D10').press('ControlOrMeta+v')
	const copiedMerge = page.locator('[data-workbook-cell="D10"]')
	await expect(copiedMerge).toHaveAttribute('colspan', '2')
	await expect(cell('D10')).toHaveValue('Merged heading')
	await cell('D10').press('ControlOrMeta+z')
	await expect(copiedMerge).not.toHaveAttribute('colspan', '2')
	await expect(cell('D10')).toHaveValue('')
	await page.getByRole('button', { name: 'Paste special', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Paste transposed cells', exact: true })
		.click()
	await expect(copiedMerge).toHaveAttribute('rowspan', '2')
	await expect(cell('D10')).toHaveValue('Merged heading')
	await address.fill('A9:B10')
	await address.press('Enter')
	await page.keyboard.press('ControlOrMeta+c')
	await address.fill('F12')
	await address.press('Enter')
	await page.keyboard.press('ControlOrMeta+v')
	await expect(page.locator('[data-workbook-cell="G13"]')).toHaveAttribute(
		'colspan',
		'2',
	)
	await expect(cell('G13')).toHaveValue('Merged heading')
	await cell('A18').focus()
	await cell('A18').evaluate((target) => {
		const clipboard = new DataTransfer()
		clipboard.setData(
			'text/html',
			'<table><tr><td rowspan="2">Group</td><td colspan="2">Quarter</td></tr><tr><td>=1+1</td><td>March</td></tr></table>',
		)
		target.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData: clipboard,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(page.locator('[data-workbook-cell="A18"]')).toHaveAttribute(
		'rowspan',
		'2',
	)
	await expect(page.locator('[data-workbook-cell="B18"]')).toHaveAttribute(
		'colspan',
		'2',
	)
	await expect(cell('A18')).toHaveValue('Group')
	await expect(cell('B19')).toHaveValue('=1+1')
	await expect(cell('C19')).toHaveValue('March')
	await address.fill('B10:C10')
	await address.press('Enter')
	await address.fill('Moved_Heading')
	await address.press('Enter')
	await expect(
		page.getByRole('button', { name: 'Named ranges', exact: true }),
	).toBeVisible()
	await cell('B11').fill('=B10')
	await cell('B11').press('Enter')
	await expect(cell('B11')).toHaveValue('Merged heading')
	await cell('B10').press('ControlOrMeta+x')
	const cutSource = page.locator('[data-workbook-cell="B10"]')
	await expect(cutSource).toHaveAttribute('data-workbook-cut', '')
	await expect
		.poll(() =>
			cutSource.evaluate(
				(cell) => getComputedStyle(cell, '::after').borderInlineEndStyle,
			),
		)
		.toBe('dashed')
	await cell('B10').press('Escape')
	await expect(cutSource).not.toHaveAttribute('data-workbook-cut')
	await cell('B10').press('ControlOrMeta+x')
	await cell('H10').focus()
	await expect(cutSource).toHaveAttribute('data-workbook-cut', '')
	await expect(cell('B10')).toHaveValue('Merged heading')
	await cell('H10').press('ControlOrMeta+v')
	await expect(page.locator('[data-workbook-cell="H10"]')).toHaveAttribute(
		'colspan',
		'2',
	)
	await expect(cell('H10')).toHaveValue('Merged heading')
	await expect(cell('B10')).toHaveValue('')
	await expect(cutSource).not.toHaveAttribute('data-workbook-cut')
	await cell('B11').focus()
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('=H10')
	await page.getByRole('button', { name: 'Named ranges', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Manage named ranges', exact: true })
		.click()
	const ranges = page.getByRole('dialog', {
		name: 'Manage named ranges',
		exact: true,
	})
	await expect(ranges.getByRole('textbox', { name: 'Cell range' })).toHaveValue(
		'H10:I10',
	)
	await page.keyboard.press('Escape')
	await expect(ranges).toBeHidden()
	await cell('H10').press('ControlOrMeta+z')
	await expect(page.locator('[data-workbook-cell="B10"]')).toHaveAttribute(
		'colspan',
		'2',
	)
	await expect(cell('H10')).toHaveValue('')
	const cellMenu = page.getByRole('menu', { name: 'Cell actions', exact: true })
	await cell('B2').click({ button: 'right' })
	await cellMenu.getByRole('menuitem', { name: 'Copy', exact: true }).click()
	await cell('H7').click({ button: 'right' })
	await cellMenu.getByRole('menuitem', { name: 'Paste', exact: true }).click()
	await expect(cell('H7')).toHaveValue('First')
	await expect(cell('B2')).toHaveValue('First')
	await cell('B3').click({ button: 'right' })
	await cellMenu.getByRole('menuitem', { name: 'Cut', exact: true }).click()
	await expect(page.locator('[data-workbook-cell="B3"]')).toHaveAttribute(
		'data-workbook-cut',
		'',
	)
	await cell('H8').click({ button: 'right' })
	await cellMenu.getByRole('menuitem', { name: 'Paste', exact: true }).click()
	await expect(cell('H8')).toHaveValue('Second')
	await expect(cell('H8')).toHaveCSS('text-decoration-line', 'underline')
	await expect(
		page.getByRole('button', { name: 'Options for H8', exact: true }),
	).toBeVisible()
	await expect(
		page.getByRole('button', { name: 'Options for B3', exact: true }),
	).toHaveCount(0)
	await expect(cell('B2')).toHaveCSS('text-decoration-line', 'underline')
	await cell('D5').fill('Move me')
	await cell('D5').press('Enter')
	await cell('E5').fill('And me')
	await cell('E5').press('Enter')
	await address.fill('D5:E5')
	await address.press('Enter')
	const moveHandle = page.locator(
		'[data-workbook-cell="D5"] [data-workbook-move-handle]',
	)
	await moveHandle.scrollIntoViewIfNeeded()
	await expect(moveHandle).toBeVisible()
	const start = (await moveHandle.boundingBox())!
	const end = (await cell('F6').boundingBox())!
	await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
	await page.mouse.down()
	await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {
		steps: 8,
	})
	await expect(page.locator('[data-workbook-cell="G6"]')).toHaveAttribute(
		'data-workbook-move-target',
		'',
	)
	await page.mouse.up()
	await expect(cell('F6')).toHaveValue('Move me')
	await expect(cell('G6')).toHaveValue('And me')
	await expect(cell('D5')).toHaveValue('')
	await cell('F6').press('ControlOrMeta+z')
	await expect(cell('D5')).toHaveValue('Move me')
	await expect(cell('F6')).toHaveValue('')
	await cell('A4').fill('2')
	await cell('A4').press('Enter')
	await cell('A5').fill('4')
	await cell('A5').press('Enter')
	await address.fill('A4:A5')
	await address.press('Enter')
	const fillHandle = page.locator(
		'[data-workbook-cell="A5"] [data-workbook-fill-handle]',
	)
	await fillHandle.scrollIntoViewIfNeeded()
	const fillStart = (await fillHandle.boundingBox())!
	const fillEnd = (await cell('A7').boundingBox())!
	await page.mouse.move(
		fillStart.x + fillStart.width / 2,
		fillStart.y + fillStart.height / 2,
	)
	await page.mouse.down()
	await page.mouse.move(
		fillEnd.x + fillEnd.width / 2,
		fillEnd.y + fillEnd.height / 2,
		{ steps: 8 },
	)
	await expect(page.locator('[data-workbook-cell="A7"]')).toHaveAttribute(
		'data-workbook-move-target',
		'',
	)
	await page.mouse.up()
	await expect(cell('A6')).toHaveValue('6')
	await expect(cell('A7')).toHaveValue('8')
	await cell('A7').press('ControlOrMeta+z')
	await expect(cell('A7')).toHaveValue('')
	for (const [first, second, third, fourth] of [
		['Sunday', 'Monday', 'Tuesday', 'Wednesday'],
		['INV-009', 'INV-010', 'INV-011', 'INV-012'],
		['2025-01-31', '2025-02-28', 'Mar 31, 2025', 'Apr 30, 2025'],
	] as const) {
		await cell('A4').fill(first)
		await cell('A4').press('Enter')
		await cell('A5').fill(second)
		await cell('A5').press('Enter')
		await address.fill('A4:A5')
		await address.press('Enter')
		const textStart = (await fillHandle.boundingBox())!
		const textEnd = (await cell('A7').boundingBox())!
		await page.mouse.move(
			textStart.x + textStart.width / 2,
			textStart.y + textStart.height / 2,
		)
		await page.mouse.down()
		await page.mouse.move(
			textEnd.x + textEnd.width / 2,
			textEnd.y + textEnd.height / 2,
			{ steps: 8 },
		)
		await page.mouse.up()
		await expect(cell('A6')).toHaveValue(third)
		await expect(cell('A7')).toHaveValue(fourth)
	}
	for (const target of ['A6', 'A7']) {
		await cell(target).fill('')
		await cell(target).press('Enter')
	}
	await expect(cell('A6')).toHaveValue('')
	await expect(cell('A7')).toHaveValue('')
	await address.fill('A4:A7')
	await address.press('Enter')
	await expect(cell('A7')).toBeFocused()
	await page.keyboard.press('ControlOrMeta+Alt+Enter')
	await expect(cell('A6')).toHaveValue('Mar 31, 2025')
	await expect(cell('A7')).toHaveValue('Apr 30, 2025')

	for (const [name, value] of [
		['B5', 'Row 1'],
		['B6', 'Row 2'],
		['B7', 'Row 3'],
		['C4', '10'],
		['C5', '20'],
		['C7', 'Keep this'],
	]) {
		await cell(name!).fill(value!)
		await cell(name!).press('Enter')
	}
	await address.fill('C4:C5')
	await address.press('Enter')
	await page
		.locator('[data-workbook-cell="C5"] [data-workbook-fill-handle]')
		.dblclick()
	await expect(cell('C6')).toHaveValue('30')
	await expect(cell('C7')).toHaveValue('Keep this')
	await cell('C6').press('ControlOrMeta+z')
	await expect(cell('C6')).toHaveValue('')
	await page.setViewportSize({ width: 1100, height: 620 })
	await address.fill('D5:E5')
	await address.press('Enter')
	const panel = page.getByRole('tabpanel', { name: 'Sheet 1', exact: true })
	await moveHandle.scrollIntoViewIfNeeded()
	const dragStart = (await moveHandle.boundingBox())!
	const panelEdge = await panel.evaluate((element) => {
		const bounds = element.getBoundingClientRect()
		return {
			y: bounds.top + element.clientHeight - 8,
			initialScroll: element.scrollTop,
		}
	})
	const dragX = dragStart.x + dragStart.width / 2
	await page.mouse.move(dragX, dragStart.y + dragStart.height / 2)
	await page.mouse.down()
	await page.mouse.move(dragX, panelEdge.y, { steps: 8 })
	await expect
		.poll(() => panel.evaluate((element) => element.scrollTop))
		.toBeGreaterThan(panelEdge.initialScroll + 80)
	await page.mouse.up()
	await expect(cell('D5')).toHaveValue('')
	await expect(
		panel
			.getByRole('textbox')
			.filter({ visible: true })
			.and(page.locator('input[value="Move me"]')),
	).toHaveCount(1)
})

test('column stats shows repeated values and calculated numbers', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'column-stats-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	for (const [name, value] of [
		['A1', 'Open'],
		['A2', '  Closed  '],
		['A3', 'Open'],
		['A4', 'open'],
		['B1', '2'],
		['B2', '=B1*3'],
		['C1', '1,250.50'],
		['C2', '2,100'],
		['C3', '00123'],
	] as const) {
		const cell = page.getByRole('textbox', { name, exact: true })
		await cell.fill(value)
		await cell.press('Enter')
	}
	await expect(
		page.getByRole('textbox', { name: 'B2', exact: true }),
	).toHaveValue('6')
	await page
		.getByRole('button', { name: 'Select column A', exact: true })
		.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Column stats', exact: true })
		.click()
	const stats = page.getByRole('dialog', { name: 'Column stats', exact: true })
	const table = stats.getByRole('table', { name: 'Value frequency' })
	await expect(
		table.getByRole('row', { name: 'Open 2', exact: true }),
	).toBeVisible()
	await stats
		.getByRole('button', { name: 'Trim extra spaces', exact: true })
		.click()
	await stats.getByRole('button', { name: 'Use “Open”', exact: true }).click()
	await expect(
		table.getByRole('row', { name: 'Open 3', exact: true }),
	).toBeVisible()
	await expect(
		table.getByRole('row', { name: 'Closed 1', exact: true }),
	).toBeVisible()
	await stats.getByRole('button', { name: 'Next column', exact: true }).click()
	await expect(
		table.getByRole('row', { name: '6 1', exact: true }),
	).toBeVisible()
	await expect(
		stats.getByRole('region', { name: 'Number distribution' }),
	).toBeVisible()
	await expect(
		stats.getByText('Average', { exact: true }).locator('+ dd'),
	).toHaveText('4')
	await stats
		.getByRole('button', { name: 'Previous column', exact: true })
		.click()
	await expect(
		table.getByRole('row', { name: 'Open 3', exact: true }),
	).toBeVisible()
	await stats
		.getByRole('button', { name: 'Close column stats', exact: true })
		.click()
	await expect(stats).toBeHidden()
	const normalizedCell = page.getByRole('textbox', { name: 'A4', exact: true })
	await normalizedCell.press('ControlOrMeta+z')
	await expect(normalizedCell).toHaveValue('open')
	await page
		.getByRole('button', { name: 'Select column C', exact: true })
		.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Column stats', exact: true })
		.click()
	await stats
		.getByRole('button', { name: 'Convert text to numbers', exact: true })
		.click()
	await expect(
		table.getByRole('row', { name: '1250.5 1', exact: true }),
	).toBeVisible()
	await expect(
		stats.getByRole('button', { name: 'Convert text to numbers', exact: true }),
	).toHaveCount(0)
	await stats
		.getByRole('button', { name: 'Close column stats', exact: true })
		.click()
	await page.getByRole('textbox', { name: 'C3', exact: true }).focus()
	await expect(
		page.getByLabel('Cell value or formula', { exact: true }),
	).toHaveValue('00123')
	await page
		.getByRole('button', { name: 'Select column A', exact: true })
		.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Column stats', exact: true })
		.click()
	await stats
		.getByRole('button', { name: 'Review duplicate rows', exact: true })
		.click()
	const duplicates = page.getByRole('dialog', {
		name: 'Remove duplicates · A1:C4',
		exact: true,
	})
	await expect(
		duplicates.getByRole('checkbox', { name: 'Column A', exact: true }),
	).toBeChecked()
	await expect(
		duplicates.getByRole('checkbox', { name: 'Column B', exact: true }),
	).not.toBeChecked()
	await duplicates.getByRole('button', { name: 'Cancel', exact: true }).click()
	await expect(stats).toBeVisible()
	await stats
		.getByRole('button', { name: 'Review duplicate rows', exact: true })
		.click()
	await duplicates
		.getByRole('button', { name: 'Remove duplicates', exact: true })
		.click()
	await expect(duplicates.getByRole('status')).toHaveText(
		'Removed 2 duplicate rows.',
	)
	await duplicates.getByRole('button', { name: 'Done', exact: true }).click()
	await stats
		.getByRole('button', { name: 'Close column stats', exact: true })
		.click()
	await expect(normalizedCell).toHaveValue('')
	await normalizedCell.press('ControlOrMeta+z')
	await expect(normalizedCell).toHaveValue('open')
	for (const [name, value] of [
		['D1', '10'],
		['D2', '11'],
		['D3', '12'],
		['D4', '13'],
		['D5', '1000'],
	]) {
		const input = page.getByRole('textbox', { name, exact: true })
		await input.fill(value!)
		await input.press('Enter')
	}
	await page
		.getByRole('button', { name: 'Select column D', exact: true })
		.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Column stats', exact: true })
		.click()
	await stats
		.getByRole('button', { name: 'Unusual value in D5', exact: true })
		.click()
	await expect(stats).toBeHidden()
	const outlier = page.getByRole('textbox', { name: 'D5', exact: true })
	await expect(outlier).toBeFocused()
	await expect(outlier).toHaveValue('1000')
})

test('QUERY spills a grouped report and updates when its source changes', async ({
	page,
	context,
	seedE2eUser,
	login,
}) => {
	const username = 'query-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const grid = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		grid.getByRole('textbox', { name, exact: true })
	await page.evaluate(
		(text) => navigator.clipboard.writeText(text),
		'Team\tSales\nNorth\t12\nSouth\t15\nNorth\t20',
	)
	await expect(cell('A1')).toBeEditable()
	await cell('A1').press('ControlOrMeta+v')
	await expect(cell('B4')).toHaveValue('20')
	await cell('D1').fill(
		'=QUERY(A1:B4,"select A, sum(B) group by A order by sum(B) desc label sum(B) \'Total\'",1)',
	)
	await cell('D1').press('Enter')
	await expect(cell('E1')).toHaveValue('Total')
	await expect(cell('D2')).toHaveValue('North')
	await expect(cell('E2')).toHaveValue('32')
	await cell('B4').fill('1')
	await cell('B4').press('Enter')
	await expect(cell('D2')).toHaveValue('South')
	await expect(cell('E3')).toHaveValue('13')
	await cell('G1').fill(
		'=QUERY(A1:B4,"select sum(B) pivot A format sum(B) \'0.00\'",1)',
	)
	await cell('G1').press('Enter')
	await expect(cell('G1')).toHaveValue('North')
	await expect(cell('H1')).toHaveValue('South')
	await expect(cell('G2')).toHaveValue('13.00')
	await expect(cell('H2')).toHaveValue('15.00')
	await cell('I2').fill('=ISNUMBER(H2)')
	await cell('I2').press('Enter')
	await expect(cell('I2')).toHaveValue('TRUE')
	await cell('J1').fill(
		"=QUERY(A2:B4,\"select sum(B) where A like 'Nor%' label sum(B) 'North'\",0)",
	)
	await cell('J1').press('Enter')
	await expect(cell('J2')).toHaveValue('13')
	await cell('K1').fill(
		'=QUERY(A2:B4,"select B where A matches \'S[a-z]+\'",0)',
	)
	await cell('K1').press('Enter')
	await expect(cell('K1')).toHaveValue('15')
	await cell('L1').fill(
		'=QUERY(A2:B4,"select upper(A) where lower(A) = \'south\'",0)',
	)
	await cell('L1').press('Enter')
	await expect(cell('L1')).toHaveValue('SOUTH')
	await cell('D5').fill(
		'=QUERY(A2:B4,"select A, sum(B)*2 group by A order by sum(B)*2 desc label sum(B)*2 \'Double sales\'",0)',
	)
	await cell('D5').press('Enter')
	await expect(cell('E5')).toHaveValue('Double sales')
	await expect(cell('D6')).toHaveValue('South')
	await expect(cell('E6')).toHaveValue('30')
})

test('organizes and reopens presentation slides', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'slides-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New presentation', exact: true })
		.click()
	await page.getByRole('button', { name: 'Slides', exact: true }).click()
	const rail = page.getByRole('navigation', { name: 'Slides', exact: true })
	const thumbnail = rail
		.frameLocator('iframe[title="Slide thumbnail"]')
		.frameLocator('iframe[title="HyperFrames console"]')
		.frameLocator('hyperframes-player iframe')
		.frameLocator('iframe[title="Title slide"]')
	await expect(thumbnail.locator('h1')).toHaveText('Untitled presentation')
	await rail.getByRole('button', { name: 'Add slide', exact: true }).click()
	const current = rail.locator('[aria-current="true"]')
	await expect(current).toHaveText('2Untitled slide')
	const options = rail.getByRole('button', {
		name: 'Slide options',
		exact: true,
	})
	await options.click()
	await page
		.getByRole('menuitem', { name: 'Duplicate slide', exact: true })
		.click()
	await expect(current).toHaveText('3Untitled slide copy')
	await current.dragTo(rail.getByRole('listitem').first(), {
		targetPosition: { x: 20, y: 12 },
	})
	await expect(current).toHaveText('1Untitled slide copy')
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Slides', exact: true }).click()
	await expect(rail.getByRole('listitem').first()).toHaveText(
		'1Untitled slide copy',
	)
	await rail
		.getByRole('button', { name: '1 Untitled slide copy', exact: true })
		.click()
	await options.click()
	await page.getByRole('menuitem', { name: 'Move later', exact: true }).click()
	await expect(current).toHaveText('2Untitled slide copy')
	await options.click()
	await page
		.getByRole('menuitem', { name: 'Remove slide', exact: true })
		.click()
	await expect(current).toHaveText('2Untitled slide')
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Slides', exact: true }).click()
	await expect(rail.getByRole('listitem')).toHaveCount(2)
	await expect(rail.getByRole('listitem').nth(1)).toHaveText('2Untitled slide')
	await rail.getByRole('button', { name: /2 Untitled slide/ }).click()
	await options.click()
	await page
		.getByRole('menuitem', { name: 'Rename slide', exact: true })
		.click()
	const rename = page.getByRole('dialog', { name: 'Rename slide' })
	await rename.getByRole('textbox', { name: 'Slide title' }).fill('Agenda')
	await rename.getByRole('button', { name: 'Rename', exact: true }).click()
	await expect(current).toHaveText('2Agenda')
	await options.click()
	await page
		.getByRole('menuitem', { name: 'Add two columns', exact: true })
		.click()
	const layout = page.getByRole('dialog', { name: 'Add two columns' })
	await layout.getByRole('textbox', { name: 'Slide title' }).fill('Tradeoffs')
	await layout.getByRole('textbox', { name: 'Left column' }).fill('Fast setup')
	await layout
		.getByRole('textbox', { name: 'Right column' })
		.fill('Simple handoff')
	await layout.getByRole('button', { name: 'Add slide', exact: true }).click()
	await expect(current).toHaveText('3Tradeoffs')
	await page
		.getByRole('button', { name: 'Comment on slide', exact: true })
		.click()
	const composer = page.getByRole('combobox', {
		name: 'New comment',
		exact: true,
	})
	await composer.fill('Add a third option here.')
	await composer.press('ControlOrMeta+Enter')
	await expect(
		page.getByText('Add a third option here.', { exact: true }),
	).toBeVisible()
	await rail.getByRole('button', { name: /1 Title slide/ }).click()
	await expect(current).toHaveText('1Title slide')
	await page
		.getByRole('button', { name: 'Show commented content', exact: true })
		.click()
	await expect(current).toHaveText('3Tradeoffs')
	await page
		.getByRole('button', { name: 'Print presentation', exact: true })
		.click()
	const print = page.getByRole('dialog', {
		name: 'Print presentation',
		exact: true,
	})
	const sheets = print.frameLocator(
		'iframe[title="Presentation print preview"]',
	)
	await expect(sheets.locator('.print-slide')).toHaveCount(3)
	const tradeoffs = sheets
		.locator('.print-slide')
		.nth(2)
		.frameLocator('iframe[title="Slide thumbnail"]')
		.frameLocator('iframe[title="HyperFrames console"]')
		.frameLocator('hyperframes-player iframe')
		.frameLocator('iframe[title="Tradeoffs"]')
	await expect(tradeoffs.locator('h1')).toHaveText('Tradeoffs')
	await expect(
		print.getByRole('button', { name: 'Print or save PDF' }),
	).toBeEnabled({ timeout: 20_000 })
	await print.getByRole('button', { name: 'Cancel', exact: true }).click()
	const note = page.getByRole('textbox', { name: 'Note for this reveal' })
	await note.fill('Opening speaker cue')
	async function editReveals() {
		await options.click()
		await page
			.getByRole('menuitem', { name: 'Edit reveals', exact: true })
			.click()
		return page.getByRole('dialog', { name: 'Edit reveals', exact: true })
	}
	const reveals = await editReveals()
	await reveals.getByRole('button', { name: 'Add reveal', exact: true }).click()
	await reveals
		.getByRole('button', { name: 'Save reveals', exact: true })
		.click()
	await expect(reveals).toBeHidden()
	const controls = page.getByRole('toolbar', { name: 'Presentation controls' })
	await controls.getByRole('button', { name: 'Next', exact: true }).click()
	await expect(note).toHaveValue('')
	await note.fill('Follow-up speaker cue')
	await editReveals()
	await reveals.getByRole('button', { name: 'Move reveal 2 earlier' }).click()
	await reveals
		.getByRole('button', { name: 'Save reveals', exact: true })
		.click()
	await expect(note).toHaveValue('Follow-up speaker cue')
	await expect(
		controls.getByText('3 / 3 · 1 / 2', { exact: true }),
	).toBeVisible()
	await controls.getByRole('button', { name: 'Next', exact: true }).click()
	await expect(note).toHaveValue('Opening speaker cue')
})

test('a Page suggestion stays separate until a reviewer accepts it', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'suggest-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New page', exact: true }).click()
	const editor = page.getByRole('textbox', {
		name: 'Page content',
		exact: true,
	})
	await editor.click()
	await page.keyboard.insertText('Ship Friday')
	await page.keyboard.press('Enter')
	await page.keyboard.insertText('Ask Riley')
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	await expect(editor).toContainText('Ship Friday')
	async function suggest(
		paragraph: string,
		from: number,
		to: number,
		replacement: string,
	) {
		await editor
			.locator('.block-text')
			.filter({ hasText: paragraph })
			.evaluate(
				(element, { from, to }) => {
					function point(offset: number): [Node, number] {
						const walker = document.createTreeWalker(
							element,
							NodeFilter.SHOW_TEXT,
						)
						for (let node = walker.nextNode(); node; node = walker.nextNode()) {
							const length = node.textContent?.length ?? 0
							if (offset <= length) return [node, offset]
							offset -= length
						}
						throw new Error('The Page selection is outside its paragraph.')
					}
					const range = document.createRange()
					range.setStart(...point(from))
					range.setEnd(...point(to))
					const selection = window.getSelection()
					selection?.removeAllRanges()
					selection?.addRange(range)
				},
				{ from, to },
			)
		const toolbar = page.getByRole('toolbar', { name: 'Text selection' })
		await toolbar.getByRole('button', { name: 'Suggest an edit' }).click()
		const dialog = page.getByRole('dialog', { name: 'Suggest an edit' })
		await dialog.getByRole('textbox', { name: 'Replacement' }).fill(replacement)
		await dialog
			.getByRole('button', { name: 'Suggest edit', exact: true })
			.click()
		await expect(dialog).toBeHidden()
	}
	await suggest('Ask Riley', 4, 9, 'Jane')
	await suggest('Ship Friday', 0, 11, 'Ship Monday')
	await expect(editor).toContainText('Ship Friday')
	await page.getByRole('button', { name: 'All discussions' }).click()
	await page.getByRole('combobox', { name: 'Filter discussions' }).click()
	await page.getByRole('option', { name: 'Suggestions', exact: true }).click()
	await page
		.getByRole('button', { name: /Open discussion by/ })
		.filter({ hasText: 'Friday' })
		.click()
	const comparison = page.locator('dl[aria-label="Suggested change"]')
	await expect(comparison.locator('dd')).toHaveText([
		'Ship Friday',
		'Ship Monday',
	])
	await expect(comparison.locator('del')).toHaveText('Fri')
	await expect(comparison.locator('ins')).toHaveText('Mon')
	await page.getByRole('button', { name: 'Accept', exact: true }).click()
	await expect(editor).toContainText('Ship Monday')
	await expect(page.getByText('Jane', { exact: true })).toBeVisible()
	await page.getByRole('button', { name: 'Reject', exact: true }).click()
	await expect(editor).toContainText('Ask Riley')
	await expect(page.getByText('No pending suggestions')).toBeVisible()
	await suggest('Ship Monday', 5, 11, 'Tuesday')
	await suggest('Ship Monday', 5, 11, 'Thursday')
	await suggest('Ask Riley', 4, 9, 'Morgan')
	await page.getByRole('button', { name: 'All discussions' }).click()
	await page.getByRole('button', { name: 'Accept 3', exact: true }).click()
	await expect(
		page.getByText(
			'Accepted 2 suggestions. Could not review 1. Check the remaining suggestions.',
			{ exact: true },
		),
	).toBeVisible()
	await expect(editor).toContainText('Ship Thursday')
	await expect(editor).toContainText('Ask Morgan')
	await page.reload()
	await waitForClientHydration(page)
	await expect(editor).toContainText('Ship Thursday')
})

test('round trips a Page through Word and opens its print preview', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'page-print-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New page', exact: true }).click()
	const editor = page.getByRole('textbox', {
		name: 'Page content',
		exact: true,
	})
	await editor.click()
	await page.keyboard.insertText('Print the launch checklist.')
	await expect(editor).toContainText('Print the launch checklist.')
	await editor
		.locator('.block-text')
		.first()
		.evaluate((element) => {
			const node = document
				.createTreeWalker(element, NodeFilter.SHOW_TEXT)
				.nextNode()
			if (!node) throw new Error('The Page is missing its paragraph.')
			const range = document.createRange()
			range.setStart(node, 10)
			range.setEnd(node, 16)
			const selection = window.getSelection()
			selection?.removeAllRanges()
			selection?.addRange(range)
		})
	await page.getByRole('button', { name: 'Add link', exact: true }).click()
	const linkDialog = page.getByRole('dialog', { name: 'Edit link' })
	await linkDialog
		.getByRole('textbox', { name: 'Link address' })
		.fill('https://example.com/launch')
	await linkDialog.getByRole('button', { name: 'Save link' }).click()
	await expect(editor.getByRole('link', { name: 'launch' })).toHaveAttribute(
		'href',
		'https://example.com/launch',
	)

	await page.getByRole('button', { name: 'Add block', exact: true }).click()
	await page.getByRole('option', { name: /^Callout/ }).click()
	const callout = editor.locator('[data-kind="callout"] .block-text')
	await callout.click()
	await page.keyboard.insertText('Review dates before publishing.')
	await expect(callout).toHaveText('Review dates before publishing.')

	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	const pendingWord = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Download Word document', exact: true })
		.click()
	const wordDownload = await pendingWord
	expect(wordDownload.suggestedFilename()).toMatch(/\.docx$/)
	const { default: JSZip } = await import('jszip')
	const archive = await JSZip.loadAsync(
		await readFile(await wordDownload.path()),
	)
	const wordDocument = await archive.file('word/document.xml')?.async('string')
	expect(wordDocument).toContain('<w:pStyle w:val="Title"/>')
	expect(wordDocument).toContain('<w:pStyle w:val="KodyCallout"/>')
	expect(wordDocument).toContain('<w:hyperlink r:id="link')
	expect(
		await archive.file('word/_rels/document.xml.rels')?.async('string'),
	).toContain('https://example.com/launch')
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page.getByRole('button', { name: 'Print page', exact: true }).click()
	const dialog = page.getByRole('dialog', { name: 'Print page', exact: true })
	const paper = dialog.frameLocator('iframe[title="Page print preview"]')
	await expect(paper.locator('main')).toContainText(
		'Print the launch checklist.',
	)
	await expect(
		dialog.getByRole('button', { name: 'Print or save PDF' }),
	).toBeEnabled()
	await expect(paper.locator('aside.callout')).toHaveText(
		'Review dates before publishing.',
	)
	await dialog.getByRole('button', { name: 'Cancel' }).click()
	await expect(dialog).toBeHidden()
	const trackedRevisions = [
		'<w:p><w:del w:id="83"><w:r><w:delText>Old date</w:delText></w:r></w:del><w:ins w:id="84"><w:r><w:rPr><w:b/></w:rPr><w:t>New date</w:t></w:r></w:ins></w:p>',
		'<w:p><w:r><w:t>New home: </w:t></w:r><w:moveTo w:id="85"><w:r><w:t>Move this sentence.</w:t></w:r></w:moveTo></w:p>',
		'<w:p><w:moveFrom w:id="86"><w:r><w:t>Move this sentence.</w:t></w:r></w:moveFrom></w:p>',
		'<w:p><w:pPr><w:rPr><w:del w:id="87"/></w:rPr></w:pPr><w:r><w:t xml:space="preserve">Joined </w:t></w:r></w:p><w:p><w:r><w:t>paragraphs.</w:t></w:r></w:p>',
		'<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Word parent</w:t></w:r></w:p>',
		'<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Word child</w:t></w:r></w:p>',
	].join('')
	archive.file(
		'word/document.xml',
		wordDocument!
			.replace(
				/(<w:pStyle w:val="Title"\/><\/w:pPr><w:r><w:t[^>]*>)[^<]*/,
				'$1Imported launch plan',
			)
			.replace(
				'<w:sectPr>',
				'<w:p><w:bookmarkStart w:id="74" w:name="launch_note"/><w:r><w:t>Launch note</w:t></w:r><w:bookmarkEnd w:id="74"/></w:p><w:p><w:hyperlink w:anchor="launch_note"><w:r><w:t>Jump to note</w:t></w:r></w:hyperlink></w:p><w:sectPr>',
			)
			.replace(
				'<w:sectPr>',
				'<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:bookmarkStart w:id="42" w:name="review_steps"/><w:r><w:t>Review steps</w:t></w:r><w:bookmarkEnd w:id="42"/></w:p><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:hyperlink w:anchor="review_steps"><w:r><w:rPr><w:b/></w:rPr><w:t>Confirm dates</w:t></w:r></w:hyperlink></w:p><w:sectPr>',
			)
			.replace('<w:sectPr>', trackedRevisions + '<w:sectPr>'),
	)
	await page.locator('input[aria-label="Upload file"]').setInputFiles({
		name: 'launch-plan.docx',
		mimeType:
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		buffer: await archive.generateAsync({ type: 'nodebuffer' }),
	})
	await page
		.getByRole('region', { name: 'Uploads' })
		.getByRole('link', { name: 'Open', exact: true })
		.click()
	await expect(
		page.getByRole('heading', { name: /launch-plan\.docx/ }),
	).toBeVisible()
	const sourceUrl = page.url()
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page
		.getByRole('button', { name: 'Import as Page', exact: true })
		.click()
	await expect(page).not.toHaveURL(sourceUrl)
	await expect(editor).toContainText('Print the launch checklist.')
	await expect(
		editor.locator('strong').getByText('New date', { exact: true }),
	).toBeVisible()
	await expect(editor).not.toContainText('Old date')
	await expect(
		editor.locator('.block-text').filter({ hasText: 'Move this sentence.' }),
	).toHaveCount(1)
	await expect(
		editor.getByText('Joined paragraphs.', { exact: true }),
	).toBeVisible()
	await expect(editor.locator('[data-list-depth="1"] .block-text')).toHaveText(
		'Word child',
	)
	await expect(
		page.getByText(
			'Tracked changes were applied in the Page. The original Word file keeps the review history.',
		),
	).toBeVisible()
	await expect(callout).toHaveText('Review dates before publishing.')
	await expect(editor.locator('[data-kind="heading"] .block-text')).toHaveText(
		'Review steps',
	)
	await expect(
		editor
			.locator('[data-kind="bullet"] strong')
			.filter({ hasText: 'Confirm dates' }),
	).toBeVisible()
	await expect(editor.getByRole('link', { name: 'launch' })).toHaveAttribute(
		'href',
		'https://example.com/launch',
	)
	const heading = editor.locator('[data-kind="heading"]')
	const headingId = await heading.getAttribute('data-page-block-id')
	expect(headingId).toBeTruthy()
	await expect(
		editor.getByRole('link', { name: 'Confirm dates' }),
	).toHaveAttribute('href', '#block-' + headingId)
	const note = editor
		.locator('[data-kind="paragraph"]')
		.filter({ has: page.getByText('Launch note', { exact: true }) })
	const noteId = await note.getAttribute('data-page-block-id')
	expect(noteId).toBeTruthy()
	await expect(
		editor.getByRole('link', { name: 'Jump to note' }),
	).toHaveAttribute('href', '#block-' + noteId)

	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	const pendingReexport = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Download Word document', exact: true })
		.click()
	const reexport = await JSZip.loadAsync(
		await readFile(await (await pendingReexport).path()),
	)
	const reexportedDocument = await reexport
		.file('word/document.xml')
		?.async('string')
	expect(reexportedDocument).toContain('<w:hyperlink w:anchor="heading_5">')
	expect(reexportedDocument).toContain('w:name="heading_5"')
	expect(reexportedDocument).toContain('<w:hyperlink w:anchor="block_3">')
	expect(reexportedDocument).toContain('w:name="block_3"')

	await expect(editor).toBeEditable()
})

test('round trips Page pictures through Word', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'page-word-image-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	const image = await readFile('packages/worker/public/og/kody-base.png')
	await page.locator('input[aria-label="Upload file"]').setInputFiles({
		name: 'Launch image.png',
		mimeType: 'image/png',
		buffer: image,
	})
	await expect(
		page
			.getByRole('region', { name: 'Uploads' })
			.getByRole('link', { name: 'Open', exact: true }),
	).toBeVisible()
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page.getByRole('menuitem', { name: 'New page', exact: true }).click()
	await page.getByRole('button', { name: 'Add block', exact: true }).click()
	await page
		.getByRole('combobox', { name: 'Search blocks and files' })
		.fill('Launch image.png')
	await page.getByRole('option', { name: /Launch image\.png/ }).click()
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	const pending = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Download Word document', exact: true })
		.click()
	const { default: JSZip } = await import('jszip')
	const archive = await JSZip.loadAsync(
		await readFile(await (await pending).path()),
	)
	expect(
		await archive.file('word/media/image1.png')?.async('nodebuffer'),
	).toEqual(image)
	const document = await archive.file('word/document.xml')?.async('string')
	expect(document).toContain('<a:blip r:embed="image1"/>')
	expect(document).toContain('descr="Launch image.png"')
	expect(
		await archive.file('word/_rels/document.xml.rels')?.async('string'),
	).toContain('Target="media/image1.png"')
	archive.file(
		'word/document.xml',
		document!.replace(
			/(<w:pStyle w:val="Title"\/><\/w:pPr><w:r><w:t[^>]*>)[^<]*/,
			'$1Imported pictures',
		),
	)
	await page.locator('input[aria-label="Upload file"]').setInputFiles({
		name: 'pictures.docx',
		mimeType:
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		buffer: await archive.generateAsync({ type: 'nodebuffer' }),
	})
	await page
		.getByRole('region', { name: 'Uploads' })
		.getByText('pictures.docx', { exact: true })
		.locator('../..')
		.getByRole('link', { name: 'Open', exact: true })
		.click()
	await expect(
		page.getByRole('heading', { name: /pictures\.docx/ }),
	).toBeVisible()
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page
		.getByRole('button', { name: 'Import as Page', exact: true })
		.click()
	const editor = page.getByRole('textbox', {
		name: 'Page content',
		exact: true,
	})
	await expect(editor.getByRole('figure')).toBeVisible()
	const picture = editor.getByRole('figure').locator('img').first()
	await expect(picture).toBeVisible()
	await expect
		.poll(() =>
			picture.evaluate((element) => (element as HTMLImageElement).naturalWidth),
		)
		.toBeGreaterThan(0)
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	const pendingReexport = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Download Word document', exact: true })
		.click()
	const reexport = await JSZip.loadAsync(
		await readFile(await (await pendingReexport).path()),
	)
	expect(
		await reexport.file('word/media/image1.png')?.async('nodebuffer'),
	).toEqual(image)
})

for (const large of [false, true]) {
	test(
		large
			? 'imports a PowerPoint with media and notes'
			: 'imports a PowerPoint from Files as a presentation',
		async ({ page, seedE2eUser, login }) => {
			test.setTimeout(process.env.CI ? 120_000 : 60_000)
			const username = `office-${randomUUID().slice(0, 8)}`
			const owner = await seedE2eUser({
				username,
				email: `${username}@example.com`,
			})
			await login({ ...owner, mode: 'login' })
			await page.goto(`/@${username}/-/files`)
			await waitForClientHydration(page)
			const upload = page.locator('input[aria-label="Upload file"]')
			if (large) {
				const { default: PptxGenJS } = await import('pptxgenjs')
				const source = new PptxGenJS()
				const first = source.addSlide()
				first.addText('Launch review', { x: 0.5, y: 0.5, w: 8, h: 0.5 })
				first.addText('Team workspace previews', { x: 0.5, y: 1, w: 8, h: 0.5 })
				first.addImage({
					data:
						'data:image/png;base64,' +
						(await readFile(
							'packages/worker/public/og/kody-base.png',
							'base64',
						)),
					x: 0.5,
					y: 2,
					w: 5,
					h: 2.6,
				})
				first.addTable([[{ text: 'Ready' }, { text: 'Review' }]], {
					x: 0.5,
					y: 4.7,
					w: 5,
				})
				first.addNotes('Private speaker cue')
				const second = source.addSlide()
				second.addText('Next steps', { x: 0.5, y: 0.5, w: 8, h: 0.5 })
				second.addText('Invite the first three teams', {
					x: 0.5,
					y: 1,
					w: 8,
					h: 0.5,
				})
				const bytes = (await source.write({
					outputType: 'arraybuffer',
				})) as ArrayBuffer
				await upload.setInputFiles({
					name: 'launch.pptx',
					mimeType:
						'application/vnd.openxmlformats-officedocument.presentationml.presentation',
					buffer: Buffer.from(bytes),
				})
			} else {
				await upload.setInputFiles('e2e/fixtures/files/launch.pptx')
			}
			await page
				.getByRole('region', { name: 'Uploads' })
				.getByRole('link', { name: 'Open', exact: true })
				.click()
			await expect(page).toHaveURL(/\?file=/)
			const sourceUrl = page.url()
			await page
				.getByRole('button', { name: 'More actions', exact: true })
				.click()
			await page.getByRole('button', { name: 'Import as presentation' }).click()
			await expect(page).not.toHaveURL(sourceUrl)
			await page.getByRole('button', { name: 'Slides', exact: true }).click()
			const rail = page.getByRole('navigation', { name: 'Slides', exact: true })
			await expect(rail).toContainText('Launch review')
			await expect(rail).toContainText('Next steps')
			const downloadButton = page.getByRole('button', {
				name: 'Download PowerPoint',
			})
			await expect(downloadButton).toBeEnabled()
			const pending = page.waitForEvent('download')
			await downloadButton.click()
			const download = await pending
			const { default: JSZip } = await import('jszip')
			const archive = await JSZip.loadAsync(
				await readFile(await download.path()),
			)
			const first = await archive.file('ppt/slides/slide1.xml')?.async('string')
			const second = await archive
				.file('ppt/slides/slide2.xml')
				?.async('string')
			expect(first).toContain('<a:t>Team workspace previews</a:t>')
			expect(second).toContain('<a:t>Invite the first three teams</a:t>')
			if (large) {
				expect(first).toContain('<a:tbl>')
				expect(first).toContain('<a:t>Ready</a:t>')
				expect(first).toContain('<p:pic>')
				expect(archive.file(/^ppt\/media\/.+\.png$/)).toHaveLength(1)
				expect(first).not.toContain('Private speaker cue')
				expect(
					await archive
						.file('ppt/notesSlides/notesSlide1.xml')
						?.async('string'),
				).toContain('Private speaker cue')
			}
		},
	)
}

test('downloads native layouts as editable PowerPoint text', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `office-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New presentation', exact: true })
		.click()
	await page.getByRole('button', { name: 'Slides', exact: true }).click()
	await page.getByRole('button', { name: 'Slide options' }).click()
	await page.getByRole('menuitem', { name: 'Add two columns' }).click()
	const dialog = page.getByRole('dialog', { name: 'Add two columns' })
	await dialog
		.getByLabel('Slide title', { exact: true })
		.fill('Planning & review')
	await dialog.getByLabel('Left column', { exact: true }).fill('Scope')
	await dialog.getByLabel('Right column', { exact: true }).fill('Follow-up')
	const canvas = dialog.getByRole('group', {
		name: 'Slide canvas',
		exact: true,
	})
	const title = await canvas
		.getByLabel('Slide title', { exact: true })
		.boundingBox()
	const left = await canvas
		.getByLabel('Left column', { exact: true })
		.boundingBox()
	const right = await canvas
		.getByLabel('Right column', { exact: true })
		.boundingBox()
	expect(title).toBeTruthy()
	expect(left).toBeTruthy()
	expect(right).toBeTruthy()
	expect(title!.y).toBeLessThan(left!.y)
	expect(left!.x + left!.width).toBeLessThan(right!.x)
	expect(left!.y).toBe(right!.y)
	await dialog.getByRole('button', { name: 'Add slide' }).click()
	await expect(dialog).toBeHidden()
	await page.getByRole('button', { name: 'Slide options' }).click()
	await page.getByRole('menuitem', { name: 'Edit slide content' }).click()
	const edit = page.getByRole('dialog', { name: 'Edit slide content' })
	await expect(edit.getByLabel('Right column', { exact: true })).toHaveValue(
		'Follow-up',
	)
	const field = edit.getByLabel('Right column', { exact: true })
	await edit.getByLabel('Slide background').fill('#fff4df')
	await expect(edit.getByRole('group', { name: 'Slide canvas' })).toHaveCSS(
		'background-color',
		'rgb(255, 244, 223)',
	)
	await expect(field).toHaveCSS('color', 'rgb(0, 0, 0)')
	await field.click()
	const previousSize = await field.evaluate((element) =>
		Number.parseFloat(getComputedStyle(element).fontSize),
	)
	await edit.getByRole('combobox', { name: 'Text size' }).click()
	await edit.getByRole('option', { name: '150%', exact: true }).click()
	await edit
		.getByRole('group', { name: 'Text alignment' })
		.getByRole('button', { name: 'Right', exact: true })
		.click()
	await expect(field).toHaveCSS('text-align', 'right')
	expect(
		await field.evaluate((element) =>
			Number.parseFloat(getComputedStyle(element).fontSize),
		),
	).toBeCloseTo(previousSize * 1.5, 2)
	await field.fill('Decisions')
	const startingBox = await field.boundingBox()
	const handle = edit.getByRole('button', {
		name: 'Move Right column',
		exact: true,
	})
	await handle.press('Shift+ArrowDown')
	const keyboardBox = await field.boundingBox()
	expect(keyboardBox!.y).toBeGreaterThan(startingBox!.y)
	const handleBox = await handle.boundingBox()
	await page.mouse.move(
		handleBox!.x + handleBox!.width / 2,
		handleBox!.y + handleBox!.height / 2,
	)
	await page.mouse.down()
	await page.mouse.move(
		handleBox!.x + handleBox!.width / 2 - 16,
		handleBox!.y + handleBox!.height / 2 + 16,
		{ steps: 4 },
	)
	await page.mouse.up()
	const movedBox = await field.boundingBox()
	const editCanvas = edit.getByRole('group', { name: 'Slide canvas' })
	const originalCanvas = await editCanvas.boundingBox()
	expect(movedBox!.x).toBeLessThan(keyboardBox!.x)
	expect(movedBox!.y).toBeGreaterThan(keyboardBox!.y)
	await edit
		.getByRole('button', { name: 'Resize Right column', exact: true })
		.press('Shift+ArrowLeft')
	const resizedBox = await field.boundingBox()
	expect(resizedBox!.width).toBeLessThan(movedBox!.width)
	await edit.getByRole('button', { name: 'Add text box' }).click()
	const callout = edit.getByLabel('Text box 1', { exact: true })
	await callout.fill('Questions & answers')
	await callout.click()
	await edit.getByRole('combobox', { name: 'Text size' }).click()
	await edit.getByRole('option', { name: '125%', exact: true }).click()
	await edit
		.getByRole('group', { name: 'Text alignment' })
		.getByRole('button', { name: 'Center', exact: true })
		.click()
	await edit
		.getByRole('button', { name: 'Move Text box 1', exact: true })
		.press('Shift+ArrowRight')
	await edit.getByRole('button', { name: 'Add text box' }).click()
	await edit.getByLabel('Text box 2', { exact: true }).fill('Remove me')
	await edit.getByRole('button', { name: 'Remove Text box 2' }).focus()
	await edit.getByRole('button', { name: 'Remove Text box 2' }).press('Enter')
	await edit.getByRole('button', { name: 'Add shape' }).click()
	await page.getByRole('menuitem', { name: 'Ellipse' }).click()
	const ellipse = edit.locator('[data-shape="ellipse"]')
	await ellipse.click()
	await callout.click({ modifiers: ['Shift'] })
	await edit.getByRole('button', { name: 'Arrange', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Align top', exact: true }).click()
	expect(
		Math.abs(
			(await ellipse.boundingBox())!.y - (await callout.boundingBox())!.y,
		),
	).toBeLessThan(1)
	await edit.getByRole('button', { name: 'Add shape' }).click()
	await page.getByRole('menuitem', { name: 'Rectangle', exact: true }).click()
	const rectangle = edit.locator('[data-shape="rectangle"]')
	await edit
		.getByRole('button', { name: 'Arrange', exact: true })
		.press('Enter')
	await page
		.getByRole('menuitem', { name: 'Select all objects', exact: true })
		.press('Enter')
	await edit.getByRole('button', { name: 'Arrange', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Distribute horizontally', exact: true })
		.click()
	const spaced = (
		await Promise.all([
			edit.locator('[data-slide-object="0"]').boundingBox(),
			ellipse.boundingBox(),
			rectangle.boundingBox(),
		])
	)
		.map((box) => box!)
		.sort((left, right) => left.x - right.x)
	const firstGap = spaced[1]!.x - spaced[0]!.x - spaced[0]!.width
	const secondGap = spaced[2]!.x - spaced[1]!.x - spaced[1]!.width
	expect(Math.abs(firstGap - secondGap)).toBeLessThan(1)
	await edit
		.getByRole('button', { name: 'Remove Rectangle 3', exact: true })
		.press('Enter')
	const ellipseBefore = await ellipse.boundingBox()
	await edit
		.getByRole('button', { name: 'Resize Ellipse 2', exact: true })
		.press('Shift+ArrowDown')
	const ellipseAfter = await ellipse.boundingBox()
	expect(ellipseAfter!.height).toBeGreaterThan(ellipseBefore!.height)
	await edit.getByLabel('Fill', { exact: true }).fill('#c2410c')
	const ellipseMove = await edit
		.getByRole('button', {
			name: 'Move Ellipse 2',
			exact: true,
		})
		.boundingBox()
	const canvasBox = (await editCanvas.boundingBox())!
	const startX = ellipseMove!.x + ellipseMove!.width / 2
	const startY = ellipseMove!.y + ellipseMove!.height / 2
	await page.mouse.move(startX, startY)
	await page.mouse.down()
	await page.mouse.move(
		startX +
			canvasBox.x +
			canvasBox.width / 2 -
			(ellipseAfter!.x + ellipseAfter!.width / 2) +
			3,
		startY +
			canvasBox.y +
			canvasBox.height / 2 -
			(ellipseAfter!.y + ellipseAfter!.height / 2) +
			3,
		{ steps: 4 },
	)
	await page.mouse.up()
	const centeredEllipse = (await ellipse.boundingBox())!
	expect(
		Math.abs(
			centeredEllipse.x +
				centeredEllipse.width / 2 -
				(canvasBox.x + canvasBox.width / 2),
		),
	).toBeLessThan(1)
	expect(
		Math.abs(
			centeredEllipse.y +
				centeredEllipse.height / 2 -
				(canvasBox.y + canvasBox.height / 2),
		),
	).toBeLessThan(1)
	const centeredHandle = (await edit
		.getByRole('button', { name: 'Move Ellipse 2', exact: true })
		.boundingBox())!
	const centeredHandleX = centeredHandle.x + centeredHandle.width / 2
	const centeredHandleY = centeredHandle.y + centeredHandle.height / 2
	await page.mouse.move(centeredHandleX, centeredHandleY)
	await page.mouse.down()
	await page.mouse.move(
		centeredHandleX + canvasBox.x - centeredEllipse.x + 3,
		centeredHandleY + canvasBox.y - centeredEllipse.y + 3,
		{ steps: 4 },
	)
	await expect(editCanvas.locator('[data-slide-guide]')).toHaveCount(2)
	await page.mouse.up()
	await expect(editCanvas.locator('[data-slide-guide]')).toHaveCount(0)
	const snappedEllipse = (await ellipse.boundingBox())!
	expect(Math.abs(snappedEllipse.x - canvasBox.x)).toBeLessThan(1)
	expect(Math.abs(snappedEllipse.y - canvasBox.y)).toBeLessThan(1)
	await edit.getByRole('button', { name: 'Send backward' }).click()

	await edit.getByLabel('Upload slide image').setInputFiles({
		name: 'Slide illustration.png',
		mimeType: 'image/png',
		buffer: Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQTlzyHwAD+wIoAugE+gAAAABJRU5ErkJggg==',
			'base64',
		),
	})
	const illustration = edit.getByRole('img', { name: 'Slide illustration.png' })
	await expect(illustration).toBeVisible()
	await edit.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(edit).toBeHidden()
	await page.getByRole('button', { name: 'Slide options' }).click()
	await page.getByRole('menuitem', { name: 'Edit slide content' }).click()
	await expect(edit.getByLabel('Slide background')).toHaveValue('#fff4df')
	await expect(field).toHaveCSS('text-align', 'right')
	await field.click()
	await expect(edit.getByRole('combobox', { name: 'Text size' })).toHaveText(
		'150%',
	)
	await expect(field).toHaveValue('Decisions')
	await expect(edit.getByLabel('Text box 2', { exact: true })).toHaveValue(
		'Questions & answers',
	)
	await expect(edit.getByLabel('Text box 2', { exact: true })).toHaveCSS(
		'text-align',
		'center',
	)
	await expect(illustration).toBeVisible()
	expect((await ellipse.boundingBox())!.height).toBeCloseTo(
		ellipseAfter!.height,
		0,
	)
	await expect(edit.getByLabel('Text box 1', { exact: true })).toHaveCount(0)
	const reopened = await field.boundingBox()
	expect(reopened!.x).toBeCloseTo(movedBox!.x, 0)
	const reopenedCanvas = await editCanvas.boundingBox()
	expect(reopened!.y - reopenedCanvas!.y).toBeCloseTo(
		movedBox!.y - originalCanvas!.y,
		0,
	)
	expect(reopened!.width).toBeCloseTo(resizedBox!.width, 0)
	await edit.getByRole('button', { name: 'Cancel', exact: true }).click()
	const playback = page
		.getByRole('region', { name: 'Presentation', exact: true })
		.frameLocator('iframe[title="Presentation playback"]')
		.frameLocator('iframe[title="HyperFrames console"]')
		.frameLocator('hyperframes-player iframe')
		.frameLocator('iframe[title="Planning & review"]')
	await expect(playback.locator('[data-shape="ellipse"]')).toHaveCSS(
		'background-color',
		'rgb(194, 65, 12)',
	)
	await expect(
		playback.getByRole('img', { name: 'Slide illustration.png' }),
	).toBeVisible()
	await expect(playback.locator('body')).toHaveCSS(
		'background-color',
		'rgb(255, 244, 223)',
	)
	const renderedColumn = playback.locator('.columns > div').last()
	await expect(renderedColumn).toHaveText('Decisions')
	await expect(renderedColumn.locator('p')).toHaveCSS('text-align', 'right')
	await expect(
		playback.getByText('Questions & answers', { exact: true }),
	).toBeVisible()
	await expect
		.poll(() =>
			renderedColumn.evaluate((element) =>
				Number.parseFloat(getComputedStyle(element).top),
			),
		)
		.toBeGreaterThan(0)

	await page.getByRole('button', { name: 'Slide options' }).click()
	await page.getByRole('menuitem', { name: 'Change deck background' }).click()
	const background = page.getByRole('dialog', {
		name: 'Change deck background',
	})
	await background.getByLabel('Background color').fill('#f6efd6')
	await background
		.getByRole('button', { name: 'Apply to layout slides' })
		.click()
	await expect(background).toBeHidden()
	await expect(playback.locator('body')).toHaveCSS(
		'background-color',
		'rgb(246, 239, 214)',
	)

	const pending = page.waitForEvent('download')
	await page.getByRole('button', { name: 'Download PowerPoint' }).click()
	const download = await pending
	expect(download.suggestedFilename()).toBe('Untitled presentation.pptx')
	const path = await download.path()
	const { default: JSZip } = await import('jszip')
	const archive = await JSZip.loadAsync(await readFile(path))
	const slide = await archive.file('ppt/slides/slide2.xml')?.async('string')
	expect(slide).toContain('<a:t>Planning &amp; review</a:t>')
	expect(slide).toContain('<a:t>Scope</a:t>')
	expect(slide).toContain('<a:srgbClr val="F6EFD6"/>')
	expect(
		await archive.file('ppt/slides/slide1.xml')?.async('string'),
	).toContain('<a:srgbClr val="F6EFD6"/>')
	expect(slide).toContain('<a:srgbClr val="000000"/>')
	expect(slide).toContain('<a:t>Decisions</a:t>')
	expect(slide).toContain('algn="r"')
	expect(slide).toContain('sz="4050"')
	expect(slide).toContain('<a:t>Questions &amp; answers</a:t>')
	expect(slide).toContain('sz="3375"')
	expect(slide).toContain('<a:prstGeom prst="ellipse">')
	expect(slide).toContain('<a:srgbClr val="C2410C"/>')
	expect(slide!.indexOf('prst="ellipse"')).toBeLessThan(
		slide!.indexOf('Questions &amp; answers'),
	)
	expect(slide).toContain('<p:pic>')
	expect(slide).toContain('Slide illustration.png')
	expect(
		Object.keys(archive.files).some((name) =>
			/^ppt\/media\/.+\.png$/.test(name),
		),
	).toBe(true)
	const boxes = slide?.match(/<p:sp>[\s\S]*?<\/p:sp>/g) ?? []
	const exportedEllipse = boxes.find((box) => box.includes('prst="ellipse"'))!
	const ellipsePosition = /<a:off x="(\d+)" y="(\d+)"/.exec(exportedEllipse)!
	const presentationXml = await archive
		.file('ppt/presentation.xml')!
		.async('string')
	const slideSize = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(presentationXml)!
	for (const axis of [1, 2]) {
		expect(
			Number(ellipsePosition[axis]) / Number(slideSize[axis]),
		).toBeLessThan(0.001)
	}

	const verticalOffset = (label: string) =>
		Number(
			/<a:off x="-?\d+" y="(-?\d+)"\s*\/?>/.exec(
				boxes.find((box) => box.includes('<a:t>' + label + '</a:t>')) ?? '',
			)?.[1],
		)
	expect(verticalOffset('Decisions')).toBeGreaterThan(verticalOffset('Scope'))
	const exportedWidth = (label: string) =>
		Number(
			/<a:ext cx="(\d+)"/.exec(
				boxes.find((box) => box.includes('<a:t>' + label + '</a:t>')) ?? '',
			)?.[1],
		)
	expect(exportedWidth('Decisions')).toBeLessThan(exportedWidth('Scope'))
})

test('embeds a workbook as a read-only grid in a Page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `office-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	const root = `/@${username}/-/files`
	await page.goto(root)
	await waitForClientHydration(page)
	const create = page
		.getByRole('button', { name: 'Create', exact: true })
		.last()
	await create.click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const workbook = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const a1 = workbook.getByRole('textbox', { name: 'A1', exact: true })
	await a1.fill('21')
	await a1.press('Enter')
	await page.getByRole('button', { name: 'Add sheet', exact: true }).click()
	const other = page
		.getByRole('table', { name: 'Sheet 2', exact: true })
		.getByRole('textbox', { name: 'A1', exact: true })
	await other.fill('Second sheet')
	await other.press('Enter')
	const saved = page.getByRole('status').filter({ hasText: /^Saved$/ })
	await expect(saved).toBeVisible()
	const workbookUrl = page.url()

	await page.goto(root)
	await waitForClientHydration(page)
	await create.click()
	await page.getByRole('menuitem', { name: 'New page', exact: true }).click()
	await page.getByRole('button', { name: 'Add block', exact: true }).click()
	const search = page.getByRole('combobox', { name: 'Search blocks and files' })
	await search.fill('Untitled workbook')
	await page.getByRole('option', { name: /Untitled workbook/ }).click()
	const embed = page.getByRole('figure').filter({
		has: page.getByRole('link', { name: 'Untitled workbook' }),
	})
	await expect(embed.getByRole('tab', { name: 'Sheet 1' })).toBeVisible()
	await expect(a1).toHaveValue('21')
	await expect(a1).toHaveAttribute('readonly', '')
	await expect(
		embed.getByRole('group', { name: 'Workbook actions' }),
	).toHaveCount(0)
	await expect(
		embed.getByRole('link', { name: 'Untitled workbook' }),
	).toHaveAttribute(
		'href',
		new URL(workbookUrl).pathname + new URL(workbookUrl).search,
	)
	await embed.getByRole('tab', { name: 'Sheet 2', exact: true }).click()
	await expect(other).toHaveValue('Second sheet')
	await expect(saved).toBeVisible()
	const pageUrl = page.url()
	const source = await page.context().newPage()
	await source.goto(workbookUrl)
	await waitForClientHydration(source)
	const sourceCell = source
		.getByRole('table', { name: 'Sheet 1', exact: true })
		.getByRole('textbox', { name: 'A1', exact: true })
	await sourceCell.fill('42')
	await sourceCell.press('Enter')
	await expect(
		source.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	await embed.getByRole('tab', { name: 'Sheet 1', exact: true }).click()
	await expect(a1).toHaveValue('42')
	await expect(page).toHaveURL(pageUrl)
	await source.close()
	await page.goto(pageUrl)
	await waitForClientHydration(page)
	await expect(embed.getByRole('tab', { name: 'Sheet 1' })).toBeVisible()
	await expect(a1).toHaveValue('42')
})

test('pasting a workbook range link embeds its sheet and selection in a Page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	const username = `office-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	const root = `/@${username}/-/files`
	await page.goto(root)
	await waitForClientHydration(page)
	const create = page
		.getByRole('button', { name: 'Create', exact: true })
		.last()
	await create.click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	await page.getByRole('button', { name: 'Add sheet', exact: true }).click()
	const sheet = page.getByRole('table', { name: 'Sheet 2', exact: true })
	const c2 = sheet.getByRole('textbox', { name: 'C2', exact: true })
	await c2.fill('Launch scope')
	await c2.press('Enter')
	const b1 = sheet.getByRole('textbox', { name: 'B1', exact: true })
	const d2 = sheet.getByRole('textbox', { name: 'D2', exact: true })
	await b1.fill('21')
	await b1.press('Enter')
	await d2.fill('=B1*2')
	await d2.press('Enter')
	await expect(d2).toHaveValue('42')
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('C2:D2')
	await address.press('Enter')
	await c2.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Copy link to range', exact: true })
		.click()
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
	await expect.poll(clipboard).toContain('workbookRange=')
	const link = new URL(await clipboard())
	const range = link.searchParams.get('workbookRange')
	expect(range).toBeTruthy()
	const saved = page.getByRole('status').filter({ hasText: /^Saved$/ })
	await expect(saved).toBeVisible()

	await page.goto(root)
	await waitForClientHydration(page)
	await create.click()
	await page.getByRole('menuitem', { name: 'New page', exact: true }).click()
	const editor = page.getByRole('textbox', {
		name: 'Page content',
		exact: true,
	})
	await editor.click()
	await editor.evaluate((element, url) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData('text/plain', url)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		)
	}, link.href)
	const embedLink = editor.getByRole('link', { name: 'Untitled workbook' })
	await expect(embedLink).toHaveAttribute('href', /workbookRange=/)
	await expect(page.getByRole('tab', { name: 'Sheet 2' })).toHaveAttribute(
		'aria-selected',
		'true',
	)
	await expect(c2).toHaveValue('Launch scope')
	const embeddedSheet = editor.getByRole('table', {
		name: 'Sheet 2',
		exact: true,
	})
	await expect(embeddedSheet.locator('[data-workbook-cell]')).toHaveCount(2)
	await expect(d2).toHaveValue('42')
	await expect(b1).toHaveCount(0)
	await expect(
		editor.getByRole('tab', { name: 'Sheet 1', exact: true }),
	).toHaveCount(0)
	await expect(c2).not.toBeFocused()
	await embeddedSheet
		.getByRole('button', { name: 'Select embedded range' })
		.click()
	await expect(
		embeddedSheet.getByRole('button', { name: 'Select embedded range' }),
	).toHaveAttribute('aria-pressed', 'true')
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(c2).toHaveValue('Launch scope')
	await embedLink.click()
	await expect(address).toHaveValue('C2:D2')
})

test('a synced Page block follows its source without exposing sibling blocks', async ({
	page,
	browser,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	const username = `office-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	const root = `/@${username}/-/files`
	await page.goto(root)
	await waitForClientHydration(page)
	const create = page
		.getByRole('button', { name: 'Create', exact: true })
		.last()
	const editor = page.getByRole('textbox', {
		name: 'Page content',
		exact: true,
	})
	const saved = page.getByRole('status').filter({ hasText: /^Saved$/ })
	await create.click()
	await page.getByRole('menuitem', { name: 'New page', exact: true }).click()
	await editor.click()
	await page.keyboard.insertText('Launch on Thursday')
	await page.keyboard.press('Enter')
	await page.keyboard.insertText('Unlinked planning detail')
	await expect(saved).toBeVisible()
	const sourceUrl = page.url()
	await editor
		.getByText('Launch on Thursday', { exact: true })
		.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Copy synced block link', exact: true })
		.click()
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
	await expect.poll(clipboard).toContain('#sync-block-')
	const url = await clipboard()

	const copy = await page.context().newPage()
	await copy.goto(root)
	await waitForClientHydration(copy)
	await copy.getByRole('button', { name: 'Create', exact: true }).last().click()
	await copy.getByRole('menuitem', { name: 'New page', exact: true }).click()
	await copy
		.getByRole('textbox', { name: 'Page title', exact: true })
		.fill('Release notes')
	const destination = copy
		.getByRole('textbox', { name: 'Page content', exact: true })
		.first()
	await destination.click()
	await destination.evaluate((element, link) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData('text/plain', link)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		)
	}, url)
	const embed = copy
		.getByRole('figure')
		.filter({ hasText: 'Launch on Thursday' })
	await expect(embed).toBeVisible()
	await expect(destination.getByText('Unlinked planning detail')).toHaveCount(0)
	await expect(embed.getByRole('link')).toHaveAttribute('href', /#block-/)
	await expect(
		copy.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	const destinationUrl = copy.url()
	await page.goto(sourceUrl)
	await waitForClientHydration(page)
	await page.getByText('Linked from', { exact: true }).click()
	await expect(
		page.getByRole('link', { name: 'Release notes', exact: true }),
	).toHaveAttribute(
		'href',
		new URL(destinationUrl).pathname + new URL(destinationUrl).search,
	)
	const guest = await seedE2eUser({
		username: 'backlinks-' + randomUUID().slice(0, 8),
	})
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page
		.getByRole('button', { name: 'Details & permissions', exact: true })
		.click()
	const permissions = page.getByRole('dialog')
	await permissions
		.getByRole('combobox', { name: 'Add people', exact: true })
		.fill(guest.email)
	await page
		.getByRole('option', { name: `Invite ${guest.email}`, exact: true })
		.click()
	await permissions.getByRole('button', { name: 'Share', exact: true }).click()
	const invite = await permissions
		.getByRole('textbox', { name: 'Invitation link', exact: true })
		.inputValue()
	await permissions.getByRole('button', { name: 'Done', exact: true }).click()
	const guestContext = await browser.newContext({ baseURL })
	try {
		expect(
			(
				await guestContext.request.post('/auth', {
					data: { ...guest, mode: 'login' },
				})
			).ok(),
		).toBe(true)
		const guestPage = await guestContext.newPage()
		await guestPage.goto(invite)
		await waitForClientHydration(guestPage)
		await guestPage.getByRole('button', { name: 'Accept invitation' }).click()
		await guestPage.getByText('Linked from', { exact: true }).click()
		await expect(guestPage.getByText('No links to this Page')).toBeVisible()
		await expect(
			guestPage.getByRole('link', { name: 'Release notes', exact: true }),
		).toHaveCount(0)
	} finally {
		await guestContext.close()
	}
	const original = editor.getByText('Launch on Thursday', { exact: true })
	await original.click()
	await original.evaluate((element) => {
		const selection = window.getSelection()
		const range = document.createRange()
		range.selectNodeContents(element)
		selection?.removeAllRanges()
		selection?.addRange(range)
	})
	await page.keyboard.insertText('Launch on Thursday at noon')
	await expect(
		copy.getByText('Launch on Thursday at noon', { exact: true }),
	).toBeVisible()
	await expect(copy).toHaveURL(destinationUrl)
	await copy.reload()
	await waitForClientHydration(copy)
	await expect(
		copy.getByText('Launch on Thursday at noon', { exact: true }),
	).toBeVisible()
	await expect(copy.getByText('Unlinked planning detail')).toHaveCount(0)
	const edit = copy.getByRole('button', {
		name: 'Edit synced block',
		exact: true,
	})
	const dialog = copy.getByRole('dialog', { name: 'Edit synced block' })
	const draft = dialog.getByRole('textbox', {
		name: 'Page content',
		exact: true,
	})
	const save = dialog.getByRole('button', { name: 'Save to source' })
	const replaceText = async (
		target: typeof draft,
		browserPage: typeof page,
		text: string,
	) => {
		await expect(target).toBeVisible()
		await target.evaluate((element) => {
			element.focus()
			const selection = window.getSelection()
			const range = document.createRange()
			range.selectNodeContents(element)
			selection?.removeAllRanges()
			selection?.addRange(range)
		})
		await browserPage.keyboard.insertText(text)
	}
	await edit.click()
	await expect(draft).toContainText('Launch on Thursday at noon')
	await replaceText(draft, copy, 'Launch on Friday')
	await save.click()
	await expect(dialog).toBeHidden()
	await expect(
		editor.getByText('Launch on Friday', { exact: true }),
	).toBeVisible()
	await expect(
		editor.getByText('Unlinked planning detail', { exact: true }),
	).toBeVisible()

	await edit.click()
	await expect(draft).toContainText('Launch on Friday')
	await replaceText(draft, copy, 'Proposed mirror edit')
	await replaceText(
		editor.getByText('Launch on Friday', { exact: true }),
		page,
		'New source edit',
	)
	await expect(copy.getByText('New source edit', { exact: true })).toBeVisible()
	await save.click()
	await expect(dialog.getByRole('alert')).toContainText(
		'The source Page changed.',
	)
	await expect(draft).toContainText('Proposed mirror edit')
	await expect(
		editor.getByText('New source edit', { exact: true }),
	).toBeVisible()
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

	await editor
		.getByText('New source edit', { exact: true })
		.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Remove block', exact: true })
		.click()
	await expect(
		copy.getByText('Source block unavailable.', { exact: true }),
	).toBeVisible()
})

test('a linked filter view in a Page follows the workbook data', async ({
	page,
	seedE2eUser,
	login,
}) => {
	await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
	const username = `office-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	const root = `/@${username}/-/files`
	await page.goto(root)
	await waitForClientHydration(page)
	const create = page
		.getByRole('button', { name: 'Create', exact: true })
		.last()
	await create.click()
	await page
		.getByRole('menuitem', { name: 'New workbook', exact: true })
		.click()
	const sheet = page.getByRole('table', { name: 'Sheet 1', exact: true })
	const cell = (name: string) =>
		sheet.getByRole('textbox', { name, exact: true })
	for (const [address, value] of [
		['A1', 'Region'],
		['A2', 'North'],
		['A3', 'South'],
		['B1', 'Outside the linked range'],
	] as const) {
		await cell(address).fill(value)
		await cell(address).press('Enter')
	}
	const address = page.getByRole('textbox', {
		name: 'Cell address',
		exact: true,
	})
	await address.fill('A1:A3')
	await address.press('Enter')
	await page.getByRole('button', { name: 'Filter rows', exact: true }).click()
	await page.getByRole('button', { name: 'Header row', exact: true }).click()
	await page
		.getByRole('searchbox', { name: 'Filter text', exact: true })
		.fill('North')
	await expect(cell('A3')).toBeHidden()
	const views = page.getByRole('button', { name: 'Filter views', exact: true })
	await views.click()
	await page
		.getByRole('menuitem', { name: 'Save as filter view', exact: true })
		.click()
	const dialog = page.getByRole('dialog', { name: 'Save filter view' })
	await dialog
		.getByRole('textbox', { name: 'Filter view name', exact: true })
		.fill('North only')
	await dialog.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(dialog).toBeHidden()
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	const workbookUrl = page.url()
	await views.click()
	await page
		.getByRole('menuitem', { name: 'Copy filter view link', exact: true })
		.click()
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText())
	await expect.poll(clipboard).toContain('filterView=')
	const filterLink = await clipboard()

	const destination = await page.context().newPage()
	await destination.goto(root)
	await waitForClientHydration(destination)
	await destination
		.getByRole('button', { name: 'Create', exact: true })
		.last()
		.click()
	await destination
		.getByRole('menuitem', { name: 'New page', exact: true })
		.click()
	const editor = destination.getByRole('textbox', {
		name: 'Page content',
		exact: true,
	})
	await editor.click()
	await editor.evaluate((element, url) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData('text/plain', url)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		)
	}, filterLink)
	const linked = editor.getByRole('table', { name: 'Sheet 1', exact: true })
	await expect(
		linked.getByRole('textbox', { name: 'A2', exact: true }),
	).toHaveValue('North')
	const south = linked.getByRole('textbox', { name: 'A3', exact: true })
	await expect(south).toBeHidden()
	await expect(
		linked.getByRole('textbox', { name: 'B1', exact: true }),
	).toHaveCount(0)
	await expect(
		editor.getByRole('link', { name: 'Untitled workbook' }),
	).toHaveAttribute('href', /filterView=/)
	await expect(
		destination.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	await destination.reload()
	await waitForClientHydration(destination)
	await expect(
		linked.getByRole('textbox', { name: 'A2', exact: true }),
	).toHaveValue('North')
	await expect(south).toBeHidden()

	await page.goto(workbookUrl)
	await waitForClientHydration(page)
	await cell('A3').fill('Northwest')
	await cell('A3').press('Enter')
	await expect(south).toBeVisible()
	await expect(south).toHaveValue('Northwest')
})

test('imports Markdown as an editable Page', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = 'markdown-page-' + randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username,
		email: username + '@example.com',
	})
	await login({ ...owner, mode: 'login' })
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.locator('input[aria-label="Upload file"]').setInputFiles({
		name: 'launch.md',
		mimeType: 'text/markdown',
		buffer: Buffer.from(
			[
				'## Review steps',
				'',
				'- [x] Check **dates**',
				'    - Notify reviewers',
				'',
				'> [!NOTE]',
				'> Confirm with Riley.',
				'',
				'| Task | Owner |',
				'| --- | --- |',
				'| Ship | Jane |',
				'',
				'[Jump to review](#review-steps)',
			].join('\n'),
		),
	})
	await page
		.getByRole('region', { name: 'Uploads' })
		.getByRole('link', { name: 'Open', exact: true })
		.click()
	await expect(page.getByRole('heading', { name: /launch\.md/ })).toBeVisible()
	const sourceUrl = page.url()
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page
		.getByRole('button', { name: 'Import as Page', exact: true })
		.click()
	await expect(page).not.toHaveURL(sourceUrl)
	const editor = page.getByRole('textbox', {
		name: 'Page content',
		exact: true,
	})
	await expect(editor).toBeEditable()
	const heading = editor.locator('[data-kind="heading"]')
	await expect(heading).toContainText('Review steps')
	await expect(editor.locator('[data-kind="task"] strong')).toHaveText('dates')
	await expect(editor.locator('[data-list-depth="1"] .block-text')).toHaveText(
		'Notify reviewers',
	)
	await expect(editor.locator('[data-kind="callout"]')).toContainText(
		'Confirm with Riley.',
	)
	await expect(editor.locator('[data-kind="table"]')).toContainText('Jane')
	await expect(
		editor.getByRole('link', { name: 'Jump to review' }),
	).toHaveAttribute(
		'href',
		'#block-' + (await heading.getAttribute('data-page-block-id')),
	)
	const originalPageUrl = page.url()
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	const wordDownload = page.waitForEvent('download')
	await page
		.getByRole('button', { name: 'Download Word document', exact: true })
		.click()
	const { default: JSZip } = await import('jszip')
	const zip = await JSZip.loadAsync(
		await readFile(await (await wordDownload).path()),
	)
	const wordDocument = await zip.file('word/document.xml')?.async('string')
	expect(wordDocument).toMatch(/<w:ilvl w:val="1"\/>[^]*?Notify reviewers/)
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page
		.getByRole('button', { name: 'Duplicate page content', exact: true })
		.click()
	await expect(page).not.toHaveURL(originalPageUrl)
	await expect(
		page.getByRole('heading', { name: 'launch copy', exact: true }),
	).toBeVisible()
	await expect(
		editor.getByRole('link', { name: 'Jump to review' }),
	).toHaveAttribute(
		'href',
		'#block-' + (await heading.getAttribute('data-page-block-id')),
	)
	await expect(editor).toBeEditable()
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	const headingText = heading.locator('.block-text')
	await headingText.click()
	await headingText.evaluate((element) => {
		const range = document.createRange()
		range.selectNodeContents(element)
		range.collapse(false)
		const selection = window.getSelection()
		selection?.removeAllRanges()
		selection?.addRange(range)
	})
	await expect
		.poll(() =>
			headingText.evaluate((element) => {
				const selection = window.getSelection()
				if (!selection?.rangeCount || !selection.isCollapsed) return false
				const node = selection.anchorNode
				return Boolean(
					node &&
					element.contains(
						node.nodeType === Node.TEXT_NODE ? node.parentNode : node,
					),
				)
			}),
		)
		.toBe(true)
	await page.keyboard.insertText(' for the copy')
	await expect(headingText).toHaveText('Review steps for the copy')
	const copyUrl = page.url()
	await headingText.click()
	await headingText.evaluate((element) => {
		const range = document.createRange()
		range.selectNodeContents(element)
		const selection = window.getSelection()
		selection?.removeAllRanges()
		selection?.addRange(range)
	})
	await expect(
		page.getByRole('button', { name: 'Add link', exact: true }),
	).toBeVisible()
	await page.keyboard.press('ControlOrMeta+k')
	const linkDialog = page.getByRole('dialog', { name: 'Edit link' })
	await linkDialog
		.getByRole('combobox', { name: 'Workspace Page', exact: true })
		.fill('lau')
	await linkDialog.getByRole('option', { name: 'launch', exact: true }).click()
	await linkDialog
		.getByRole('button', { name: 'Save link', exact: true })
		.click()
	await expect(heading.getByRole('link')).toHaveAttribute(
		'href',
		originalPageUrl,
	)
	await expect(
		page.getByRole('status').filter({ hasText: /^Saved$/ }),
	).toBeVisible()
	await page.goto(originalPageUrl)
	await expect(heading.locator('.block-text')).toHaveText('Review steps')

	await waitForClientHydration(page)
	await page.getByText('Linked from', { exact: true }).click()
	await expect(
		page.getByRole('link', { name: 'launch copy', exact: true }),
	).toHaveAttribute('href', new URL(copyUrl).pathname + new URL(copyUrl).search)
	await page.goto('/@' + username + '/-/files')
	await waitForClientHydration(page)
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	await page
		.getByRole('menuitem', { name: 'New page from template', exact: true })
		.click()
	const template = page.getByRole('dialog', { name: 'New page from template' })
	await template.getByRole('combobox', { name: 'Template Page' }).fill('launch')
	await template.getByRole('option', { name: 'launch', exact: true }).click()
	await template
		.getByRole('textbox', { name: 'Page name' })
		.fill('Friday review')
	await template
		.getByRole('button', { name: 'Create page', exact: true })
		.click()
	await expect(
		page.getByRole('heading', { name: 'Friday review', exact: true }),
	).toBeVisible()
	await expect(heading.locator('.block-text')).toHaveText('Review steps')
	await expect(
		editor.getByRole('link', { name: 'Jump to review' }),
	).toHaveAttribute(
		'href',
		'#block-' + (await heading.getAttribute('data-page-block-id')),
	)

	await page.goto(sourceUrl)
	await expect(page.getByRole('heading', { name: /launch\.md/ })).toBeVisible()
})
