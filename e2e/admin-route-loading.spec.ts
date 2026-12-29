import { seedStableUserIdFromEmail } from '../tools/seed-sql.ts'
import { executeE2eD1Command } from './d1-utils.ts'
import { expect, test, waitForClientHydration } from './playwright-utils.ts'

test('admin documents render their first panel for a signed-in admin', async ({
	page,
	seedE2eUser,
	login,
}, testInfo) => {
	test.setTimeout(90_000)
	const admin = await seedE2eUser({ admin: true })
	await login({ ...admin, mode: 'login' })
	const paths = [
		'/admin/codemods',
		'/admin/community-reports',
		'/admin/feature-flags',
		'/admin/insights/client-versions',
		'/admin/insights/sessions',
		'/admin/orgs',
		'/admin/platform-feedback',
		'/admin/platform-integrations',
		'/admin/platform-integrations/new',
		'/admin/provider-marks',
		'/admin/reserved-usernames',
		'/admin/roles',
		'/admin/starter-templates',
		'/admin/starter-templates/new',
		'/admin/system-email',
		'/admin/users',
		`/admin/orgs/${admin.username}`,
		`/admin/users/${seedStableUserIdFromEmail(admin.email)}`,
	]
	const results = []
	for (const path of paths) {
		const start = performance.now()
		const response = await page.request.get(path, { maxRedirects: 0 })
		const headers = response.headers()
		const html = await response.text()
		results.push({
			path,
			status: response.status(),
			ms: Math.round(performance.now() - start),
			serverTiming: headers['server-timing'] ?? null,
		})
		expect.soft(response.status(), path).toBe(200)
		expect.soft(html.match(/<h1(?:\s|>)/i), path).not.toBeNull()
	}
	await testInfo.attach('admin-route-evidence', {
		body: JSON.stringify(results, null, 2),
		contentType: 'application/json',
	})
})

test('provider mark pages return to the open letter and filter', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const admin = await seedE2eUser({ admin: true })
	await login({ ...admin, mode: 'login' })
	await page.goto('/admin/provider-marks')
	await waitForClientHydration(page)
	const slug = `ztest${crypto.randomUUID().slice(0, 8)}`
	const search = page.getByRole('searchbox', { name: 'Filter marks' })
	const marks = page.getByTestId('mark-group-Z')
	const tile = page.getByTestId(`mark-tile-${slug}`)
	const add = page.getByRole('link', { name: 'Add mark' })
	await add.click()
	await expect(search).toHaveCount(0)
	await page.getByLabel('Slug', { exact: true }).fill(slug)
	await page.getByLabel('Label', { exact: true }).fill('Test mark')
	await page.getByRole('button', { name: 'Save mark' }).click()
	await expect(add).toBeFocused()
	await marks.locator('summary').click()
	await tile.click()
	await expect(
		page.getByRole('heading', { name: `Edit ${slug}` }),
	).toBeVisible()
	await page.getByRole('button', { name: 'Cancel' }).click()
	await expect(marks).toHaveJSProperty('open', true)
	await expect(tile).toBeFocused()
	await search.fill(slug)
	await tile.click()
	await page.getByLabel('Label', { exact: true }).fill('Updated mark')
	await page.getByRole('button', { name: 'Save mark' }).click()
	await expect(search).toHaveValue(slug)
	await expect(tile).toBeFocused()
	await expect(tile).toHaveAccessibleName(`Updated mark (${slug})`)
	await tile.click()
	await page.getByRole('button', { name: 'Delete', exact: true }).click()
	await page.getByRole('button', { name: 'Click again to delete' }).click()
	await expect(search).toHaveValue(slug)
	await expect(tile).toHaveCount(0)
})

