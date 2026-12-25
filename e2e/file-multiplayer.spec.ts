import { randomUUID } from 'node:crypto'
import type { Locator, WebSocketRoute } from '@playwright/test'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

test('collaborators jump to a live caret and merge edits after a disconnect', async ({
	page,
	browser,
	baseURL,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(120_000)
	const id = randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username: `multiplayer-owner-${id}`,
		email: `multiplayer-owner-${id}@example.com`,
	})
	const guest = await seedE2eUser({
		username: `multiplayer-guest-${id}`,
		email: `multiplayer-guest-${id}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${owner.username}/-/files?new=true&page=true`)
	await waitForClientHydration(page)
	await page.getByRole('textbox', { name: 'Page title' }).fill('Multiplayer')
	const ownerEditor = page.getByLabel('Page content', { exact: true })
	await ownerEditor.pressSequentially('Shared paragraph')
	await expect(page).toHaveURL(/\?file=/)
	await expect(
		page
			.getByRole('status', { name: '', exact: true })
			.filter({ hasText: /^Saved$/ }),
	).toBeVisible()

	await ownerEditor.press('Home')
	await page.keyboard.insertText('Earlier notes. '.repeat(400))
	await ownerEditor.press('Enter')
	await expect(
		ownerEditor.getByText('Shared paragraph', { exact: true }),
	).toBeVisible()
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page
		.getByRole('menuitem', { name: 'Details & permissions', exact: true })
		.click()
	const panel = page.getByRole('dialog')
	await panel
		.getByRole('combobox', { name: 'Add people', exact: true })
		.fill(guest.email)
	await page
		.getByRole('option', { name: `Invite ${guest.email}`, exact: true })
		.click()
	await panel.getByLabel('Access for new person').selectOption('contribute')
	await panel.getByRole('button', { name: 'Share', exact: true }).click()
	const invite = await panel
		.getByLabel('Invitation link', { exact: true })
		.inputValue()
	await panel.getByRole('button', { name: 'Done', exact: true }).click()

	const context = await browser.newContext({ baseURL, reducedMotion: 'reduce' })
	try {
		const response = await context.request.post('/auth', {
			data: { ...guest, mode: 'login' },
		})
		expect(response.ok()).toBe(true)
		const collaborator = await context.newPage()
		let connection: WebSocketRoute | undefined
		let serverConnection: WebSocketRoute | undefined
		let connectLive!: () => void
		let liveConnection = new Promise<void>((resolve) => {
			connectLive = resolve
		})
		// Hold every guest socket, including reconnects, until the test
		// releases the gate. Closing reconnects with 4001 left FileRoomClient
		// on a CONNECTING socket that never fired onclose, so pending offline
		// edits never flushed.
		await collaborator.routeWebSocket('**/file-session/**', async (socket) => {
			await liveConnection
			connection = socket
			serverConnection = socket.connectToServer()
		})
		await collaborator.goto(invite)
		await waitForClientHydration(collaborator)
		await collaborator
			.getByRole('button', { name: 'Accept invitation' })
			.click()
		const guestEditor = collaborator.getByLabel('Page content', { exact: true })
		await expect(guestEditor).toContainText('Shared paragraph')
		await expect(guestEditor).toHaveAttribute('contenteditable', 'false')
		connectLive()
		await expect(guestEditor).toHaveAttribute('contenteditable', 'true')
		await collaborator.bringToFront()
		await guestEditor.getByText('Shared paragraph', { exact: true }).click()
		await expect(guestEditor).toBeFocused()
		await guestEditor.press('End')
		await guestEditor.pressSequentially(' together')
		await expect(ownerEditor).toContainText('Shared paragraph together')

		const caret = ownerEditor.locator('[data-presence-session]')
		await expect(caret).toHaveCount(1, { timeout: 20_000 })
		const jump = page.getByRole('button', {
			name: /^Jump to multiplayer-guest-/,
		})
		await expect(jump).toBeVisible()
		await ownerEditor.evaluate((editor) =>
			editor.scrollIntoView({ block: 'start', behavior: 'instant' }),
		)
		await expect(caret).not.toBeInViewport()
		await jump.click()
		await expect(caret).toBeInViewport()
		await expect(jump).toBeFocused()
		await expect(
			page.getByText('People & agents', { exact: true }),
		).toHaveCount(0)

		liveConnection = new Promise<void>((resolve) => {
			connectLive = resolve
		})
		await serverConnection!.close({ code: 4001 })
		await connection!.close({ code: 4001 })
		await expect(
			collaborator.getByText('Saved on this device', { exact: true }),
		).toBeVisible()
		await expect(caret).toHaveCount(0)
		await guestEditor.press('End')
		await guestEditor.pressSequentially(' with offline edits')
		await ownerEditor
			.getByText('Shared paragraph together', { exact: true })
			.click()
		await ownerEditor
			.locator('.block-text')
			.last()
			.evaluate((paragraph) => {
				window.getSelection()?.collapse(paragraph, 0)
			})
		await page.keyboard.insertText('Live: ')
		await expect(ownerEditor).toContainText('Live: Shared paragraph together')
		await expect(ownerEditor).not.toContainText('with offline edits')
		const movedBlockId = await ownerEditor
			.locator('[data-page-block-id]')
			.last()
			.getAttribute('data-page-block-id')
		await ownerEditor.press('Alt+Shift+ArrowUp')
		await expect(ownerEditor.locator('.block-text').first()).toContainText(
			'Live: Shared paragraph together',
		)
		connectLive()

		const merged = 'Live: Shared paragraph together with offline edits'
		const paragraphText = (editor: Locator) =>
			editor
				.locator('.block-text')
				.first()
				.evaluate((paragraph) => {
					const content = paragraph.cloneNode(true) as HTMLElement
					for (const marker of content.querySelectorAll(
						'[data-presence-session]',
					))
						marker.remove()
					return content.textContent
				})
		await expect
			.poll(() => paragraphText(ownerEditor), { timeout: 20_000 })
			.toBe(merged)
		await expect
			.poll(() => paragraphText(guestEditor), { timeout: 20_000 })
			.toBe(merged)
		await expect(
			guestEditor.locator('[data-page-block-id]').first(),
		).toHaveAttribute('data-page-block-id', movedBlockId!)
		await collaborator.reload()
		await expect.poll(() => paragraphText(guestEditor)).toBe(merged)
		await guestEditor.getByRole('button', { name: 'Block 1 actions' }).click()
		await collaborator.getByRole('menuitem', { name: 'Move down' }).click()
		await expect(ownerEditor.locator('.block-text').first()).toContainText(
			'Earlier notes.',
		)
		const earlier = guestEditor.locator('.block-text').first()
		await expect(earlier).toContainText('Earlier notes.')
		const drag = await collaborator.evaluateHandle(() => new DataTransfer())
		await guestEditor
			.getByRole('button', { name: 'Block 2 actions' })
			.dispatchEvent('dragstart', { dataTransfer: drag })
		expect(
			await drag.evaluate((value) =>
				value.getData('application/x-kody-page-block'),
			),
		).toBe(movedBlockId)
		await earlier.evaluate((element) =>
			element.scrollIntoView({ block: 'start' }),
		)
		const bounds = (await earlier.boundingBox())!
		await earlier.dispatchEvent('drop', {
			dataTransfer: drag,
			clientX: bounds.x + 30,
			clientY: bounds.y + 2,
		})
		await expect.poll(() => paragraphText(ownerEditor)).toBe(merged)
		await guestEditor.press('ControlOrMeta+z')
		await expect(
			ownerEditor.locator('[data-page-block-id]').last(),
		).toHaveAttribute('data-page-block-id', movedBlockId!)
		await guestEditor.press('ControlOrMeta+Shift+z')
		await expect.poll(() => paragraphText(ownerEditor)).toBe(merged)

		await collaborator
			.getByRole('button', { name: 'Add block', exact: true })
			.click()
		await collaborator
			.getByRole('option', { name: 'Table', exact: true })
			.click()
		const guestCell = guestEditor.getByRole('columnheader').first()
		await guestCell.click()
		await collaborator.keyboard.insertText('Status')
		const ownerCell = ownerEditor.getByRole('columnheader').first()
		await expect(ownerCell).toContainText('Status')
		await expect(ownerCell.locator('[data-presence-session]')).toHaveCount(1)
	} finally {
		await context.close()
	}
})

