import { randomUUID } from 'node:crypto'
import { test, expect, waitForClientHydration } from './playwright-utils.ts'

test('focusing and leaving an inline page title does not undo a rename', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `preview-title-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	const root = `/@${username}/-/files`
	await page.goto(`${root}?new=true&page=true`)
	await waitForClientHydration(page)
	await page.getByRole('textbox', { name: 'Page title' }).fill('Original title')
	await expect(page).toHaveURL(/\?file=/)

	await page.goto(root)
	await waitForClientHydration(page)
	await page
		.getByRole('group', { name: 'View mode' })
		.getByRole('button', { name: 'Columns', exact: true })
		.click()
	const columns = page.getByLabel('Browse workspace columns')
	await columns
		.getByRole('link', { name: 'Original title', exact: true })
		.click()
	const title = page.getByRole('textbox', { name: 'Page title' })
	await expect(title).toHaveValue('Original title')
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
	const dialog = page.getByRole('dialog', { name: 'Rename Original title' })
	await dialog.getByRole('textbox', { name: 'New name' }).fill('Renamed title')
	await dialog.getByRole('button', { name: 'Rename', exact: true }).click()
	await expect(
		columns.getByRole('link', { name: 'Renamed title', exact: true }),
	).toBeVisible()
	await title.focus()
	await title.blur()
	await expect(title).toHaveValue('Renamed title')

	await title.fill('  Trimmed title  ')
	await title.blur()
	await expect(
		columns.getByRole('link', { name: 'Trimmed title', exact: true }),
	).toBeVisible()
	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
	const trimmedDialog = page.getByRole('dialog', {
		name: 'Rename Trimmed title',
	})
	await trimmedDialog
		.getByRole('textbox', { name: 'New name' })
		.fill('Final title')
	await trimmedDialog
		.getByRole('button', { name: 'Rename', exact: true })
		.click()
	await expect(
		columns.getByRole('link', { name: 'Final title', exact: true }),
	).toBeVisible()
	await title.focus()
	await title.blur()
	await expect(title).toHaveValue('Final title', { timeout: 1500 })
	await expect(
		columns.getByRole('link', { name: 'Final title', exact: true }),
	).toBeVisible()
})

test('switching workspace files keeps the previous file readable while the next one loads', async ({
	page,
	seedE2eUser,
	login,
}) => {
	test.setTimeout(process.env.CI ? 120_000 : 60_000)
	const username = `preview-keep-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await expect(page).toHaveTitle('Files')
	await page.getByRole('button', { name: 'Create', exact: true }).last().click()
	const chooser = page.waitForEvent('filechooser')
	await page.getByRole('menuitem', { name: 'Upload files' }).click()
	await (
		await chooser
	).setFiles([
		{
			name: 'First.md',
			mimeType: 'text/markdown',
			buffer: Buffer.from('# First notes\n\nKept on screen.'),
		},
		{
			name: 'Second.md',
			mimeType: 'text/markdown',
			buffer: Buffer.from('# Second notes\n\nArrives later.'),
		},
	])
	await expect(
		page
			.getByRole('region', { name: 'Uploads' })
			.getByRole('link', { name: 'Open', exact: true }),
	).toHaveCount(2)
	await page.goto(`/@${username}/-/files`)
	await waitForClientHydration(page)
	await page
		.getByRole('group', { name: 'View mode' })
		.getByRole('button', { name: 'Columns', exact: true })
		.click()
	const columns = page.getByLabel('Browse workspace columns')
	const documentStart = await page.evaluate(() => performance.timeOrigin)
	const first = columns.getByRole('link', { name: 'First.md', exact: true })
	const directHref = await first.getAttribute('href')
	let filesPageRequests = 0
	page.on('request', (request) => {
		const id = new URL(request.url()).pathname.match(
			/^\/_serverFn\/([^/]+)$/,
		)?.[1]
		if (
			id &&
			Buffer.from(id, 'base64url')
				.toString()
				.includes('"export":"loadFilesPage_createServerFn_handler"')
		)
			filesPageRequests++
	})
	await first.click()
	await expect(page.getByText('Kept on screen.')).toBeVisible()
	await expect(page).toHaveTitle('First.md | Kody')
	expect(filesPageRequests).toBe(0)
	const directLink = await page.request.get(directHref!)
	expect(await directLink.text()).toMatch(
		/<title\b[^>]*>First\.md \| Kody<\/title>/,
	)
	await expect(page).toHaveURL(/\?active=/)
	const activeLink = await page.request.get(page.url())
	expect(await activeLink.text()).toMatch(
		/<title\b[^>]*>First\.md \| Kody<\/title>/,
	)

	let release = () => {}
	const held = new Promise<void>((resolve) => (release = resolve))
	await page.route('**/_serverFn/**', async (route) => {
		await held
		await route.continue()
	})
	await columns.getByRole('link', { name: 'Second.md', exact: true }).click()
	const stale = page.locator('[data-stale-preview]')
	await expect(stale).toHaveAttribute('aria-busy', 'true')
	await expect(stale.locator('> [inert]')).toHaveCount(1)
	await stale.click({ button: 'right' })
	await expect(page.getByRole('menuitem', { name: 'Copy link' })).toHaveCount(0)
	await expect(stale.getByText('Kept on screen.')).toBeVisible()
	await expect(
		page.getByRole('status', { name: 'Loading file', exact: true }),
	).toHaveCount(0)
	release()
	await expect(page.getByText('Arrives later.')).toBeVisible()
	await expect(stale).toHaveCount(0)
	await expect(page.getByText('Kept on screen.')).toHaveCount(0)
	await page.unroute('**/_serverFn/**')
	await expect(page).toHaveTitle('Second.md | Kody')
	expect(filesPageRequests).toBe(0)

	await page.getByRole('button', { name: 'More actions', exact: true }).click()
	await page.getByRole('menuitem', { name: 'Rename', exact: true }).click()
	const rename = page.getByRole('dialog', { name: 'Rename Second.md' })
	const newName = rename.getByRole('textbox', { name: 'New name', exact: true })
	// On focus, Rename selects just the stem and leaves the extension in place.
	await expect(newName).toBeFocused()
	await newName.pressSequentially('Renamed')
	await expect(newName).toHaveValue('Renamed.md')
	await newName.press('Enter')
	await expect(page).toHaveTitle('Renamed.md | Kody')
	expect(filesPageRequests).toBeGreaterThan(0)
	expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart)
})