test('returning to system mail restores the page, page size and view', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const admin = await seedE2eUser({ admin: true })
	await login({ ...admin, mode: 'login' })
	const batch = crypto.randomUUID()
	const messages = Array.from(
		{ length: 11 },
		(_, index) =>
			`('${batch}-${index}', 'outbound', 'sender@example.com', 'Reply ${index}', 'stored',
				datetime('now', '+1 hour', '+${index} seconds'), datetime('now'))`,
	)
	executeE2eD1Command(`
		INSERT INTO system_email_messages
			(id, direction, from_address, subject, processing_status, created_at, updated_at)
		VALUES ${messages.join(',')};
	`)
	try {
		await page.goto('/admin/system-email?view=all')
		await waitForClientHydration(page)
		const size = page.getByRole('combobox', { name: 'Rows per page' })
		await size.selectOption('10')
		await page.getByRole('button', { name: 'Next page' }).click()
		const reply = page.getByRole('link', { name: 'Reply 0', exact: true })
		await expect(reply).toBeVisible()
		const listUrl = page.url()
		await reply.click()
		await expect(page.getByRole('heading', { name: 'Reply 0' })).toBeVisible()
		await page.getByRole('link', { name: 'Back to system inbox' }).click()
		await expect(page).toHaveURL(listUrl)
		await expect(size).toHaveValue('10')
		await expect(
			page.getByRole('combobox', { name: 'Filter system mail by view' }),
		).toHaveValue('All mail')
		await expect(reply).toBeFocused()
		await page.getByRole('button', { name: 'Previous page' }).click()
		await expect(reply).toHaveCount(0)
		await expect(size).toHaveValue('10')
	} finally {
		executeE2eD1Command(
			`DELETE FROM system_email_messages WHERE id LIKE '${batch}-%';`,
		)
	}
})

test('only inbound system email offers spam and archive actions', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const admin = await seedE2eUser({ admin: true })
	await login({ ...admin, mode: 'login' })
	const inbound = crypto.randomUUID()
	const outbound = crypto.randomUUID()
	executeE2eD1Command(`
		INSERT INTO system_email_messages
			(id, direction, from_address, subject, processing_status, created_at, updated_at)
		VALUES
			('${inbound}', 'inbound', 'sender@example.com', 'Incoming message', 'stored', datetime('now'), datetime('now')),
			('${outbound}', 'outbound', 'team@example.com', 'Sent reply', 'sent', datetime('now'), datetime('now'));
	`)
	try {
		await page.goto(`/admin/system-email?view=all&messageId=${inbound}`)
		// SSR exposes the link while Vite is still compiling the admin client.
		// Exercise the hydrated navigation before tearing down this page.
		await waitForClientHydration(page)
		await expect(
			page.getByRole('button', { name: 'Mark as spam' }),
		).toBeVisible()
		await expect(
			page.getByRole('button', { name: 'Archive', exact: true }),
		).toBeVisible()

		const back = page.getByRole('link', { name: 'Back to system inbox' })
		const table = page.getByRole('table', { name: 'System inbox messages' })
		await expect(table).toHaveCount(0)
		// Returning to the list keeps the view and the message's new status.
		const offer = page.getByText('Also block future mail from')
		await page.getByRole('button', { name: 'Mark as spam' }).click()
		await expect(offer).toBeVisible()
		await back.click()
		await expect(page).toHaveURL(/system-email\?view=all$/)
		await page
			.getByRole('button', { name: 'Actions for Incoming message' })
			.click()
		await page.getByRole('menuitem', { name: 'Not spam' }).click()
		await expect(offer).toHaveCount(0)
		await table.getByRole('link', { name: /Incoming message/ }).click()
		await expect(
			page.getByRole('button', { name: 'Mark as spam' }),
		).toBeVisible()
		await back.click()

		await page.getByRole('link', { name: /Sent reply/ }).click()
		await waitForClientHydration(page)
		await expect(
			page.getByRole('heading', { name: 'Sent reply' }),
		).toBeVisible()
		await expect(
			page.getByRole('button', { name: 'Mark as spam' }),
		).toHaveCount(0)
		await expect(page.getByRole('button', { name: 'Not spam' })).toHaveCount(0)
		await expect(
			page.getByRole('button', { name: 'Archive', exact: true }),
		).toHaveCount(0)
		await expect(
			page.getByRole('button', { name: 'Delete message "Sent reply"' }),
		).toBeVisible()

		// The list offers the same choices without opening a message.
		await expect(table).toHaveCount(0)
		await back.click()
		await expect(table.getByRole('link', { name: /Sent reply/ })).toBeFocused()
		const menu = page.getByRole('menu', { name: 'Row actions' })
		const sent = table.getByRole('button', { name: 'Actions for Sent reply' })
		const incoming = table.getByRole('button', {
			name: 'Actions for Incoming message',
		})
		await sent.click()
		await expect(menu.getByRole('menuitem')).toHaveText([
			'Open in new tab',
			'Copy link',
			'Delete…',
		])
		await page.keyboard.press('Escape')
		await incoming.click()
		await menu.getByRole('menuitem', { name: 'Archive', exact: true }).click()
		const row = table.getByRole('row', { name: /Incoming message/ })
		await expect(row.getByText('Archived', { exact: true })).toBeVisible()
		await page.getByRole('button', { name: 'Undo' }).click()
		await expect(row.getByText('Archived', { exact: true })).toHaveCount(0)

		// Cancelling returns a keyboard reader to the row they came from.
		await incoming.press('Enter')
		await menu.getByRole('menuitem', { name: 'Delete…' }).press('Enter')
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Cancel' })
			.press('Enter')
		await expect(page.getByRole('alertdialog')).toHaveCount(0)
		await expect(incoming).toBeFocused()

		// Deleting a row keeps the other message available.
		await incoming.click()
		await menu.getByRole('menuitem', { name: 'Delete…' }).click()
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Delete', exact: true })
			.click()
		await expect(incoming).toHaveCount(0)
		await table.getByRole('link', { name: /Sent reply/ }).click()
		await expect(
			page.getByRole('heading', { name: 'Sent reply' }),
		).toBeVisible()
	} finally {
		executeE2eD1Command(
			`DELETE FROM system_email_messages WHERE id IN ('${inbound}', '${outbound}');`,
		)
	}
})