test('collaborative Markdown opens as a padded preview without a duplicate title', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `markdown-preview-${randomUUID().slice(0, 8)}`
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
		name: 'Review.md',
		mimeType: 'text/markdown',
		buffer: Buffer.from('# Review notes\n\nReady to share.'),
	})
	await page
		.getByRole('region', { name: 'Uploads' })
		.getByRole('link', { name: 'Open', exact: true })
		.click()

	const document = page.getByRole('region', { name: 'Document', exact: true })
	const preview = document
		.locator('article')
		.filter({ hasText: 'Ready to share.' })
	await expect(preview).toBeVisible()
	await expect(preview).toHaveCSS('padding-left', '32px')
	await expect(
		document.getByRole('heading', { name: 'Review.md', exact: true }),
	).toHaveCount(0)
	await document.getByRole('button', { name: 'Edit', exact: true }).click()
	const source = document.getByLabel('Document text', { exact: true })
	await expect(source).toHaveValue(/Ready to share\./)
	await expect(source).toHaveCSS('padding-left', '12px')
})

test('typing refreshes the storage meter without reloading the file list', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const id = randomUUID().slice(0, 8)
	const owner = await seedE2eUser({
		username: `typing-owner-${id}`,
		email: `typing-owner-${id}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.clock.install()
	await page.goto(`/@${owner.username}/-/files?new=true&page=true`)
	await waitForClientHydration(page)
	await page.getByRole('textbox', { name: 'Page title' }).fill('Typing')
	const editor = page.getByLabel('Page content', { exact: true })
	await editor.pressSequentially('Start')
	await expect(page).toHaveURL(/\?file=/)
	const saved = page
		.getByRole('status', { name: '', exact: true })
		.filter({ hasText: /^Saved$/ })
	await expect(saved).toBeVisible()
	await page.reload()
	await waitForClientHydration(page)
	await expect(editor).toHaveAttribute('contenteditable', 'true')
	await page.waitForLoadState('networkidle')

	const lists: Array<string> = []
	const meters: Array<string> = []
	page.on('response', async (response) => {
		if (!response.url().includes('_serverFn')) return
		const body = await response.text().catch(() => '')
		if (body.includes('writes_enabled')) lists.push(response.url())
		else if (body.includes('includedBytes')) meters.push(response.url())
	})
	await editor.click()
	await editor.press('End')
	await editor.pressSequentially(' and keep typing', { delay: 120 })
	await expect(saved).toBeVisible()
	await page.clock.fastForward(10_000)
	await expect.poll(() => meters.length).toBeGreaterThan(0)
	await page.clock.fastForward(10_000)
	await page.waitForLoadState('networkidle')
	expect(meters.length).toBeLessThanOrEqual(2)
	expect(lists).toEqual([])
})