test('the Files title follows the opened folder across views', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const username = `folder-title-${randomUUID().slice(0, 8)}`
	const owner = await seedE2eUser({
		username,
		email: `${username}@example.com`,
	})
	await login({ ...owner, mode: 'login' })
	await page.goto(`/@${username}/-/files?new=folder`)
	await waitForClientHydration(page)
	await page
		.getByRole('textbox', { name: 'Folder name' })
		.fill('Project folder')
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page).toHaveURL(/\?file=/)
	await expect(page).toHaveTitle('Project folder | Kody')
	const views = page.getByRole('group', { name: 'View mode' })
	await views.getByRole('button', { name: 'Columns', exact: true }).click()

	const columns = page.getByLabel('Browse workspace columns')
	const root = columns.getByRole('navigation', { name: 'Workspace root' })
	await expect(
		root.getByRole('link', { name: 'Project folder', exact: true }),
	).toHaveAttribute('aria-current', 'true')
	await root.click({ position: { x: 20, y: 250 } })
	await expect(page).toHaveURL(/active=root/)
	await expect(
		columns.getByRole('region', { name: 'No file selected' }),
	).toBeVisible()
	await expect(page).toHaveTitle('Files')
	for (const name of ['Detailed list', 'Icons']) {
		await views.getByRole('button', { name, exact: true }).click()
		await expect(
			page
				.getByRole('navigation', { name: 'Folder path' })
				.getByRole('heading'),
		).toContainText('Project folder')
		await expect(page).toHaveTitle('Project folder | Kody')
	}
	await views.getByRole('button', { name: 'Columns', exact: true }).click()
	await expect(
		columns.getByRole('region', { name: 'No file selected' }),
	).toBeVisible()
	await expect(page).toHaveTitle('Files')
})