test('Users links only to active deletion reviews requested by the signed-in admin', async ({
	page,
	seedE2eUser,
	login,
}) => {
	const admin = await seedE2eUser({ admin: true })
	const other = await seedE2eUser({ admin: true })
	const target = await seedE2eUser()
	const requester = seedStableUserIdFromEmail(admin.email)
	const targetId = seedStableUserIdFromEmail(target.email)
	const id = crypto.randomUUID()
	const now = new Date().toISOString()
	const expires = new Date(Date.now() + 3600_000).toISOString()
	const past = new Date(Date.now() - 3600_000).toISOString()
	executeE2eD1Command(`INSERT INTO admin_account_deletion_approvals
		(id, target_stable_user_id, requested_by_stable_user_id, created_at, expires_at, consumed_at) VALUES
		('${id}','${targetId}','${requester}','${now}','${expires}',NULL),
		('${crypto.randomUUID()}','${targetId}','${seedStableUserIdFromEmail(other.email)}','${now}','${expires}',NULL),
		('${crypto.randomUUID()}','${targetId}','${requester}','${past}','${now}',NULL),
		('${crypto.randomUUID()}','${targetId}','${requester}','${now}','${expires}','${now}')`)
	await login({ ...admin, mode: 'login' })
	await page.goto('/@' + admin.username + '/-/home')
	await waitForClientHydration(page)
	await page.getByRole('link', { name: 'Admin', exact: true }).click()
	const link = page.getByRole('link', {
		name: 'Review deletion of @' + target.username,
	})
	await expect(link).toHaveCount(1)
	await expect(link).toHaveAttribute('href', '/admin/account-deletions/' + id)
	await link.click()
	await expect(
		page.getByRole('heading', { name: 'Delete account', exact: true }),
	).toBeVisible()
	await expect(page.getByRole('main')).toContainText(target.username)
})
