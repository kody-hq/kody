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
		'/admin/insights',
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

		// A row action retires the open message's outdated notice and offer.
		const offer = page.getByText('Also block future mail from')
		await page.getByRole('button', { name: 'Mark as spam' }).click()
		await expect(offer).toBeVisible()
		await page
			.getByRole('button', { name: 'Actions for Incoming message' })
			.click()
		await page.getByRole('menuitem', { name: 'Not spam' }).click()
		await expect(offer).toHaveCount(0)
		await expect(
			page.getByRole('button', { name: 'Mark as spam' }),
		).toBeVisible()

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
		const table = page.getByRole('table', { name: 'System inbox messages' })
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

		// Deleting another row keeps the open message open.
		await incoming.click()
		await menu.getByRole('menuitem', { name: 'Delete…' }).click()
		await page
			.getByRole('alertdialog')
			.getByRole('button', { name: 'Delete', exact: true })
			.click()
		await expect(incoming).toHaveCount(0)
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
